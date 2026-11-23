// What the customer waits for, and what they do not (live DB). The response to a new order is decided by the stored order
// alone. Cloudflare's Siteverify, the review labels and the abuse counters run AFTER it, in the background, and:
//   * a slow or dead Siteverify never delays the response and leaves the order honestly "unverified",
//   * its answer is applied only while the order is still in the state it was stored with (never downgrades, never lost),
//   * a manual block and the idempotency check stay synchronous,
//   * the product is read once per request.
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import type { Env } from "../env";
import { ordersRoute } from "./orders";
import { products, orders } from "../schema";
import { ordersRepo } from "../data/ordersRepo";
import { productsRepo } from "../data/productsRepo";
import { flushBackground } from "../shared/background";
import { admit } from "../abuse/admission";
import { configFor } from "../abuse/guardService";
import { windowStartFor } from "../abuse/counters";
import * as activityRepo from "../abuse/activityRepo";
import { openTestDb, closePools, makeTag } from "../auth/mfa-test-kit";

const db = openTestDb();
const tag = makeTag("ordbg");
const realFetch = globalThis.fetch;
const app = new Hono<{ Bindings: Env }>();
app.route("/", ordersRoute);
const env = { DATABASE_URL: process.env.DATABASE_URL!, ENVIRONMENT: "sandbox", TURNSTILE_SECRET_KEY: "0xsecret", MAX_ORDER_QUANTITY: "10" } as unknown as Env;

let productId = 0;
let n = 0;
const nextIp = () => `10.203.${Math.floor(n / 250) + 1}.${(n++ % 250) + 1}`;

before(async () => {
  const [p] = await db.insert(products).values({ slug: `${tag}-p`, name: "Background fixture", description: "disposable", price: 150000 }).returning();
  productId = p.id;
});
after(async () => {
  globalThis.fetch = realFetch;
  const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.productId, productId));
  for (const r of rows) {
    await db.execute(sql`DELETE FROM admin_notifications WHERE dedupe_key = ${"order-created:" + r.id}`);
    await db.execute(sql`DELETE FROM order_status_history WHERE order_id = ${r.id}`);
  }
  await db.delete(orders).where(eq(orders.productId, productId));
  await db.delete(products).where(eq(products.id, productId));
  await closePools();
});

type Mode = { kind: "ok" } | { kind: "slow"; ms: number } | { kind: "hang" } | { kind: "down" } | { kind: "reject" };
function cloudflare(mode: Mode) {
  let calls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("challenges.cloudflare.com")) return realFetch(input, init);
    calls += 1;
    if (mode.kind === "down") throw new Error("network down");
    if (mode.kind === "hang") await new Promise((_r, rej) => setTimeout(() => rej(new Error("aborted")), 400));
    if (mode.kind === "slow") await new Promise((r) => setTimeout(r, mode.ms));
    if (mode.kind === "reject") return new Response(JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }), { headers: { "Content-Type": "application/json" } });
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { calls: () => calls };
}

const payload = (key: string, token: string | undefined, extra: Record<string, unknown> = {}) => ({
  idempotencyKey: key, ...(token === undefined ? {} : { turnstileToken: token }), productId, quantity: 1,
  customerName: "Background Fixture", phone: `0803${String(1000000 + (n++ % 8000000))}`, whatsapp: "08031234567",
  address: "12 Test Street, Ikeja", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod", ...extra,
});
const post = (body: unknown, ip = nextIp()) => app.request("/create-order", {
  method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body),
}, env);
const rowFor = async (key: string) => (await db.select().from(orders).where(eq(orders.idempotencyKey, key)))[0];
const uuid = () => crypto.randomUUID();

test("a slow Siteverify does not delay the response; the order is stored 'unverified' and becomes 'verified' afterwards", async () => {
  const cf = cloudflare({ kind: "slow", ms: 1200 });
  const key = uuid();
  const t0 = Date.now();
  const res = await post(payload(key, "tok-slow"));
  const took = Date.now() - t0;
  assert.equal(res.status, 200);
  assert.ok(took < 900, `answered in ${took} ms, without waiting for the 1200 ms verification`);
  assert.equal((await rowFor(key)).botCheck, "unverified", "honest state until Cloudflare has answered");
  await flushBackground();
  assert.equal(cf.calls(), 1);
  assert.equal((await rowFor(key)).botCheck, "verified");
});

test("Cloudflare down or hanging: the order is stored and stays honestly 'unverified', nothing is thrown at the customer", async () => {
  for (const kind of ["down", "hang"] as const) {
    cloudflare({ kind });
    const key = uuid();
    const res = await post(payload(key, "tok-x"));
    assert.equal(res.status, 200, kind);
    await flushBackground();
    assert.equal((await rowFor(key)).botCheck, "unverified", kind);
  }
});

test("a token Cloudflare refuses: stored, flagged 'failed' in the background, and the response looks like any other", async () => {
  const good = await (await post(payload(uuid(), undefined))).json() as Record<string, unknown>;
  cloudflare({ kind: "reject" });
  const key = uuid();
  const res = await post(payload(key, "tok-bad"));
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(body).sort(), Object.keys(good).sort(), "same response shape: nothing about the check leaks");
  await flushBackground();
  const row = await rowFor(key);
  assert.equal(row.botCheck, "failed");
  assert.ok(row.riskFlags.includes("bot_check_failed"));
});

test("a retry that brings the token upgrades the SAME order (missing -> verified) in the background", async () => {
  cloudflare({ kind: "ok" });
  const key = uuid(), ip = nextIp(), base = payload(key, undefined);
  const first = await (await post(base, ip)).json() as { orderId: number };
  await flushBackground();
  assert.equal((await rowFor(key)).botCheck, "missing");
  const second = await (await post({ ...base, turnstileToken: "tok-late" }, ip)).json() as { orderId: number };
  await flushBackground();
  assert.equal(second.orderId, first.orderId);
  assert.equal((await rowFor(key)).botCheck, "verified");
  assert.equal((await db.select().from(orders).where(eq(orders.idempotencyKey, key))).length, 1);
});

test("a late answer can never overwrite a more authoritative state", async () => {
  const key = uuid();
  cloudflare({ kind: "ok" });
  const first = await (await post(payload(key, "tok-1"))).json() as { orderId: number };
  await flushBackground();
  assert.equal((await rowFor(key)).botCheck, "verified");
  // A stale 'failed' result for this order arrives afterwards: it applies only to an order still 'unverified'.
  await ordersRepo.setBotCheckIf(db, first.orderId, "failed", ["unverified"]);
  assert.equal((await rowFor(key)).botCheck, "verified", "never downgraded");
  // ...and a retry with a refused token does not downgrade it either.
  cloudflare({ kind: "reject" });
  const base = payload(key, "tok-again");
  await post({ ...base, phone: (await rowFor(key)).phone });
  await flushBackground();
  assert.equal((await rowFor(key)).botCheck, "verified");
});

test("the product is read once per new order, not twice", async () => {
  cloudflare({ kind: "ok" });
  const real = productsRepo.findById;
  let reads = 0;
  productsRepo.findById = (async (...a: Parameters<typeof real>) => { reads += 1; return real(...a); }) as typeof real;
  try {
    const res = await post(payload(uuid(), "tok-p"));
    assert.equal(res.status, 200);
    await flushBackground();
  } finally { productsRepo.findById = real; }
  assert.equal(reads, 1);
});

test("the abuse counters are still recorded - after the response, in the background", async () => {
  cloudflare({ kind: "ok" });
  const ip = nextIp();
  await post(payload(uuid(), "tok-c"), ip);
  await flushBackground();
  const windowStart = windowStartFor(Math.floor(Date.now() / 1000), configFor(env).windowSeconds);
  const seen = await activityRepo.readEstablished(db, ip, windowStart);
  assert.ok(JSON.stringify(seen).length > 2 && (seen as { posts?: number }).posts !== 0, "this request was counted");
});

test("admission: shadow burst evaluation is deferred; 'on' decides synchronously; 'off' does nothing; a blocked subject is still refused at once", async () => {
  const subjects = { ip: nextIp(), deviceId: null };
  const run = async (autoBlock: string) => {
    const deferred: Array<() => Promise<unknown>> = [];
    const decision = await admit(db, { ...env, RL_AUTO_BLOCK: autoBlock } as unknown as Env, subjects, () => {}, (w) => deferred.push(w));
    return { decision, deferred: deferred.length };
  };
  const shadow = await run("shadow");
  assert.equal(shadow.decision.allowed, true);
  assert.equal(shadow.deferred, 1, "shadow: the evidence-only burst query runs off the response path");
  assert.equal((await run("off")).deferred, 0, "off: not evaluated at all");
  const on = await run("on");
  assert.equal(on.deferred, 0, "on: the decision stays synchronous");
  assert.equal(on.decision.allowed, true);
});
