import { decideHold, evaluateRpf } from "../abuse/spamDiversion";
import { Hono, type Context, type Next } from "hono";
import type { Env } from "../env";
import { createDb } from "../db";
import { orderGuard, type OrderGuardVars, noteOrderOutcome, noteOrderOutcomeInBackground } from "../middleware/orderGuard";
import { runInBackground } from "../shared/background";
import { orderCreateSchema } from "../validation/orderSchema";
import { orderService, ProductNotFoundError, PackageNotFoundError, PriceChangedError, InvalidQuantityError, PaymentUnavailableError, PaymentMethodMismatchError } from "../services/orderService";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { productsRepo } from "../data/productsRepo";
import { discountTiersRepo } from "../data/discountTiersRepo";
import { CodNotAvailableError } from "../services/codPolicyService";
import { sendInBackground, sendOrderBackup, sendOrderFailureAlert } from "../services/orderBackupMailer";
import { swallow, logError } from "../shared/logger";
import { findDuplicates } from "../abuse/duplicateOrders";
import { normalizePhone } from "../shared/normalizePhone";
import type { Db } from "../db";
import type { OrderInput } from "../validation/orderSchema";
import { resolveOrderApi, isOrderPath, checkOrderOrigin, LEGACY_ORDER_PATH } from "../config/orderApi";

export const ordersRoute = new Hono<{ Bindings: Env; Variables: { parsedBody: unknown; prefetchedOrder?: OrderRow | null; productPrefetch?: Promise<Awaited<ReturnType<typeof productsRepo.findById>> | null> } }>();

// Exported for tests only: the fail-closed rules here are security-relevant, so
// they need to be provable without a real Cloudflare round trip. The schema above
// deliberately does NOT duplicate this decision - see validation/orderSchema.ts.
export type TurnstileOutcome = "ok" | "failed" | "unavailable";

// Cloudflare's verifier is reached from the Worker, not from the customer's phone, but
// it can still be slow or briefly down. A hung or erroring verifier must never become
// an unhandled 500 that the storefront reads as "your order failed": it is bounded by a
// timeout and reported as its own outcome ("unavailable"). The route FAILS OPEN on it: the order is accepted and flagged
// "unverified" for review, because losing a real customer to a verifier problem costs more than reviewing one order.
// Only a definitive refusal ("failed": the token is not one Cloudflare issued) is rejected.
const TURNSTILE_TIMEOUT_MS = 3_000;

const SOFT_CODES = new Set([
  "timeout-or-duplicate", "internal-error", "invalid-input-secret", "missing-input-secret", "bad-request", "invalid-widget-id",
]);

export async function verifyTurnstileOutcome(
  env: Env, token: string, remoteIp: string, idempotencyKey?: string, detail?: { codes?: string[] },
): Promise<TurnstileOutcome> {
  // Local development has no Turnstile secret: there is no widget to solve
  // offline, so verification is skipped - and only there. With
  // ENVIRONMENT=production a missing secret fails closed, exactly like a bad
  // token does, because production must never silently accept an unverified
  // order. Same code both ways; only the configuration differs.
  if (!env.TURNSTILE_SECRET_KEY) {
    // Fail open (flagged): a missing secret is OUR configuration problem, never a reason to refuse a customer.
    if (env.ENVIRONMENT === "production") return "unavailable";
    console.warn(JSON.stringify({
      event: "turnstile_skipped", reason: "TURNSTILE_SECRET_KEY is not set (non-production only)",
    }));
    return "ok";
  }
  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
      headers: { "Content-Type": "application/json" },
      // idempotency_key lets Cloudflare answer the SAME token again for the SAME order: a customer's automatic retry after
      // a dropped connection or a 503 reuses the token, and without this it would be refused as already spent.
      // (Cloudflare accepts at most 36 characters; anything else is simply not sent.)
      body: JSON.stringify({
        secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: remoteIp,
        ...(idempotencyKey && /^[0-9A-Za-z-]{8,36}$/.test(idempotencyKey) ? { idempotency_key: idempotencyKey } : {}),
      }),
    });
    if (res.status >= 500) { if (detail) detail.codes = [`http-${res.status}`]; return "unavailable"; }
    const data = await res.json<{ success: boolean; "error-codes"?: string[] }>();
    if (!data.success) {
      // Cloudflare says WHY (invalid-input-secret = wrong secret key, timeout-or-duplicate = token reused/expired,
      // invalid-input-response = bad token). Logged and handed back so a refusal is never a mystery.
      if (detail) detail.codes = data["error-codes"] ?? [];
      console.warn(JSON.stringify({ event: "turnstile_refused", codes: data["error-codes"] ?? [] }));
    }
    if (data.success) return "ok";
    // An EXPIRED or already-spent token, a Cloudflare-side error, or our own wrong secret says nothing about the customer
    // being a bot: soft. Only a token Cloudflare does not recognise at all is a definitive refusal.
    const codes = data["error-codes"] ?? [];
    const soft = codes.length === 0 || codes.some((x) => SOFT_CODES.has(x));
    return soft ? "unavailable" : "failed";
  } catch (err) {
    console.warn(JSON.stringify({
      event: "turnstile_unavailable",
      reason: err instanceof Error ? err.name : "unknown",
    }));
    if (detail) detail.codes = [err instanceof Error ? err.name : "unknown"];
    return "unavailable";
  }
}

export async function verifyTurnstile(env: Env, token: string, remoteIp: string) {
  return (await verifyTurnstileOutcome(env, token, remoteIp)) === "ok";
}

// Order of checks: body parse -> idempotency + abuse observation (orderGuard) ->
// schema validation -> Turnstile -> service.
//
// The guard runs BEFORE schema validation deliberately, because it must observe
// request activity even for requests that never become a well-formed order - that
// is precisely the traffic a flood produces. It does not reject anything: in the
// shadow phase its verdict is data, and the schema/Turnstile/service chain below
// behaves exactly as it did before the abuse layer existed.
// A held order has no row in `orders`; this offset keeps the id the storefront is handed clearly apart from real ones.
const HELD_ORDER_ID_BASE = 1_000_000_000;
// What the browser reports about the human check -> the evidence tag stored with the order. A Map: an arbitrary client string
// ("constructor", "__proto__") can never resolve to anything but a listed signal.
const CHECK_SIGNAL_FLAGS = new Map([
  ["auto", "check_auto"], ["clicked", "check_clicked"], ["refused", "check_refused"], ["stalled", "check_stalled"],
  ["failed_click", "check_failed_click"], ["none", "check_none"], ["slow", "check_slow"], ["script", "check_script"], ["error", "check_error"],
]);
const UNVERIFIED_PER_IP_PER_HOUR = 8;


// The order address and its Origin gate (config/orderApi.ts). With ORDER_PUBLIC_API unset this is a pass-through: "/create-order"
// behaves exactly as it always did. With it set, only the listed addresses take orders (every other path falls through to the normal
// 404) and a request must carry an Origin this site recognises: a browser on the storefront does, Postman/curl by default do not.
// The refusal body is deliberately generic and the same for every reason; the reason goes to the log (no customer data).
async function orderAddressGate(c: Context<{ Bindings: Env; Variables: OrderGuardVars }>): Promise<Response | "pass" | "go"> {
  const api = resolveOrderApi(c.env);
  if (!isOrderPath(new URL(c.req.url).pathname, api)) return "pass";
  if (api) {
    const verdict = checkOrderOrigin(
      { origin: c.req.header("origin") },
      { requestOrigin: new URL(c.req.url).origin, siteUrl: c.env.SITE_URL, allowedOrigins: c.env.ALLOWED_ORIGINS },
    );
    if (!verdict.ok) {
      const report = c.env.ORDER_ORIGIN_CHECK === "report";
      console.warn(JSON.stringify({ event: "order_origin_refused", reason: verdict.reason, enforced: !report }));
      if (!report) return c.json({ error: "Not found" }, 404);
    }
  }
  return "go";
}

const createOrder = async (c: Context<{ Bindings: Env; Variables: OrderGuardVars }>) => {
  const body = c.get("parsedBody");
  const parsed = orderCreateSchema.safeParse(body);
  if (!parsed.success) {
    // A malformed body is an INPUT QUALITY problem, not proof of abuse. It is
    // recorded so the shadow report can show how much traffic fails to parse, and
    // it is never on its own a reason to refuse anybody.
    noteOrderOutcomeInBackground(c, "validation_failed");
    return c.json({ error: "Invalid request", fields: parsed.error.flatten().fieldErrors }, 400);
  }

  const remoteIp = c.req.header("cf-connecting-ip") ?? "";
  const db = createDb(c.env.DATABASE_URL);
  const prefetched = c.get("prefetchedOrder") ?? null;
  // A REPLAY of an order that already exists (the guard found it by idempotency key) creates nothing. If that order went
  // through flagged (no token yet) and this retry brings a token, the token is checked and the SAME order is upgraded to
  // "verified" - the customer's page then proceeds to the thank-you page. Nothing is ever created twice.
  const isReplay = prefetched !== null;

  // Honeypot: a field no person can see. A bot that fills every input is dropped here, and gets a plausible answer so it
  // learns nothing. (Counted in the abuse observations; nothing is stored.)
  if ((parsed.data.website ?? "").trim() !== "") {
    noteOrderOutcomeInBackground(c, "validation_failed");
    return c.json({
      orderId: HELD_ORDER_ID_BASE, reference: "", status: "confirmed_cod", flaggedLate: false, packageId: parsed.data.packageId ?? null, packageItems: null,
      quantity: parsed.data.quantity, unitPrice: 0, subtotal: 0, discountPercent: 0, discountBps: 0, discountAmount: 0, amount: 0,
    });
  }

  const reqMeta = { ip: remoteIp || null, deviceId: c.get("deviceId") ?? null, clientKind: c.get("clientKind") ?? null, browser: c.get("browser") ?? null };
  // Two independent reads (the product, and the spam-hold decision) go out together instead of one after the other. The hold
  // decision's outcome, including a thrown domain error, is kept as a value and handled below exactly where it always was.
  // The guard already started this read with its own lookups; it is used only when it is for this very product id.
  const productRead = (c.get("productPrefetch") ?? Promise.resolve(null))
    .then((p) => (p && p.id === parsed.data.productId ? p : productsRepo.findById(db, parsed.data.productId)))
    .catch(() => null);
  const holdRead = isReplay ? null : decideHold(db, c.env, parsed.data, reqMeta).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const product = await productRead;
  // The discount tiers (a product without packages) are read while the hold decision is still in flight, not after it.
  const tiersRead = product && product.active && !(Array.isArray(product.packageOptions) && product.packageOptions.length > 0) && !isReplay
    ? discountTiersRepo.findActive(db, product.id).catch(() => null) : undefined;
  const checkEnabled = product?.botCheckEnabled !== false;
  const token = parsed.data.turnstileToken;

  // INTERNAL ONLY. What the verification said is a note for whoever reviews the order. It never changes whether the order is
  // stored and it is never part of any response: a customer is told their order was received, whatever this says.
  //
  // So the customer does not wait for it. A token is checked with Cloudflare AFTER the order is safely stored, in the
  // background (see afterOrder below), and until that answer lands the order honestly says "unverified". A missing token is
  // "missing"; a product with the check switched off is "off"; a replay keeps what its order already says.
  let botCheck: "verified" | "missing" | "unverified" | "failed" | "off" = "off";
  let tokenToCheck: string | null = null;
  if (checkEnabled && (!isReplay || (prefetched.botCheck !== "verified" && prefetched.botCheck !== "off"))) {
    if (!token) {
      botCheck = "missing";
    } else {
      botCheck = "unverified";
      tokenToCheck = token;
    }
  } else if (isReplay) {
    botCheck = (prefetched.botCheck as typeof botCheck | null) ?? "off";
  }

  const riskFlags: string[] = [];
  // The browser's account of the check, recorded as an evidence tag (allowlist: anything else is ignored). Only when the check
  // applies to this product and only for a NEW order: a replay keeps the tags its order already has.
  const signalFlag = CHECK_SIGNAL_FLAGS.get(parsed.data.checkSignal);
  const creationFlags = checkEnabled && !isReplay && signalFlag ? [signalFlag] : [];

  // Verified spam (one unproven phone flooding the form) is HELD instead of stored: the customer still sees the normal
  // thank-you page, the order is emailed to SPAM_ORDER_EMAIL and listed under Abuse & spam, and an admin can release it.
  // Every doubt - a returning customer, a replay, a mail or database problem - resolves to "store it normally".
  // Held orders skip the regular backup email below: they are announced on the spam address only.
  if (holdRead) {
    try {
      const outcome = await holdRead;
      if (!outcome.ok) throw outcome.error;
      const hold = outcome.value;
      if (hold.hold) {
        const view = hold.view;
        return c.json({
          orderId: HELD_ORDER_ID_BASE + hold.held.id,
          reference: hold.held.reference,
          paymentMethod: parsed.data.paymentMethod,
          status: "confirmed_cod",
          flaggedLate: view.flaggedLate, packageId: view.packageId, packageItems: view.packageItems, quantity: view.quantity, unitPrice: view.unitPrice,
          subtotal: view.subtotal, discountPercent: view.discountPercent, discountBps: view.discountBps, discountAmount: view.discountAmount, amount: view.amount,
          checkoutUrl: undefined,
        });
      }
    } catch (err) {
      // The request is invalid (bad product/package/quantity): it is refused exactly as a stored order would be.
      if (err instanceof ProductNotFoundError) return c.json({ error: "Product not found" }, 404);
      if (err instanceof PackageNotFoundError) return c.json({ error: "Invalid package selected" }, 400);
      if (err instanceof InvalidQuantityError) return c.json({ error: "Invalid request", fields: { quantity: [err.message] } }, 400);
      throw err;
    }
  }
  // Safety net, started NOW and never awaited: the order is emailed in parallel with the
  // database write, so it exists somewhere even if the write is rejected. A replay sends
  // again on purpose - Resend's idempotency key makes that a no-op if the first one went out.
  const mailMeta = { ip: remoteIp || null, clientKind: c.get("clientKind") ?? null };
  sendInBackground(c, sendOrderBackup(c.env, parsed.data, mailMeta));
  let created = false;
  try {
    const { order, checkoutUrl } = await orderService.createOrder(db, c.env, parsed.data, {
      // The row the guard already found, so a replay does not repeat the lookup.
      prefetched: c.get("prefetchedOrder") ?? null,
      // The guard already found no order under this key; createOrder does not ask again (the unique constraint still decides a race).
      idempotencyKeyUnused: c.get("idempotencyKeyUnused") === true,
      // The product record read a moment ago FOR THIS REQUEST (never one cached from another order): it is not read twice.
      product: product ?? undefined,
      tiersRead,
      // The same header the abuse layer keyed on, so the two cannot disagree about
      // which address an order came from.
      ip: remoteIp || null,
      // Declared device token and coarse client kind, both already validated by the
      // guard. Read from the context rather than the request again, so the value
      // stored on the order is exactly the one that was observed.
      deviceId: c.get("deviceId") ?? null,
      clientKind: c.get("clientKind") ?? null,
      botCheck,
      riskFlags: creationFlags,
      // Status history, auto-assign and the admin notification follow the stored order; none of them is part of the answer.
      defer: (work) => runInBackground(c, work, "order_bookkeeping_failed"),
    });
    created = true;
    // Everything below is internal bookkeeping about an order that is ALREADY stored: the Cloudflare verification, the
    // review labels and the abuse counters. None of it can fail or slow the customer's response, so it runs in the
    // background (waitUntil on the Worker). Each step logs its own failure, and an interrupted verification leaves the order
    // honestly "unverified" rather than claiming anything.
    runInBackground(c, () => afterOrder({
      c, db, order, input: parsed.data, isReplay, tokenToCheck, botCheck, remoteIp, riskFlags,
    }), "order_post_processing_failed");
    noteOrderOutcomeInBackground(c, "created", { status: order.status, id: order.id });
    // A device or address spreading orders over many different phones is raised as an alert for a person to judge;
    // it runs after the response is decided, never delays it, and never touches the order beyond a tag.
    sendInBackground(c, evaluateRpf(db, c.env, reqMeta));
    // Never echo back any price-related field the client sent - every field
    // below is the value the server computed, so the thank-you page can show
    // an accurate breakdown without recomputing anything itself.
    return c.json({
      orderId: order.id,
      reference: order.reference,
      customerEmail: order.customerEmail,
      // Echoed to the browser that just sent it: with no email on file, this (with the reference) is how "Try payment again" proves the order is theirs.
      phone: order.phone,
      paymentMethod: order.paymentMethod,
      status: order.status,
      flaggedLate: order.flaggedLate,
      packageId: order.packageId,
      packageItems: order.packageItems ?? null,
      quantity: order.quantity,
      unitPrice: order.unitPrice,
      subtotal: order.subtotal,
      discountPercent: order.discountPercent,
      discountBps: order.discountBps ?? order.discountPercent * 100,
      discountAmount: order.discountAmount,
      amount: order.amount,
      checkoutUrl,
    });
  } catch (err) {
    const failed = (reason: string) => {
      if (!created) {
        sendInBackground(c, sendOrderFailureAlert(c.env, db, parsed.data, mailMeta, reason,
          err instanceof Error ? err.message : String(err)));
      }
    };
    if (err instanceof ProductNotFoundError) { failed("product_not_found"); return c.json({ error: "Product not found" }, 404); }
    if (err instanceof PackageNotFoundError) return c.json({ error: "Invalid package selected" }, 400);
    // 409: nothing was written. The customer was shown a different total than the server computes now. The body follows the
    // storefront client's refusal shape ({ error: CODE, message }): it shows `message` to the customer and treats the code as a code.
    if (err instanceof PriceChangedError) return c.json({ error: "PRICE_CHANGED", message: err.message, amount: err.currentAmount }, 409);
    if (err instanceof InvalidQuantityError) {
      return c.json({ error: "Invalid request", fields: { quantity: [err.message] } }, 400);
    }
    if (err instanceof CodNotAvailableError) {
      // Same shape as a schema failure on purpose: fields.paymentMethod[0] is
      // the exact string orchestrate.js prints under the payment field, which is
      // also the string codRules.js predicts with - so the warning shown before
      // submit and the one shown after can never drift apart.
      return c.json({
        error: err.message,
        fields: { paymentMethod: [err.message] },
        codReason: err.reason,
      }, 400);
    }
    if (err instanceof PaymentUnavailableError) {
      // Payment initialization can fail AFTER orderService has committed the order.
      // Recover that row by idempotency key and return it as an accepted order so the
      // browser keeps the same reference and the thank-you page can show pending/failed
      // status from the backend, with the existing-order retry path when eligible.
      const saved = await ordersRepo.findByIdempotencyKey(db, parsed.data.idempotencyKey).catch(() => null);
      if (saved && saved.paymentMethod === "pay_now") {
        created = true;
        noteOrderOutcomeInBackground(c, "created", { status: saved.status, id: saved.id });
        return c.json({
          orderId: saved.id,
          reference: saved.reference,
          customerEmail: saved.customerEmail,
          phone: saved.phone,
          paymentMethod: saved.paymentMethod,
          status: saved.status,
          flaggedLate: saved.flaggedLate,
          packageId: saved.packageId,
          packageItems: saved.packageItems ?? null,
          quantity: saved.quantity,
          unitPrice: saved.unitPrice,
          subtotal: saved.subtotal,
          discountPercent: saved.discountPercent,
          discountAmount: saved.discountAmount,
          amount: saved.amount,
          checkoutUrl: null,
          paymentInitializationPending: true,
        });
      }
      failed("payment_unavailable");
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof PaymentMethodMismatchError) {
      // The idempotency key is being replayed with a different payment method:
      // the stored order is a different intent than this request. 400 (not 409)
      // on purpose — the client treats every non-429 rejection as terminal and
      // drops the key, so the very next submit starts clean.
      return c.json({ error: err.message }, 400);
    }

    // Anything else - including the database rejecting the order - is a lost order unless
    // someone is told: send the full payload to the admin before the 500 goes out.
    failed("order_not_saved");
    throw err;
  }
};

// Both registrations use ONE entry handler. A request whose path is not an order address returns next() from here - and because this is
// the only handler of its route, next() moves on to the NEXT ROUTE (it would not if the guard and handler were chained after the gate
// on the same registration), so no other single-segment POST route is shadowed. For an order address the guard and the handler run in
// the same order as before: orderGuard first, then createOrder.
async function orderEntry(c: Context<{ Bindings: Env; Variables: OrderGuardVars }>, next: Next) {
  const gate = await orderAddressGate(c);
  if (gate === "pass") return next();
  if (gate !== "go") return gate;
  let out: Response | undefined;
  const early = await orderGuard(c, async () => { out = await createOrder(c); });
  return early ?? out;
}
ordersRoute.post(LEGACY_ORDER_PATH, orderEntry);
ordersRoute.post("/:orderAddress", orderEntry);


/**
 * The internal follow-up to a stored order, run off the response path. Order of concern: the Cloudflare answer first (it
 * decides the bot-check note and a flag), then the review labels. Every step is independent: one failing is logged and the
 * rest still run.
 *
 * A late answer can never overwrite a more authoritative one: the update only applies while the order still carries the
 * state it was stored with ("unverified" for a fresh order; missing/unverified/failed for an upgrade by a replay), so a
 * verified order is never downgraded and a concurrent result cannot be lost to an older one.
 */
async function afterOrder(a: {
  c: Context; db: Db; order: OrderRow; input: OrderInput; isReplay: boolean; tokenToCheck: string | null;
  botCheck: "verified" | "missing" | "unverified" | "failed" | "off"; remoteIp: string; riskFlags: string[];
}): Promise<void> {
  const { c, db, order, input, isReplay, tokenToCheck, remoteIp } = a;
  const flags = [...a.riskFlags];
  let state = a.botCheck;
  const env = c.env as Env;

  if (tokenToCheck) {
    const why: { codes?: string[] } = {};
    const outcome = await verifyTurnstileOutcome(env, tokenToCheck, remoteIp, input.idempotencyKey, why);
    const from = isReplay ? ["missing", "unverified", "failed"] : ["unverified"];
    if (outcome === "ok") {
      state = "verified";
      await ordersRepo.setBotCheckIf(db, order.id, "verified", from).catch(swallow("orders_best_effort_failed"));
    } else if (outcome === "failed") {
      // A token Cloudflare does not recognise: counted as abuse evidence and the order is flagged, but it is STORED (a refusal
      // lost real customers: a token that expired on a slow phone, a retry, a blocked script's leftover value).
      state = "failed";
      flags.push("bot_check_failed");
      console.warn(JSON.stringify({ event: "order_stored_despite_refused_token", detail: (why.codes ?? []).join(",").slice(0, 120) }));
      if (!isReplay) await ordersRepo.setBotCheckIf(db, order.id, "failed", from).catch(swallow("orders_best_effort_failed"));
      await noteOrderOutcome(c as never, "turnstile_failed").catch(swallow("orders_best_effort_failed"));
    }
    // "unavailable" (Cloudflare slow or down, expired/spent token): the order stays "unverified" for a person to review.
  }

  if (isReplay) return; // a replay creates nothing new to label

  // Fail-open needs brakes, but a brake that REFUSES loses real orders: many phones share one mobile-network address in
  // Nigeria. The order is stored and flagged for a person instead. This order itself is already stored and counted, so it is
  // excluded from the count of OTHERS.
  if ((state === "missing" || state === "unverified" || state === "failed") && remoteIp) {
    const recent = await ordersRepo.unverifiedFromIpInLastHour(db, remoteIp).catch(() => 0);
    if (recent - 1 >= UNVERIFIED_PER_IP_PER_HOUR) flags.push("unverified_burst");
  }

  // Internal review labels: the flags above plus any earlier open order this looks like a repeat of.
  const labels = await reviewLabels(db, order, input, flags).catch((err) => { logError("order_risk_labelling_failed", err); return null; });
  if (labels) await ordersRepo.addRisk(db, order.id, labels).catch(swallow("orders_best_effort_failed"));
}

/**
 * What a person reviewing this order should know: the flags decided above plus any earlier open order it looks like a repeat
 * of. Pure labelling - see src/abuse/duplicateOrders.ts for why it is narrow and why it can never refuse anyone.
 */
async function reviewLabels(db: Db, order: OrderRow, input: OrderInput, flags: string[]) {
  const numbers = [normalizePhone(input.phone), normalizePhone(input.whatsapp)].filter((n): n is string => Boolean(n));
  const candidates = await ordersRepo.duplicateCandidates(db, {
    productId: order.productId, excludeId: order.id, since: new Date(order.createdAt.getTime() - 24 * 3_600_000), ip: order.createdFromIp,
    numbers: [...new Set(numbers)], rawNumbers: [...new Set([input.phone, input.whatsapp])],
    nameLower: input.customerName.trim().toLowerCase(), addressLower: input.address.trim().toLowerCase(),
  });
  const refs = findDuplicates(
    { productId: order.productId, phone: input.phone, whatsapp: input.whatsapp, customerName: input.customerName, address: input.address, createdAt: order.createdAt },
    candidates.map((c) => ({ id: c.id, reference: c.reference, productId: c.productId, phone: c.phone, whatsapp: c.whatsapp, customerName: c.customerName, address: c.address, status: c.status, createdAt: c.createdAt })),
  );
  // Every order, any payment method: another recent order from the same address (taken from the same query, so no extra database call). Shared networks are common: a label for a person, never a refusal.
  const sameIp = order.createdFromIp ? candidates.filter((c) => c.createdFromIp === order.createdFromIp).length : 0;
  const out = [...flags];
  if (refs.length) out.push("probable_duplicate");
  if (sameIp > 0) out.push("same_ip_repeat");
  return { flags: out, duplicateRefs: refs };
}
