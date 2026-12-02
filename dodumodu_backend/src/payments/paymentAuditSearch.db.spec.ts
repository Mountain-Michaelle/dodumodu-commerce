// Real Postgres, no fake Paystack needed: this proves the money-side bookkeeping that the admin reads.
//  - every settlement is a line in the payment trail (with ids, source and before/after), including the duplicates that change nothing;
//  - a customer who abandons Paystack's page is recorded as cancelled, not just "failed";
//  - any payment id finds its order across all orders; and the Pay Now state filter sorts orders correctly.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { eq, inArray, like } from "drizzle-orm";
import { createDb, registerDbDriver } from "../db";
import { pgDriver, closePools } from "../dbDrivers/pg";
import { products, orders, paymentAttempts, paymentOutbox, paymentAuditEvents, orderStatusHistory } from "../schema";
import { ordersRepo, filtersFromQuery } from "../data/ordersRepo";
import { recordPaymentEvent } from "../services/paymentAudit";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for payment audit integration tests");
registerDbDriver(pgDriver);
const db = createDb(databaseUrl);

const productIds: number[] = [];
const orderIds: number[] = [];

async function makeOrder(opts: { method?: "pay_now" | "cod"; attempt?: boolean } = {}) {
  const token = randomUUID().replaceAll("-", "");
  const [product] = await db.insert(products).values({ slug: "audit-" + token, name: "Audit fixture", description: "x", price: 1000 }).returning();
  productIds.push(product.id);
  const method = opts.method ?? "pay_now";
  const [order] = await db.insert(orders).values({
    productId: product.id, idempotencyKey: "audit-order-" + token, customerName: "Audit Person", customerEmail: "a@example.invalid",
    phone: "0801" + token.slice(0, 7).replace(/\D/g, "1").padEnd(7, "1"), whatsapp: "08012345678", address: "1 Test Road", state: "Lagos",
    deliveryFeeType: "free", deliveryDate: "tomorrow", paymentMethod: method, unitPrice: 1000, subtotal: 1000, amount: 1000, currency: "NGN",
    reference: "ddmd-" + token.slice(0, 15), status: method === "cod" ? "confirmed_cod" : "awaiting_payment",
  }).returning();
  orderIds.push(order.id);
  let attempt: typeof paymentAttempts.$inferSelect | null = null;
  if (opts.attempt !== false && method === "pay_now") {
    [attempt] = await db.insert(paymentAttempts).values({
      orderId: order.id, provider: "paystack", reference: order.reference, idempotencyKey: "audit-attempt-" + token,
      amountKobo: 1000, currency: "NGN", status: "pending", accessCode: "ac" + token.slice(0, 10), providerReference: "pr" + token.slice(0, 10),
    }).returning();
  }
  return { order, attempt: attempt!, token };
}

const settle = (o: Awaited<ReturnType<typeof makeOrder>>, target: "paid" | "failed", source: string, extra: Record<string, unknown> = {}) =>
  ordersRepo.applyPaymentResult(db, {
    attemptId: o.attempt.id, orderId: o.order.id, provider: "paystack", reference: o.attempt.reference, amountKobo: 1000, currency: "NGN",
    target, transactionId: target === "paid" ? "88" + o.token.replace(/\D/g, "").slice(0, 8).padEnd(8, "7") : null, providerDomain: "test",
    source, currentOrderStatus: o.order.status, ...extra,
  });

const trail = (orderId: number) => db.select().from(paymentAuditEvents).where(eq(paymentAuditEvents.orderId, orderId)).orderBy(paymentAuditEvents.id);
const find = async (search: string | null, state?: "awaiting" | "paid" | "failed" | "cancelled" | "needs_review", method?: "pay_now" | "cod") =>
  (await ordersRepo.listForAdmin(db, {
    search, filters: filtersFromQuery({ ...(state ? { paymentState: state } : {}), ...(method ? { paymentMethod: method } : {}) }),
    sort: { field: "createdAt", direction: "desc" }, limit: 1000, offset: 0,
  })).rows.map((r) => r.id);

after(async () => {
  if (orderIds.length) {
    const ids = orderIds;
    for (const id of ids) await db.delete(paymentOutbox).where(like(paymentOutbox.eventKey, "payment:" + id + ":%"));
    await db.delete(paymentAuditEvents).where(inArray(paymentAuditEvents.orderId, ids));
    await db.delete(paymentAttempts).where(inArray(paymentAttempts.orderId, ids));
    await db.delete(orderStatusHistory).where(inArray(orderStatusHistory.orderId, ids));
    await db.delete(orders).where(inArray(orders.id, ids));
  }
  if (productIds.length) await db.delete(products).where(inArray(products.id, productIds));
  await closePools();
});

test("success is recorded with ids and source; a duplicate confirmation is a second line that changed nothing", async () => {
  const o = await makeOrder();
  const first = await settle(o, "paid", "paystack_webhook_retry", { providerStatus: "success" });
  const dup = await settle(o, "paid", "paystack_callback_verify", { providerStatus: "success", currentOrderStatus: "paid" });
  assert.equal(first.applied, true);
  assert.equal(dup.applied, false);
  const rows = (await trail(o.order.id)).filter((r) => r.eventType === "payment_succeeded");
  assert.equal(rows.length, 2);
  assert.equal(rows[0].outcome, "paid");
  assert.equal(rows[0].paymentAttemptId, o.attempt.id);
  const d = rows[0].detail as Record<string, unknown>;
  assert.equal(d.source, "paystack_webhook_retry");
  assert.equal(d.reference, o.attempt.reference);
  assert.ok(String(d.transactionId).startsWith("88"));
  assert.equal(d.applied, true);
  assert.equal(d.orderStatusBefore, "awaiting_payment");
  assert.equal(d.orderStatusAfter, "paid");
  assert.equal((rows[1].detail as Record<string, unknown>).applied, false);
  assert.equal((rows[1].detail as Record<string, unknown>).source, "paystack_callback_verify");
});

test("customer abandoning the Paystack page is 'cancelled'; a decline is 'failed'", async () => {
  const gone = await makeOrder();
  await settle(gone, "failed", "paystack_callback_verify", { providerStatus: "abandoned" });
  const declined = await makeOrder();
  await settle(declined, "failed", "paystack_callback_verify", { providerStatus: "failed", failureCode: "declined" });
  const g = (await trail(gone.order.id)).at(-1)!;
  const dcl = (await trail(declined.order.id)).at(-1)!;
  assert.deepEqual([g.eventType, g.outcome], ["payment_abandoned_by_customer", "cancelled"]);
  assert.deepEqual([dcl.eventType, dcl.outcome], ["payment_failed", "failed"]);
  assert.equal((dcl.detail as Record<string, unknown>).failureCode, "declined");
});

test("recordPaymentEvent never throws, even when the write is impossible", async () => {
  await assert.doesNotReject(() => recordPaymentEvent(db, { orderId: -1, eventType: "x", outcome: "info" }));
});

test("any payment id finds its order across all orders; short or unrelated terms do not", async () => {
  const a = await makeOrder();
  const b = await makeOrder();
  await settle(a, "paid", "t", { providerStatus: "success" });
  const [paidAttempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.id, a.attempt.id));
  // a retry attempt (its own reference) on order b after the first failed
  await settle(b, "failed", "t", { providerStatus: "failed" });
  const [retry] = await db.insert(paymentAttempts).values({
    orderId: b.order.id, provider: "paystack", reference: "retry-" + b.token.slice(0, 12), idempotencyKey: "audit-retry-" + b.token,
    amountKobo: 1000, currency: "NGN", status: "pending", accessCode: "rc" + b.token.slice(0, 10),
  }).returning();
  assert.deepEqual(await find(paidAttempt.providerTransactionId!), [a.order.id], "Paystack transaction id");
  assert.deepEqual(await find(a.attempt.accessCode!.toLowerCase()), [a.order.id], "access code");
  assert.deepEqual(await find(a.attempt.providerReference!.toLowerCase()), [a.order.id], "provider reference");
  assert.deepEqual(await find(a.attempt.idempotencyKey.toLowerCase()), [a.order.id], "attempt idempotency key");
  assert.deepEqual(await find(retry.reference.toLowerCase()), [b.order.id], "a retry's own reference finds the order");
  assert.deepEqual(await find(retry.accessCode!.toLowerCase()), [b.order.id], "retry access code");
  assert.deepEqual(await find("no-such-payment-id-12345"), []);
  assert.deepEqual(await find(a.attempt.providerReference!.slice(0, 5).toLowerCase()), [], "a fragment of an id is not an id match");
});

test("Pay Now state filter: awaiting / paid / failed / cancelled / needs review, and COD never matches", async () => {
  const awaiting = await makeOrder();
  const paid = await makeOrder();
  await settle(paid, "paid", "t", { providerStatus: "success" });
  const failed = await makeOrder();
  await settle(failed, "failed", "t", { providerStatus: "failed" });
  const cancelled = await makeOrder();
  await settle(cancelled, "failed", "t", { providerStatus: "abandoned" });
  const review = await makeOrder();
  await db.update(paymentAttempts).set({ status: "unknown" }).where(eq(paymentAttempts.id, review.attempt.id));
  const cod = await makeOrder({ method: "cod" });

  const state = async (s: "awaiting" | "paid" | "failed" | "cancelled" | "needs_review") => new Set(await find(null, s));
  const aw = await state("awaiting"), pd = await state("paid"), fl = await state("failed"), cn = await state("cancelled"), rv = await state("needs_review");
  assert.ok(aw.has(awaiting.order.id) && aw.has(review.order.id) && !aw.has(paid.order.id) && !aw.has(cod.order.id));
  assert.ok(pd.has(paid.order.id) && !pd.has(awaiting.order.id) && !pd.has(failed.order.id));
  assert.ok(fl.has(failed.order.id) && fl.has(cancelled.order.id) && !fl.has(paid.order.id));
  assert.ok(cn.has(cancelled.order.id) && !cn.has(failed.order.id), "decline is failed, not cancelled");
  assert.ok(rv.has(review.order.id) && !rv.has(awaiting.order.id));
  for (const s of [aw, pd, fl, cn, rv]) assert.ok(!s.has(cod.order.id), "COD orders never carry a Pay Now state");

  // A paid order that later moves on (delivered) still counts as paid.
  await db.update(orders).set({ status: "delivered", deliveredAt: new Date() }).where(eq(orders.id, paid.order.id));
  assert.ok((await state("paid")).has(paid.order.id));
  // "all Pay Now orders" is the existing payment-method filter
  const all = new Set(await find(null, undefined, "pay_now"));
  assert.ok([awaiting, paid, failed, cancelled, review].every((x) => all.has(x.order.id)) && !all.has(cod.order.id));
});
