// The cart, server side. Two jobs:
//
//   quote()    what a cart costs, line by line. Pure reads. The browser keeps only {slug, package, quantity}; every name, image, price
//              and total on the cart page comes from here, computed with the same functions an order uses.
//   checkout() ONE Paystack payment for the whole cart. Behind it each product is an ordinary order (own row, status history,
//              notification, admin screen, payment attempt) tied together by a cart_checkouts row. Paystack is told only the cart's
//              reference and total; settlement then applies that single verified payment to every order through the same
//              apply_payment_result function a single order uses, so no payment rule is duplicated or loosened.
//
// Nothing here changes how an ordinary order is created or paid. The only touch points in existing code are two optional
// parameters of orderService.createOrder (skipPayment, cartCheckoutId) and a branch for "ddmc-" references in the webhook inbox.
import { and, asc, desc, eq, gt, inArray, lt } from "drizzle-orm";
import type { Db } from "../db";
import type { Env } from "../env";
import { cartCheckouts, orders, paymentAttempts } from "../schema";
import { productsRepo } from "../data/productsRepo";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { orderService, priceLine, InvalidQuantityError, PackageNotFoundError } from "./orderService";
import { resolvePaymentProvider } from "../payments/registry";
import { PaymentProviderError } from "../payments/types";
import { resolveCheckoutEmail } from "../payments/checkoutEmail";
import { recordPaymentEvent } from "./paymentAudit";
import type { CartCheckoutInput, CartItemInput } from "../validation/cartSchema";
import { logError } from "../shared/logger";

export const CART_REF_PREFIX = "ddmc-";
export const isCartReference = (ref: string) => /^ddmc-[a-f0-9]{15}$/i.test(ref);
const newCartReference = () => `${CART_REF_PREFIX}${crypto.randomUUID().replaceAll("-", "").slice(0, 15)}`;
/** A cart older than this with no payment is not reconciled (and cannot be opened again): the customer starts a new one. */
const RECONCILE_AFTER_MINUTES = 10;
/** Unpaid cart payments one phone may have opened in the last hour. A person never needs more; a script does. */
const OPEN_CARTS_PER_PHONE_PER_HOUR = 4;

export class CartError extends Error {
  constructor(public code: string, message: string, public status = 400, public detail?: unknown) { super(message); }
}

export type QuoteLine = {
  slug: string; packageId: string; quantity: number;
  available: boolean;
  name?: string; href?: string; image?: { key: string } | null;
  packageLabel?: string; packages?: Array<{ id: string; label: string; price: number }>;
  subtotal?: number; discountAmount?: number; amount?: number;
};
export type Quote = { lines: QuoteLine[]; subtotal: number; discountAmount: number; total: number; currency: "NGN"; allAvailable: boolean };

/** The same product+package asked for twice is one line: quantities add up (the cart store already does this; the server does not trust it). */
function mergeItems(items: CartItemInput[]): CartItemInput[] {
  const out: CartItemInput[] = [];
  for (const item of items) {
    const same = out.find((o) => o.slug === item.slug && (o.packageId ?? "") === (item.packageId ?? ""));
    if (same) same.quantity += item.quantity; else out.push({ ...item });
  }
  return out;
}

type Priced = {
  line: QuoteLine;
  product: NonNullable<Awaited<ReturnType<typeof productsRepo.findBySlug>>> | null;
  amount: number;
  packageId: string | null;
};

async function priceOne(db: Db, env: Env, item: CartItemInput): Promise<Priced> {
  const base: QuoteLine = { slug: item.slug, packageId: item.packageId ?? "", quantity: item.quantity, available: false };
  const product = await productsRepo.findBySlug(db, item.slug);
  if (!product) return { line: base, product: null, amount: 0, packageId: null };
  const options = (Array.isArray(product.packageOptions) ? product.packageOptions : []) as Array<{ id: string; label: string; price?: number; quantity?: number }>;
  // A packaged product with no (or an unknown) package in the request is priced as its first package and SAYS so (packageId is returned),
  // so a stale cart repairs itself instead of failing. Without packages the id is empty.
  const chosen = options.length ? (options.find((o) => o.id === item.packageId) ?? options[0]) : null;
  let priced;
  try {
    priced = await priceLine(db, env, product, { packageId: chosen?.id ?? null, quantity: item.quantity });
  } catch (err) {
    if (err instanceof InvalidQuantityError || err instanceof PackageNotFoundError) return { line: { ...base, name: product.name, href: `/${product.slug}/` }, product, amount: 0, packageId: null };
    throw err;
  }
  const [image] = await productsRepo.imagesForProduct(db, product.id);
  const line: QuoteLine = {
    slug: product.slug, packageId: chosen?.id ?? "", quantity: item.quantity, available: true,
    name: product.name, href: `/${product.slug}/`, image: image ? { key: image.r2Key } : null,
    packageLabel: chosen?.label ?? "",
    packages: options.map((o) => ({ id: o.id, label: o.label, price: o.price ?? product.price })),
    subtotal: priced.subtotal, discountAmount: priced.discountAmount, amount: priced.amount,
  };
  return { line, product, amount: priced.amount, packageId: chosen?.id ?? null };
}

async function priceAll(db: Db, env: Env, items: CartItemInput[]): Promise<{ priced: Priced[]; quote: Quote }> {
  const priced = await Promise.all(mergeItems(items).map((i) => priceOne(db, env, i)));
  const lines = priced.map((p) => p.line);
  const ok = lines.filter((l) => l.available);
  return {
    priced,
    quote: {
      lines,
      subtotal: ok.reduce((n, l) => n + (l.subtotal ?? 0), 0),
      discountAmount: ok.reduce((n, l) => n + (l.discountAmount ?? 0), 0),
      total: ok.reduce((n, l) => n + (l.amount ?? 0), 0),
      currency: "NGN",
      allAvailable: ok.length === lines.length,
    },
  };
}

export type CheckoutContext = { ip: string | null; deviceId: string | null; clientKind: string | null; botCheck: "verified" | "unverified" | "missing" | "failed" | "off"; riskFlags: string[] };

export const cartService = {
  async quote(db: Db, env: Env, items: CartItemInput[]): Promise<Quote> {
    return (await priceAll(db, env, items)).quote;
  },

  /** Opens ONE payment for the cart. Returns where the customer pays. A repeat of the same idempotency key returns the same payment. */
  async checkout(db: Db, env: Env, input: CartCheckoutInput, ctx: CheckoutContext): Promise<{ reference: string; checkoutUrl: string; amount: number; orderReferences: string[] }> {
    const [existing] = await db.select().from(cartCheckouts).where(eq(cartCheckouts.idempotencyKey, input.idempotencyKey)).limit(1);
    if (existing) {
      if (existing.status === "awaiting_payment" && existing.checkoutUrl) {
        const kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, existing.id)).orderBy(asc(orders.id));
        return { reference: existing.reference, checkoutUrl: existing.checkoutUrl, amount: existing.amountKobo, orderReferences: kids.map((k) => k.reference) };
      }
      if (existing.status === "paid") throw new CartError("already_paid", "This cart has already been paid.", 409, { reference: existing.reference });
      throw new CartError("attempt_closed", "That payment attempt is closed. Please try again.", 409);
    }

    // Throttle by phone: unpaid cart payments opened in the last hour (bounded work for anyone who scripts the form).
    const hourAgo = new Date(Date.now() - 3_600_000);
    const recent = await db.select({ id: cartCheckouts.id }).from(cartCheckouts)
      .where(and(eq(cartCheckouts.phone, input.phone), eq(cartCheckouts.status, "awaiting_payment"), gt(cartCheckouts.createdAt, hourAgo))).limit(OPEN_CARTS_PER_PHONE_PER_HOUR + 1);
    if (recent.length > OPEN_CARTS_PER_PHONE_PER_HOUR) throw new CartError("too_many_open", "You have several unpaid carts open. Please finish or wait before starting another.", 429);

    const provider = (() => {
      try { return resolvePaymentProvider({ ...env, PAYMENT_DEFAULT_PROVIDER: "paystack", PAYMENT_ENABLED_PROVIDERS: env.PAYMENT_ENABLED_PROVIDERS || "paystack" }); }
      catch { throw new CartError("payment_unavailable", "Online payment is not available right now. Please try again shortly.", 503); }
    })();

    const { priced, quote } = await priceAll(db, env, input.items);
    if (!quote.allAvailable) throw new CartError("cart_changed", "Some items in your cart are no longer available.", 409, quote);
    if (quote.total <= 0) throw new CartError("empty", "Your cart is empty.", 400);

    const reference = newCartReference();
    let cart: typeof cartCheckouts.$inferSelect;
    try {
      [cart] = await db.insert(cartCheckouts).values({
        reference, idempotencyKey: input.idempotencyKey, provider: provider.id, amountKobo: quote.total, currency: "NGN", status: "creating", phone: input.phone,
      }).returning();
    } catch (err) {
      // A concurrent twin of the same request won the unique key: ask the customer to retry, nothing was created twice.
      const [twin] = await db.select().from(cartCheckouts).where(eq(cartCheckouts.idempotencyKey, input.idempotencyKey)).limit(1);
      if (twin) throw new CartError("in_progress", "Your payment is being prepared. Please try again in a moment.", 409);
      throw err;
    }

    const children: OrderRow[] = [];
    const failCart = async (why: string) => {
      await db.update(cartCheckouts).set({ status: "failed", updatedAt: new Date() }).where(eq(cartCheckouts.id, cart.id)).catch(() => undefined);
      for (const child of children) {
        await ordersRepo.applyStatusTransition(db, child.id, "awaiting_payment", "failed", "system", why).catch(() => undefined);
      }
    };

    try {
      for (let i = 0; i < priced.length; i++) {
        const p = priced[i];
        const { order } = await orderService.createOrder(db, env, {
          idempotencyKey: `${input.idempotencyKey}:c${i}`,
          turnstileToken: "", checkSignal: input.checkSignal,
          productId: p.product!.id, packageId: p.packageId ?? undefined, quantity: p.line.quantity,
          customerName: input.customerName, customerEmail: input.customerEmail, phone: input.phone,
          address: input.address, state: input.state, deliveryDate: input.deliveryDate,
          paymentMethod: "pay_now", questionNotes: `Cart payment ${reference}`,
        }, {
          skipPayment: true, cartCheckoutId: cart.id,
          ip: ctx.ip, deviceId: ctx.deviceId, clientKind: ctx.clientKind, botCheck: ctx.botCheck, riskFlags: ctx.riskFlags,
        });
        children.push(order);
        // Each order's own attempt, in the same snapshot form a single order has. Its reference is the order's and is NEVER sent to the
        // provider: the cart's reference is. Settlement (below) resolves a payment to these attempts.
        await ordersRepo.reservePaymentAttempt(db, {
          orderId: order.id, provider: provider.id, reference: order.reference, idempotencyKey: order.idempotencyKey,
          amountKobo: order.amount, currency: order.currency, retry: false, readBack: false,
        });
      }
      const total = children.reduce((n, c) => n + c.amount, 0);
      if (total !== quote.total) throw new CartError("price_changed", "A price changed while your cart was being prepared. Please review it and try again.", 409);

      const siteUrl = (env.SITE_URL ?? "").replace(/\/+$/, "");
      const initialized = await provider.initialize({
        reference, amountKobo: total, currency: "NGN",
        customerEmail: resolveCheckoutEmail(reference, env),
        metadata: { cartReference: reference, orders: children.length },
        ...(siteUrl ? { callbackUrl: `${siteUrl}/api/cart/paystack-callback` } : {}),
      } as Parameters<typeof provider.initialize>[0]);
      if (initialized.reference !== reference || !/^https:\/\//i.test(initialized.checkoutUrl)) {
        throw new PaymentProviderError("The provider returned an invalid checkout session.", "invalid_response", true);
      }
      await db.update(cartCheckouts).set({ status: "awaiting_payment", checkoutUrl: initialized.checkoutUrl, updatedAt: new Date() }).where(eq(cartCheckouts.id, cart.id));
      return { reference, checkoutUrl: initialized.checkoutUrl, amount: total, orderReferences: children.map((c) => c.reference) };
    } catch (err) {
      await failCart("Cart payment could not be started");
      if (err instanceof CartError) throw err;
      logError("cart_checkout_failed", err, { reference });
      if (err instanceof PaymentProviderError) throw new CartError("payment_unavailable", "Payment could not be started. Please try again shortly.", 502);
      throw err;
    }
  },

  /**
   * Asks the provider what happened to this cart's payment and applies the answer to every order in it. Safe to call any number of
   * times, from the browser callback, the webhook inbox and the reconciler alike: each order's settlement is the same idempotent
   * database function, and a payment is only ever applied after the provider itself has confirmed reference, amount and currency.
   * Returns "pending" when the provider has no final answer yet (or could not be reached) - never a guess.
   */
  async settle(db: Db, env: Env, reference: string, source: string): Promise<"paid" | "failed" | "pending" | "unknown_reference"> {
    const [cart] = await db.select().from(cartCheckouts).where(eq(cartCheckouts.reference, reference.toLowerCase())).limit(1);
    if (!cart) return "unknown_reference";
    if (cart.status === "paid") return "paid";
    if (cart.status === "creating") return "pending";

    const provider = resolvePaymentProvider({ ...env, PAYMENT_DEFAULT_PROVIDER: cart.provider, PAYMENT_ENABLED_PROVIDERS: cart.provider });
    let verified;
    try { verified = await provider.verify(cart.reference); }
    catch (err) {
      if (!(err instanceof PaymentProviderError)) throw err;
      return "pending"; // outage, timeout or "no such transaction yet": not a verdict
    }
    const kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id)).orderBy(asc(orders.id));
    const kidsTotal = kids.reduce((n, k) => n + k.amount, 0);
    const matches = verified.provider === cart.provider && verified.reference === cart.reference
      && verified.amountKobo === cart.amountKobo && verified.currency === cart.currency && kidsTotal === cart.amountKobo && kids.length > 0;
    if (!matches) {
      await recordPaymentEvent(db, {
        orderId: kids[0]?.id ?? 0, provider: cart.provider, eventType: "cart_verification_mismatch", outcome: "manual_review",
        detail: { cart: cart.reference, referenceMatches: verified.reference === cart.reference, amountMatches: verified.amountKobo === cart.amountKobo, ordersTotalMatches: kidsTotal === cart.amountKobo },
      }).catch(() => undefined);
      return "pending";
    }
    if (verified.status !== "success" && verified.status !== "failed") return "pending";
    const target = verified.status === "success" ? "paid" : "failed";

    let allApplied = true;
    for (const kid of kids) {
      try {
        const [attempt] = await db.select().from(paymentAttempts).where(eq(paymentAttempts.orderId, kid.id)).orderBy(desc(paymentAttempts.id)).limit(1);
        if (!attempt) { allApplied = false; continue; }
        await ordersRepo.applyPaymentResult(db, {
          attemptId: attempt.id, orderId: kid.id, provider: attempt.provider, reference: attempt.reference,
          amountKobo: attempt.amountKobo, currency: attempt.currency, target,
          // One provider transaction paid several orders; the ledger keeps transaction ids unique per attempt, so each order's is suffixed.
          transactionId: verified.transactionId ? `${verified.transactionId}-o${kid.id}` : null,
          providerDomain: verified.providerDomain, source: `cart_${source}`, currentOrderStatus: kid.status, providerStatus: verified.rawStatus,
        });
      } catch (err) {
        allApplied = false;
        logError("cart_settle_order_failed", err, { cart: cart.reference, orderId: kid.id });
      }
    }
    if (!allApplied) return "pending"; // the unfinished orders are retried by the next callback / webhook / reconcile pass
    const now = new Date();
    if (target === "paid") {
      await db.update(cartCheckouts).set({ status: "paid", providerTransactionId: verified.transactionId, providerDomain: verified.providerDomain, paidAt: now, updatedAt: now })
        .where(and(eq(cartCheckouts.id, cart.id), inArray(cartCheckouts.status, ["awaiting_payment", "failed"])));
    } else {
      await db.update(cartCheckouts).set({ status: "failed", updatedAt: now }).where(and(eq(cartCheckouts.id, cart.id), eq(cartCheckouts.status, "awaiting_payment")));
    }
    return target;
  },

  /** Settles open cart payments older than a few minutes (cron). Bounded: one small batch per pass. */
  async reconcile(db: Db, env: Env, limit = 10): Promise<{ checked: number; paid: number; failed: number }> {
    const cutoff = new Date(Date.now() - RECONCILE_AFTER_MINUTES * 60_000);
    const open = await db.select().from(cartCheckouts)
      .where(and(eq(cartCheckouts.status, "awaiting_payment"), lt(cartCheckouts.createdAt, cutoff)))
      .orderBy(asc(cartCheckouts.createdAt)).limit(limit);
    let paid = 0, failed = 0;
    for (const cart of open) {
      const result = await this.settle(db, env, cart.reference, "reconcile").catch(() => "pending" as const);
      if (result === "paid") paid++; else if (result === "failed") failed++;
    }
    return { checked: open.length, paid, failed };
  },

  /** What the thank-you page may show for a cart reference: names, pictures, quantities and amounts. Never contact details. */
  async summary(db: Db, reference: string) {
    const [cart] = await db.select().from(cartCheckouts).where(eq(cartCheckouts.reference, reference.toLowerCase())).limit(1);
    if (!cart) return null;
    const kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id)).orderBy(asc(orders.id));
    const items = await Promise.all(kids.map(async (k) => {
      const product = await productsRepo.findById(db, k.productId);
      const [image] = product ? await productsRepo.imagesForProduct(db, product.id) : [];
      const lines = Array.isArray(k.packageItems) ? (k.packageItems as Array<{ label?: string; count?: number }>) : [];
      return {
        name: product?.name ?? "Item", href: product ? `/${product.slug}/` : "/", image: image ? { key: image.r2Key } : null,
        packageLabel: lines[0]?.label ?? "", quantity: lines[0]?.count ?? k.quantity, amount: k.amount, reference: k.reference,
      };
    }));
    // The customer-facing state: "success" only when the cart is settled AND every order really is paid.
    const allPaid = kids.length > 0 && kids.every((k) => k.status === "paid" || k.status === "delivered");
    const state = cart.status === "paid" && allPaid ? "success" : cart.status === "failed" ? "failed" : "pending";
    return { reference: cart.reference, state, amount: cart.amountKobo, currency: cart.currency, deliveryDate: kids[0]?.deliveryDate ?? null, items };
  },
};
