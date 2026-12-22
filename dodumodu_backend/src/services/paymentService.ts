import { sendAdminNotice } from "./adminNotices";
import { and, asc, desc, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";
import type { Db } from "../db";
import type { Env } from "../env";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { createPaymentProviderRegistry } from "../payments/registry";
import { PaymentProviderError, type PaymentProviderId } from "../payments/types";
import { paymentAttempts, paymentAuditEvents, paymentOutbox } from "../schema";
import { recordPaymentEvent } from "./paymentAudit";
import { resolveCheckoutEmail } from "../payments/checkoutEmail";
import { notificationService } from "./notificationService";

const RECONCILE_STALE_MINUTES = 10;
const RECONCILE_ALERT_RETRY_THRESHOLD = 5;
const INITIALIZATION_LEASE_MS = 30_000;

export type CheckoutSubject = Pick<OrderRow, "id" | "idempotencyKey" | "reference" | "amount" | "currency" | "customerEmail" | "status">;

/**
 * Creates or resumes the single active attempt for an order. The provider and
 * money snapshot are written before any network request and are never changed.
 * A lease prevents simultaneous retries from initializing the same reference.
 */
async function createOrResumeCheckout(
  db: Db, env: Env, order: CheckoutSubject, allowNewAttempt = false,
  // The order row was inserted by THIS request a moment ago: it has no payment attempt yet, nobody else can hold its checkout, and
  // it cannot have been paid, so the lookups that only guard against those cases are skipped (fewer sequential database round trips
  // while the customer waits). The atomic claim and the provider/amount snapshot below are unchanged.
  fresh = false,
  // Work that is not part of the customer's answer (the audit row) is handed here to run after the response; absent, it runs inline.
  defer?: (work: () => Promise<unknown>) => void,
): Promise<string | undefined> {
  const resolveProvider = (): string => {
    const providerId = (env.PAYMENT_DEFAULT_PROVIDER ?? "paystack").trim().toLowerCase();
    if (!/^[a-z][a-z0-9_-]{1,31}$/.test(providerId)) {
      throw new PaymentProviderError("The configured payment provider is invalid.", "not_configured", false);
    }
    const enabled = (env.PAYMENT_ENABLED_PROVIDERS ?? "").split(",").map((value) => value.trim().toLowerCase());
    if (!enabled.includes(providerId)) {
      throw new PaymentProviderError("The configured payment provider is not enabled.", "not_configured", false);
    }
    if (!createPaymentProviderRegistry(env).has(providerId as PaymentProviderId)) {
      throw new PaymentProviderError("The configured payment provider has no installed adapter.", "not_configured", false);
    }
    return providerId;
  };

  const createAttempt = async (isRetry: boolean, readBack = true) => {
    const providerId = resolveProvider();
    const paymentReference = isRetry
      ? "ddmp-" + crypto.randomUUID().replaceAll("-", "").slice(0, 24)
      : order.reference;
    return ordersRepo.reservePaymentAttempt(db, {
      readBack,
      orderId: order.id,
      provider: providerId,
      reference: paymentReference,
      idempotencyKey: isRetry ? order.idempotencyKey + ":payment:" + crypto.randomUUID() : order.idempotencyKey,
      amountKobo: order.amount,
      currency: order.currency,
      retry: isRetry,
    });
  };

  // Fresh order (inserted by this very request): reserve the attempt, then claim it BY ORDER + REFERENCE in one statement that
  // returns the row. That replaces "read the attempt back, then claim it" (two round trips in series) with one. The claim's own
  // conditions are unchanged in spirit: the attempt must still be `created` with exactly this order's amount and currency. If it
  // matched nothing (anything unexpected) the normal path below reads the attempt and decides, exactly as before.
  let claimed: typeof paymentAttempts.$inferSelect | undefined;
  let attempt: typeof paymentAttempts.$inferSelect | undefined;
  if (fresh) {
    // Reserve and claim in ONE statement: the attempt row is inserted already "initializing" with its lease, with the same
    // provider / reference / amount / currency snapshot reserve_payment_attempt would have written. No one else can hold a brand-new
    // order, so the order-row lock that function takes buys nothing here; the unique indexes still arbitrate, and on any conflict or
    // anything unexpected (no row back) the normal path below reads the attempt and decides exactly as before.
    const providerId = resolveProvider();
    const t = new Date();
    [claimed] = await db.insert(paymentAttempts).values({
      orderId: order.id, provider: providerId, reference: order.reference, idempotencyKey: order.idempotencyKey,
      amountKobo: order.amount, currency: order.currency,
      status: "initializing", initializationLeaseUntil: new Date(t.getTime() + INITIALIZATION_LEASE_MS),
    }).onConflictDoNothing().returning();
  }
  if (!claimed) {
  [attempt] = await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, order.id)).orderBy(desc(paymentAttempts.id)).limit(1);
    if (!attempt) attempt = await createAttempt(false);
    else if (allowNewAttempt && (attempt.status === "failed" || attempt.status === "cancelled")) {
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
    if (attempt.checkoutUrl && ["pending", "unknown", "initializing"].includes(attempt.status)) return attempt.checkoutUrl;

    // An expired initialization lease or unknown result is an ambiguous network
    // outcome. Verify the SAME immutable reference before considering any retry;
    // never create a second provider session just because the response was lost.
    const expiredInitialization = attempt.status === "initializing"
      && (!attempt.initializationLeaseUntil || attempt.initializationLeaseUntil.getTime() <= Date.now());
    if (!attempt.checkoutUrl && (attempt.status === "unknown" || expiredInitialization)) {
      let verifiedStatus: "success" | "failed" | "pending" | "unknown" = "unknown";
      let transactionId: string | null = null;
      let providerDomain: "test" | "live" | null = null;
      let providerStatus: string | null = null;
      // True only when Paystack answered "no such transaction": the earlier initialize call never created a session.
      let sessionNeverCreated = false;
      const registeredProvider = createPaymentProviderRegistry(env).get(attempt.provider as PaymentProviderId);
      if (registeredProvider) {
        let verified: Awaited<ReturnType<typeof registeredProvider.verify>> | null = null;
        try {
          verified = await registeredProvider.verify(attempt.reference);
        } catch (error) {
          if (error instanceof PaymentProviderError && error.code === "not_found") sessionNeverCreated = true;
          else throw error;
        }
        if (verified) {
          if (verified.provider !== attempt.provider || verified.reference !== attempt.reference || verified.amountKobo !== attempt.amountKobo
            || verified.currency !== attempt.currency) {
            throw new PaymentProviderError("The provider verification does not match the stored attempt.", "mismatch", false);
          }
          verifiedStatus = verified.status;
          transactionId = verified.transactionId;
          providerDomain = verified.providerDomain;
          providerStatus = verified.rawStatus;
        }
      }
      if (verifiedStatus === "success" || verifiedStatus === "failed") {
        const target = verifiedStatus === "success" ? "paid" : "failed";
        await ordersRepo.applyPaymentResult(db, {
          attemptId: attempt.id,
          orderId: order.id,
          provider: attempt.provider,
          reference: attempt.reference,
          amountKobo: attempt.amountKobo,
          currency: attempt.currency,
          target,
          transactionId,
          providerDomain,
          source: "payment_attempt_recovery",
          currentOrderStatus: order.status,
          providerStatus,
        });
        return undefined;
      }
      if (!sessionNeverCreated) {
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
      // Paystack has no such transaction, so no payment can exist for this reference and re-initializing the SAME reference cannot
      // create a second session (and Paystack itself refuses a duplicate reference). Fall through to the normal claim + initialize.
    }


    const now = new Date();
    [claimed] = await db.update(paymentAttempts).set({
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

  }
  if (!claimed) {
    if (!attempt) throw new PaymentProviderError("The payment attempt could not be reserved. Please retry.", "http_error", true);
    const [latest] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.id, attempt.id)).limit(1);
    if (latest?.checkoutUrl && latest.status === "pending") return latest.checkoutUrl;
    throw new PaymentProviderError("Payment initialization is already in progress. Retry shortly.", "timeout", true);
  }

  const attemptRow = claimed;
  // `claimed` IS the attempt as the claim left it (atomic UPDATE ... RETURNING), so it is not read again. The order is re-read only when
  // it was not created by this very request.
  if (!fresh) {
    const preflightOrder = await ordersRepo.findById(db, order.id);
    if (!preflightOrder || (preflightOrder.status !== "awaiting_payment" && preflightOrder.status !== "failed")) {
      return undefined;
    }
  }

  let checkoutUrl: string;
  let providerReference: string | null = null;
  let accessCode: string | null = null;

  try {
    const provider = createPaymentProviderRegistry(env).get(attemptRow.provider as PaymentProviderId);
    if (provider) {
      const initialized = await provider.initialize({
        reference: attemptRow.reference,
        amountKobo: attemptRow.amountKobo,
        currency: attemptRow.currency,
        customerEmail: resolveCheckoutEmail(order.reference, env),
        metadata: { orderReference: order.reference, orderId: order.id },
      });
      if (initialized.provider !== attemptRow.provider || initialized.reference !== attemptRow.reference
        || !/^https:\/\//i.test(initialized.checkoutUrl)) {
        throw new PaymentProviderError("The provider returned an invalid checkout session.", "invalid_response", true);
      }
      checkoutUrl = initialized.checkoutUrl;
      providerReference = initialized.providerReference;
      accessCode = initialized.accessCode;
    } else {
      throw new PaymentProviderError("The pinned payment provider has no installed adapter.", "not_configured", false);
    }
  } catch (error) {
    // A timeout is ambiguous: the provider may have created the session. Keep
    // the same reference and verify it before any future initialization retry.
    const definiteFailure = error instanceof PaymentProviderError && !error.retryable;
    if (definiteFailure) {
      await ordersRepo.applyPaymentResult(db, {
        attemptId: attemptRow.id,
        orderId: order.id,
        provider: attemptRow.provider,
        reference: attemptRow.reference,
        amountKobo: attemptRow.amountKobo,
        currency: attemptRow.currency,
        target: "failed",
        transactionId: null,
        providerDomain: null,
        source: "provider_initialization_failed",
        currentOrderStatus: order.status,
        failureCode: error.code,
      });
    } else {
      await recordPaymentEvent(db, {
        orderId: order.id, attemptId: attemptRow.id, provider: attemptRow.provider, eventType: "checkout_init_unknown", outcome: "manual_review",
        detail: { reference: attemptRow.reference, failureCode: error instanceof PaymentProviderError ? error.code : "initialization_error" },
      });
      await db.update(paymentAttempts).set({
        status: "unknown",
        initializationLeaseUntil: null,
        failureCode: error instanceof PaymentProviderError ? error.code : "initialization_error",
        updatedAt: new Date(),
      }).where(and(eq(paymentAttempts.id, attemptRow.id), eq(paymentAttempts.status, "initializing"))).catch(() => undefined);
    }
    throw error;
  }

  // The pending write and the order re-read do not depend on each other, so they are in flight together.
  let persisted: typeof paymentAttempts.$inferSelect | undefined;
  const orderRead = fresh ? null : ordersRepo.findById(db, order.id);
  const persistPending = async () => {
    try {
      [persisted] = await db.update(paymentAttempts).set({
        status: "pending",
        checkoutUrl,
        providerReference,
        accessCode,
        initializationLeaseUntil: null,
        failureCode: null,
        updatedAt: new Date(),
      }).where(and(eq(paymentAttempts.id, attemptRow.id), eq(paymentAttempts.status, "initializing"))).returning();
    } catch {
      // Do not discard a valid provider URL because the persistence acknowledgement
      // failed. The attempt/reference already exist; webhook and reconciliation can
      // still resolve the payment. Never create another session for this attemptRow.
      console.error(JSON.stringify({
        event: "payment_checkout_session_persist_failed",
        orderId: order.id,
        attemptId: attemptRow.id,
        provider: attemptRow.provider,
      }));
    }
  };
  // A brand-new order on the public route: the customer already holds nothing yet and the provider session exists, so the
  // pending write (which only records the URL and moves the attempt out of "initializing") follows the response instead of being
  // waited for. It is the same guarded UPDATE (it never overwrites a result that already landed) and the same failure handling.
  // Until it lands the attempt honestly reads "initializing" with a live lease, which no one can act on in that window.
  const deferPending = fresh && Boolean(defer);
  if (deferPending) defer!(persistPending); else await persistPending();

  const createdEvent = () => recordPaymentEvent(db, {
    orderId: order.id, attemptId: attemptRow.id, provider: attemptRow.provider, eventType: "checkout_created", outcome: "ok",
    detail: { reference: attemptRow.reference, providerReference, accessCode, amountKobo: attemptRow.amountKobo, currency: attemptRow.currency, resumed: !fresh },
  });
  if (defer) defer(createdEvent); else await createdEvent();
  if (deferPending) return checkoutUrl; // fresh order, session just created by this request: nothing further to re-check
  // The write's own RETURNING row is the attempt's final state; only when it did not apply (or failed) is the attempt read again.
  const finalAttempt = persisted ?? (await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.id, attemptRow.id)).limit(1))[0];
  const finalOrder = fresh ? order : await orderRead;
  if (!finalAttempt || !["pending", "initializing", "unknown"].includes(finalAttempt.status)
    || !finalOrder || (finalOrder.status !== "awaiting_payment" && finalOrder.status !== "failed")) {
    return undefined;
  }
  return checkoutUrl;
}

export const paymentService = {
  async createCheckout(db: Db, env: Env, order: CheckoutSubject, options: { fresh?: boolean; defer?: (work: () => Promise<unknown>) => void } = {}): Promise<string | undefined> {
    return createOrResumeCheckout(db, env, order, false, options.fresh === true, options.defer);
  },

  async createRetryCheckout(db: Db, env: Env, order: CheckoutSubject): Promise<string | undefined> {
    return createOrResumeCheckout(db, env, order, true);
  },

  /** Deliver durable payment notifications independently of webhook acknowledgement. */
  async processOutbox(db: Db, limit = 20, env?: Env) {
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
        || !["payment_succeeded", "payment_failed", "payment_review_required"].includes(item.eventType)) {
        await db.update(paymentOutbox).set({
          status: "dead_letter", leaseUntil: null, lastErrorCode: "invalid_outbox_payload", deliveredAt: new Date(),
        }).where(eq(paymentOutbox.id, item.id));
        deadLettered += 1;
        continue;
      }

      try {
        const succeeded = item.eventType === "payment_succeeded";
        const review = item.eventType === "payment_review_required";
        await notificationService.createForAdmins(db, {
          type: review ? "payment_review_required" : succeeded ? "payment_succeeded" : "payment_failed",
          title: review ? "Payment requires review" : succeeded ? "Payment received" : "Payment failed",
          body: review ? `${reference} - ${String(payload.reason ?? "Provider event requires operator review")}`
            : `${reference} - ${amount} ${currency}`,
          href: `/orders/${orderId}`,
          dedupeKey: item.eventKey,
        });
        // The same event by email (fire-and-forget; a mail problem can never touch the payment or its bell entry).
        if (env) void sendAdminNotice(env, {
          key: `payment:${item.eventKey}`,
          subject: `${review ? "Payment needs review" : succeeded ? "Payment received" : "Payment failed"}: ${reference} · ${amount} ${currency}`,
          heading: review ? "Payment needs review" : succeeded ? "Payment received" : "Payment failed",
          intro: review ? "A payment event needs a person to look at it before the order moves on."
            : succeeded ? "A card payment was confirmed." : "A card payment did not complete.",
          action: review || !succeeded ? "Open the order in the admin console to see the details." : undefined,
          facts: [["Reference", reference], ["Amount", `${amount} ${currency}`], ["Order", `#${orderId}`],
            ...(review ? [["Reason", String(payload.reason ?? "Provider event requires operator review")] as const] : [])],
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

  /** Reconcile stale payment attempts through their registered provider adapters. */
  async reconcilePending(db: Db, env: Env) {
    const stale = await ordersRepo.findStalePending(db, RECONCILE_STALE_MINUTES);
    const repaired: number[] = [];
    const alerts: { orderId: number; reference: string; reason: string }[] = [];
    // One bounded batch read avoids an attempt lookup per order.
    const attemptRows = stale.length
      ? await db.select().from(paymentAttempts)
        .where(inArray(paymentAttempts.orderId, stale.map((order) => order.id)))
        .orderBy(desc(paymentAttempts.id))
      : [];
    const attemptByOrder = new Map<number, typeof attemptRows[number]>();
    for (const attempt of attemptRows) {
      if (!attemptByOrder.has(attempt.orderId)) attemptByOrder.set(attempt.orderId, attempt);
    }

    for (const order of stale) {
      const attempt = attemptByOrder.get(order.id);
      if (!attempt || !["pending", "unknown", "initializing"].includes(attempt.status)) continue;

      const now = new Date();
      const leaseUntil = new Date(now.getTime() + INITIALIZATION_LEASE_MS);
      const [lease] = await db.update(paymentAttempts).set({
        initializationLeaseUntil: leaseUntil,
        updatedAt: now,
      }).where(and(
        eq(paymentAttempts.id, attempt.id),
        inArray(paymentAttempts.status, ["pending", "unknown", "initializing"]),
        or(isNull(paymentAttempts.initializationLeaseUntil), lt(paymentAttempts.initializationLeaseUntil, now)),
      )).returning();
      if (!lease) continue;

      const providerId = attempt.provider;
      const expectedReference = attempt.reference;
      const expectedAmount = attempt.amountKobo;
      const expectedCurrency = attempt.currency;
      let verification: {
        status: "SUCCESS" | "FAILED";
        reference: string;
        amountKobo: number;
        currency: string;
        transactionId: string | null;
        providerDomain: "test" | "live" | null;
        providerStatus?: string | null;
      } | null = null;
      let neverCreated = false;

      try {
        const provider = createPaymentProviderRegistry(env).get(providerId);
        if (provider) {
          const result = await provider.verify(expectedReference);
          const matches = result.provider === providerId
            && result.reference === expectedReference
            && result.amountKobo === expectedAmount
            && result.currency === expectedCurrency;
          if (matches && (result.status === "success" || result.status === "failed")) {
            verification = {
              status: result.status === "success" ? "SUCCESS" : "FAILED",
              reference: result.reference,
              amountKobo: result.amountKobo,
              currency: result.currency,
              transactionId: result.transactionId,
              providerDomain: result.providerDomain,
              providerStatus: result.rawStatus,
            };
          } else if (!matches) {
            await db.insert(paymentAuditEvents).values({
              orderId: order.id, paymentAttemptId: attempt.id, provider: providerId,
              eventType: "reconciliation_verification_mismatch", outcome: "manual_review",
              detail: { referenceMatches: result.reference === expectedReference,
                amountMatches: result.amountKobo === expectedAmount, currencyMatches: result.currency === expectedCurrency },
            });
          }
        }
      } catch (error) {
        // Provider outages and timeouts are unknown, never payment failures. The one definite answer is "no such transaction" for an
        // attempt that never received a checkout URL: Paystack never created the session, so nothing can have been paid, and the
        // attempt is closed as failed so the customer's existing "Try payment again" path opens.
        if (error instanceof PaymentProviderError && error.code === "not_found" && !attempt.checkoutUrl) {
          verification = { status: "FAILED", reference: expectedReference, amountKobo: expectedAmount, currency: expectedCurrency, transactionId: null, providerDomain: null };
          neverCreated = true;
        }
      }

      await ordersRepo.incrementRetryCount(db, order.id);
      if (verification) {
        const target = verification.status === "SUCCESS" ? "paid" : "failed";
        const result = await ordersRepo.applyPaymentResult(db, {
          attemptId: attempt.id,
          orderId: order.id,
          provider: providerId,
          reference: verification.reference,
          amountKobo: verification.amountKobo,
          currency: verification.currency,
          target,
          transactionId: verification.transactionId,
          providerDomain: verification.providerDomain,
          source: "payment_reconcile",
          currentOrderStatus: order.status,
          providerStatus: verification.providerStatus ?? (neverCreated ? "not_found" : null),
          ...(neverCreated ? { failureCode: "session_never_created" } : {}),
        });
        if (result.applied) repaired.push(order.id);
      }

      await db.update(paymentAttempts).set({ initializationLeaseUntil: null })
        .where(and(eq(paymentAttempts.id, attempt.id), eq(paymentAttempts.initializationLeaseUntil, leaseUntil)));

      if (order.retryCount + 1 >= RECONCILE_ALERT_RETRY_THRESHOLD) {
        const reason = `retry_count crossed ${RECONCILE_ALERT_RETRY_THRESHOLD} without resolving`;
        alerts.push({ orderId: order.id, reference: order.reference, reason });
        await db.insert(paymentOutbox).values({
          eventKey: "payment-reconcile-review:" + order.id,
          eventType: "payment_review_required",
          payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency, reason },
        }).onConflictDoNothing();
      }
    }
    return { checked: stale.length, repaired, alerts };
  },
};
