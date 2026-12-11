import type { Db } from "../db";
import type { Env } from "../env";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { productsRepo } from "../data/productsRepo";
import { discountTiersRepo } from "../data/discountTiersRepo";
import { paymentRulesRepo } from "../data/paymentRulesRepo";
import { deliveryService } from "./deliveryService";
import { discountService } from "./discountService";
import { paymentService } from "./paymentService";
import { recordPaymentEvent } from "./paymentAudit";
import { codPolicyService, CodNotAvailableError } from "./codPolicyService";
import type { OrderInput } from "../validation/orderSchema";
import { normalizePhone } from "../shared/normalizePhone";
import { notificationService } from "./notificationService";
import { assignmentRepo } from "../data/assignmentRepo";
import { logError } from "../shared/logger";
import { dbErrorInfo } from "../shared/dbError";

export class ProductNotFoundError extends Error {}
export class PackageNotFoundError extends Error {}
export class InvalidQuantityError extends Error {}
export class PaymentUnavailableError extends Error {}
/**
 * The idempotency key is one INTENT. If the stored order was placed with a
 * different payment method than the request replaying the key, the customer has
 * changed their mind — the stored row is a different order (typically a failed
 * Pay-now attempt whose key the client never got to clear). Returning it would
 * hand back an order they no longer want; creating a second one would silently
 * duplicate. Refusing with this error lets the client drop the key and the very
 * next submit creates the order they actually asked for.
 */
export class PaymentMethodMismatchError extends Error {}

type PackageOption = { id: string; label: string; quantity?: number; price?: number | null; discountTiers?: unknown; discountPercent?: unknown };

/** The chosen package as it is frozen on the order (orders.package_items holds it as a one-item list). */
export type OrderLine = { id: string; label: string; quantity: number; price: number; discountBps: number; count: number };

type Selection = {
  /** null for a product without packages (priced as unit price x quantity). */
  lines: OrderLine[] | null;
  /** Items in the order: the quantity itself, or (bundle size x how many) with packages. COD limits count these. */
  units: number;
  /** The quantity the customer set: how many of the package (or of the product). The discount tier follows it. */
  count: number;
  packageId: string | null;
};

/**
 * What is being bought, decided from the product row alone. A product with packages is ordered by choosing one and
 * how many of it; its own `price` is not used. Without packages it is unit price x quantity, as before.
 */
function resolveSelection(
  product: { price: number; packageOptions: unknown },
  input: Pick<OrderInput, "packageId" | "quantity">,
  maxQuantity: number,
): Selection {
  const outOfRange = () => new InvalidQuantityError(`quantity must be an integer between 1 and ${maxQuantity}`);
  const count = input.quantity;
  if (!Number.isInteger(count) || count < 1 || count > maxQuantity) throw outOfRange();
  const options = (product.packageOptions as PackageOption[]) ?? [];

  if (options.length === 0) {
    if (input.packageId) throw new PackageNotFoundError(input.packageId);
    return { lines: null, units: count, count, packageId: null };
  }

  if (!input.packageId) throw new PackageNotFoundError("packageId required for this product");
  const option = options.find((o) => o.id === input.packageId);
  if (!option) throw new PackageNotFoundError(input.packageId);
  // A package saved before bundles existed has no quantity (a bundle of one) and may have no price of its own
  // (it then costs the product price).
  const bundle = Number.isInteger(option.quantity) && (option.quantity as number) >= 1 ? (option.quantity as number) : 1;
  const units = bundle * count;
  if (units > maxQuantity) throw outOfRange();
  return {
    lines: [{
      id: option.id, label: option.label, quantity: bundle, price: option.price ?? product.price,
      // THIS package's tier for THIS quantity (basis points), resolved once here and snapshotted on the order. A package
      // with no tiers (or saved before they existed) has none.
      discountBps: discountService.resolvePackageBps(discountService.packageTiers(option), count),
      count,
    }],
    units,
    count,
    packageId: option.id,
  };
}

/** The money for a resolved selection. Every figure here is server-computed; none comes from the request. */
function priceSelection(product: { price: number }, selection: Selection, tiers: Parameters<typeof discountService.computePriceBreakdown>[2]) {
  if (selection.lines === null) {
    const { unitPrice, subtotal, discountPercent, discountAmount, amount } = discountService.computePriceBreakdown(product.price, selection.units, tiers);
    return { unitPrice, subtotal, discountPercent, discountBps: discountPercent * 100, discountAmount, amount };
  }
  const line = selection.lines[0];
  const subtotal = line.price * selection.count;
  const discountAmount = discountService.discountAmountFor(subtotal, line.discountBps);
  // discount_percent is a whole-number column read by older code, so it carries the NEAREST whole percent; the exact
  // figure (27.5% = 2750) is discount_bps. unit_price is the per-item average before discount, as it always was.
  return {
    unitPrice: Math.round(subtotal / selection.units), subtotal, discountPercent: Math.round(line.discountBps / 100),
    discountBps: line.discountBps, discountAmount, amount: subtotal - discountAmount,
  };
}

/**
 * The server's price for ONE cart line: the same selection and arithmetic an order uses, so a quote and the order that follows it can
 * never disagree. Throws the same domain errors (bad package, bad quantity). Reads only the tier table, and only when the product has no packages.
 */
export async function priceLine(
  db: Db, env: Env,
  product: { id: number; price: number; packageOptions: unknown },
  input: { packageId?: string | null; quantity: number },
) {
  const selection = resolveSelection(product, { packageId: input.packageId ?? undefined, quantity: input.quantity }, parseInt(env.MAX_ORDER_QUANTITY, 10));
  const tiers = selection.lines ? [] : await discountTiersRepo.findActive(db, product.id);
  return { selection, ...priceSelection(product, selection, tiers) };
}

export function generateReference(): string {
  // Always `ddmd-` + 15 unique lowercase hex chars: recognizable in a WhatsApp
  // thread or a pasted sheet, and with 16^15 (~1.15 quintillion) possibilities
  // it is non-guessable and id conflicts are practically impossible - about a
  // billion-in-a-billion chance only after ~1.2 billion orders. crypto.randomUUID
  // is the entropy source; the orders.reference UNIQUE constraint in 0000_init
  // stays the final authority, which is why creation retries on conflict.
  return `ddmd-${crypto.randomUUID().replaceAll("-", "").slice(0, 15)}`;
}

export const orderService = {
  async createOrder(
    db: Db,
    env: Env,
    input: OrderInput,
    // A row already found by the order guard's idempotency lookup. Passing it here
    // avoids paying for the SAME query twice on the one request that can be a
    // replay. It is optional and defaults to null, so every existing caller is
    // unaffected - and when it IS absent this method still does its own lookup
    // exactly as before. The database UNIQUE constraint on idempotency_key remains
    // the final authority in either case: this is an optimization that saves a
    // round trip, not a second source of truth.
    options: {
      prefetched?: OrderRow | null;
      /** The guard already looked this idempotency key up for THIS request and found no order, so it is not looked up a second time. The unique constraint stays the authority for a concurrent twin. */
      idempotencyKeyUnused?: boolean;
      /** The product record the caller read for THIS request, so it is not read a second time. Never a cached copy from another request. */
      product?: Awaited<ReturnType<typeof productsRepo.findById>>;
      /** One line of a cart paid with ONE payment (src/services/cartService.ts): the order is stored but no checkout is opened for it. */
      skipPayment?: boolean;
      /** The cart payment this order belongs to; null/absent for an ordinary order. */
      cartCheckoutId?: number | null;
      ip?: string | null;
      deviceId?: string | null;
      clientKind?: string | null;
      /** The operator who entered this order by hand (admin console). Null/absent for a storefront order. */
      createdBy?: string | null;
      /** verified | missing | unverified | off: what the bot check concluded for this order. Null for hand-entered orders. */
      botCheck?: string | null;
      /** Evidence tags known at creation (e.g. check_auto). Stored with the order in the same insert. */
      riskFlags?: string[];
      /**
       * When given (the public order route), the bookkeeping that follows the insert (status history, auto-assign, the admin
       * notification) is handed to it instead of being awaited, so the customer's response does not wait for three more
       * database round trips. It runs in the same order, and each step still logs and swallows its own failure. Absent
       * (admin console, scripts, tests), or with ASSIGNMENT_MODE_ENABLED on: everything runs inline exactly as before.
       */
      defer?: (work: () => Promise<void>) => void;
      /** The discount-tier read, started earlier by the route while other reads were in flight (null: it found none or failed; read it here). */
      tiersRead?: Promise<Awaited<ReturnType<typeof discountTiersRepo.findActive>> | null>;
    } = {},
  ): Promise<{ order: OrderRow; checkoutUrl?: string }> {
    // Fast path for an obvious retry. This is an optimization, NOT the protection —
    // see the catch below for what actually guarantees exactly-once. This also means:
    // a retry with a DIFFERENT quantity than the original request is still ignored —
    // the first successfully created order wins, full stop.
    const existing = options.prefetched !== undefined && options.prefetched !== null
      ? options.prefetched
      : options.idempotencyKeyUnused ? null : await ordersRepo.findByIdempotencyKey(db, input.idempotencyKey);
    if (existing) {
      if (existing.paymentMethod !== input.paymentMethod) {
        throw new PaymentMethodMismatchError(
          "Your previous order attempt used a different payment method. Please place your order again.",
        );
      }
      let checkoutUrl: string | undefined;
      if (existing.paymentMethod === "pay_now" && existing.status === "awaiting_payment") {
        try {
          checkoutUrl = await paymentService.createCheckout(db, env, existing);
        } catch (e) {
          logError("payment_checkout_failed", e, { reference: existing.reference });
          throw new PaymentUnavailableError("Pay now is not available at the moment. Please choose Pay on delivery instead.");
        }
      }
      // The same order sent again after its payment was cancelled or declined (same key = same details): the SAME order is resumed
      // with a NEW payment attempt and reference, exactly as the thank-you page's retry does. Never a second order.
      if (existing.paymentMethod === "pay_now" && existing.status === "failed") {
        try {
          checkoutUrl = await paymentService.createRetryCheckout(db, env, existing);
        } catch (e) {
          logError("payment_checkout_failed", e, { reference: existing.reference });
          throw new PaymentUnavailableError("Pay now is not available at the moment. Please choose Pay on delivery instead.");
        }
        if (checkoutUrl) await recordPaymentEvent(db, { orderId: existing.id, provider: "paystack", eventType: "retry_checkout_created", outcome: "ok", detail: { source: "same_order_replayed" } });
      }
      return { order: existing, checkoutUrl };
    }

    const product = options.product && options.product.id === input.productId
      ? options.product
      : await productsRepo.findById(db, input.productId);
    if (!product || !product.active) throw new ProductNotFoundError(String(input.productId));

    const selection = resolveSelection(product, input, parseInt(env.MAX_ORDER_QUANTITY, 10));

    // §5.13 — pay-on-delivery is a privilege, not a default: eligible states
    // only, and only up to a bulk-quantity ceiling. Recomputed from the request
    // and the live rules; the browser only hides the option, it is never the
    // authority. A duplicate retry returns above this point on purpose — the
    // first successfully created order stands even if the rules have since
    // changed (§8.7: an order never gets re-judged after the fact).
    // The two reads below do not depend on each other, so they are in flight together (one round trip of waiting, not two). If
    // COD is refused the tier read was simply not needed; nothing is written either way.
    const [rules, tiers] = await Promise.all([
      input.paymentMethod === "cod" ? paymentRulesRepo.get(db) : null,
      // A package carries its own discount, so only a product WITHOUT packages needs the tier table (its own tiers, or the global ones).
      selection.lines ? [] : ((options.tiersRead ? options.tiersRead : Promise.resolve(null)).then((t) => t ?? discountTiersRepo.findActive(db, product.id))),
    ]);
    if (input.paymentMethod === "cod" && rules) {
      const decision = codPolicyService.decideCod(input.state, selection.units, rules);
      if (!decision.allowed) {
        console.log(JSON.stringify({
          event: "cod_denied", reason: decision.reason,
          state: input.state, quantity: selection.units,
        }));
        throw new CodNotAvailableError(decision.message, decision.reason);
      }
    }

    // NEVER read subtotal/discountPercent/discountAmount/amount from the request. Ever. §8.1.

    const { unitPrice, subtotal, discountPercent, discountBps, discountAmount, amount } = priceSelection(product, selection, tiers);

    // The charge is always computed from the live product row (never from the page the customer saw): a prerendered page is not asked to know the price.

    const deliveryFeeType = deliveryService.getDeliveryFee(input.state);
    const { flaggedLate } = deliveryService.validateSubmittedDate(new Date(), input.deliveryDate);
    const reference = generateReference();

    // Persist the order before contacting the provider. The payment attempt is
    // then reserved with an immutable provider/reference/amount/currency snapshot.
    // Provider/network failures are resumed against this same order and reference.
    let checkoutUrl: string | undefined;
    let order: OrderRow;
    try {
      order = await ordersRepo.insert(db, {
        productId: input.productId,
        idempotencyKey: input.idempotencyKey,
        customerName: input.customerName,
        customerEmail: input.customerEmail ?? null,
        phone: input.phone,
        // The canonical identity, written HERE with the one shared normalizer so that
        // order history, suspect detection and the spam flag all key on the same
        // value. NULL when the number could not be canonically resolved, which
        // excludes the row from identity-based checks - it fails open, and the
        // order itself is entirely unaffected.
        phoneNorm: normalizePhone(input.phone),
        // The submitting address, recorded so abuse evidence can be shown ON this
        // order. It is not an identity and never a restriction key; the console
        // shows it masked. Null when the header was absent.
        createdFromIp: options.ip ?? null,
        botCheck: options.botCheck ?? null,
        ...(options.riskFlags?.length ? { riskFlags: options.riskFlags } : {}),
        // The client-declared device token, validated at the edge (see
        // readDeviceId in orderGuard). Null when absent or unusable, which excludes
        // the row from V1 - it is evidence about a machine, not about a person.
        deviceId: options.deviceId ?? null,
        // Coarse in-app / browser / unknown. Never the raw User-Agent string.
        clientKind: options.clientKind ?? null,
        whatsapp: input.whatsapp ?? null,
        address: input.address,
        state: input.state,
        deliveryFeeType,
        deliveryDate: input.deliveryDate,
        flaggedLate,
        questionNotes: input.questionNotes ?? null,
        paymentMethod: input.paymentMethod,
        packageId: selection.packageId,
        ...(options.cartCheckoutId ? { cartCheckoutId: options.cartCheckoutId } : {}),
        packageItems: selection.lines,
        quantity: selection.units,
        unitPrice,
        subtotal,
        discountPercent,
        discountBps,
        discountAmount,
        amount,
        reference,
        status: input.paymentMethod === "cod" ? "confirmed_cod" : "awaiting_payment",
        createdBy: options.createdBy ?? null,
      });
    } catch (err: unknown) {
      // Two requests raced past the `existing` check above at the same instant.
      // The DB's UNIQUE constraint on idempotency_key is the real authority.
      if (isUniqueViolation(err, "idempotency_key")) {
        const winner = await ordersRepo.findByIdempotencyKey(db, input.idempotencyKey);
        if (winner) {
          if (winner.paymentMethod === "pay_now" && winner.status === "awaiting_payment") {
            try {
              checkoutUrl = await paymentService.createCheckout(db, env, winner);
            } catch (error) {
              logError("payment_checkout_resume_failed", error, { reference: winner.reference });
              throw new PaymentUnavailableError("Pay now is not available at the moment. Please retry shortly.");
            }
          }
          return { order: winner, checkoutUrl };
        }
      }
      throw err;
    }

    // The order row already exists. None of the three steps below changes what the customer is told, and each already logs and
    // swallows its own failure, so on the public route they run after the response (see options.defer) and inline everywhere else.
    const bookkeeping = async (): Promise<void> => {
      // A failed history write must not turn a placed order
      // into a 500 (the customer would retry and be answered with the same order anyway,
      // but would first be told it failed): log it for repair and carry on.
      try {
        await ordersRepo.writeStatusHistory(db, order.id, null, order.status, options.createdBy ? `admin:${options.createdBy}` : "system");
      } catch (err) {
        console.error(JSON.stringify({
          event: "order_history_write_failed",
          orderId: order.id,
          detail: err instanceof Error ? err.message : String(err),
        }));
      }
      if (env.ASSIGNMENT_MODE_ENABLED === "true") {
        try {
          await assignmentRepo.autoAssignToPrimary(db, order.id);
        } catch (err) {
          console.error(JSON.stringify({
            event: "order_auto_assign_failed", orderId: order.id,
            detail: err instanceof Error ? err.message : String(err),
          }));
        }
      }
      try {
        await notificationService.createForAdmins(db, {
          type: "order_created",
          title: "New order received",
          body: `${order.reference} - ${order.quantity} item${order.quantity === 1 ? "" : "s"} (${order.status === "confirmed_cod" ? "Pay on delivery" : "Payment pending"})`,
          href: `/orders/${order.id}`,
          dedupeKey: `order-created:${order.id}`,
        });
      } catch (err) {
        console.error(JSON.stringify({
          event: "notification_create_failed", notificationType: "order_created",
          orderId: order.id, error: err instanceof Error ? err.message : String(err),
        }));
      }
    };
    // Auto-assign (a switch that is OFF by default) writes its own history and makes the order visible as "assigned" at once, and its
    // history row must come after the creation row: with it ON everything stays inline and in order, exactly as before.
    if (options.defer && env.ASSIGNMENT_MODE_ENABLED !== "true") options.defer(bookkeeping);
    else await bookkeeping();
    if (!options.skipPayment && order.paymentMethod === "pay_now" && order.status === "awaiting_payment") {
      try {
        checkoutUrl = await paymentService.createCheckout(db, env, order, {
          fresh: true,
          // The audit row is not part of the answer; on the public route it follows the response.
          defer: options.defer ? (work) => options.defer!(async () => { await work(); }) : undefined,
        });
      } catch (error) {
        logError("payment_checkout_failed", error, { reference: order.reference });
        throw new PaymentUnavailableError("Your order is saved, but payment could not be initialized. Please retry shortly.");
      }
    }

    console.log(JSON.stringify({
      event: "order_created", reference: order.reference,
      quantity: order.quantity, discountPercent: order.discountPercent,
    }));

    return { order, checkoutUrl };
  },

  /**
   * What the customer is shown for an order that is being HELD (src/abuse/spamDiversion.ts): the same server-computed
   * figures createOrder would have produced - price breakdown, lateness flag, a fresh reference - without writing
   * anything and without asking a payment provider for a checkout. It raises the same domain errors for a bad
   * product, package or quantity, so a held request is refused exactly like a stored one would have been.
   */
  async previewOrder(db: Db, env: Env, input: OrderInput): Promise<{
    reference: string; flaggedLate: boolean; packageId: string | null; packageItems: OrderLine[] | null; quantity: number; unitPrice: number;
    subtotal: number; discountPercent: number; discountBps: number; discountAmount: number; amount: number;
  }> {
    const product = await productsRepo.findById(db, input.productId);
    if (!product || !product.active) throw new ProductNotFoundError(String(input.productId));
    const selection = resolveSelection(product, input, parseInt(env.MAX_ORDER_QUANTITY, 10));
    // A package carries its own discount, so only a product WITHOUT packages needs the tier table (one lookup, for that product).
    const tiers = selection.lines ? [] : await discountTiersRepo.findActive(db, product.id);
    const priced = priceSelection(product, selection, tiers);
    const { flaggedLate } = deliveryService.validateSubmittedDate(new Date(), input.deliveryDate);
    return {
      reference: generateReference(), flaggedLate, packageId: selection.packageId, packageItems: selection.lines,
      quantity: selection.units, ...priced,
    };
  },
};

function isUniqueViolation(err: unknown, columnHint: string): boolean {
  const { message } = dbErrorInfo(err);
  return message.includes("unique") && message.includes(columnHint);
}