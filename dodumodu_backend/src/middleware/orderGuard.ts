import { browserLabel } from "../abuse/spamDetect";
import type { Context, Next } from "hono";
import type { Env } from "../env";
import { createDb } from "../db";
import { ordersRepo, type OrderRow } from "../data/ordersRepo";
import { productsRepo } from "../data/productsRepo";
import { evaluate, recordOutcome } from "../abuse/guardService";
import { admit } from "../abuse/admission";
import { alertRateLimited } from "../services/rateLimitAlerts";
import { abuseConfigFrom } from "../abuse/config";
import { failedPaymentLimit, failedPaymentWaitSeconds } from "../abuse/failedPayments";
import * as spamRepo from "../abuse/spamRepo";
import { normalizePhone } from "../shared/normalizePhone";
import { runInBackground } from "../shared/background";

const MAX_BODY_BYTES = 10 * 1024; // 10KB
// An identical order from the same address inside this window is the same order (see findRecentSameOrder).
export const SAME_ORDER_WINDOW_SECONDS = 120;

// The header a client uses to declare a stable device token. Chosen to be
// unambiguous and impossible to confuse with a forwarding header.
const DEVICE_HEADER = "x-dodumodu-device";

/**
 * The verified client address, or null.
 *
 * Two things this deliberately does NOT do. It does not substitute a placeholder
 * for a missing header, because a shared placeholder turns every header-less
 * request into one group and every threshold into a measurement of unrelated
 * strangers. And it does not consult a client-supplied forwarding header: those
 * are trivially forged, and a forgeable subject key would let a single actor
 * spread itself across every other customer's bucket.
 *
 * Returns null rather than throwing. A malformed header is a reason to observe
 * less, not a reason to fail an order.
 */
function readIp(c: Context<{ Bindings: Env; Variables: Vars }>): string | null {
  const raw = c.req.header("cf-connecting-ip");
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

// Kept from the limiter this replaces: a body cap is cheap defence against a huge
// payload arriving before any other check runs, and losing it in the move would be
// a silent regression.
export type OrderGuardVars = {
  parsedBody: unknown;
  prefetchedOrder?: OrderRow | null;
  /** The product read started by the guard (null when it found none or failed). The route uses it only if the id matches. */
  productPrefetch?: Promise<Awaited<ReturnType<typeof productsRepo.findById>> | null>;
  /** True when the guard looked the idempotency key up for this request and found no order. */
  idempotencyKeyUnused?: boolean;
  /** The verified address, or null. */
  clientIp?: string | null;
  /** The client-declared device token, or null. NOT a fingerprint. */
  deviceId?: string | null;
  /** in_app | browser | unknown. */
  clientKind?: string;
  /** A coarse label such as "Chrome 120 · Android", or null. Never the raw User-Agent. */
  browser?: string | null;
};
type Vars = OrderGuardVars;

// The order-form abuse guard - the SINGLE abuse authority for this endpoint.
//
// ORDER OF OPERATIONS, and the reason for it:
//
//   1. body-size cap
//   2. idempotency lookup        <-- FIRST order-safety decision
//   3. only then: abuse observation
//
// The idempotency lookup deliberately precedes any abuse bookkeeping. A replay of
// an already-processed request is not abuse evidence: it is the SAME customer
// retrying because their network dropped, which is exactly the behaviour that must
// never be counted, never be flagged, and never extend a restriction. Charging a
// retry against someone's limit is how a protection layer costs a real customer
// their order.
//
// The check is deliberately LENIENT: the idempotency key is read from the parsed
// body without running the full schema, because the schema's job is to decide
// whether this is a well-formed ORDER, and a replay is not an order at all. A
// body that fails the schema later is simply not a replay, which is the safe
// direction - it is counted like any other attempt.
//
// SHADOW MODE: `evaluate` returns a verdict as data. This middleware does not and
// CANNOT reject anything. Turning rejection on is a deliberate later change, not
// something this file does implicitly.
export async function orderGuard(c: Context<{ Bindings: Env; Variables: Vars }>, next: Next) {
  // The body is parsed here rather than in the route, because the guard needs the
  // idempotency key BEFORE schema validation can decide this is a well-formed
  // order. Re-attaching it keeps the route from re-reading the stream, exactly as
  // the previous limiter did.
  const contentLength = Number(c.req.header("content-length") ?? "0");
  if (contentLength > MAX_BODY_BYTES) {
    return c.json({ error: "Request body too large" }, 413);
  }

  const raw = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  c.set("parsedBody", raw);
  const body = raw;
  // Resolve the canonical identity ONCE here, because two things need it: the
  // spam-flag check below, and the observation layer. Both use the same normalizer,
  // so a flag and an observation can never disagree about who this is.
  const phoneNorm = normalizePhone(typeof body?.phone === "string" ? body.phone : null);
  const idempotencyKey = typeof body?.idempotencyKey === "string" ? body.idempotencyKey : null;
  // cf-connecting-ip only. Never a client-supplied forwarding header: those are
  // trivially forged, and a forgeable key would let one actor spread load across
  // every other customer's bucket.
  //
  // A MISSING HEADER IS null, NOT a sentinel string. An earlier version used the
  // literal "unknown", which quietly created a bucket that every header-less request
  // shared - so one misconfigured proxy would pool unrelated customers into a single
  // subject, and any threshold would then be measuring the sum of every visitor on
  // the internet. null cannot be grouped, so a request with no verified address is
  // simply not counted. Fail-open by construction, not by an intention somebody has
  // to remember.
  const ip = readIp(c);
  const deviceId = readDeviceId(c);
  const clientKind = readClientKind(c);
  // Published on the context so the route can persist them with the order. The guard
  // reads them for observation; the route is what writes them.
  c.set("clientIp", ip);
  c.set("deviceId", deviceId);
  c.set("clientKind", clientKind);
  c.set("browser", browserLabel(c.req.header("user-agent")));
  const db = createDb(c.env.DATABASE_URL);

  // The three lookups below (idempotency key, the same order again, the manual spam flag) do not depend on one another's DATA, so
  // the last two are sent now, together with the first, instead of waiting their turn: about two network round trips less on
  // every new order. Their answers are still READ and ACTED ON in the original order (a replay first, then the flag), and each
  // keeps its own error handling. A "same order" read made for a request that turns out to be a replay is simply ignored.
  const settle = <T>(p: Promise<T>) => p.then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error }));
  const sameOrderEligible = Boolean(ip && body && typeof body.phone === "string" && typeof body.customerName === "string"
    && typeof body.productId === "number" && Number.isInteger(body.productId) && typeof body.paymentMethod === "string");
  const sameRead = sameOrderEligible
    ? settle(ordersRepo.findRecentSameOrder(db, {
      ip: ip as string, productId: body!.productId as number, packageId: typeof body!.packageId === "string" ? body!.packageId : null,
      quantity: typeof body!.quantity === "number" ? body!.quantity : 1, paymentMethod: body!.paymentMethod as string,
      phone: (body!.phone as string).trim(), nameLower: (body!.customerName as string).trim().toLowerCase(), seconds: SAME_ORDER_WINDOW_SECONDS,
    }))
    : null;
  // Pay now only: how many of this address's / phone's payments were cancelled or declined in the last 24 hours. Sent with the other
  // reads (no extra wait); it fails open. Pay on delivery never starts a payment, so it never asks.
  const failLimit = failedPaymentLimit(c.env.FAILED_PAYMENT_LIMIT);
  const failedRead = body?.paymentMethod === "pay_now" && (ip || phoneNorm) && !abuseConfigFrom(c.env as unknown as Record<string, string | undefined>).ipAllowlist.includes(ip ?? "")
    ? settle(ordersRepo.recentFailedPayments(db, { ip, phoneNorm, limit: failLimit })) : null;
  const flagRead = phoneNorm ? settle(spamRepo.findActive(db, phoneNorm)) : null;
  // The product the order is for is read now, with the guard's own lookups, so the route does not start that read after them.
  // The route uses it only when its id matches the validated body; otherwise it reads for itself.
  if (body && typeof body.productId === "number" && Number.isInteger(body.productId)) {
    c.set("productPrefetch", productsRepo.findById(db, body.productId).catch(() => null));
  }
  // The admission check (an index lookup for an active block) does not depend on anything above, so it is in flight with them
  // instead of after them. Its answer is still read in the same place and order as before: a replay and a manual flag outrank it.
  const admissionRead = settle(admit(db, c.env, { ip, deviceId }, (event) => {
    // Everything here is server-side only. None of this text reaches the customer.
    console.warn(JSON.stringify(event));
  }, (work) => runInBackground(c, work, "abuse_burst_observation_failed")));

  let replay = false;
  if (idempotencyKey && idempotencyKey.length > 0) {
    try {
      const existing = await ordersRepo.findByIdempotencyKey(db, idempotencyKey);
      replay = existing !== null;
      if (!replay) c.set("idempotencyKeyUnused", true);
      if (replay) {
        // Hand the row to the route so createOrder does not repeat the lookup.
        // One authority, one lookup: the route still falls back to querying itself
        // when this is absent, so behaviour is unchanged either way.
        c.set("prefetchedOrder", existing);
      }
    } catch (error) {
      // Idempotency is EXISTING order-safety logic and must NOT fail open here.
      // If we cannot check it, we cannot claim the request is a replay, so we
      // continue as a normal attempt and let orderService perform its own lookup
      // and its own unique-violation handling. The abuse layer is the only thing
      // allowed to fail open; this simply declines to assert a conclusion.
      console.error(JSON.stringify({
        event: "abuse_idempotency_lookup_failed",
        detail: error instanceof Error ? error.message : String(error),
      }));
    }
  }

  // The SAME order again within two minutes from the same address (a reload, a second tab, a double tap that carries a fresh
  // idempotency key) is a replay too: it reuses the stored order and never creates another. Needs a recorded address, a
  // well-formed body and an exact match on product, package, quantity, payment method, phone and name - anything less is
  // simply not treated as a duplicate (a genuine repeat purchase later than the window is a new order).
  if (!replay && sameRead) {
    const outcome = await sameRead;
    if (outcome.ok) {
      if (outcome.value) { replay = true; c.set("prefetchedOrder", outcome.value); }
    } else {
      // Never refuse or fail an order because this extra check could not run.
      console.error(JSON.stringify({ event: "same_order_lookup_failed", detail: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) }));
    }
  }

  // A manual spam flag is the one hard restriction, and it is the ONLY thing that
  // can refuse an order in Phase 3. It applies to FUTURE requests only and it was
  // placed by a human who gave a reason - there is no heuristic path to it.
  //
  // A null phoneNorm is NOT flagged: we could not identify the customer, so we
  // must not invent an identity and then exclude them on the strength of it.
  let flag: Awaited<ReturnType<typeof spamRepo.findActive>> = null;
  if (flagRead) {
    const outcome = await flagRead;
    if (outcome.ok) flag = outcome.value;
    else {
      // Fail OPEN. Order creation needs this same database, so refusing here could
      // not protect anything it was not already preventing.
      const error = outcome.error;
      console.error(JSON.stringify({
        event: "abuse_system_error", stage: "spam_flag_lookup", ip,
        detail: error instanceof Error ? error.message : String(error),
      }));
    }
  }
  if (flag) {
    return c.json({
      error: "ORDER_NOT_ACCEPTED",
      message: "We are unable to accept this order at the moment. If you believe this is a mistake, please contact us and we will help.",
    }, 403);
  }

  // Too many cancelled/declined Pay now payments: no new checkout (and so no call to Paystack) until the oldest one is 24 hours old.
  // Not a block on the person: Pay on delivery, and the same order after the wait, are untouched. Fails open.
  if (failedRead) {
    const outcome = await failedRead;
    if (outcome.ok) {
      const wait = failedPaymentWaitSeconds(outcome.value, new Date(), failLimit);
      if (wait > 0) {
        c.header("Retry-After", String(wait));
        alertRateLimited(c, "payment_attempts", `${failLimit} Pay now payments did not complete in 24 hours; new card checkouts are paused for ${Math.ceil(wait / 60)} more minutes.`);
        return c.json({ error: "PAYMENT_RATE_LIMITED", message: "Too many payments did not complete.", retryAfterSeconds: wait }, 429);
      }
    } else {
      console.error(JSON.stringify({ event: "failed_payment_lookup_failed", detail: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) }));
    }
  }

  // Observation only. The verdict is logged; nothing acts on it (nothing below reads it, and the burst rules read `orders`,
  // not these counters). So it runs in the background and the customer's order does not wait for three counter writes.
  // evaluate() never throws and fails open on its own; anything that still escapes is logged.
  runInBackground(c, () => evaluate(db, c.env, {
    ip,
    rawPhone: typeof body?.phone === "string" ? body.phone : null,
    replay,
  }), "abuse_observation_failed");

  // ---- Admission: the only automatic refusal in the system ----
  //
  // Placed AFTER the idempotency lookup and AFTER the manual spam flag, and that
  // ordering is the point. A retry of an order that already exists is not a new
  // attempt, so it must never be refused; and a human who flagged a number has
  // already made their decision, which outranks any heuristic.
  //
  // With RL_AUTO_BLOCK=shadow this logs what it would have done and refuses nobody.
  // It is inert until the switch is set to "on", which is a deliberate act.
  const admissionOutcome = await admissionRead;
  if (!admissionOutcome.ok) throw admissionOutcome.error; // admit() fails open itself and does not throw; this keeps the old behaviour if it ever does
  const admission = admissionOutcome.value;
  if (!admission.allowed) {
    // Retry-After is the authoritative machine-readable form; the body repeats it so
    // a fetch() caller can show it without parsing headers.
    c.header("Retry-After", String(admission.response.body.retryAfterSeconds));
    alertRateLimited(c, "order_blocked", `Order refused: ${admission.detail ?? "abuse rule"}.`, { extra: [["Blocked for", `${admission.response.body.retryAfterSeconds} seconds`]] });
    return c.json(admission.response.body, admission.response.status);
  }

  await next();
}

/**
 * The client-declared device token, or null.
 *
 * NOT A FINGERPRINT. Nothing here inspects the canvas, fonts, GPU, screen or any
 * characteristic of the device. The client volunteers one random value and reuses
 * it; we store it, count it, and can block it.
 *
 * That is a deliberately limited instrument and the limits are known: a value the
 * client chooses is a value the client can rotate, so a bot that does so defeats
 * V1 entirely. That gap is reported in the shadow report rather than hidden, and V2
 * exists because of it - not because the device id is strong evidence.
 *
 * Validated hard because this string is attacker-controlled AND becomes a block key.
 * A 10KB token, a control character or a whitespace-only value must never become a
 * subject. Length is capped at 64 and the alphabet is a plain UUID/hex shape;
 * anything else is null, which is absent evidence rather than an error.
 */
function readDeviceId(c: Context<{ Bindings: Env; Variables: Vars }>): string | null {
  const raw = c.req.header(DEVICE_HEADER);
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return null;
  return /^[A-Za-z0-9._:-]+$/.test(trimmed) ? trimmed : null;
}

/**
 * A coarse client classification. Never the raw User-Agent.
 *
 * The shadow report asks one question - in-app browser or ordinary one - because
 * social traffic arrives through app browsers and that shapes what "normal" looks
 * like. Retaining a full UA string on every order would be personal data kept for
 * no benefit, so only the answer is kept.
 */
function readClientKind(c: Context<{ Bindings: Env; Variables: Vars }>): string {
  const ua = c.req.header("user-agent");
  if (typeof ua !== "string" || ua.length === 0) return "unknown";
  // FBAN/FBAV are the Android in-app markers; iOS in-app browsers also report
  // Safari, so their vendor tokens are checked too.
  if (/FBAN|FBAV|Instagram|Line\/|TikTok|BytedanceWebview/i.test(ua)) return "in_app";
  return "browser";
}
/**
 * Record what actually happened, once the route knows.
 *
 * Called from the route AFTER the outcome is known, because these are different
 * facts: a request arriving is not the same as an order being created, and an order
 * being created is not the same as it reaching a paid or delivered state. Counting
 * a failure here is what lets the rule tell a retry storm (nothing succeeds) from a
 * shared network (something succeeds) apart.
 */
export async function noteOrderOutcome(
  c: Context<{ Bindings: Env; Variables: Vars }>,
  outcome: "created" | "validation_failed" | "turnstile_failed",
  order?: { status?: string; id?: number } | null,
) {
  const ip = readIp(c);
  await recordOutcome(createDb(c.env.DATABASE_URL), c.env, {
    ip,
    outcome,
    orderStatus: order?.status ?? null,
    orderId: order?.id ?? null,
  });
}

/** noteOrderOutcome off the response path (tracked, logged on failure). The counters are evidence for later requests, not for this one. */
export function noteOrderOutcomeInBackground(
  c: Context<{ Bindings: Env; Variables: Vars }>,
  outcome: "created" | "validation_failed" | "turnstile_failed",
  order?: { status?: string; id?: number } | null,
): void {
  runInBackground(c, () => noteOrderOutcome(c, outcome, order), "abuse_outcome_record_failed");
}
