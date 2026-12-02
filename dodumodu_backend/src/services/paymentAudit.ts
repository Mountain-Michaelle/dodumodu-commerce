// The payment trail: one row in payment_audit_events for every step of a Pay Now order, not only for the exceptions. It answers, for any
// order, "what happened to this payment, in what order, from where, and under which ids".
//
// Best effort by design: writing the trail can never fail or slow a payment, so every write swallows (and logs) its own error. The
// payment state itself lives in payment_attempts / orders; this is the human-readable record next to it.
import { paymentAuditEvents } from "../schema";
import type { Db } from "../db";

/** What an event means to the person reading it. `manual_review` and `rejected` are the ones that need a human. */
export type PaymentEventOutcome = "ok" | "info" | "failed" | "cancelled" | "ignored" | "rejected" | "manual_review" | "paid";

export type PaymentEventInput = {
  orderId: number;
  attemptId?: number | null;
  provider?: string | null;
  eventType: string;
  outcome: PaymentEventOutcome;
  /** Ids and context only (references, transaction id, access code, provider event id, source). Never secrets, never card data. */
  detail?: Record<string, unknown>;
};

export async function recordPaymentEvent(db: Db, event: PaymentEventInput): Promise<void> {
  try {
    await db.insert(paymentAuditEvents).values({
      orderId: event.orderId,
      paymentAttemptId: event.attemptId ?? null,
      provider: event.provider ?? null,
      eventType: event.eventType,
      outcome: event.outcome,
      detail: event.detail ?? {},
    });
  } catch (error) {
    console.error(JSON.stringify({ event: "payment_audit_write_failed", type: event.eventType, orderId: event.orderId, detail: error instanceof Error ? error.message : String(error) }));
  }
}
