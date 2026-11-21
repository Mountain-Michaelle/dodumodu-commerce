import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { Db } from "../db";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { assignmentRepo } from "../data/assignmentRepo";
import { orderCrmService, availableActions } from "./orderCrmService";
import { ConflictError, NotFoundError, ValidationError } from "../shared/httpError";

/* The delivery and payment rules, tested directly against the service.
   The repos are stubbed in place - they are plain objects - so these are the real
   rules being exercised, not a description of them. No database is involved. */

const db = {} as Db;

// Every query is unreachable: a rule that runs BEFORE any read must fail here
// with its own error, not with a database one. Reaching the database in these
// tests would mean the guard was skipped.
const unreachableDb = new Proxy({}, { get() { throw new Error("no query should be reached"); } }) as never;

function order(over: Partial<OrderRow> = {}): OrderRow {
  return {
    id: 1,
    productId: 1,
    idempotencyKey: "key-1",
    customerName: "Chioma Adeyemi",
    phone: "08012345678",
    whatsapp: "08012345678",
    address: "12 Allen Avenue, Ikeja",
    state: "Lagos",
    deliveryFeeType: "free",
    deliveryDate: "tomorrow",
    flaggedLate: false,
    questionNotes: null,
    paymentMethod: "cod",
    packageId: null,
    quantity: 1,
    unitPrice: 1500000,
    subtotal: 1500000,
    discountPercent: 0,
    discountAmount: 0,
    amount: 1500000,
    currency: "NGN",
    reference: "ord-abc-12345678",
    status: "paid",
    retryCount: 0,
    lastCheckedAt: null,
    deliveredAt: null,
    createdAt: new Date("2026-01-01T10:00:00Z"),
    updatedAt: new Date("2026-01-01T10:00:00Z"),
    ...over,
  } as OrderRow;
}

// Captured so each test can assert on what the service asked the database to do -
// which is how the atomicity claims below are checked rather than assumed.
let current: OrderRow | null = null;
let history: { oldStatus: string | null; newStatus: string; changedBy: string }[] = [];
let statusUpdates: { to: string }[] = [];

function stub() {
  ordersRepo.findById = async () => current;
  ordersRepo.writeStatusHistory = async (_db, _id, oldStatus, newStatus, changedBy) => {
    history.push({ oldStatus, newStatus, changedBy });
  };
  ordersRepo.markDelivered = async (_db, _id, expectedStatus) => {
    void expectedStatus;
    const next = { ...current!, status: "delivered", deliveredAt: new Date() } as OrderRow;
    current = next;
    return next;
  };
  ordersRepo.revertDelivery = async (_db, _id, toStatus) => {
    const next = { ...current!, status: toStatus as OrderRow["status"], deliveredAt: null } as OrderRow;
    current = next;
    return next;
  };
  ordersRepo.markNotPicking = async (_db, _id, expectedStatus) => {
    const next = {
      ...current!,
      status: "not_picking",
      preNotPickingStatus: expectedStatus,
    } as OrderRow;
    current = next;
    return next;
  };
  ordersRepo.revertNotPicking = async () => {
    const previousStatus = current?.preNotPickingStatus;
    if (!previousStatus) return null;
    const next = {
      ...current!,
      status: previousStatus,
      preNotPickingStatus: null,
    } as OrderRow;
    current = next;
    return next;
  };
  ordersRepo.guardedStatusUpdate = async (_db, _id, _from, to) => {
    statusUpdates.push({ to });
    const next = { ...current!, status: to as OrderRow["status"] } as OrderRow;
    current = next;
    return next;
  };
  ordersRepo.findByIds = async (_db, ids) => (current && ids.includes(current.id) ? [current] : []);
  ordersRepo.updateEditableFields = async (_db, _id, patch) => {
    const next = { ...current!, ...patch } as OrderRow;
    current = next;
    return next;
  };
  ordersRepo.softDelete = async () => { current = null; return true; };
}
stub();

beforeEach(() => {
  current = order();
  history = [];
  statusUpdates = [];
  stub();
});

/* ---- which actions exist ---- */

test("a paid order can be delivered; a failed one cannot", () => {
  assert.deepEqual(availableActions(order({ status: "paid" })), ["deliver", "cancel", "mark-not-picking"]);
  assert.deepEqual(availableActions(order({ status: "confirmed_cod" })), ["deliver", "cancel", "mark-not-picking"]);
  // The claim "the parcel arrived" is not available on an order whose payment
  // failed or that is still awaiting one.
  assert.deepEqual(availableActions(order({ status: "failed" })), ["cancel"]);
  assert.deepEqual(availableActions(order({ status: "awaiting_payment" })), ["mark-paid", "mark-failed", "cancel"]);
});

test("a delivered order offers revert, and never a second deliver", () => {
  assert.deepEqual(availableActions(order({ status: "delivered" })), ["revert"]);
});

test("payment overrides are offered only while a pay-now order is unpaid", () => {
  assert.ok(availableActions(order({ status: "awaiting_payment", paymentMethod: "pay_now" }))
    .includes("mark-paid"));
  // Already settled: an override here is a no-op that would only write a false
  // history entry.
  assert.ok(!availableActions(order({ status: "paid", paymentMethod: "pay_now" })).includes("mark-paid"));
});

test("cancellation reversal is offered in the detail action set only when its previous status exists", () => {
  assert.deepEqual(availableActions(order({ status: "cancelled" })), []);
  assert.deepEqual(
    availableActions(order({ status: "cancelled", preCancellationStatus: "paid" })),
    ["revert-cancel"],
  );
});

test("Not Picking is offered only for deliverable orders and has a reversal when its prior state exists", () => {
  assert.ok(availableActions(order({ status: "paid" })).includes("mark-not-picking"));
  assert.ok(!availableActions(order({ status: "failed" })).includes("mark-not-picking"));
  assert.deepEqual(availableActions(order({ status: "not_picking" })), []);
  assert.deepEqual(
    availableActions(order({ status: "not_picking", preNotPickingStatus: "confirmed_cod" })),
    ["revert-not-picking"],
  );
});

test("reverting Not Picking restores the exact status saved when it was marked", async () => {
  current = order({ status: "paid" });
  await orderCrmService.markNotPicking(db, 1, null, "admin@x.test");
  assert.equal(current?.status, "not_picking");
  assert.equal(current?.preNotPickingStatus, "paid");

  await orderCrmService.revertNotPicking(db, 1, null, "admin@x.test");
  assert.equal(current?.status, "paid");
  assert.equal(current?.preNotPickingStatus, null);
  assert.deepEqual(history.map((entry) => [entry.oldStatus, entry.newStatus]), [
    ["paid", "not_picking"],
    ["not_picking", "paid"],
  ]);
});

/* ---- delivering ---- */

test("delivering stamps delivered_at and records the transition", async () => {
  await orderCrmService.deliver(db, 1, null, "admin@x.test");
  assert.equal(current?.status, "delivered");
  assert.ok(current?.deliveredAt instanceof Date, "delivered_at must be set at the same time");
  assert.deepEqual(history, [
    { oldStatus: "paid", newStatus: "delivered", changedBy: "admin@x.test" },
  ]);
});

test("an order cannot be delivered from a state the goods were never dispatched in", async () => {
  current = order({ status: "awaiting_payment" });
  await assert.rejects(
    () => orderCrmService.deliver(db, 1, null, "admin@x.test"),
    (err: unknown) => err instanceof ValidationError,
  );
  assert.equal(current?.status, "awaiting_payment", "a refused delivery must change nothing");
});

test("delivering twice is a conflict, not a second timestamp", async () => {
  current = order({ status: "delivered" });
  await assert.rejects(
    () => orderCrmService.deliver(db, 1, null, "admin@x.test"),
    (err: unknown) => err instanceof ConflictError,
  );
});

test("a lost update during delivery is a conflict, not a silent overwrite", async () => {
  // The optimistic-concurrency guard: the row moved between our read and our
  // write, so the operator is told rather than their click silently winning.
  const real = ordersRepo.markDelivered;
  ordersRepo.markDelivered = async () => null;
  current = order({ status: "paid" });
  await assert.rejects(
    () => orderCrmService.deliver(db, 1, new Date("2026-01-01T09:00:00Z"), "admin@x.test"),
    (err: unknown) => err instanceof ConflictError,
  );
  ordersRepo.markDelivered = real;
});

/* ---- reverting ---- */

test("reverting a pay-now delivery goes back to paid, not to awaiting_payment", async () => {
  // The rule that protects collected money: undoing a delivery does not un-charge
  // a card, so the order must not be reclassified as outstanding.
  current = order({ status: "delivered", paymentMethod: "pay_now" });
  await orderCrmService.revert(db, 1, null, "admin@x.test");
  assert.equal(current?.status, "paid");
  assert.equal(current?.deliveredAt, null, "delivered_at must be cleared, never left stale");
});

test("reverting a COD delivery goes back to confirmed COD", async () => {
  current = order({ status: "delivered", paymentMethod: "cod" });
  await orderCrmService.revert(db, 1, null, "admin@x.test");
  assert.equal(current?.status, "confirmed_cod");
  assert.equal(current?.deliveredAt, null);
});

test("an order that is not delivered cannot be reverted", async () => {
  await assert.rejects(
    () => orderCrmService.revert(db, 1, null, "admin@x.test"),
    (err: unknown) => err instanceof ConflictError,
  );
});

/* ---- manual payment overrides ---- */

test("a payment override is recorded as an admin override, never as a webhook", async () => {
  current = order({ status: "awaiting_payment", paymentMethod: "pay_now" });
  await orderCrmService.manualPaymentOverride(db, 1, "paid", null, "admin@x.test");
  assert.equal(current?.status, "paid");
  // The difference between "the provider said so" and "an operator said so" is the
  // entire point of an audit trail.
  assert.equal(history[0].changedBy, "admin-override:admin@x.test");
  assert.notEqual(history[0].changedBy, "webhook");
});

test("a pay-on-delivery order has no payment to override", async () => {
  current = order({ status: "awaiting_payment", paymentMethod: "cod" });
  await assert.rejects(
    () => orderCrmService.manualPaymentOverride(db, 1, "paid", null, "admin@x.test"),
    (err: unknown) => err instanceof ValidationError,
  );
  assert.equal(current?.status, "awaiting_payment");
});

test("an already-settled order cannot be overridden", async () => {
  current = order({ status: "paid", paymentMethod: "pay_now" });
  await assert.rejects(
    () => orderCrmService.manualPaymentOverride(db, 1, "failed", null, "admin@x.test"),
    (err: unknown) => err instanceof ConflictError,
  );
});

/* ---- editing ---- */

test("editing a state that is not a Nigerian state is refused", async () => {
  await assert.rejects(
    () => orderCrmService.updateEditableFields(db, 1, { state: "Atlantis" }, null),
    (err: unknown) => err instanceof ValidationError,
  );
});

test("editing a customer phone is allowed, and the state is normalised for querying", async () => {
  const updated = await orderCrmService.updateEditableFields(
    db, 1, { phone: "08099998888", state: "enugu" }, null,
  );
  assert.equal(updated.phone, "08099998888");
  // "enugu" is stored as "Enugu" so a later "orders in Enugu" filter matches.
  assert.equal(updated.state, "Enugu");
});

/* ---- deletion ---- */

test("deleting an order needs explicit confirmation", async () => {
  await assert.rejects(
    () => orderCrmService.remove(db, 1, false, "admin@x.test"),
    (err: unknown) => err instanceof ValidationError,
  );
  assert.ok(current, "the order must still exist after a refused delete");
});

test("a delivered order cannot be deleted, because it is the record of a sale", async () => {
  current = order({ status: "delivered" });
  await assert.rejects(
    () => orderCrmService.remove(db, 1, true, "admin@x.test"),
    (err: unknown) => err instanceof ConflictError,
  );
});

test("an unpaid, undelivered order can be deleted when confirmed", async () => {
  current = order({ status: "failed" });
  await orderCrmService.remove(db, 1, true, "admin@x.test");
  assert.equal(current, null);
});

test("a missing order is a 404, not a crash", async () => {
  current = null;
  await assert.rejects(
    () => orderCrmService.deliver(db, 99, null, "admin@x.test"),
    (err: unknown) => err instanceof NotFoundError,
  );
});

/* ---- bulk ---- */

test("a bulk action reports what it skipped, rather than failing the whole batch", async () => {
  // An order that cannot legally be delivered is skipped with a reason; the rest
  // of the batch still goes. Silently dropping it would leave the operator
  // believing a whole selection had been cleared.
  const first = order({ id: 1, status: "paid" });
  const second = order({ id: 2, status: "failed" });
  ordersRepo.findByIds = async () => [first, second];
  ordersRepo.markDelivered = async (_db, id, expectedStatus) => {
    if (id !== 1 || first.status !== expectedStatus) return null;
    first.status = "delivered";
    return first;
  };

  const result = await orderCrmService.bulkAction(db, [1, 2], "deliver", "admin@x.test");
  assert.equal(result.updated.length, 1, "the deliverable order is marked delivered");
  assert.equal(result.updated[0].id, 1);
  assert.equal(result.skipped.length, 1, "the failed order is skipped, not forced");
  assert.match(result.skipped[0].reason, /Cannot deliver from failed/);
  // The batch reports honestly: one done, one skipped, nothing silently lost.
  assert.equal(result.errors.length, 0);
});

test("a bulk action over no ids does nothing rather than erroring", async () => {
  const result = await orderCrmService.bulkAction(db, [], "deliver", "admin@x.test");
  assert.deepEqual(result, { updated: [], skipped: [], errors: [] });
});

/* ---- bulk actions run rows concurrently; none of what an operator relies on may change ---- */

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const paidRows = (count: number) => Array.from({ length: count }, (_, i) => order({ id: i + 1, reference: `R${i + 1}`, status: "paid" }));

test("a bulk action lists rows in the order they were sent, even when later rows finish first", async () => {
  const rows = paidRows(20);
  ordersRepo.findByIds = async () => rows;
  // row 1 is the slowest, row 20 the fastest: finishing order is the reverse of sending order
  ordersRepo.markDelivered = async (_db, id) => { await delay((21 - id) * 2); return { ...rows[id - 1], status: "delivered" } as OrderRow; };

  const result = await orderCrmService.bulkAction(db, rows.map((r) => r.id), "deliver", "admin@x.test");
  assert.deepEqual(result.updated.map((r) => r.id), rows.map((r) => r.id));
  assert.equal(history.length, 20, "every updated row has its history row");
});

test("a bulk action overlaps rows, but never more than the cap at once", async () => {
  const rows = paidRows(30);
  let inFlight = 0;
  let peak = 0;
  ordersRepo.findByIds = async () => rows;
  ordersRepo.markDelivered = async (_db, id) => {
    inFlight += 1; peak = Math.max(peak, inFlight);
    await delay(5);
    inFlight -= 1;
    return { ...rows[id - 1], status: "delivered" } as OrderRow;
  };

  await orderCrmService.bulkAction(db, rows.map((r) => r.id), "deliver", "admin@x.test");
  assert.ok(peak > 1, "rows are handled concurrently (one at a time is 2 round trips per row on the production driver)");
  assert.ok(peak <= 8, `at most 8 rows in flight, saw ${peak}: one bulk call must not take every pooled connection`);
});

test("a row that throws is reported by id and does not stop the rows around it", async () => {
  const rows = paidRows(12);
  ordersRepo.findByIds = async () => rows;
  ordersRepo.markDelivered = async (_db, id) => {
    if (id === 5) throw new Error("connection reset");
    return { ...rows[id - 1], status: "delivered" } as OrderRow;
  };

  const result = await orderCrmService.bulkAction(db, rows.map((r) => r.id), "deliver", "admin@x.test");
  assert.deepEqual(result.errors, [{ id: 5, reason: "connection reset" }]);
  assert.equal(result.updated.length, 11, "the other eleven are delivered, including the ones after it");
  assert.ok(result.updated.some((r) => r.id === 6) && result.updated.some((r) => r.id === 12));
});

test("unknown and ineligible ids are reported per id, in the order sent", async () => {
  const rows = [order({ id: 1, status: "paid" }), order({ id: 2, status: "failed" }), order({ id: 4, status: "paid" })];
  ordersRepo.findByIds = async () => rows;
  ordersRepo.markDelivered = async (_db, id) => ({ ...rows.find((r) => r.id === id)!, status: "delivered" } as OrderRow);

  const result = await orderCrmService.bulkAction(db, [1, 2, 3, 4], "deliver", "admin@x.test");
  assert.deepEqual(result.updated.map((r) => r.id), [1, 4]);
  assert.deepEqual(result.skipped.map((r) => r.id), [2]);
  assert.deepEqual(result.errors, [{ id: 3, reason: "No such order" }]);
});

test("assign and unassign keep their per-row outcomes and order under concurrency", async () => {
  const rows = [order({ id: 1 }), order({ id: 2, assignedTo: "ops@x.test" }), order({ id: 3 }), order({ id: 4 })];
  ordersRepo.findByIds = async () => rows;
  const written: number[] = [];
  const realAssign = assignmentRepo.assignOrder;
  const realUnassign = assignmentRepo.unassignOrder;
  const realWrite = assignmentRepo.writeHistory;
  try {
    assignmentRepo.assignOrder = async (_db, id, target) => {
      await delay((5 - id) * 3);
      if (id === 3) return "conflict";
      return { assignedTo: target, changed: id !== 2 };
    };
    assignmentRepo.unassignOrder = async (_db, id) => { await delay((5 - id) * 3); return id === 2 ? "cleared" : "unchanged"; };
    assignmentRepo.writeHistory = async (_db, id) => { written.push(id); };

    const assigned = await orderCrmService.assign(db, [1, 2, 3, 4, 9], "ops@x.test", "admin@x.test");
    assert.deepEqual(assigned.updated.map((r) => r.id), [1, 4]);
    assert.deepEqual(assigned.skipped.map((r) => r.id), [2, 3]);
    assert.match(assigned.skipped[0].reason, /Already assigned/);
    assert.match(assigned.skipped[1].reason, /duplicate/);
    assert.deepEqual(assigned.errors, [{ id: 9, reason: "No such order" }]);

    written.length = 0;
    const unassigned = await orderCrmService.unassign(db, [1, 2, 3], "admin@x.test");
    assert.deepEqual(unassigned.updated.map((r) => r.id), [2]);
    assert.deepEqual(unassigned.skipped.map((r) => r.id), [1, 3]);
    assert.deepEqual(written, [2], "history is written only for rows that changed");
  } finally {
    assignmentRepo.assignOrder = realAssign;
    assignmentRepo.unassignOrder = realUnassign;
    assignmentRepo.writeHistory = realWrite;
  }
});

/* ---- cancellation reason is the service's own contract ---- */

test("the service refuses a cancellation without a meaningful reason before touching the database", async () => {
  // The route schema is the first gate; this is the second, for any future
  // caller that reaches the service directly. It must fail on the REASON - a
  // database error here would mean the guard never ran.
  for (const reason of ["", "   ", "no"]) {
    await assert.rejects(
      () => orderCrmService.cancel(unreachableDb, 1, null, "admin@x.test", reason),
      (err: unknown) => err instanceof ValidationError && /12 characters/.test((err as Error).message),
      `reason=${JSON.stringify(reason)} must be refused by the service itself`,
    );
  }
});
