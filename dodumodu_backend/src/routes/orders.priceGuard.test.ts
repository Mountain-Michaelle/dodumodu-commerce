// The price the customer was SHOWN versus the price the server charges (live DB, real route).
//   * a shown total that differs from the server's is refused with 409 { error: "PRICE_CHANGED", message, amount } and NOTHING is written,
//   * a matching total places the order and stores the exact decimal discount (27.09% = 2709 basis points),
//   * the shown total is never used to price anything,
//   * an idempotent replay returns the same order and is not refused by the guard.
// Fails fast without DATABASE_URL and refuses non-local databases (mfa-test-kit).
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
const url = process.env.DATABASE_URL!;
const tag = makeTag("ordpg");
const realFetch = globalThis.fetch;
const app = new Hono<{ Bindings: Env }>();
app.route("/", ordersRoute);
const env = { DATABASE_URL: url, ENVIRONMENT: "sandbox", TURNSTILE_SECRET_KEY: "0xsecret", MAX_ORDER_QUANTITY: "10" } as unknown as Env;

let productId = 0;
let ipCounter = 0;
const nextIp = () => `10.202.${Math.floor(ipCounter / 250) + 1}.${(ipCounter++ % 250) + 1}`;
const PACKAGES = [{ id: "trio", label: "Trio", quantity: 1, price: 3000000, discountTiers: [{ minQuantity: 1, discountBps: 2709 }, { minQuantity: 2, discountBps: 3000 }] }];

before(async () => {
  const [p] = await db.insert(products).values({ slug: `${tag}-product`, name: "Price guard fixture", description: "disposable", price: 3000000, packageOptions: PACKAGES as never }).returning();
  productId = p.id;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("challenges.cloudflare.com")) return realFetch(input, init);
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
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

const payload = (key: string, over: Record<string, unknown> = {}) => ({
  idempotencyKey: key, turnstileToken: `tok-${key}`, productId, packageId: "trio", quantity: 1,
  customerName: "Price Guard Fixture", phone: "08031234567", whatsapp: "08031234567",
  address: `12 Test Street, Ikeja ${key.slice(0, 6)}`, state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod", ...over,
});
const post = async (body: unknown) => {
  const res = await app.request("/create-order", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() }, body: JSON.stringify(body) }, env);
  await flushBackground();
  return res;
};
const countFor = async (key: string) => (await db.select({ id: orders.id }).from(orders).where(eq(orders.idempotencyKey, key))).length;

test("a shown total that is not the server's total is refused with the client's refusal shape, and nothing is written", async () => {
  const key = crypto.randomUUID();
  const res = await post(payload(key, { expectedAmount: 2000000 }));
  assert.equal(res.status, 409);
  const body = await res.json() as { error: string; message: string; amount: number };
  assert.equal(body.error, "PRICE_CHANGED", "a SHOUTING_CASE code, which the storefront treats as a code, not as text");
  assert.match(body.message, /price changed while you were ordering/i, "and the words for the customer travel in `message`");
  assert.equal(body.amount, 3000000 - 812700, "the current price, so the page can say what it is now");
  assert.equal(await countFor(key), 0, "no order row");
});

test("a matching total places the order; the exact decimal discount is stored and returned", async () => {
  const key = crypto.randomUUID();
  const res = await post(payload(key, { expectedAmount: 3000000 - 812700 }));
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json() as { discountBps: number; discountPercent: number; amount: number };
  assert.equal(body.discountBps, 2709, "27.09% exactly");
  assert.equal(body.amount, 2187300);
  const [row] = await db.select().from(orders).where(eq(orders.idempotencyKey, key));
  assert.equal(row.discountBps, 2709);
  assert.equal(row.discountPercent, 27, "the whole-number column carries the nearest percent");
  assert.equal(row.discountAmount, 812700);
  assert.equal(row.amount, 2187300);
});

test("the shown total never prices anything: leaving it out is priced the same, and a client's own money fields are ignored", async () => {
  const key = crypto.randomUUID();
  const res = await post(payload(key, { quantity: 2, amount: 1, subtotal: 1, discountBps: 9000 }));
  assert.equal(res.status, 200, await res.clone().text());
  const [row] = await db.select().from(orders).where(eq(orders.idempotencyKey, key));
  assert.equal(row.subtotal, 6000000);
  assert.equal(row.discountBps, 3000, "this package's tier for quantity 2");
  assert.equal(row.amount, 4200000);
});

test("an idempotent replay returns the SAME order and is not refused by the guard", async () => {
  const key = crypto.randomUUID();
  const first = await post(payload(key, { expectedAmount: 2187300 }));
  assert.equal(first.status, 200);
  const a = await first.json() as { orderId: number };
  // the same request again, even with a total that no longer matches: this is the order that already exists
  const replay = await post(payload(key, { expectedAmount: 1 }));
  assert.equal(replay.status, 200, "a replay is answered with the existing order");
  assert.equal((await replay.json() as { orderId: number }).orderId, a.orderId);
  assert.equal(await countFor(key), 1);
});
