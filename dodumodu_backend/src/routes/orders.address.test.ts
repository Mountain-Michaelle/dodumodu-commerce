// The configurable order address (ORDER_PUBLIC_API) and its Origin gate, against the real route and a live DB.
// Pinned: unset = legacy behaviour untouched; set = only the listed addresses take orders, a missing/foreign Origin is a generic 404
// that creates nothing, "report" mode lets it through, other single-segment POSTs are not shadowed, rotation overlap works.
import { flushBackground } from "../shared/background";
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { sql, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Env } from "../env";
import { ordersRoute } from "./orders";
import { products, orders } from "../schema";
import { openTestDb, closePools, makeTag } from "../auth/mfa-test-kit";

const db = openTestDb();
const tag = makeTag("ordaddr");
const SITE = "https://shop.example.com";

const app = new Hono<{ Bindings: Env }>();
app.route("/", ordersRoute);
app.post("/other-post-route", (c) => c.json({ reached: true }));

const base = { DATABASE_URL: process.env.DATABASE_URL!, ENVIRONMENT: "sandbox", MAX_ORDER_QUANTITY: "10", SITE_URL: SITE, ALLOWED_ORIGINS: "https://x.pages.dev" };
const mk = (extra: Record<string, string> = {}) => ({ ...base, ...extra }) as unknown as Env;
let productId = 0;
let n = 0;
const nextIp = () => `10.202.${Math.floor(n / 250) + 1}.${(n++ % 250) + 1}`;

before(async () => {
  const [p] = await db.insert(products).values({ slug: `${tag}-product`, name: "Address fixture", description: "disposable", price: 150000 }).returning();
  productId = p.id;
});
after(async () => {
  const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.productId, productId));
  for (const r of rows) {
    await db.execute(sql`DELETE FROM admin_notifications WHERE dedupe_key = ${"order-created:" + r.id}`);
    await db.execute(sql`DELETE FROM order_status_history WHERE order_id = ${r.id}`);
  }
  await db.delete(orders).where(eq(orders.productId, productId));
  await db.delete(products).where(eq(products.id, productId));
  await closePools();
});

const payload = (key: string) => ({ idempotencyKey: key, productId, quantity: 1, customerName: "Address Fixture", phone: "08031234567", whatsapp: "08031234567", address: "12 Test Street, Ikeja", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod" });
const post = async (path: string, env: Env, origin: string | null, key = crypto.randomUUID()) => {
  const headers: Record<string, string> = { "content-type": "application/json", "cf-connecting-ip": nextIp() };
  if (origin !== null) headers.origin = origin;
  const res = await app.request(`https://shop.example.com${path}`, { method: "POST", headers, body: JSON.stringify(payload(key)) }, env);
  await flushBackground();
  return { res, key };
};
const count = async (key: string) => (await db.select({ id: orders.id }).from(orders).where(eq(orders.idempotencyKey, key))).length;
const quiet = async <T>(fn: () => Promise<T>) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

test("unset: /create-order works exactly as before, with or without an Origin (no gate, nothing configured)", async () => {
  for (const origin of [null, SITE]) {
    const { res, key } = await post("/create-order", mk(), origin);
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(await count(key), 1);
  }
});

test("unset: a made-up address is not an order endpoint", async () => {
  const { res, key } = await post("/rfdgttddj_fggfghhjh", mk(), SITE);
  assert.equal(res.status, 404);
  assert.equal(await count(key), 0);
});

test("set: the configured address takes the order from the storefront's origin, and the order is stored", async () => {
  const env = mk({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" });
  for (const origin of [SITE, "https://x.pages.dev"]) {
    const { res, key } = await post("/rfdgttddj_fggfghhjh", env, origin);
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(await count(key), 1);
  }
});

test("set: no Origin (Postman/curl default) or a foreign Origin is a generic 404 and creates nothing", async () => {
  const env = mk({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" });
  await quiet(async () => {
    for (const origin of [null, "https://evil.example.org", "null", "https://shop.example.com.evil.org"]) {
      const { res, key } = await post("/rfdgttddj_fggfghhjh", env, origin);
      assert.equal(res.status, 404, String(origin));
      assert.deepEqual(await res.json(), { error: "Not found" }, "the refusal does not say why");
      assert.equal(await count(key), 0);
    }
  });
});

test("set: the old /create-order address is gone (404), even from the right origin", async () => {
  const { res, key } = await post("/create-order", mk({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" }), SITE);
  assert.equal(res.status, 404);
  assert.equal(await count(key), 0);
});

test("report mode: a refused Origin is logged but the order still goes through", async () => {
  const logs: string[] = [];
  const w = console.warn; console.warn = (m: unknown) => { logs.push(String(m)); };
  try {
    const { res, key } = await post("/rfdgttddj_fggfghhjh", mk({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh", ORDER_ORIGIN_CHECK: "report" }), null);
    assert.equal(res.status, 200);
    assert.equal(await count(key), 1);
  } finally { console.warn = w; }
  const evt = logs.map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.event === "order_origin_refused");
  assert.deepEqual({ reason: evt?.reason, enforced: evt?.enforced }, { reason: "origin_missing", enforced: false });
});

test("rotation: the new address is active and the old one (and /create-order, if listed) still work for cached pages", async () => {
  const env = mk({ ORDER_PUBLIC_API: "NEWaddress-123,oldaddress_456,create-order" });
  for (const path of ["/NEWaddress-123", "/oldaddress_456", "/create-order"]) {
    const { res, key } = await post(path, env, SITE);
    assert.equal(res.status, 200, path);
    assert.equal(await count(key), 1);
  }
  assert.equal((await post("/unlisted_address_1", env, SITE)).res.status, 404);
});

test("the dynamic registration does not shadow other POST routes", async () => {
  const res = await app.request(`${SITE}/other-post-route`, { method: "POST" }, mk({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { reached: true });
});

test("an invalid ORDER_PUBLIC_API leaves checkout on /create-order instead of breaking it", async () => {
  await quiet(async () => {
    const { res, key } = await post("/create-order", mk({ ORDER_PUBLIC_API: "x" }), null);
    assert.equal(res.status, 200);
    assert.equal(await count(key), 1);
  });
});
