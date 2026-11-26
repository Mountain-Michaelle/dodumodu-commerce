import { and, asc, desc, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";
import type { Db } from "../db";
import type { Env } from "../env";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { opayClient, type OpayWebhookPayload } from "../external/opayClient";
import { createPaymentProviderRegistry } from "../payments/registry";
import { PaymentProviderError } from "../payments/types";
import { paymentAttempts, paymentAuditEvents, paymentOutbox } from "../schema";
import { notificationService } from "./notificationService";

const RECONCILE_STALE_MINUTES = 10;
const RECONCILE_ALERT_RETRY_THRESHOLD = 5;
const INITIALIZATION_LEASE_MS = 30_000;

export type WebhookOutcome =
  | { kind: "ignored_bad_signature" }
  | { kind: "order_not_found" }
  | { kind: "mismatch_flagged"; order: OrderRow }
  | { kind: "applied"; order: OrderRow }
  | { kind: "no_op"; order: OrderRow };

export type CheckoutSubject = Pick<OrderRow, "id" | "idempotencyKey" | "reference" | "amount" | "currency" | "customerEmail" | "status">;

/**
 * Creates or resumes the single active attempt for an order. The provider and
 * money snapshot are written before any network request and are never changed.
 * A lease prevents simultaneous retries from initializing the same reference.
 */
async function createOrResumeCheckout(db: Db, env: Env, order: CheckoutSubject, allowNewAttempt = false): Promise<string | undefined> {
  let [attempt] = await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, order.id)).orderBy(desc(paymentAttempts.id)).limit(1);

  const createAttempt = async (isRetry: boolean) => {
    const providerId = (env.PAYMENT_DEFAULT_PROVIDER ?? "paystack").trim().toLowerCase();
    if (providerId !== "paystack") {
      throw new PaymentProviderError("The configured payment provider is not available for checkout.", "not_configured", false);
    }
    const enabled = (env.PAYMENT_ENABLED_PROVIDERS ?? "").split(",").map((value) => value.trim().toLowerCase());
    if (!enabled.includes(providerId)) {
      throw new PaymentProviderError("The configured payment provider is not enabled.", "not_configured", false);
    }
    if (providerId === "paystack" && !order.customerEmail) {
      throw new PaymentProviderError("A customer email is required for online payment.", "invalid_response", false);
    }
    if (isRetry && order.status === "failed") {
      const transition = await ordersRepo.applyStatusTransition(db, order.id, "failed", "awaiting_payment", "payment_retry");
      if (transition.illegal) throw new PaymentProviderError("This order is no longer eligible for payment retry.", "mismatch", false);
    }
    const now = new Date();
    const paymentReference = isRetry
      ? `ddmp-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`
      : order.reference;
    const [created] = await db.insert(paymentAttempts).values({
      orderId: order.id,
      provider: providerId,
      reference: paymentReference,
      idempotencyKey: isRetry ? `${order.idempotencyKey}:payment:${crypto.randomUUID()}` : order.idempotencyKey,
      amountKobo: order.amount,
      currency: order.currency,
      status: "initializing",
      initializationLeaseUntil: new Date(now.getTime() + INITIALIZATION_LEASE_MS),
    }).onConflictDoNothing().returning();
    const active = created ? null : (await db.select().from(paymentAttempts)
      .where(and(eq(paymentAttempts.orderId, order.id), inArray(paymentAttempts.status, ["created", "initializing", "pending", "unknown"])))
      .orderBy(desc(paymentAttempts.id)).limit(1))[0] ?? null;
    const reserved = created ?? active;
    if (!reserved) {
      throw new PaymentProviderError("The payment attempt could not be reserved. Please retry.", "http_error", true);
    }
    return reserved;
  };

  if (!attempt) attempt = await createAttempt(false);
  else if (allowNewAttempt && (attempt.status === "failed" || attempt.status === "cancelled")) {
    if (order.status === "paid" || order.status === "delivered") {
      throw new PaymentProviderError("This order has already been paid.", "mismatch", false);
    }
    attempt = await createAttempt(true);
  }
  if (!attempt) {
    throw new PaymentProviderError("The payment attempt could not be reserved. Please retry.", "http_error", true);
  }

  // A persisted attempt is immutable: do not silently change its amount,
  // currency, reference, or provider when configuration changes later.
  if (attempt.orderId !== order.id || attempt.amountKobo !== order.amount || attempt.currency !== order.currency) {
    throw new PaymentProviderError("The stored payment attempt does not match this order. Manual review is required.", "mismatch", false);
  }
  if (attempt.status === "succeeded" || attempt.status === "failed" || attempt.status === "cancelled" || attempt.status === "overpaid") {
    return undefined;
  }
  if (attempt.status === "pending" && attempt.checkoutUrl) return attempt.checkoutUrl;

  // An expired initialization lease or unknown result is an ambiguous network
  // outcome. Verify the SAME immutable reference before considering any retry;
  // never create a second provider session just because the response was lost.
  const expiredInitialization = attempt.status === "initializing"
    && (!attempt.initializationLeaseUntil || attempt.initializationLeaseUntil.getTime() <= Date.now());
  if (!attempt.checkoutUrl && (attempt.status === "unknown" || expiredInitialization)) {
    let verifiedStatus: "success" | "failed" | "pending" | "unknown" = "unknown";
    let transactionId: string | null = null;
    let providerDomain: string | null = null;
    if (attempt.provider === "paystack") {
      const provider = createPaymentProviderRegistry(env).get("paystack");
      if (!provider) throw new PaymentProviderError("The pinned Paystack adapter is unavailable.", "not_configured", false);
      const verified = await provider.verify(attempt.reference);
      if (verified.reference !== attempt.reference || verified.amountKobo !== attempt.amountKobo
        || verified.currency !== attempt.currency
        || (env.PAYSTACK_EXPECTED_DOMAIN && verified.providerDomain !== env.PAYSTACK_EXPECTED_DOMAIN)) {
        throw new PaymentProviderError("The provider verification does not match the stored attempt.", "mismatch", false);
      }
      verifiedStatus = verified.status;
      transactionId = verified.transactionId;
      providerDomain = verified.providerDomain;
    } else if (attempt.provider === "opay") {
      const verified = await opayClient.getPaymentStatus(env, attempt.reference);
      if (verified && verified.reference === attempt.reference
        && verified.amount === attempt.amountKobo && verified.currency === attempt.currency) {
        verifiedStatus = verified.status === "SUCCESS" ? "success"
          : verified.status === "FAILED" ? "failed" : "pending";
      }
    }
    if (verifiedStatus === "success" || verifiedStatus === "failed") {
      const target = verifiedStatus === "success" ? "paid" : "failed";
      await db.update(paymentAttempts).set({
        status: verifiedStatus === "success" ? "succeeded" : "failed",
        providerTransactionId: transactionId,
        providerDomain,
        lastVerifiedAt: new Date(),
        succeededAt: verifiedStatus === "success" ? new Date() : null,
        initializationLeaseUntil: null,
        updatedAt: new Date(),
      }).where(eq(paymentAttempts.id, attempt.id));
      const transition = await ordersRepo.applyStatusTransition(db, order.id, "awaiting_payment", target, "payment_attempt_recovery");
      if (transition.applied || order.status === target || (target === "paid" && order.status === "delivered")) {
        await enqueuePaymentNotification(db, order as OrderRow, target);
      } else if (verifiedStatus === "success") {
        await db.insert(paymentAuditEvents).values({
          orderId: order.id, paymentAttemptId: attempt.id, provider: attempt.provider,
          eventType: "late_or_duplicate_payment_success", outcome: "manual_review",
          detail: { reference: attempt.reference, transactionId, orderStatus: order.status },
        });
      }
      return undefined;
    }
    // A pending/unknown provider result is not permission to re-initialize.
    await db.update(paymentAttempts).set({
      status: "unknown",
      failureCode: "provider_session_unknown",
      lastVerifiedAt: new Date(),
      initializationLeaseUntil: null,
      updatedAt: new Date(),
    }).where(eq(paymentAttempts.id, attempt.id));
    return undefined;
  }

  const now = new Date();
  const [claimed] = await db.update(paymentAttempts).set({
    status: "initializing",
    initializationLeaseUntil: new Date(now.getTime() + INITIALIZATION_LEASE_MS),
    updatedAt: now,
  }).where(and(
    eq(paymentAttempts.id, attempt.id),
    or(
      inArray(paymentAttempts.status, ["created", "unknown"]),
      and(eq(paymentAttempts.status, "initializing"), or(isNull(paymentAttempts.initializationLeaseUntil), lt(paymentAttempts.initializationLeaseUntil, now))),
      and(eq(paymentAttempts.status, "pending"), isNull(paymentAttempts.checkoutUrl)),
    ),
  )).returning();

  if (!claimed) {
    const [latest] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.id, attempt.id)).limit(1);
    if (latest?.checkoutUrl && latest.status === "pending") return latest.checkoutUrl;
    throw new PaymentProviderError("Payment initialization is already in progress. Retry shortly.", "timeout", true);
  }

  try {
    let checkoutUrl: string;
    let providerReference: string | null = null;
    let accessCode: string | null = null;

    if (attempt.provider === "paystack") {
      const provider = createPaymentProviderRegistry(env).get("paystack");
      if (!provider) throw new PaymentProviderError("Paystack adapter is unavailable.", "not_configured", false);
      const initialized = await provider.initialize({
        reference: attempt.reference,
        amountKobo: attempt.amountKobo,
        currency: attempt.currency,
        customerEmail: order.customerEmail ?? "",
        metadata: { orderReference: order.reference, orderId: order.id },
      });
      checkoutUrl = initialized.checkoutUrl;
      providerReference = initialized.providerReference;
      accessCode = initialized.accessCode;
    } else if (attempt.provider === "opay") {
      const initialized = await opayClient.createCheckoutSession(env, order);
      checkoutUrl = initialized.checkoutUrl;
      providerReference = order.reference;
    } else {
      throw new PaymentProviderError("The pinned payment provider has no installed adapter.", "not_configured", false);
    }

    await db.update(paymentAttempts).set({
      status: "pending",
      checkoutUrl,
      providerReference,
      accessCode,
      initializationLeaseUntil: null,
      failureCode: null,
      updatedAt: new Date(),
    }).where(and(eq(paymentAttempts.id, attempt.id), eq(paymentAttempts.status, "initializing")));
    return checkoutUrl;
  } catch (error) {
    // A timeout is ambiguous: the provider may have created the session. Keep
    // the same reference and mark it unknown for verification/recovery; never
    // create a new provider attempt just because the HTTP response was lost.
    const definiteFailure = error instanceof PaymentProviderError && !error.retryable;
    await db.update(paymentAttempts).set({
      status: definiteFailure ? "failed" : "unknown",
      initializationLeaseUntil: null,
      failureCode: error instanceof PaymentProviderError ? error.code : "initialization_error",
      updatedAt: new Date(),
    }).where(eq(paymentAttempts.id, attempt.id)).catch(() => undefined);
    throw error;
  }
}

async function enqueuePaymentNotification(
  db: Db,
  order: OrderRow,
  status: "paid" | "failed",
): Promise<void> {
  await db.insert(paymentOutbox).values({
    eventKey: `payment:${order.id}:${status}`,
    eventType: status === "paid" ? "payment_succeeded" : "payment_failed",
    payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency },
  }).onConflictDoNothing();
}

export const paymentService = {
  async createCheckout(db: Db, env: Env, order: CheckoutSubject): Promise<string | undefined> {
    return createOrResumeCheckout(db, env, order);
  },

  async createRetryCheckout(db: Db, env: Env, order: CheckoutSubject): Promise<string | undefined> {
    return createOrResumeCheckout(db, env, order, true);
  },

  /** §5.8 — OPay's historical webhook path remains available for attempts pinned to OPay. */
  async handleWebhook(
    db: Db,
    env: Env,
    rawBody: string,
    signatureHeader: string | null,
  ): Promise<WebhookOutcome> {
    const validSignature = await opayClient.verifyWebhookSignature(env, rawBody, signatureHeader);
    if (!validSignature) return { kind: "ignored_bad_signature" };

    const payload = JSON.parse(rawBody) as OpayWebhookPayload;
    const [attempt] = await db.select().from(paymentAttempts)
      .where(eq(paymentAttempts.reference, payload.reference)).limit(1);
    const order = attempt
      ? await ordersRepo.findById(db, attempt.orderId)
      : await ordersRepo.findByReference(db, payload.reference);
    if (!order) return { kind: "order_not_found" };
    // Before the attempt ledger was deployed, existing OPay orders have no
    // attempt row. They remain verifiable through the historical OPay route.
    if (attempt && attempt.provider !== "opay") return { kind: "no_op", order };

    if (payload.amount !== (attempt?.amountKobo ?? order.amount)
      || payload.currency !== (attempt?.currency ?? order.currency)) {
      if (attempt) {
        await db.insert(paymentAuditEvents).values({
          orderId: order.id, paymentAttemptId: attempt.id, provider: "opay",
          eventType: "payment_verification_mismatch", outcome: "manual_review",
          detail: { reference: payload.reference, amountMatches: payload.amount === attempt.amountKobo, currencyMatches: payload.currency === attempt.currency },
        });
      }
      return { kind: "mismatch_flagged", order };
    }
    if (payload.status !== "SUCCESS" && payload.status !== "FAILED") return { kind: "no_op", order };

    const toStatus = payload.status === "SUCCESS" ? "paid" : "failed";
    const transition = order.status === "awaiting_payment" || (toStatus === "paid" && order.status === "failed")
      ? await ordersRepo.applyStatusTransition(db, order.id, order.status, toStatus, "webhook")
      : { applied: false, order, illegal: false };
    if (attempt) {
      await db.update(paymentAttempts).set({
        status: toStatus === "paid" ? "succeeded" : "failed",
        lastVerifiedAt: new Date(),
        succeededAt: toStatus === "paid" ? new Date() : null,
        updatedAt: new Date(),
      }).where(eq(paymentAttempts.id, attempt.id));
    }
    if (transition.applied || order.status === toStatus || (toStatus === "paid" && order.status === "delivered")) {
      await enqueuePaymentNotification(db, order, toStatus);
    } else if (payload.status === "SUCCESS") {
      await db.insert(paymentAuditEvents).values({
        orderId: order.id, paymentAttemptId: attempt?.id ?? null, provider: "opay",
        eventType: "late_or_duplicate_payment_success", outcome: "manual_review",
        detail: { reference: payload.reference, orderStatus: order.status },
      });
    }
    return transition.applied ? { kind: "applied", order: transition.order! } : { kind: "no_op", order: transition.order ?? order };
  },

  /** Deliver durable payment notifications independently of webhook acknowledgement. */
  async processOutbox(db: Db, limit = 20) {
    const now = new Date();
    const due = await db.select().from(paymentOutbox).where(and(
      inArray(paymentOutbox.status, ["pending", "retry", "processing"]),
      lte(paymentOutbox.nextAttemptAt, now),
      or(isNull(paymentOutbox.leaseUntil), lt(paymentOutbox.leaseUntil, now)),
    )).orderBy(asc(paymentOutbox.id)).limit(limit);

    let delivered = 0;
    let retried = 0;
    let deadLettered = 0;
    for (const item of due) {
      const leaseUntil = new Date(Date.now() + 30_000);
      const [claimed] = await db.update(paymentOutbox).set({
        status: "processing",
        attemptCount: item.attemptCount + 1,
        leaseUntil,
      }).where(and(
        eq(paymentOutbox.id, item.id),
        inArray(paymentOutbox.status, ["pending", "retry", "processing"]),
        or(isNull(paymentOutbox.leaseUntil), lt(paymentOutbox.leaseUntil, new Date())),
      )).returning();
      if (!claimed) continue;

      const payload = item.payload;
      const orderId = payload.orderId;
      const reference = payload.reference;
      const amount = payload.amount;
      const currency = payload.currency;
      if (typeof orderId !== "number" || typeof reference !== "string"
        || typeof amount !== "number" || typeof currency !== "string"
        || (item.eventType !== "payment_succeeded" && item.eventType !== "payment_failed")) {
        await db.update(paymentOutbox).set({
          status: "dead_letter", leaseUntil: null, lastErrorCode: "invalid_outbox_payload", deliveredAt: new Date(),
        }).where(eq(paymentOutbox.id, item.id));
        deadLettered += 1;
        continue;
      }

      try {
        const succeeded = item.eventType === "payment_succeeded";
        await notificationService.createForAdmins(db, {
          type: succeeded ? "payment_succeeded" : "payment_failed",
          title: succeeded ? "Payment received" : "Payment failed",
          body: `${reference} - ${amount} ${currency}`,
          href: `/orders/${orderId}`,
          dedupeKey: item.eventKey,
        });
        await db.update(paymentOutbox).set({
          status: "delivered", leaseUntil: null, deliveredAt: new Date(), lastErrorCode: null,
        }).where(eq(paymentOutbox.id, item.id));
        delivered += 1;
      } catch {
        const count = claimed.attemptCount;
        const terminal = count >= 10;
        await db.update(paymentOutbox).set({
          status: terminal ? "dead_letter" : "retry",
          leaseUntil: null,
          lastErrorCode: "notification_delivery_failed",
          nextAttemptAt: new Date(Date.now() + Math.min(3_600_000, 30_000 * (2 ** Math.min(count, 7)))),
          deliveredAt: terminal ? new Date() : null,
        }).where(eq(paymentOutbox.id, item.id));
        if (terminal) deadLettered += 1;
        else retried += 1;
      }
    }
    return { selected: due.length, delivered, retried, deadLettered };
  },

  /** Legacy reconciliation. Provider-independent attempt reconciliation is added separately. */
  async reconcilePending(db: Db, env: Env) {
    const stale = await ordersRepo.findStalePending(db, RECONCILE_STALE_MINUTES);
    const repaired: number[] = [];
    const alerts: { orderId: number; reference: string; reason: string }[] = [];
    // One indexed batch read avoids an attempt lookup for every order.
    const attempts = stale.length
      ? await db.select().from(paymentAttempts).where(inArray(paymentAttempts.orderId, stale.map((order) => order.id)))
      : [];
    const attemptByOrder = new Map(attempts.map((attempt) => [attempt.orderId, attempt]));

    for (const order of stale) {
      const attempt = attemptByOrder.get(order.id);
      let leaseUntil: Date | null = null;
      if (attempt) {
        if (!["pending", "unknown", "initializing"].includes(attempt.status)) continue;
        const now = new Date();
        leaseUntil = new Date(now.getTime() + INITIALIZATION_LEASE_MS);
        const [lease] = await db.update(paymentAttempts).set({
          initializationLeaseUntil: leaseUntil,
          updatedAt: now,
        }).where(and(
          eq(paymentAttempts.id, attempt.id),
          inArray(paymentAttempts.status, ["pending", "unknown", "initializing"]),
          or(isNull(paymentAttempts.initializationLeaseUntil), lt(paymentAttempts.initializationLeaseUntil, now)),
        )).returning();
        if (!lease) continue;
      }
      let status: "SUCCESS" | "FAILED" | null = null;
      if (!attempt || attempt.provider === "opay") {
        try {
          const opayStatus = await opayClient.getPaymentStatus(env, attempt?.reference ?? order.reference);
          if (opayStatus?.status === "SUCCESS" || opayStatus?.status === "FAILED") status = opayStatus.status;
        } catch {
          // A provider/network failure is unknown, never a failed payment.
        }
      } else if (attempt.provider === "paystack") {
        try {
          const provider = createPaymentProviderRegistry(env).get("paystack");
          if (provider) {
            const verified = await provider.verify(attempt.reference);
            if (verified.reference === attempt.reference && verified.amountKobo === attempt.amountKobo
              && verified.currency === attempt.currency) {
              if (verified.status === "success") status = "SUCCESS";
              if (verified.status === "failed") status = "FAILED";
            }
            await db.update(paymentAttempts).set({
              lastVerifiedAt: new Date(),
              status: verified.status === "success" ? "succeeded"
                : verified.status === "failed" ? "failed"
                : attempt.checkoutUrl ? "pending" : "unknown",
              failureCode: verified.status === "pending" && !attempt.checkoutUrl ? "provider_session_unknown" : null,
              providerTransactionId: verified.transactionId,
              providerDomain: verified.providerDomain,
              updatedAt: new Date(),
            }).where(eq(paymentAttempts.id, attempt.id));
          }
        } catch {
          // Network/provider errors are not payment failures. Leave the attempt pending.
        }
      }
      await ordersRepo.incrementRetryCount(db, order.id);

      if (status) {
        const toStatus = status === "SUCCESS" ? "paid" : "failed";
        const { applied } = await ordersRepo.applyStatusTransition(
          db, order.id, "awaiting_payment", toStatus, "reconcile",
        );
        if (applied) {
          repaired.push(order.id);
          if (attempt) {
            await db.update(paymentAttempts).set({
              status: toStatus === "paid" ? "succeeded" : "failed",
              lastVerifiedAt: new Date(),
              succeededAt: toStatus === "paid" ? new Date() : null,
              updatedAt: new Date(),
            }).where(eq(paymentAttempts.id, attempt.id));
          }
          await enqueuePaymentNotification(db, order, toStatus);
        }
      }

      if (attempt && leaseUntil) {
        await db.update(paymentAttempts).set({ initializationLeaseUntil: null })
          .where(and(eq(paymentAttempts.id, attempt.id), eq(paymentAttempts.initializationLeaseUntil, leaseUntil)));
      }

      if (order.retryCount + 1 >= RECONCILE_ALERT_RETRY_THRESHOLD) {
        alerts.push({
          orderId: order.id,
          reference: order.reference,
          reason: `retry_count crossed ${RECONCILE_ALERT_RETRY_THRESHOLD} without resolving`,
        });
      }
    }
    return { checked: stale.length, repaired, alerts };
  },
};
