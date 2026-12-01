// Real Postgres: failed-payment lookups (by address or phone) and the same-address count behind the 24h payment limit.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { inArray } from "drizzle-orm";
import { createDb, registerDbDriver } from "../db";
import { pgDriver, closePools } from "../dbDrivers/pg";
import { products, orders, paymentAttempts } from "../schema";
import { ordersRepo } from "./ordersRepo";
import { normalizePhone } from "../shared/normalizePhone";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for the failed payment integration test");
registerDbDriver(pgDriver);
const db = createDb(databaseUrl);

const orderIds: number[] = [];
let productId = 0;
const run = Math.floor(Math.random() * 200) + 20;
const IP = `10.${run}.33.1`, IP2 = `10.${run}.34.2`, PHONE = "0803" + String(run).padStart(3, "0") + "4455";

async function place(o: { ip: string | null; phone?: string; status: "failed" | "confirmed_cod" | "awaiting_payment"; method?: "pay_now" | "cod"; hoursAgo?: number; reachedPaystack?: boolean }) {
  const t = randomUUID().replaceAll("-", "");
  const [row] = await db.insert(orders).values({
    productId, idempotencyKey: "fp-" + t, customerName: "Fp Person", customerEmail: "i@example.invalid", phone: o.phone ?? "0802" + t.slice(0, 7).replace(/\D/g, "3").padEnd(7, "3"),
    phoneNorm: o.phone ? normalizePhone(o.phone) : null, whatsapp: "08012345678", address: "1 Test Road", state: "Lagos", deliveryFeeType: "free", deliveryDate: "tomorrow",
    paymentMethod: o.method ?? "pay_now", unitPrice: 1000, subtotal: 1000, amount: 1000, currency: "NGN", reference: "ddmd-" + t.slice(0, 15), status: o.status,
    createdFromIp: o.ip, createdAt: new Date(Date.now() - (o.hoursAgo ?? 0) * 3_600_000),
  }).returning();
  orderIds.push(row.id);
  if (o.reachedPaystack !== false) await db.insert(paymentAttempts).values({
    orderId: row.id, provider: "paystack", reference: "pa-" + t.slice(0, 20), idempotencyKey: "pa-" + t, amountKobo: 100000, currency: "NGN", status: "failed", checkoutUrl: "https://checkout.paystack.com/x" });
  return row.id;
}

before(async () => {
  const [p] = await db.insert(products).values({ slug: "fp-" + randomUUID(), name: "Fp fixture", description: "x", price: 1000 }).returning();
  productId = p.id;
});

after(async () => {
  if (orderIds.length) await db.delete(paymentAttempts).where(inArray(paymentAttempts.orderId, orderIds));
  if (orderIds.length) await db.delete(orders).where(inArray(orders.id, orderIds));
  if (productId) await db.delete(products).where(inArray(products.id, [productId]));
  await closePools();
});

test("failed Pay now payments are found by address OR phone, newest first, last 24h only", async () => {
  await place({ ip: IP, status: "failed", hoursAgo: 1 });
  await place({ ip: IP, status: "failed", hoursAgo: 3 });
  await place({ ip: IP2, phone: PHONE, status: "failed", hoursAgo: 2 });
  await place({ ip: IP, status: "failed", hoursAgo: 30 });        // outside the window
  await place({ ip: IP, status: "awaiting_payment", hoursAgo: 1 }); // not failed
  await place({ ip: IP, status: "failed", method: "cod", hoursAgo: 1 }); // not a Pay now payment
  await place({ ip: IP, status: "failed", hoursAgo: 1, reachedPaystack: false }); // OUR side failed (Paystack not set up / down): never counted
  const byIp = await ordersRepo.recentFailedPayments(db, { ip: IP, phoneNorm: null, limit: 5 });
  assert.equal(byIp.length, 2);
  assert.ok(byIp[0].getTime() > byIp[1].getTime(), "newest first");
  const both = await ordersRepo.recentFailedPayments(db, { ip: IP, phoneNorm: normalizePhone(PHONE), limit: 5 });
  assert.equal(both.length, 3, "the phone under another address joins the count");
  assert.equal((await ordersRepo.recentFailedPayments(db, { ip: IP, phoneNorm: normalizePhone(PHONE), limit: 2 })).length, 2, "limit caps the rows");
  assert.deepEqual(await ordersRepo.recentFailedPayments(db, { ip: null, phoneNorm: null, limit: 5 }), []);
  assert.deepEqual(await ordersRepo.recentFailedPayments(db, { ip: `10.${run}.99.99`, phoneNorm: null, limit: 5 }), []);
});
