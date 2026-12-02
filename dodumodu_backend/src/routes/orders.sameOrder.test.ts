// The SAME order sent again within two minutes from the same address (a reload, a second tab, a double tap with a fresh idempotency
// key) is the same order: no second row, the first tokenless send is upgraded by the token send, and the address is recorded.
// refuses or alters the order, never flags a legitimate repeat purchase (earlier order delivered), and survives retries and races.
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { sql } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Env } from "../env";
import { ordersRoute } from "./orders";
import { products, orders } from "../schema";
import { openTestDb, closePools, makeTag } from "../auth/mfa-test-kit";

const db = openTestDb();
const url = process.env.DATABASE_URL!;
const tag = makeTag("ordsame");
const realFetch = globalThis.fetch;

const app = new Hono<{ Bindings: Env }>();
app.route("/", ordersRoute);

const env = {
  DATABASE_URL: url,
  ENVIRONMENT: "sandbox",
  TURNSTILE_SECRET_KEY: "0xsecret",
  MAX_ORDER_QUANTITY: "10",
} as unknown as Env;

let productId = 0;
let ipCounter = 0;
const nextIp = () => `10.202.${Math.floor(ipCounter / 250) + 1}.${(ipCounter++ % 250) + 1}`;

before(async () => {
  const [p] = await db.insert(products).values({
    slug: `${tag}-product`, name: "Reliability fixture", description: "disposable", price: 150000,
  }).returning();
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


function ok() {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("challenges.cloudflare.com")) return realFetch(input, init);
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}
const payload = (key: string, over: Record<string, unknown> = {}) => ({
  idempotencyKey: key, turnstileToken: "t-" + key, productId, quantity: 1, customerName: "Same Fixture", phone: "08037770002", whatsapp: "08037770002",
  address: "5 Dup Street, Ikeja", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod", ...over,
});
const post = (body: unknown, ip: string) => app.request("/create-order", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }, env);


const count = async (phone: string) => (await db.select().from(orders).where(eq(orders.productId, productId))).filter((o) => o.phone === phone).length;

test("quiet first send, then the token send under a NEW key from the same address: one order, upgraded to verified, address recorded", async () => {
  ok();
  const ip = nextIp(), phone = "08037770010";
  const first = await post(payload(crypto.randomUUID(), { phone, whatsapp: phone, turnstileToken: "" }), ip);
  assert.equal(first.status, 200);
  const b1 = await first.json() as { orderId: number };
  const second = await post(payload(crypto.randomUUID(), { phone, whatsapp: phone }), ip); // reload / new tab: new key, token now present
  assert.equal(second.status, 200);
  const b2 = await second.json() as { orderId: number };
  assert.equal(b2.orderId, b1.orderId, "the same order is returned");
  assert.equal(await count(phone), 1, "no second row");
  // The upgrade is finished after the answer (background), so wait for it instead of reading at once.
  let [o] = (await db.select().from(orders).where(eq(orders.id, b1.orderId)));
  for (let i = 0; i < 40 && o.botCheck !== "verified"; i++) { await new Promise((r) => setTimeout(r, 50)); [o] = await db.select().from(orders).where(eq(orders.id, b1.orderId)); }
  assert.equal(o.createdFromIp, ip, "the exact address is stored with the order");
  assert.equal(o.botCheck, "verified", "the token send upgraded the same order");
});

test("repeated taps with fresh keys and no token, one after another, create one order", async () => {
  ok();
  const ip = nextIp(), phone = "08037770011";
  for (let i = 0; i < 4; i++) await post(payload(crypto.randomUUID(), { phone, whatsapp: phone, turnstileToken: "" }), ip);
  assert.equal(await count(phone), 1);
});

test("not the same order: another address, another quantity or another name are separate orders", async () => {
  ok();
  const phone = "08037770012", ip = nextIp();
  await post(payload(crypto.randomUUID(), { phone, whatsapp: phone }), ip);
  await post(payload(crypto.randomUUID(), { phone, whatsapp: phone }), nextIp());
  await post(payload(crypto.randomUUID(), { phone, whatsapp: phone, quantity: 2 }), ip);
  await post(payload(crypto.randomUUID(), { phone, whatsapp: phone, customerName: "Someone Else" }), ip);
  assert.equal(await count(phone), 4);
});

test("a genuine repeat purchase after the two-minute window is a new order", async () => {
  ok();
  const phone = "08037770013", ip = nextIp();
  const first = await (await post(payload(crypto.randomUUID(), { phone, whatsapp: phone }), ip)).json() as { orderId: number };
  await db.execute(sql`UPDATE orders SET created_at = now() - interval '3 minutes' WHERE id = ${first.orderId}`);
  const second = await (await post(payload(crypto.randomUUID(), { phone, whatsapp: phone }), ip)).json() as { orderId: number };
  assert.notEqual(second.orderId, first.orderId);
  assert.equal(await count(phone), 2);
});

test("a request with no recorded address is never merged", async () => {
  ok();
  const phone = "08037770014";
  const bare = (key: string) => app.request("/create-order", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload(key, { phone, whatsapp: phone })) }, env);
  await bare(crypto.randomUUID()); await bare(crypto.randomUUID());
  assert.equal(await count(phone), 2);
});
