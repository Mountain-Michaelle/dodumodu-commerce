import { and, asc, desc, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";
import type { Db } from "../db";
import type { Env } from "../env";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { opayClient, type OpayWebhookPayload } from "../external/opayClient";
import { createPaymentProviderRegistry } from "../payments/registry";
import { PaymentProviderError, type PaymentProviderId } from "../payments/types";
import { paymentAttempts, paymentAuditEvents, paymentOutbox, paymentWebhookEvents } from "../schema";
import { notificationService } from "./notificationService";

const RECONCILE_STALE_MINUTES = 10;
const RECONCILE_ALERT_RETRY_THRESHOLD = 5;
const INITIALIZATION_LEASE_MS = 30_000;

export type WebhookOutcome =
  | { kind: "ignored_bad_signature" }
  | { kind: "invalid_event" }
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
    if (!/^(paystack|opay|monnify|flutterwave)$/.test(providerId)) {
      throw new PaymentProviderError("The configured payment provider is invalid.", "not_configured", false);
    }
    const enabled = (env.PAYMENT_ENABLED_PROVIDERS ?? "").split(",").map((value) => value.trim().toLowerCase());
    if (!enabled.includes(providerId)) {
      throw new PaymentProviderError("The configured payment provider is not enabled.", "not_configured", false);
    }
    if (!createPaymentProviderRegistry(env).has(providerId as PaymentProviderId)) {
      throw new PaymentProviderError("The configured payment provider has no installed adapter.", "not_configured", false);
    }
    const paymentReference = isRetry
      ? "ddmp-" + crypto.randomUUID().replaceAll("-", "").slice(0, 24)
      : order.reference;
    return ordersRepo.reservePaymentAttempt(db, {
      orderId: order.id,
      provider: providerId,
      reference: paymentReference,
      idempotencyKey: isRetry ? order.idempotencyKey + ":payment:" + crypto.randomUUID() : order.idempotencyKey,
      amountKobo: order.amount,
      currency: order.currency,
      retry: isRetry,
    });
  };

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
    const registeredProvider = createPaymentProviderRegistry(env).get(attempt.provider as PaymentProviderId);
    if (registeredProvider) {
      const verified = await registeredProvider.verify(attempt.reference);
      if (verified.provider !== attempt.provider || verified.reference !== attempt.reference || verified.amountKobo !== attempt.amountKobo
        || verified.currency !== attempt.currency
        || (attempt.provider === "paystack" && env.PAYSTACK_EXPECTED_DOMAIN && verified.providerDomain !== env.PAYSTACK_EXPECTED_DOMAIN)) {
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
      });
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

  const [preflightAttempt] = await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.id, attempt.id)).limit(1);
  const preflightOrder = await ordersRepo.findById(db, order.id);
  if (!preflightAttempt || preflightAttempt.status !== "initializing"
    || !preflightOrder || (preflightOrder.status !== "awaiting_payment" && preflightOrder.status !== "failed")) {
    return undefined;
  }

  let checkoutUrl: string;
  let providerReference: string | null = null;
  let accessCode: string | null = null;

  try {
    const provider = createPaymentProviderRegistry(env).get(attempt.provider as PaymentProviderId);
    if (provider) {
      const initialized = await provider.initialize({
        reference: attempt.reference,
        amountKobo: attempt.amountKobo,
        currency: attempt.currency,
        customerEmail: order.customerEmail ?? "",
        metadata: { orderReference: order.reference, orderId: order.id },
      });
      if (initialized.provider !== attempt.provider || initialized.reference !== attempt.reference
        || !/^https:\/\//i.test(initialized.checkoutUrl)) {
        throw new PaymentProviderError("The provider returned an invalid checkout session.", "invalid_response", true);
      }
      checkoutUrl = initialized.checkoutUrl;
      providerReference = initialized.providerReference;
      accessCode = initialized.accessCode;
    } else if (attempt.provider === "opay") {
      // Legacy only: do not select OPay for new attempts, but retain the adapter
      // path for a pre-migration attempt that still needs its existing session.
      const initialized = await opayClient.createCheckoutSession(env, order);
      checkoutUrl = initialized.checkoutUrl;
      providerReference = attempt.reference;
    } else {
      throw new PaymentProviderError("The pinned payment provider has no installed adapter.", "not_configured", false);
    }
  } catch (error) {
    // A timeout is ambiguous: the provider may have created the session. Keep
    // the same reference and verify it before any future initialization retry.
    const definiteFailure = error instanceof PaymentProviderError && !error.retryable;
    if (definiteFailure) {
      await ordersRepo.applyPaymentResult(db, {
        attemptId: attempt.id,
        orderId: order.id,
        provider: attempt.provider,
        reference: attempt.reference,
        amountKobo: attempt.amountKobo,
        currency: attempt.currency,
        target: "failed",
        transactionId: null,
        providerDomain: null,
        source: "provider_initialization_failed",
        currentOrderStatus: order.status,
        failureCode: error.code,
      });
    } else {
      await db.update(paymentAttempts).set({
        status: "unknown",
        initializationLeaseUntil: null,
        failureCode: error instanceof PaymentProviderError ? error.code : "initialization_error",
        updatedAt: new Date(),
      }).where(and(eq(paymentAttempts.id, attempt.id), eq(paymentAttempts.status, "initializing"))).catch(() => undefined);
    }
    throw error;
  }

  try {
    await db.update(paymentAttempts).set({
      status: "pending",
      checkoutUrl,
      providerReference,
      accessCode,
      initializationLeaseUntil: null,
      failureCode: null,
      updatedAt: new Date(),
    }).where(and(eq(paymentAttempts.id, attempt.id), eq(paymentAttempts.status, "initializing")));
  } catch {
    // Do not discard a valid provider URL because the persistence acknowledgement
    // failed. The attempt/reference already exist; webhook and reconciliation can
    // still resolve the payment. Never create another session for this attempt.
    console.error(JSON.stringify({
      event: "payment_checkout_session_persist_failed",
      orderId: order.id,
      attemptId: attempt.id,
      provider: attempt.provider,
    }));
  }

  const [finalAttempt] = await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.id, attempt.id)).limit(1);
  const finalOrder = await ordersRepo.findById(db, order.id);
  if (!finalAttempt || !["pending", "initializing", "unknown"].includes(finalAttempt.status)
    || !finalOrder || (finalOrder.status !== "awaiting_payment" && finalOrder.status !== "failed")) {
    return undefined;
  }
  return checkoutUrl;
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
    if (rawBody.length > 256 * 1024) return { kind: "invalid_event" };
    const validSignature = await opayClient.verifyWebhookSignature(env, rawBody, signatureHeader);
    if (!validSignature) return { kind: "ignored_bad_signature" };

    let payload: OpayWebhookPayload;
    try {
      const parsed: unknown = JSON.parse(rawBody);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { kind: "invalid_event" };
      const candidate = parsed as Record<string, unknown>;
      if (typeof candidate.reference !== "string" || candidate.reference.length < 8 || candidate.reference.length > 100
        || !Number.isSafeInteger(candidate.amount) || typeof candidate.currency !== "string"
        || !["SUCCESS", "FAILED", "PENDING"].includes(String(candidate.status))) {
        return { kind: "invalid_event" };
      }
      payload = candidate as unknown as OpayWebhookPayload;
    } catch {
      return { kind: "invalid_event" };
    }

    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawBody)));
    const eventId = "sha256:" + Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
    const now = new Date();
    const [accepted] = await db.insert(paymentWebhookEvents).values({
      provider: "opay",
      eventId,
      eventType: "opay." + payload.status.toLowerCase(),
      paymentReference: payload.reference,
      payload: payload as unknown as Record<string, unknown>,
      signatureVersion: "legacy",
      processingStatus: "processing",
      attemptCount: 1,
      leaseUntil: new Date(now.getTime() + INITIALIZATION_LEASE_MS),
    }).onConflictDoNothing().returning();

    let inboxRow = accepted;
    if (!inboxRow) {
      const [existing] = await db.select().from(paymentWebhookEvents)
        .where(and(eq(paymentWebhookEvents.provider, "opay"), eq(paymentWebhookEvents.eventId, eventId))).limit(1);
      if (!existing) throw new Error("OPay webhook inbox row could not be recovered.");
      if (existing.processingStatus === "processed" || existing.processingStatus === "dead_letter") {
        const [knownAttempt] = await db.select().from(paymentAttempts)
          .where(eq(paymentAttempts.reference, payload.reference)).limit(1);
        const knownOrder = knownAttempt
          ? await ordersRepo.findById(db, knownAttempt.orderId)
          : await ordersRepo.findByReference(db, payload.reference);
        return knownOrder ? { kind: "no_op", order: knownOrder } : { kind: "order_not_found" };
      }
      const leaseUntil = new Date(Date.now() + INITIALIZATION_LEASE_MS);
      const [claimed] = await db.update(paymentWebhookEvents).set({
        processingStatus: "processing",
        attemptCount: existing.attemptCount + 1,
        leaseUntil,
      }).where(and(
        eq(paymentWebhookEvents.id, existing.id),
        inArray(paymentWebhookEvents.processingStatus, ["retry", "processing", "pending"]),
        or(isNull(paymentWebhookEvents.leaseUntil), lt(paymentWebhookEvents.leaseUntil, new Date())),
      )).returning();
      if (!claimed) {
        const [knownAttempt] = await db.select().from(paymentAttempts)
          .where(eq(paymentAttempts.reference, payload.reference)).limit(1);
        const knownOrder = knownAttempt
          ? await ordersRepo.findById(db, knownAttempt.orderId)
          : await ordersRepo.findByReference(db, payload.reference);
        return knownOrder ? { kind: "no_op", order: knownOrder } : { kind: "order_not_found" };
      }
      inboxRow = claimed;
    }

    const [attempt] = await db.select().from(paymentAttempts)
      .where(eq(paymentAttempts.reference, payload.reference)).limit(1);
    const order = attempt
      ? await ordersRepo.findById(db, attempt.orderId)
      : await ordersRepo.findByReference(db, payload.reference);
    if (!order) {
      await db.update(paymentWebhookEvents).set({
        processingStatus: "retry", leaseUntil: null, lastErrorCode: "order_not_found",
        nextAttemptAt: new Date(Date.now() + 60_000),
      }).where(eq(paymentWebhookEvents.id, inboxRow.id));
      return { kind: "order_not_found" };
    }
    if (attempt && attempt.provider !== "opay") {
      await db.update(paymentWebhookEvents).set({
        processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "attempt_provider_mismatch", processedAt: new Date(),
      }).where(eq(paymentWebhookEvents.id, inboxRow.id));
      return { kind: "no_op", order };
    }

    const expectedAmount = attempt?.amountKobo ?? order.amount;
    const expectedCurrency = attempt?.currency ?? order.currency;
    if (payload.amount !== expectedAmount || payload.currency !== expectedCurrency) {
      await db.insert(paymentAuditEvents).values({
        orderId: order.id, paymentAttemptId: attempt?.id ?? null, provider: "opay",
        eventType: "payment_verification_mismatch", outcome: "manual_review",
        detail: { reference: payload.reference, amountMatches: payload.amount === expectedAmount, currencyMatches: payload.currency === expectedCurrency },
      });
      await db.insert(paymentOutbox).values({
        eventKey: "payment-review:opay:" + inboxRow.id,
        eventType: "payment_review_required",
        payload: { orderId: order.id, reference: order.reference, amount: payload.amount, currency: payload.currency, reason: "opay_amount_currency_mismatch" },
      }).onConflictDoNothing();
      await db.update(paymentWebhookEvents).set({
        processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "amount_currency_mismatch", processedAt: new Date(),
      }).where(eq(paymentWebhookEvents.id, inboxRow.id));
      return { kind: "mismatch_flagged", order };
    }

    try {
      if (payload.status === "SUCCESS" || payload.status === "FAILED") {
        const target = payload.status === "SUCCESS" ? "paid" : "failed";
        const result = await ordersRepo.applyPaymentResult(db, {
          attemptId: attempt?.id ?? null,
          orderId: order.id,
          provider: "opay",
          reference: payload.reference,
          amountKobo: expectedAmount,
          currency: expectedCurrency,
          target,
          transactionId: null,
          providerDomain: null,
          source: "opay_webhook",
          currentOrderStatus: order.status,
        });
        await db.update(paymentWebhookEvents).set({
          processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: null,
        }).where(eq(paymentWebhookEvents.id, inboxRow.id));
        return result.applied
          ? { kind: "applied", order: result.order! }
          : { kind: "no_op", order: result.order ?? order };
      }
      await db.update(paymentWebhookEvents).set({
        processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: null,
      }).where(eq(paymentWebhookEvents.id, inboxRow.id));
      return { kind: "no_op", order };
    } catch (error) {
      await db.update(paymentWebhookEvents).set({
        processingStatus: "retry", leaseUntil: null, lastErrorCode: "processing_error",
        nextAttemptAt: new Date(Date.now() + 60_000),
      }).where(eq(paymentWebhookEvents.id, inboxRow.id));
      throw error;
    }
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

      const providerId = attempt?.provider ?? "opay";
      const expectedReference = attempt?.reference ?? order.reference;
      const expectedAmount = attempt?.amountKobo ?? order.amount;
      const expectedCurrency = attempt?.currency ?? order.currency;
      let verification: {
        status: "SUCCESS" | "FAILED";
        reference: string;
        amountKobo: number;
        currency: string;
        transactionId: string | null;
        providerDomain: "test" | "live" | null;
      } | null = null;

      try {
        if (providerId === "opay") {
          const result = await opayClient.getPaymentStatus(env, expectedReference);
          if (result && result.reference === expectedReference
            && result.amount === expectedAmount && result.currency === expectedCurrency
            && (result.status === "SUCCESS" || result.status === "FAILED")) {
            verification = {
              status: result.status,
              reference: result.reference,
              amountKobo: result.amount,
              currency: result.currency,
              transactionId: null,
              providerDomain: null,
            };
          } else if (result && (result.reference !== expectedReference
            || result.amount !== expectedAmount || result.currency !== expectedCurrency)) {
            await db.insert(paymentAuditEvents).values({
              orderId: order.id, paymentAttemptId: attempt?.id ?? null, provider: "opay",
              eventType: "reconciliation_verification_mismatch", outcome: "manual_review",
              detail: { referenceMatches: result.reference === expectedReference,
                amountMatches: result.amount === expectedAmount, currencyMatches: result.currency === expectedCurrency },
            });
          }
        } else if (attempt) {
          const provider = createPaymentProviderRegistry(env).get(providerId as PaymentProviderId);
          if (provider) {
            const result = await provider.verify(expectedReference);
            const matches = result.provider === providerId
              && result.reference === expectedReference
              && result.amountKobo === expectedAmount
              && result.currency === expectedCurrency
              && (providerId !== "paystack" || !env.PAYSTACK_EXPECTED_DOMAIN || result.providerDomain === env.PAYSTACK_EXPECTED_DOMAIN);
            if (matches && (result.status === "success" || result.status === "failed")) {
              verification = {
                status: result.status === "success" ? "SUCCESS" : "FAILED",
                reference: result.reference,
                amountKobo: result.amountKobo,
                currency: result.currency,
                transactionId: result.transactionId,
                providerDomain: result.providerDomain,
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
        }
      } catch {
        // Provider outages and timeouts are unknown, never payment failures.
      }

      await ordersRepo.incrementRetryCount(db, order.id);
      if (verification) {
        const target = verification.status === "SUCCESS" ? "paid" : "failed";
        const result = await ordersRepo.applyPaymentResult(db, {
          attemptId: attempt?.id ?? null,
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
        });
        if (result.applied) repaired.push(order.id);
      }

      if (attempt && leaseUntil) {
        await db.update(paymentAttempts).set({ initializationLeaseUntil: null })
          .where(and(eq(paymentAttempts.id, attempt.id), eq(paymentAttempts.initializationLeaseUntil, leaseUntil)));
      }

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
