// The public order route answers once the order is stored; status history and the admin notification follow in the background.
// Pinned against the real route and a live DB: after the background work settles, both rows exist exactly once, a replay adds
// nothing, and the answer itself is unchanged.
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
const tag = makeTag("bookkp");
const app = new Hono<{ Bindings: Env }>();
app.route("/", ordersRoute);
const env = { DATABASE_URL: process.env.DATABASE_URL!, ENVIRONMENT: "sandbox", MAX_ORDER_QUANTITY: "10", SITE_URL: "https://shop.example.com", ALLOWED_ORIGINS: "https://x.pages.dev" } as unknown as Env;
let productId = 0;
let n = 0;
const nextIp = () => `10.204.${Math.floor(n / 250) + 1}.${(n++ % 250) + 1}`;

before(async () => {
  const [p] = await db.insert(products).values({ slug: `${tag}-p`, name: "Bookkeeping", description: "disposable", price: 150000 }).returning();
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

const place = async (key = crypto.randomUUID(), ip = nextIp()) => {
  const body = { idempotencyKey: key, productId, quantity: 1, customerName: "Bookkeeping Fixture", phone: "08031234567", whatsapp: "08031234567", address: "12 Test Street, Ikeja", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod" };
  const res = await app.request("https://shop.example.com/create-order", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify(body) }, env);
  return { res, key, ip };
};
const counts = async (key: string) => {
  const [o] = await db.select({ id: orders.id, status: orders.status }).from(orders).where(eq(orders.idempotencyKey, key));
  if (!o) return null;
  const h = await db.execute(sql`SELECT count(*)::int AS n FROM order_status_history WHERE order_id = ${o.id}`);
  const nt = await db.execute(sql`SELECT count(*)::int AS n FROM admin_notifications WHERE dedupe_key = ${"order-created:" + o.id}`);
  const first = (r: unknown) => ((r as { rows?: Array<{ n: number }> }).rows ?? (r as Array<{ n: number }>))[0].n;
  return { id: o.id, history: first(h), notifications: first(nt) };
};

// One notification row per recipient (the primary admin, else every active admin/staff). The shared test database holds a different
// number of admins depending on which suites ran before and on a freshly migrated one holds none, so the expectation is the live
// recipient count (the same rule as notificationService.createForAdmins), never a hard-coded 1.
const recipients = async () => {
  const r = await db.execute(sql`
    WITH p AS (SELECT id FROM aa_users WHERE is_primary AND is_active AND role = 'admin')
    SELECT count(*)::int AS n FROM (
      SELECT id FROM p
      UNION ALL
      SELECT id FROM aa_users WHERE is_active AND role IN ('admin', 'staff') AND NOT EXISTS (SELECT 1 FROM p)
    ) r`);
  return (((r as unknown as { rows?: Array<{ n: number }> }).rows ?? (r as unknown as Array<{ n: number }>)))[0].n;
};

test("the answer is the stored order, and after the background work settles the history row and the notification exist once each", async () => {
  const { res, key } = await place();
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json() as { orderId: number; reference: string };
  assert.ok(body.orderId > 0 && body.reference);
  await flushBackground();
  const c = await counts(key);
  assert.ok(c);
  assert.equal(c!.id, body.orderId);
  assert.equal(c!.history, 1);
  assert.equal(c!.notifications, await recipients(), "one notification per recipient, each exactly once");
});

test("a replay of the same order adds no second history row or notification", async () => {
  const first = await place();
  await flushBackground();
  const again = await place(first.key, first.ip);
  assert.equal(again.res.status, 200);
  await flushBackground();
  const c = await counts(first.key);
  assert.equal(c!.history, 1);
  assert.equal(c!.notifications, await recipients(), "the replay added no second notification");
});
