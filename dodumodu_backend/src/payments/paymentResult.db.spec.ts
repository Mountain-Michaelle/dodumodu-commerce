import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, test } from "node:test";
import { eq, like } from "drizzle-orm";
import { createDb, registerDbDriver } from "../db";
import { pgDriver, closePools } from "../dbDrivers/pg";
import {
  products, orders, paymentAttempts, paymentOutbox, paymentAuditEvents, orderStatusHistory,
} from "../schema";
import { ordersRepo } from "../data/ordersRepo";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for payment result integration tests");
registerDbDriver(pgDriver);
const db = createDb(databaseUrl);

let fixture: { productId: number; orderId: number } | null = null;

async function createFixture(orderStatus: "awaiting_payment" | "failed" = "awaiting_payment", attemptStatus: "pending" | "failed" = "pending") {
  const token = randomUUID().replaceAll("-", "");
  const [product] = await db.insert(products).values({
    slug: "payment-integration-" + token,
    name: "Payment integration fixture",
    description: "Disposable payment integration test product",
    price: 1000,
  }).returning();
  const [order] = await db.insert(orders).values({
    productId: product.id,
    idempotencyKey: "payment-integration-order-" + token,
    customerName: "Integration Test",
    customerEmail: "payment-test@example.invalid",
    phone: "08012345678",
    whatsapp: "08012345678",
    address: "1 Test Road",
    state: "Lagos",
    deliveryFeeType: "free",
    deliveryDate: "tomorrow",
    paymentMethod: "pay_now",
    unitPrice: 1000,
    subtotal: 1000,
    amount: 1000,
    currency: "NGN",
    reference: "ddmd-" + token.slice(0, 15),
    status: orderStatus,
  }).returning();
  fixture = { productId: product.id, orderId: order.id };
  const [attempt] = await db.insert(paymentAttempts).values({
    orderId: order.id,
    provider: "paystack",
    reference: order.reference,
    idempotencyKey: "payment-integration-attempt-" + token,
    amountKobo: order.amount,
    currency: order.currency,
    status: attemptStatus,
  }).returning();
  return { product, order, attempt, token };
}

afterEach(async () => {
  if (!fixture) return;
  const { productId, orderId } = fixture;
  await db.delete(paymentOutbox).where(like(paymentOutbox.eventKey, "payment:" + orderId + ":%"));
  await db.delete(paymentAuditEvents).where(eq(paymentAuditEvents.orderId, orderId));
  await db.delete(paymentAttempts).where(eq(paymentAttempts.orderId, orderId));
  await db.delete(orderStatusHistory).where(eq(orderStatusHistory.orderId, orderId));
  await db.delete(orders).where(eq(orders.id, orderId));
  await db.delete(products).where(eq(products.id, productId));
  fixture = null;
});

after(async () => {
  await closePools();
});

test("atomic payment result is safe under concurrent webhook and callback delivery", async () => {
  const { order, attempt } = await createFixture();
  const input = {
    attemptId: attempt.id,
    orderId: order.id,
    provider: "paystack" as const,
    reference: attempt.reference,
    amountKobo: attempt.amountKobo,
    currency: attempt.currency,
    target: "paid" as const,
    transactionId: "txn-" + randomUUID(),
    providerDomain: "test" as const,
    source: "payment_result_concurrency_test",
    currentOrderStatus: order.status,
  };

  await Promise.all([
    ordersRepo.applyPaymentResult(db, input),
    ordersRepo.applyPaymentResult(db, input),
  ]);

  const [updatedOrder] = await db.select().from(orders).where(eq(orders.id, order.id));
  const [updatedAttempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.id, attempt.id));
  const outbox = await db.select().from(paymentOutbox)
    .where(like(paymentOutbox.eventKey, "payment:" + order.id + ":%"));
  const history = await db.select().from(orderStatusHistory).where(eq(orderStatusHistory.orderId, order.id));

  assert.equal(updatedOrder.status, "paid");
  assert.equal(updatedAttempt.status, "succeeded");
  assert.equal(outbox.length, 1, "only one payment notification event may be emitted");
  assert.equal(history.filter((row) => row.newStatus === "paid").length, 1);
});

test("late and multiple successful attempts are detected without double-notifying", async () => {
  const { order, attempt, token } = await createFixture("failed", "failed");

  await ordersRepo.applyPaymentResult(db, {
    attemptId: attempt.id,
    orderId: order.id,
    provider: "paystack",
    reference: attempt.reference,
    amountKobo: attempt.amountKobo,
    currency: attempt.currency,
    target: "paid",
    transactionId: "txn-first-" + token,
    providerDomain: "test",
    source: "late_success_test",
    currentOrderStatus: order.status,
  });

  const [secondAttempt] = await db.insert(paymentAttempts).values({
    orderId: order.id,
    provider: "paystack",
    reference: "ddmp-" + randomUUID().replaceAll("-", "").slice(0, 24),
    idempotencyKey: "payment-integration-second-" + token,
    amountKobo: order.amount,
    currency: order.currency,
    status: "pending",
  }).returning();

  await ordersRepo.applyPaymentResult(db, {
    attemptId: secondAttempt.id,
    orderId: order.id,
    provider: "paystack",
    reference: secondAttempt.reference,
    amountKobo: secondAttempt.amountKobo,
    currency: secondAttempt.currency,
    target: "paid",
    transactionId: "txn-second-" + token,
    providerDomain: "test",
    source: "duplicate_success_test",
    currentOrderStatus: "paid",
  });

  const attempts = await db.select().from(paymentAttempts).where(eq(paymentAttempts.orderId, order.id));
  const audits = await db.select().from(paymentAuditEvents).where(eq(paymentAuditEvents.orderId, order.id));
  const outbox = await db.select().from(paymentOutbox)
    .where(like(paymentOutbox.eventKey, "payment:" + order.id + ":%"));
  const updatedOrder = await ordersRepo.findById(db, order.id);

  assert.equal(updatedOrder?.status, "paid");
  assert.equal(attempts.find((row) => row.id === attempt.id)?.status, "succeeded");
  assert.equal(attempts.find((row) => row.id === secondAttempt.id)?.status, "overpaid");
  assert.ok(audits.some((row) => row.eventType === "late_or_duplicate_payment_success"));
  assert.equal(outbox.length, 1, "duplicate success must not emit a second customer/admin payment notice");
});

test("sequential attempts are allowed after failure but two active attempts are rejected", async () => {
  const { order, token } = await createFixture("failed", "failed");
  const makeAttempt = (suffix: string) => db.insert(paymentAttempts).values({
    orderId: order.id,
    provider: "paystack",
    reference: "ddmp-" + randomUUID().replaceAll("-", "").slice(0, 24),
    idempotencyKey: "payment-integration-" + suffix + "-" + token,
    amountKobo: order.amount,
    currency: order.currency,
    status: "pending",
  }).returning();

  const [second] = await makeAttempt("second");
  await assert.rejects(makeAttempt("third"));
  const attemptsWhileActive = await db.select().from(paymentAttempts).where(eq(paymentAttempts.orderId, order.id));
  assert.equal(attemptsWhileActive.length, 2, "the database must reject a second simultaneously active attempt");

  await ordersRepo.applyPaymentResult(db, {
    attemptId: second.id, orderId: order.id, provider: "paystack",
    reference: second.reference, amountKobo: second.amountKobo, currency: second.currency,
    target: "failed", transactionId: "txn-second-failed-" + token, providerDomain: "test",
    source: "sequential_attempt_failure", currentOrderStatus: "failed",
  });
  const [third] = await makeAttempt("third");
  await ordersRepo.applyPaymentResult(db, {
    attemptId: third.id, orderId: order.id, provider: "paystack",
    reference: third.reference, amountKobo: third.amountKobo, currency: third.currency,
    target: "paid", transactionId: "txn-third-success-" + token, providerDomain: "test",
    source: "sequential_attempt_success", currentOrderStatus: "failed",
  });

  const [updatedOrder] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(updatedOrder.status, "paid");
  assert.equal((await db.select().from(paymentAttempts).where(eq(paymentAttempts.orderId, order.id))).length, 3);
});

test("late success and retry reservation serialize on the order row", async () => {
  const { order, attempt, token } = await createFixture("failed", "failed");
  const reservation = ordersRepo.reservePaymentAttempt(db, {
    orderId: order.id,
    provider: "paystack",
    reference: "ddmp-" + randomUUID().replaceAll("-", "").slice(0, 24),
    idempotencyKey: "payment-reservation-race-" + token,
    amountKobo: order.amount,
    currency: order.currency,
    retry: true,
  });
  const lateSuccess = ordersRepo.applyPaymentResult(db, {
    attemptId: attempt.id,
    orderId: order.id,
    provider: "paystack",
    reference: attempt.reference,
    amountKobo: attempt.amountKobo,
    currency: attempt.currency,
    target: "paid",
    transactionId: "txn-late-race-" + token,
    providerDomain: "test",
    source: "late_success_retry_race",
    currentOrderStatus: "failed",
  });

  await Promise.allSettled([reservation, lateSuccess]);
  const [updatedOrder] = await db.select().from(orders).where(eq(orders.id, order.id));
  const attempts = await db.select().from(paymentAttempts).where(eq(paymentAttempts.orderId, order.id));
  const active = attempts.filter((row) => ["created", "initializing", "pending", "unknown"].includes(row.status));

  assert.equal(updatedOrder.status, "paid");
  assert.equal(active.length, 0, "a late success must cancel any retry attempt reserved concurrently");
});

test("provider and amount snapshots cannot be mutated after attempt creation", async () => {
  const { order, attempt } = await createFixture();
  await assert.rejects(
    db.update(paymentAttempts).set({ provider: "monnify" }).where(eq(paymentAttempts.id, attempt.id)),
  );
  const [unchanged] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.id, attempt.id));
  assert.equal(unchanged.provider, "paystack");
  assert.equal(unchanged.reference, order.reference);
  assert.equal(unchanged.amountKobo, order.amount);
  assert.equal(unchanged.currency, order.currency);
});

test("atomic result rejects a changed amount or currency snapshot", async () => {
  const { order, attempt } = await createFixture();
  await assert.rejects(ordersRepo.applyPaymentResult(db, {
    attemptId: attempt.id, orderId: order.id, provider: "paystack",
    reference: attempt.reference, amountKobo: attempt.amountKobo + 1, currency: attempt.currency,
    target: "paid", transactionId: "txn-wrong-amount-" + randomUUID(), providerDomain: "test",
    source: "snapshot_mismatch_test", currentOrderStatus: order.status,
  }));
  const [unchangedOrder] = await db.select().from(orders).where(eq(orders.id, order.id));
  const [unchangedAttempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.id, attempt.id));
  assert.equal(unchangedOrder.status, "awaiting_payment");
  assert.equal(unchangedAttempt.status, "pending");
});

test("a stale failed event cannot downgrade a previously successful attempt", async () => {
  const { order, attempt } = await createFixture();
  const success = {
    attemptId: attempt.id, orderId: order.id, provider: "paystack" as const,
    reference: attempt.reference, amountKobo: attempt.amountKobo, currency: attempt.currency,
    target: "paid" as const, transactionId: "txn-" + randomUUID(),
    providerDomain: "test" as const, source: "success_before_stale_failure",
    currentOrderStatus: order.status,
  };
  await ordersRepo.applyPaymentResult(db, success);
  await ordersRepo.applyPaymentResult(db, {
    ...success,
    target: "failed",
    transactionId: "txn-stale-failure-" + randomUUID(),
    source: "stale_failure_after_success",
    currentOrderStatus: "paid",
  });

  const [updatedOrder] = await db.select().from(orders).where(eq(orders.id, order.id));
  const [updatedAttempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.id, attempt.id));
  assert.equal(updatedOrder.status, "paid");
  assert.equal(updatedAttempt.status, "succeeded");
  assert.equal(updatedAttempt.providerTransactionId, success.transactionId);
});
