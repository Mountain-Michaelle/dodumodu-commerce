// What the browser says happened with the human check (checkSignal) becomes an evidence tag on the order, against the real route and
// a live DB. Pinned: each known signal stores exactly its tag, with the order, in the same insert; an unknown / hostile / empty value
// stores nothing and never rejects the order; a product with the check off stores no tag; a replay never adds or changes tags; and
// bot_check keeps its own meaning (a client note never turns a tokenless order into "verified").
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
const tag = makeTag("chksig");
const app = new Hono<{ Bindings: Env }>();
app.route("/", ordersRoute);
const env = { DATABASE_URL: process.env.DATABASE_URL!, ENVIRONMENT: "sandbox", MAX_ORDER_QUANTITY: "10", SITE_URL: "https://shop.example.com", ALLOWED_ORIGINS: "https://x.pages.dev" } as unknown as Env;
const ids: number[] = [];
let checked = 0, unchecked = 0;
let n = 0;
const nextIp = () => `10.203.${Math.floor(n / 250) + 1}.${(n++ % 250) + 1}`;

before(async () => {
  const [a] = await db.insert(products).values({ slug: `${tag}-on`, name: "Check on", description: "disposable", price: 150000 }).returning();
  const [b] = await db.insert(products).values({ slug: `${tag}-off`, name: "Check off", description: "disposable", price: 150000, botCheckEnabled: false }).returning();
  checked = a.id; unchecked = b.id; ids.push(a.id, b.id);
});
after(async () => {
  for (const pid of ids) {
    const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.productId, pid));
    for (const r of rows) {
      await db.execute(sql`DELETE FROM admin_notifications WHERE dedupe_key = ${"order-created:" + r.id}`);
      await db.execute(sql`DELETE FROM order_status_history WHERE order_id = ${r.id}`);
    }
    await db.delete(orders).where(eq(orders.productId, pid));
    await db.delete(products).where(eq(products.id, pid));
  }
  await closePools();
});

const place = async (extra: Record<string, unknown>, productId = checked, key = crypto.randomUUID()) => {
  const body = { idempotencyKey: key, productId, quantity: 1, customerName: "Signal Fixture", phone: "08031234567", whatsapp: "08031234567", address: "12 Test Street, Ikeja", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod", ...extra };
  const res = await app.request("https://shop.example.com/create-order", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() }, body: JSON.stringify(body) }, env);
  await flushBackground();
  const [row] = await db.select({ riskFlags: orders.riskFlags, botCheck: orders.botCheck }).from(orders).where(eq(orders.idempotencyKey, key));
  return { res, row, key };
};
const checkFlags = (flags: string[] | undefined) => (flags ?? []).filter((f) => f.startsWith("check_"));

for (const [signal, flag] of [["auto", "check_auto"], ["clicked", "check_clicked"], ["refused", "check_refused"], ["stalled", "check_stalled"], ["failed_click", "check_failed_click"], ["none", "check_none"], ["slow", "check_slow"], ["script", "check_script"], ["error", "check_error"]] as const) {
  test(`checkSignal "${signal}" is stored as ${flag}, with the order`, async () => {
    const { res, row } = await place({ checkSignal: signal });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(checkFlags(row?.riskFlags), [flag]);
  });
}

test("a tokenless order stays bot_check=missing whatever the client says (a note never verifies anything)", async () => {
  for (const signal of ["auto", "clicked"]) {
    const { row } = await place({ checkSignal: signal });
    assert.equal(row?.botCheck, "missing");
  }
});

test("unknown, hostile or empty signals store nothing and never reject the order", async () => {
  for (const signal of ["", "constructor", "__proto__", "toString", "AUTO", "check_auto", "x".repeat(24), "<script>"]) {
    const { res, row } = await place({ checkSignal: signal });
    assert.equal(res.status, 200, `${signal}: ${await res.clone().text()}`);
    assert.deepEqual(checkFlags(row?.riskFlags), [], signal);
  }
  const { res, row } = await place({});
  assert.equal(res.status, 200);
  assert.deepEqual(checkFlags(row?.riskFlags), [], "an older page that sends no signal");
});

test("an over-long signal is ignored and the order is still accepted", async () => {
  const { res, row } = await place({ checkSignal: "y".repeat(500) });
  assert.equal(res.status, 200);
  assert.deepEqual(checkFlags(row?.riskFlags), []);
});

test("a product with the check off records no signal", async () => {
  const { res, row } = await place({ checkSignal: "refused" }, unchecked);
  assert.equal(res.status, 200);
  assert.deepEqual(checkFlags(row?.riskFlags), []);
  assert.equal(row?.botCheck, "off");
});

test("a replay (same idempotency key) does not add or change tags", async () => {
  const first = await place({ checkSignal: "refused" });
  assert.deepEqual(checkFlags(first.row?.riskFlags), ["check_refused"]);
  const again = await place({ checkSignal: "auto" }, checked, first.key);
  assert.equal(again.res.status, 200);
  assert.deepEqual(checkFlags(again.row?.riskFlags), ["check_refused"]);
});
