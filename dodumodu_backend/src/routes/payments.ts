import { Hono } from "hono";
import { and, asc, desc, eq, inArray, isNull, lt, lte, or } from "drizzle-orm";
import type { Env } from "../env";
import { createDb } from "../db";
import { paymentService } from "../services/paymentService";
import { secretMatches } from "../shared/secureEqual";
import { paymentWebhookEvents, paymentAuditEvents, paymentAttempts, paymentOutbox, orders } from "../schema";
import { ordersRepo } from "../data/ordersRepo";
import { createPaymentProviderRegistry, resolvePaymentProvider } from "../payments/registry";
import type { PaymentProviderId } from "../payments/types";

async function retryInboxRow(
  db: ReturnType<typeof createDb>,
  rowId: number,
  attemptCount: number,
  code: string,
  increment: (kind: "retried" | "deadLettered") => void,
) {
  const terminal = attemptCount >= 8;
  await db.update(paymentWebhookEvents).set({
    processingStatus: terminal ? "dead_letter" : "retry",
    leaseUntil: null,
    lastErrorCode: code,
    nextAttemptAt: new Date(Date.now() + Math.min(3_600_000, 30_000 * (2 ** Math.min(attemptCount, 7)))),
    processedAt: terminal ? new Date() : null,
  }).where(eq(paymentWebhookEvents.id, rowId));
  increment(terminal ? "deadLettered" : "retried");
}

/** Retry authenticated legacy OPay events after their order becomes visible. */
async function processOpayInboxBatch(db: ReturnType<typeof createDb>, limit = 20) {
  const now = new Date();
  const due = await db.select().from(paymentWebhookEvents).where(and(
    eq(paymentWebhookEvents.provider, "opay"),
    inArray(paymentWebhookEvents.processingStatus, ["pending", "retry", "processing"]),
    lte(paymentWebhookEvents.nextAttemptAt, now),
    or(isNull(paymentWebhookEvents.leaseUntil), lt(paymentWebhookEvents.leaseUntil, now)),
  )).orderBy(asc(paymentWebhookEvents.id)).limit(limit);
  let processed = 0;
  let retried = 0;
  let deadLettered = 0;
  const references = [...new Set(due.map((item) => item.paymentReference).filter((value): value is string => Boolean(value)))];
  const attemptRows = references.length
    ? await db.select().from(paymentAttempts).where(inArray(paymentAttempts.reference, references))
    : [];
  const attemptByReference = new Map(attemptRows.map((attempt) => [attempt.reference, attempt]));
  const orderIds = [...new Set(attemptRows.map((attempt) => attempt.orderId))];
  const orderRows = orderIds.length && references.length
    ? await db.select().from(orders).where(or(inArray(orders.id, orderIds), inArray(orders.reference, references)))
    : orderIds.length
      ? await db.select().from(orders).where(inArray(orders.id, orderIds))
      : references.length
        ? await db.select().from(orders).where(inArray(orders.reference, references))
        : [];
  const orderById = new Map(orderRows.map((order) => [order.id, order]));
  const orderByReference = new Map(orderRows.map((order) => [order.reference, order]));

  for (const item of due) {
    const leaseUntil = new Date(Date.now() + 30_000);
    const [claimed] = await db.update(paymentWebhookEvents).set({
      processingStatus: "processing", attemptCount: item.attemptCount + 1, leaseUntil,
    }).where(and(
      eq(paymentWebhookEvents.id, item.id),
      inArray(paymentWebhookEvents.processingStatus, ["pending", "retry", "processing"]),
      or(isNull(paymentWebhookEvents.leaseUntil), lt(paymentWebhookEvents.leaseUntil, new Date())),
    )).returning();
    if (!claimed) continue;

    const payload = item.payload;
    const reference = payload.reference;
    const amount = payload.amount;
    const currency = payload.currency;
    const status = payload.status;
    const countResult = (kind: "retried" | "deadLettered") => { if (kind === "retried") retried += 1; else deadLettered += 1; };
    if (typeof reference !== "string" || reference !== item.paymentReference
      || typeof amount !== "number" || typeof currency !== "string"
      || (status !== "SUCCESS" && status !== "FAILED" && status !== "PENDING")) {
      await db.update(paymentWebhookEvents).set({
        processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "invalid_opay_payload", processedAt: new Date(),
      }).where(eq(paymentWebhookEvents.id, item.id));
      deadLettered += 1;
      continue;
    }

    try {
      const attempt = attemptByReference.get(reference);
      const order = attempt ? orderById.get(attempt.orderId) : orderByReference.get(reference);
      if (!order) {
        await retryInboxRow(db, item.id, claimed.attemptCount, "order_not_found", countResult);
        continue;
      }
      if (attempt && attempt.provider !== "opay") {
        await db.insert(paymentAuditEvents).values({
          orderId: order.id, paymentAttemptId: attempt.id, provider: "opay",
          eventType: "attempt_provider_mismatch", outcome: "manual_review",
          detail: { reference, attemptProvider: attempt.provider },
        });
        await db.insert(paymentOutbox).values({
          eventKey: "payment-review:opay:" + item.id, eventType: "payment_review_required",
          payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency, reason: "attempt_provider_mismatch" },
        }).onConflictDoNothing();
        await db.update(paymentWebhookEvents).set({
          processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "attempt_provider_mismatch", processedAt: new Date(),
        }).where(eq(paymentWebhookEvents.id, item.id));
        deadLettered += 1;
        continue;
      }
      const expectedAmount = attempt?.amountKobo ?? order.amount;
      const expectedCurrency = attempt?.currency ?? order.currency;
      if (amount !== expectedAmount || currency !== expectedCurrency) {
        await db.insert(paymentAuditEvents).values({
          orderId: order.id, paymentAttemptId: attempt?.id ?? null, provider: "opay",
          eventType: "payment_verification_mismatch", outcome: "manual_review",
          detail: { reference, amountMatches: amount === expectedAmount, currencyMatches: currency === expectedCurrency },
        });
        await db.insert(paymentOutbox).values({
          eventKey: "payment-review:opay:" + item.id,
          eventType: "payment_review_required",
          payload: { orderId: order.id, reference: order.reference, amount, currency, reason: "opay_amount_currency_mismatch" },
        }).onConflictDoNothing();
        await db.update(paymentWebhookEvents).set({
          processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "amount_currency_mismatch", processedAt: new Date(),
        }).where(eq(paymentWebhookEvents.id, item.id));
        deadLettered += 1;
        continue;
      }
      if (status === "SUCCESS" || status === "FAILED") {
        await ordersRepo.applyPaymentResult(db, {
          attemptId: attempt?.id ?? null, orderId: order.id, provider: "opay", reference,
          amountKobo: expectedAmount, currency: expectedCurrency,
          target: status === "SUCCESS" ? "paid" : "failed",
          transactionId: null, providerDomain: null, source: "opay_webhook_retry",
          currentOrderStatus: order.status,
        });
      }
      await db.update(paymentWebhookEvents).set({
        processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: null,
      }).where(eq(paymentWebhookEvents.id, item.id));
      processed += 1;
    } catch {
      await retryInboxRow(db, item.id, claimed.attemptCount, "inbox_processing_error", countResult);
    }
  }
  return { selected: due.length, processed, retried, deadLettered };
}

/** Common durable inbox processor for every registered provider adapter. */
async function processRegisteredProviderInboxBatch(
  db: ReturnType<typeof createDb>, env: Env, providerId: PaymentProviderId, limit = 20,
) {
  const provider = createPaymentProviderRegistry(env).get(providerId);
  if (!provider) return { selected: 0, processed: 0, retried: 0, deadLettered: 0 };
  const now = new Date();
  const due = await db.select().from(paymentWebhookEvents).where(and(
    eq(paymentWebhookEvents.provider, providerId),
    inArray(paymentWebhookEvents.processingStatus, ["pending", "retry", "processing"]),
    lte(paymentWebhookEvents.nextAttemptAt, now),
    or(isNull(paymentWebhookEvents.leaseUntil), lt(paymentWebhookEvents.leaseUntil, now)),
  )).orderBy(asc(paymentWebhookEvents.id)).limit(limit);
  let processed = 0;
  let retried = 0;
  let deadLettered = 0;
  const countResult = (kind: "retried" | "deadLettered") => { if (kind === "retried") retried += 1; else deadLettered += 1; };
  const references = [...new Set(due.map((item) => item.paymentReference).filter((value): value is string => Boolean(value)))];
  const attemptRows = references.length
    ? await db.select().from(paymentAttempts).where(inArray(paymentAttempts.reference, references))
    : [];
  const attemptByReference = new Map(attemptRows.map((attempt) => [attempt.reference, attempt]));
  const orderIds = [...new Set(attemptRows.map((attempt) => attempt.orderId))];
  const orderRows = orderIds.length
    ? await db.select().from(orders).where(inArray(orders.id, orderIds))
    : [];
  const orderById = new Map(orderRows.map((order) => [order.id, order]));

  for (const item of due) {
    const leaseUntil = new Date(Date.now() + 30_000);
    const [claimed] = await db.update(paymentWebhookEvents).set({
      processingStatus: "processing", attemptCount: item.attemptCount + 1, leaseUntil,
    }).where(and(
      eq(paymentWebhookEvents.id, item.id),
      inArray(paymentWebhookEvents.processingStatus, ["pending", "retry", "processing"]),
      or(isNull(paymentWebhookEvents.leaseUntil), lt(paymentWebhookEvents.leaseUntil, new Date())),
    )).returning();
    if (!claimed) continue;

    const retry = (code: string) => retryInboxRow(db, item.id, claimed.attemptCount, code, countResult);
    try {
      const event = provider.parseWebhook(JSON.stringify(item.payload));
      if (!event || event.provider !== providerId || event.eventId !== item.eventId
        || event.reference !== item.paymentReference) {
        await db.update(paymentWebhookEvents).set({
          processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "invalid_event_payload", processedAt: new Date(),
        }).where(eq(paymentWebhookEvents.id, item.id));
        deadLettered += 1;
        continue;
      }
      const attempt = attemptByReference.get(event.reference);
      if (!attempt) {
        await retry("payment_attempt_not_found");
        continue;
      }
      const order = orderById.get(attempt.orderId);
      if (!order) {
        await retry("order_not_found");
        continue;
      }
      if (attempt.provider !== providerId) {
        await db.insert(paymentAuditEvents).values({
          orderId: order.id, paymentAttemptId: attempt.id, provider: providerId,
          eventType: "attempt_provider_mismatch", outcome: "manual_review",
          detail: { reference: event.reference, attemptProvider: attempt.provider },
        });
        await db.insert(paymentOutbox).values({
          eventKey: "payment-review:" + providerId + ":" + item.id, eventType: "payment_review_required",
          payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency, reason: "attempt_provider_mismatch" },
        }).onConflictDoNothing();
        await db.update(paymentWebhookEvents).set({
          processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "attempt_provider_mismatch", processedAt: new Date(),
        }).where(eq(paymentWebhookEvents.id, item.id));
        deadLettered += 1;
        continue;
      }
      const reviewEvent = event.eventType.startsWith("refund.") || event.eventType.startsWith("charge.dispute.");
      if (reviewEvent) {
        await db.insert(paymentAuditEvents).values({
          orderId: order.id, paymentAttemptId: attempt.id, provider: providerId,
          eventType: event.eventType, outcome: "manual_review",
          detail: { reference: event.reference, transactionId: event.transactionId, amountKobo: event.amountKobo, currency: event.currency },
        });
        await db.insert(paymentOutbox).values({
          eventKey: "payment-review:" + providerId + ":" + item.id,
          eventType: "payment_review_required",
          payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency, reason: event.eventType },
        }).onConflictDoNothing();
        await db.update(paymentWebhookEvents).set({
          processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: "operator_review_required",
        }).where(eq(paymentWebhookEvents.id, item.id));
        processed += 1;
        continue;
      }
      if (event.status === "unknown") {
        await db.insert(paymentAuditEvents).values({
          orderId: order.id, paymentAttemptId: attempt.id, provider: providerId,
          eventType: "unsupported_webhook_event", outcome: "ignored",
          detail: { originalEventType: event.eventType, reference: event.reference },
        });
        await db.update(paymentWebhookEvents).set({
          processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: null,
        }).where(eq(paymentWebhookEvents.id, item.id));
        processed += 1;
        continue;
      }
      const verified = await provider.verify(event.reference);
      const matches = verified.provider === providerId
        && verified.reference === attempt.reference
        && verified.amountKobo === attempt.amountKobo
        && verified.currency === attempt.currency
        && attempt.amountKobo === order.amount
        && attempt.currency === order.currency
        && (providerId !== "paystack" || !env.PAYSTACK_EXPECTED_DOMAIN || verified.providerDomain === env.PAYSTACK_EXPECTED_DOMAIN);
      if (!matches) {
        await db.insert(paymentAuditEvents).values({
          orderId: order.id, paymentAttemptId: attempt.id, provider: providerId,
          eventType: "payment_verification_mismatch", outcome: "manual_review",
          detail: { referenceMatches: verified.reference === attempt.reference,
            amountMatches: verified.amountKobo === attempt.amountKobo, currencyMatches: verified.currency === attempt.currency },
        });
        await db.insert(paymentOutbox).values({
          eventKey: "payment-review:" + providerId + ":" + item.id,
          eventType: "payment_review_required",
          payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency, reason: "provider_verification_mismatch" },
        }).onConflictDoNothing();
        await db.update(paymentWebhookEvents).set({
          processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "verification_mismatch", processedAt: new Date(),
        }).where(eq(paymentWebhookEvents.id, item.id));
        deadLettered += 1;
        continue;
      }
      if (verified.status !== "success" && verified.status !== "failed") {
        await retry("provider_status_not_terminal");
        continue;
      }
      await ordersRepo.applyPaymentResult(db, {
        attemptId: attempt.id, orderId: order.id, provider: providerId,
        reference: verified.reference, amountKobo: verified.amountKobo, currency: verified.currency,
        target: verified.status === "success" ? "paid" : "failed",
        transactionId: verified.transactionId, providerDomain: verified.providerDomain,
        source: providerId + "_webhook_retry", currentOrderStatus: order.status,
      });
      await db.update(paymentWebhookEvents).set({
        processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: null,
      }).where(eq(paymentWebhookEvents.id, item.id));
      processed += 1;
    } catch {
      await retry("inbox_processing_error");
    }
  }
  return { selected: due.length, processed, retried, deadLettered };
}

export const paymentsRoute = new Hono<{ Bindings: Env }>();

// §5.8 — always return 200 to OPay even on a bad signature/mismatch, so it
// doesn't retry-storm us. The *order* only changes on a clean, verified match.
paymentsRoute.post("/opay-callback", async (c) => {
  const rawBody = await c.req.text();
  if (rawBody.length > 256 * 1024) return c.json({ error: "Payload too large" }, 413);
  const signature = c.req.header("x-opay-signature");
  const db = createDb(c.env.DATABASE_URL);

  const outcome = await paymentService.handleWebhook(db, c.env, rawBody, signature ?? null);

  switch (outcome.kind) {
    case "ignored_bad_signature":
      console.log(JSON.stringify({ event: "payment_webhook_bad_signature" }));
      return c.json({ received: true });
    case "invalid_event":
      return c.json({ received: false, error: "Invalid webhook payload" }, 400);
    case "order_not_found":
      console.log(JSON.stringify({ event: "payment_webhook_order_not_found" }));
      return c.json({ received: true });
    case "mismatch_flagged":
      console.log(JSON.stringify({
        event: "payment_amount_mismatch_flagged", reference: outcome.order.reference,
      }));
      return c.json({ received: true });
    case "applied":
      console.log(JSON.stringify({
        event: "payment_webhook_verified", reference: outcome.order.reference, status: outcome.order.status,
      }));
      return c.json({ received: true });
    case "no_op":
      return c.json({ received: true });
  }
});

/**
 * Paystack webhook ingress. The raw request body is signature-checked before parsing,
 * then durably inserted before any acknowledgement. Provider verification is performed
 * server-to-server; webhook fields and browser redirects are never payment authority.
 */
paymentsRoute.post("/paystack-webhook", async (c) => {
  const rawBody = await c.req.text();
  if (rawBody.length > 256 * 1024) return c.json({ error: "Payload too large" }, 413);

  const provider = resolvePaymentProvider({
    ...c.env,
    PAYMENT_DEFAULT_PROVIDER: "paystack",
    PAYMENT_ENABLED_PROVIDERS: "paystack",
  });
  const signature = await provider.verifyWebhook(rawBody, c.req.raw.headers, c.env);
  if (!signature.valid) return c.json({ error: "Invalid webhook signature" }, 401);

  const event = provider.parseWebhook(rawBody);
  if (!event) return c.json({ error: "Invalid webhook payload" }, 400);

  const db = createDb(c.env.DATABASE_URL);
  // UNIQUE(provider,event_id) is the deduplication authority. A duplicate is safe to ack
  // because the original event was durably accepted before its first acknowledgement.
  const [accepted] = await db.insert(paymentWebhookEvents).values({
    provider: "paystack",
    eventId: event.eventId,
    eventType: event.eventType,
    paymentReference: event.reference,
    payload: JSON.parse(rawBody) as Record<string, unknown>,
    signatureVersion: signature.signatureVersion ?? "unknown",
    processingStatus: "processing",
    leaseUntil: new Date(Date.now() + 30_000),
  }).onConflictDoNothing().returning();
  if (!accepted) return c.json({ received: true, duplicate: true });

  try {
    const [attempt] = await db.select().from(paymentAttempts)
      .where(eq(paymentAttempts.reference, event.reference)).limit(1);
    if (!attempt) {
      await db.update(paymentWebhookEvents).set({
        processingStatus: "retry", leaseUntil: null, lastErrorCode: "payment_attempt_not_found",
        nextAttemptAt: new Date(Date.now() + 60_000),
      }).where(eq(paymentWebhookEvents.id, accepted.id));
      return c.json({ received: true, queued: true });
    }
    const order = await ordersRepo.findById(db, attempt.orderId);
    if (!order) {
      await db.update(paymentWebhookEvents).set({
        processingStatus: "retry", leaseUntil: null, lastErrorCode: "order_not_found",
        nextAttemptAt: new Date(Date.now() + 60_000),
      }).where(eq(paymentWebhookEvents.id, accepted.id));
      return c.json({ received: true, queued: true });
    }
    if (attempt.provider !== "paystack") {
      await db.insert(paymentAuditEvents).values({
        orderId: order.id, provider: "paystack",
        eventType: "payment_attempt_provider_mismatch", outcome: "manual_review",
        detail: { reference: event.reference, attemptFound: Boolean(attempt) },
      });
      await db.update(paymentWebhookEvents).set({ processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "payment_attempt_not_pinned_to_paystack", processedAt: new Date() })
        .where(eq(paymentWebhookEvents.id, accepted.id));
      return c.json({ received: true, reviewRequired: true });
    }
    if (order.paymentMethod !== "pay_now" || !order.customerEmail) {
      await db.update(paymentWebhookEvents).set({
        processingStatus: "dead_letter",
        leaseUntil: null,
        lastErrorCode: "provider_not_expected_for_order",
        processedAt: new Date(),
      }).where(eq(paymentWebhookEvents.id, accepted.id));
      return c.json({ received: true, reviewRequired: true });
    }

    if (event.eventType.startsWith("refund.") || event.eventType.startsWith("charge.dispute.")) {
      await db.insert(paymentAuditEvents).values({
        orderId: order.id, paymentAttemptId: attempt.id, provider: "paystack",
        eventType: event.eventType, outcome: "manual_review",
        detail: { reference: event.reference, transactionId: event.transactionId, amountKobo: event.amountKobo, currency: event.currency },
      });
      await db.insert(paymentOutbox).values({
        eventKey: "payment-review:paystack:" + accepted.id,
        eventType: "payment_review_required",
        payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency, reason: event.eventType },
      }).onConflictDoNothing();
      await db.update(paymentWebhookEvents).set({
        processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: "operator_review_required",
      }).where(eq(paymentWebhookEvents.id, accepted.id));
      return c.json({ received: true, reviewRequired: true });
    }
    if (event.eventType !== "charge.success" && event.eventType !== "charge.failed") {
      await db.insert(paymentAuditEvents).values({
        orderId: order.id, paymentAttemptId: attempt.id, provider: "paystack",
        eventType: "unsupported_webhook_event", outcome: "ignored",
        detail: { originalEventType: event.eventType, reference: event.reference },
      });
      await db.update(paymentWebhookEvents).set({
        processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: null,
      }).where(eq(paymentWebhookEvents.id, accepted.id));
      return c.json({ received: true });
    }
    const verified = await provider.verify(event.reference);
    const matches = verified.provider === "paystack"
      && verified.reference === attempt.reference
      && verified.amountKobo === attempt.amountKobo
      && verified.currency === attempt.currency
      && attempt.amountKobo === order.amount
      && attempt.currency === order.currency
      && (!c.env.PAYSTACK_EXPECTED_DOMAIN || verified.providerDomain === c.env.PAYSTACK_EXPECTED_DOMAIN);

    if (!matches) {
      await db.insert(paymentAuditEvents).values({
        orderId: order.id, paymentAttemptId: attempt.id, provider: "paystack",
        eventType: "payment_verification_mismatch", outcome: "manual_review",
        detail: { reference: event.reference, amountMatches: verified.amountKobo === attempt.amountKobo,
          currencyMatches: verified.currency === attempt.currency, referenceMatches: verified.reference === attempt.reference },
      });
      await db.insert(paymentOutbox).values({
        eventKey: "payment-review:paystack:" + accepted.id,
        eventType: "payment_review_required",
        payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency, reason: "paystack_verification_mismatch" },
      }).onConflictDoNothing();
      await db.update(paymentWebhookEvents).set({
        processingStatus: "dead_letter", leaseUntil: null, lastErrorCode: "verification_mismatch",
        processedAt: new Date(),
      }).where(eq(paymentWebhookEvents.id, accepted.id));
      return c.json({ received: true, reviewRequired: true });
    }

    if (verified.status === "success" || verified.status === "failed") {
      const target = verified.status === "success" ? "paid" : "failed";
      await ordersRepo.applyPaymentResult(db, {
        attemptId: attempt.id,
        orderId: order.id,
        provider: "paystack",
        reference: verified.reference,
        amountKobo: verified.amountKobo,
        currency: verified.currency,
        target,
        transactionId: verified.transactionId,
        providerDomain: verified.providerDomain,
        source: "paystack_webhook",
        currentOrderStatus: order.status,
      });
    }

    if (verified.status !== "success" && verified.status !== "failed") {
      await db.update(paymentWebhookEvents).set({
        processingStatus: "retry", leaseUntil: null, lastErrorCode: "provider_status_not_terminal",
        nextAttemptAt: new Date(Date.now() + 60_000),
      }).where(eq(paymentWebhookEvents.id, accepted.id));
      return c.json({ received: true, queued: true });
    }

    await db.update(paymentWebhookEvents).set({
      processingStatus: "processed", leaseUntil: null, processedAt: new Date(), lastErrorCode: null,
    }).where(eq(paymentWebhookEvents.id, accepted.id));
    return c.json({ received: true });
  } catch (error) {
    await db.update(paymentWebhookEvents).set({
      processingStatus: "retry",
      leaseUntil: null,
      attemptCount: 1,
      lastErrorCode: "processing_error",
      nextAttemptAt: new Date(Date.now() + 60_000),
    }).where(eq(paymentWebhookEvents.id, accepted.id));
    throw error;
  }
});

/** A retry is allowed only after the previous attempt is terminally failed/cancelled. */
paymentsRoute.post("/paystack/retry", async (c) => {
  const contentLength = Number(c.req.header("content-length") ?? "0");
  if (contentLength > 4096) return c.json({ error: "Request too large" }, 413);
  let body: unknown;
  try {
    const raw = await c.req.text();
    if (raw.length > 4096) return c.json({ error: "Request too large" }, 413);
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid request" }, 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return c.json({ error: "Invalid request" }, 400);
  }
  const input = body as Record<string, unknown>;
  const reference = typeof input.reference === "string" ? input.reference.trim() : "";
  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(reference) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return c.json({ error: "Invalid order details" }, 400);
  }
  if ((c.env.PAYMENT_DEFAULT_PROVIDER ?? "paystack").trim().toLowerCase() !== "paystack") {
    return c.json({ error: "Paystack retries are not enabled" }, 409);
  }

  const db = createDb(c.env.DATABASE_URL);
  const order = await ordersRepo.findByReference(db, reference);
  // The reference and email must both match. Do not disclose whether either one was correct.
  if (!order || !order.customerEmail || order.customerEmail.trim().toLowerCase() !== email) {
    return c.json({ error: "Order not found" }, 404);
  }
  if (order.paymentMethod !== "pay_now" || (order.status !== "failed" && order.status !== "awaiting_payment")) {
    return c.json({ error: "This order cannot be retried" }, 409);
  }
  const [latest] = await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, order.id)).orderBy(desc(paymentAttempts.id)).limit(1);
  if (!latest || (latest.status !== "failed" && latest.status !== "cancelled")) {
    return c.json({ error: "The previous payment is not confirmed as failed yet" }, 409);
  }
  const checkoutUrl = await paymentService.createRetryCheckout(db, c.env, order);
  if (!checkoutUrl) return c.json({ error: "Payment status is still being verified. Please retry shortly." }, 409);
  const [newAttempt] = await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, order.id)).orderBy(desc(paymentAttempts.id)).limit(1);
  if (!newAttempt) {
    return c.json({ error: "Payment initialization is still being confirmed" }, 409);
  }
  return c.json({ checkoutUrl, paymentReference: newAttempt.reference, orderReference: order.reference });
});

// The browser callback is only a prompt to verify. No query-string status is trusted.
paymentsRoute.get("/paystack/callback", async (c) => {
  const reference = c.req.query("reference") ?? "";
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(reference)) return c.json({ error: "Invalid reference" }, 400);
  const db = createDb(c.env.DATABASE_URL);
  const [attempt] = await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.reference, reference)).limit(1);
  if (!attempt || attempt.provider !== "paystack") {
    return c.json({ error: "Payment attempt not found" }, 404);
  }
  const order = await ordersRepo.findById(db, attempt.orderId);
  if (!order) return c.json({ error: "Order not found" }, 404);
  if (order.paymentMethod !== "pay_now" || !order.customerEmail) {
    return c.json({ error: "No Paystack payment is associated with this order" }, 409);
  }
  const provider = resolvePaymentProvider({
    ...c.env,
    PAYMENT_DEFAULT_PROVIDER: "paystack",
    PAYMENT_ENABLED_PROVIDERS: "paystack",
  });
  const verified = await provider.verify(reference);
  if (verified.provider !== "paystack" || verified.reference !== attempt.reference || verified.amountKobo !== attempt.amountKobo
    || verified.currency !== attempt.currency || attempt.amountKobo !== order.amount
    || attempt.currency !== order.currency
    || (c.env.PAYSTACK_EXPECTED_DOMAIN && verified.providerDomain !== c.env.PAYSTACK_EXPECTED_DOMAIN)) {
    await db.insert(paymentAuditEvents).values({
      orderId: order.id, paymentAttemptId: attempt.id, provider: "paystack",
      eventType: "callback_verification_mismatch", outcome: "manual_review",
      detail: { referenceMatches: verified.reference === attempt.reference,
        amountMatches: verified.amountKobo === attempt.amountKobo,
        currencyMatches: verified.currency === attempt.currency },
    });
    await db.insert(paymentOutbox).values({
      eventKey: "payment-review:callback:" + attempt.id,
      eventType: "payment_review_required",
      payload: { orderId: order.id, reference: order.reference, amount: order.amount, currency: order.currency, reason: "callback_verification_mismatch" },
    }).onConflictDoNothing();
    return c.json({ paymentStatus: "review_required" }, 409);
  }
  if (verified.status === "success" || verified.status === "failed") {
    const target = verified.status === "success" ? "paid" : "failed";
    await ordersRepo.applyPaymentResult(db, {
      attemptId: attempt.id,
      orderId: order.id,
      provider: "paystack",
      reference: verified.reference,
      amountKobo: verified.amountKobo,
      currency: verified.currency,
      target,
      transactionId: verified.transactionId,
      providerDomain: verified.providerDomain,
      source: "paystack_callback_verify",
      currentOrderStatus: order.status,
    });
  }
  const destination = new URL("/thank-you.html", c.env.SITE_URL);
  destination.searchParams.set("reference", order.reference);
  return c.redirect(destination.toString(), 303);
});

/** Public, read-only status projection. A reference can reveal only its own payment state,
 * never customer details. It does not accept a client-supplied status or mutate payment state. */
paymentsRoute.get("/payment-status/:reference", async (c) => {
  const reference = c.req.param("reference") ?? "";
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(reference)) return c.json({ error: "Invalid reference" }, 400);
  const db = createDb(c.env.DATABASE_URL);
  const order = await ordersRepo.findByReference(db, reference);
  if (!order) return c.json({ error: "Order not found" }, 404);
  const attempts = await db.select({ status: paymentAttempts.status }).from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, order.id)).orderBy(desc(paymentAttempts.id)).limit(10);
  const latestAttempt = attempts[0];
  const paymentStatus = attempts.some((attempt) => attempt.status === "succeeded")
    || order.status === "paid" || order.status === "delivered"
    ? "success"
    : latestAttempt && ["pending", "unknown", "initializing", "created"].includes(latestAttempt.status)
      ? "pending"
      : latestAttempt?.status === "failed" || latestAttempt?.status === "cancelled" || order.status === "failed"
        ? "failed" : "pending";
  return c.json({ reference: order.reference, paymentStatus, orderStatus: order.status, updatedAt: order.updatedAt.toISOString() }, 200, { "Cache-Control": "no-store" });
});
/** One cron entry point for all bounded payment recovery queues. */
paymentsRoute.post("/process-payment-jobs", async (c) => {
  const secret = c.req.header("x-cron-secret");
  if (!secretMatches(secret, c.env.RECONCILE_CRON_SECRET)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const db = createDb(c.env.DATABASE_URL);
  const opayInbox = await processOpayInboxBatch(db, 20);
  const registry = createPaymentProviderRegistry(c.env);
  const enabledProviders = (c.env.PAYMENT_ENABLED_PROVIDERS ?? "").split(",").map((value) => value.trim().toLowerCase());
  const providerInboxes: Array<{ provider: string; result: { selected: number; processed: number; retried: number; deadLettered: number } }> = [];
  for (const providerId of enabledProviders) {
    if (registry.has(providerId as PaymentProviderId)) {
      providerInboxes.push({
        provider: providerId,
        result: await processRegisteredProviderInboxBatch(db, c.env, providerId as PaymentProviderId, 20),
      });
    }
  }
  const reconciliation = await paymentService.reconcilePending(db, c.env);
  const outbox = await paymentService.processOutbox(db, 20);
  return c.json({ opayInbox, providerInboxes, reconciliation, outbox });
});

paymentsRoute.post("/process-payment-outbox", async (c) => {
  const secret = c.req.header("x-cron-secret");
  if (!secretMatches(secret, c.env.RECONCILE_CRON_SECRET)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const db = createDb(c.env.DATABASE_URL);
  return c.json(await paymentService.processOutbox(db, 20));
});

paymentsRoute.post("/process-webhook-inbox", async (c) => {
  const secret = c.req.header("x-cron-secret");
  if (!secretMatches(secret, c.env.RECONCILE_CRON_SECRET)) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const db = createDb(c.env.DATABASE_URL);
  return c.json(await processRegisteredProviderInboxBatch(db, c.env, "paystack", 20));
});

// cron-job.org hits this every 5 minutes with a shared secret header — not a
// public route, and not a Workers Cron Trigger (per the stack table in §1).
paymentsRoute.post("/reconcile-pending", async (c) => {
  const secret = c.req.header("x-cron-secret");
  if (!secretMatches(secret, c.env.RECONCILE_CRON_SECRET)) {
    return c.json({ error: "Unauthorized" }, 401);
  }

  const db = createDb(c.env.DATABASE_URL);
  const result = await paymentService.reconcilePending(db, c.env);

  if (result.repaired.length > 0) {
    console.log(JSON.stringify({ event: "reconcile_repaired", orderIds: result.repaired }));
  }
  for (const alert of result.alerts) {
    console.log(JSON.stringify({ event: "reconcile_alert_queued", ...alert }));
  }

  return c.json(result);
});