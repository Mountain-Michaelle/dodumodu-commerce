import type { Context, Next } from "hono";
import type { Env } from "../env";
import { ACCESS_EMAIL_HEADER } from "../auth/adminAuth";
import { alertRateLimited } from "../services/rateLimitAlerts";



// REMOVED: the per-phone KV order limiter that used to live here.
//
// It keyed on the RAW phone string, so "08012345678" and "+2348012345678" were
// two different buckets and the limit was bypassable by reformatting. It read and
// wrote the counter separately, so concurrent bursts lost increments - and KV
// allows only one write per second per key, so it lost them exactly when they
// mattered. It also counted RETRIES, so a customer whose network dropped mid
// checkout could exhaust their own limit.
//
// Its replacement is orderGuard (src/middleware/orderGuard.ts): idempotency first,
// canonical phone identity, and atomic counters. Deleting it here is deliberate -
// two limiters on one endpoint is how a block arrives from the wrong one.

// Fixed-window counters kept in THIS instance's memory. They used to live in Workers KV, and that is what exhausted the KV quota: every
// admin request (the console's 3 s build-status polling included), every payment-status poll and every callback cost one KV read plus
// one KV write, and the free plan allows only 1,000 writes a day. These limits are a brake on a runaway script or a stolen session, not
// an exact meter, so a per-instance count is the right tool: no KV, no network hop, nothing to run out of. The cost is that each
// Worker instance counts for itself, so the ceiling is approximate across instances. Orders are NOT limited here: orderGuard
// counts them atomically in Postgres.
//
// The KV binding object is used only as the IDENTITY of a store (a WeakMap key): it is never read or written. That keeps stores
// separate per binding, so tests (which hand each case its own stub) do not share counters.
type Window = { count: number; resetAt: number };
const stores = new WeakMap<object, Map<string, Window>>();
const looseStore = new Map<string, Window>();
const MAX_KEYS = 5000;

function storeFor(owner: unknown): Map<string, Window> {
  if (!owner || typeof owner !== "object") return looseStore;
  let s = stores.get(owner);
  if (!s) { s = new Map(); stores.set(owner, s); }
  return s;
}

/** Counts one hit for `key`; false when the window's limit is already used. Expired windows start afresh. */
function hit(owner: unknown, key: string, limit: number, windowSeconds: number, now = Date.now()): boolean {
  const s = storeFor(owner);
  if (s.size >= MAX_KEYS) {
    for (const [k, w] of s) if (w.resetAt <= now) s.delete(k);
    if (s.size >= MAX_KEYS) s.clear(); // a flood of distinct keys: forget them rather than grow without bound
  }
  const w = s.get(key);
  if (!w || now >= w.resetAt) { s.set(key, { count: 1, resetAt: now + windowSeconds * 1000 }); return true; }
  if (w.count >= limit) return false;
  w.count += 1;
  return true;
}

/** Test helper: the counter keys held for a binding. */
export function rateLimitKeys(owner: unknown): string[] { return [...storeFor(owner).keys()]; }

async function checkAndIncrement(kv: KVNamespace, key: string, limit: number, windowSeconds: number) {
  return hit(kv, key, limit, windowSeconds);
}

/** The console variant (same counter). It can never fail or wait: there is no KV to be slow, rejected or down. */
async function checkAndIncrementQuick(_c: Context, kv: KVNamespace, key: string, limit: number, windowSeconds: number) {
  return hit(kv, key, limit, windowSeconds);
}

/** General API rate limit — per IP. */
export async function apiRateLimit(c: Context<{ Bindings: Env }>, next: Next) {
  const ip = c.req.header("cf-connecting-ip") ?? "unknown";
  const limit = parseInt(c.env.RATE_LIMIT_API_PER_MINUTE, 10);
  const ok = await checkAndIncrement(c.env.RATE_LIMIT_KV, `api:${ip}`, limit, 60);
  if (!ok) {
    alertRateLimited(c, "api", `More than ${limit} requests in a minute from one IP address.`);
    return c.json({ error: "Too many requests" }, 429);
  }
  await next();
}

/**
 * Who to charge this request to.
 *
 * The operator email Cloudflare Access vouched for, falling back to the IP.
 * It reads the SAME header resolvePrincipal does rather than a Context variable, so
 * it can run on requests that never reached the authorization middleware - and so
 * adding it did not require threading a new variable through every admin sub-router's
 * type signature. The header is still only a KEY for a counter here: an unauthenticated
 * caller can forge it, but forging it just moves them into another bucket, and the
 * request itself is still refused downstream by resolvePrincipal.
 */
function adminIdentity(c: Context<{ Bindings: Env }>): string {
  return c.req.header(ACCESS_EMAIL_HEADER)
    ?? c.req.header("cf-connecting-ip")
    ?? "unknown";
}

/**
 * The admin limiter, which is a DIFFERENT limiter from the customer one.
 *
 * Why it cannot be the same: apiRateLimit keys on `api:${ip}`, which is also the
 * bucket for /page-data, /published and /create-order. Putting the admin console in
 * that bucket means an operator's own browsing competes with customer traffic for one
 * budget of RATE_LIMIT_API_PER_MINUTE (20/min by default) - and locally, where every
 * request is forced to 127.0.0.1, there is only ever ONE bucket. The symptom was a
 * console that locked itself out after about seven searches.
 *
 * Two things follow from this, and both are deliberate:
 *
 *  - It keys on the OPERATOR EMAIL, not the IP. An IP is the wrong identity for a
 *    person: it changes between networks, and a shared office or phone hotspot would
 *    pool several operators into one budget.
 *
 *  - The ceiling is high. This is a limit against a stolen session or a runaway
 *    script, not against a person using the console. Reading a list is cheap; the
 *    expensive endpoints are the WRITES, limited separately below.
 */
export async function adminRateLimit(c: Context<{ Bindings: Env }>, next: Next) {
  const identity = adminIdentity(c);
  const limit = parseInt(c.env.RATE_LIMIT_ADMIN_PER_MINUTE, 10) || 600;
  const ok = await checkAndIncrementQuick(c, c.env.RATE_LIMIT_KV, `admin:read:${identity}`, limit, 60);
  if (!ok) {
    alertRateLimited(c, "admin_read", `More than ${limit} admin console requests in a minute.`, { who: identity });
    return c.json({
      error: {
        code: "RATE_LIMITED",
        message: "You are going faster than the console allows. Wait a moment and try again.",
      },
    }, 429);
  }
  await next();
}

/**
 * A much tighter limit on the endpoints that CHANGE something.
 *
 * This is the real abuse surface: marking orders paid, running a bulk action,
 * uploading. Reading a table a hundred times a minute is a slow console; marking
 * four hundred orders paid in a minute is not.
 */
export async function adminWriteRateLimit(c: Context<{ Bindings: Env }>, next: Next) {
  const identity = adminIdentity(c);
  const limit = parseInt(c.env.RATE_LIMIT_ADMIN_WRITES_PER_MINUTE, 10) || 60;
  const ok = await checkAndIncrementQuick(c, c.env.RATE_LIMIT_KV, `admin:write:${identity}`, limit, 60);
  if (!ok) {
    alertRateLimited(c, "admin_write", `More than ${limit} admin changes (saves, uploads, bulk actions) in a minute.`, { who: identity });
    return c.json({
      error: {
        code: "RATE_LIMITED",
        message: "Too many changes in a short time. Wait a minute and try again.",
      },
    }, 429);
  }
  await next();
}
