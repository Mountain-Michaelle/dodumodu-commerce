import { and, eq, inArray, isNull, lt, or } from "drizzle-orm";
import type { Db } from "../db";
import type { Env } from "../env";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { opayClient, type OpayWebhookPayload } from "../external/opayClient";
import { createPaymentProviderRegistry } from "../payments/registry";
import { PaymentProviderError } from "../payments/types";
import { paymentAttempts } from "../schema";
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

export type CheckoutSubject = Pick<OrderRow, "id" | "idempotencyKey" | "reference" | "amount" | "currency" | "customerEmail">;

/**
 * Creates or resumes the single active attempt for an order. The provider and
 * money snapshot are written before any network request and are never changed.
 * A lease prevents simultaneous retries from initializing the same reference.
 */
async function createOrResumeCheckout(db: Db, env: Env, order: CheckoutSubject): Promise<string | undefined> {
  let [attempt] = await db.select().from(paymentAttempts)
    .where(eq(paymentAttempts.orderId, order.id)).orderBy(paymentAttempts.id).limit(1);

  if (!attempt) {
    const providerId = (env.PAYMENT_DEFAULT_PROVIDER ?? "opay").trim().toLowerCase();
    if (!/^(paystack|opay)$/.test(providerId)) {
      throw new PaymentProviderError("The configured payment provider is not available for checkout.", "not_configured", false);
    }
    const enabled = (env.PAYMENT_ENABLED_PROVIDERS ?? "").split(",").map((value) => value.trim().toLowerCase());
    if (!enabled.includes(providerId)) {
      throw new PaymentProviderError("The configured payment provider is not enabled.", "not_configured", false);
    }
    if (providerId === "paystack" && !order.customerEmail) {
      throw new PaymentProviderError("A customer email is required for online payment.", "invalid_response", false);
    }
    const now = new Date();
    const [created] = await db.insert(paymentAttempts).values({
      orderId: order.id,
      provider: providerId,
      reference: order.reference,
      idempotencyKey: order.idempotencyKey,
      amountKobo: order.amount,
      currency: order.currency,
      status: "initializing",
      initializationLeaseUntil: new Date(now.getTime() + INITIALIZATION_LEASE_MS),
    }).onConflictDoNothing().returning();
    attempt = created ?? (await db.select().from(paymentAttempts)
      .where(eq(paymentAttempts.orderId, order.id)).orderBy(paymentAttempts.id).limit(1))[0];
    if (!attempt) {
      throw new PaymentProviderError("The payment attempt could not be reserved. Please retry.", "http_error", true);
    }
  }

  // A persisted attempt is immutable: do not silently change its amount,
  // currency, reference, or provider when configuration changes later.
  if (attempt.reference !== order.reference || attempt.amountKobo !== order.amount || attempt.currency !== order.currency) {
    throw new PaymentProviderError("The stored payment attempt does not match this order. Manual review is required.", "mismatch", false);
  }
  if (attempt.status === "succeeded" || attempt.status === "failed" || attempt.status === "cancelled" || attempt.status === "overpaid") {
    return undefined;
  }
  if (attempt.status === "pending" && attempt.checkoutUrl) return attempt.checkoutUrl;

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
    await db.update(paymentAttempts).set({
      status: "unknown",
      initializationLeaseUntil: null,
      failureCode: error instanceof PaymentProviderError ? error.code : "initialization_error",
      updatedAt: new Date(),
    }).where(eq(paymentAttempts.id, attempt.id)).catch(() => undefined);
    throw error;
  }
}

export const paymentService = {
  async createCheckout(db: Db, env: Env, order: CheckoutSubject): Promise<string | undefined> {
    return createOrResumeCheckout(db, env, order);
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
    const order = await ordersRepo.findByReference(db, payload.reference);
    if (!order) return { kind: "order_not_found" };

    const [attempt] = await db.select().from(paymentAttempts)
      .where(eq(paymentAttempts.reference, order.reference)).limit(1);
    // Before the attempt ledger was deployed, existing OPay orders have no
    // attempt row. They remain verifiable through the historical OPay route.
    if (attempt && attempt.provider !== "opay") return { kind: "no_op", order };

    if (payload.amount !== order.amount || payload.currency !== order.currency) {
      return { kind: "mismatch_flagged", order };
    }
    if (payload.status !== "SUCCESS" && payload.status !== "FAILED") return { kind: "no_op", order };

    const toStatus = payload.status === "SUCCESS" ? "paid" : "failed";
    const { applied, order: updated } = await ordersRepo.applyStatusTransition(
      db, order.id, "awaiting_payment", toStatus, "webhook",
    );
    if (attempt) {
      await db.update(paymentAttempts).set({
        status: toStatus === "paid" ? "succeeded" : "failed",
        lastVerifiedAt: new Date(),
        succeededAt: toStatus === "paid" ? new Date() : null,
        updatedAt: new Date(),
      }).where(eq(paymentAttempts.id, attempt.id));
    }
    if (applied) {
      try {
        await notificationService.createForAdmins(db, {
          type: toStatus === "paid" ? "payment_succeeded" : "payment_failed",
          title: toStatus === "paid" ? "Payment received" : "Payment failed",
          body: `${order.reference} - ${order.amount} NGN`,
          href: `/orders/${order.id}`,
          dedupeKey: `payment-${order.id}-${toStatus}`,
        });
      } catch (err) {
        console.error(JSON.stringify({
          event: "notification_create_failed",
          notificationType: toStatus === "paid" ? "payment_succeeded" : "payment_failed",
          orderId: order.id,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    }
    return applied ? { kind: "applied", order: updated! } : { kind: "no_op", order: updated ?? order };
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
          const opayStatus = await opayClient.getPaymentStatus(env, order.reference);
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
                : verified.status === "failed" ? "failed" : attempt.status,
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
          try {
            await notificationService.createForAdmins(db, {
              type: toStatus === "paid" ? "payment_succeeded" : "payment_failed",
              title: toStatus === "paid" ? "Payment received" : "Payment failed",
              body: `${order.reference} - reconciled ${order.amount} NGN`,
              href: `/orders/${order.id}`,
              dedupeKey: `payment-reconcile-${order.id}-${toStatus}`,
            });
          } catch (err) {
            console.error(JSON.stringify({
              event: "notification_create_failed",
              notificationType: toStatus === "paid" ? "payment_succeeded" : "payment_failed",
              orderId: order.id,
              error: err instanceof Error ? err.message : String(err),
            }));
          }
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
