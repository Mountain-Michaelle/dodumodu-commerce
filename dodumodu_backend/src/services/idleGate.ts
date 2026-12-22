// Lets the scheduled run end WITHOUT touching the database when there is nothing to do, so Neon can sleep between customers.
//
// WHY: a database that is queried every few minutes never reaches its auto-suspend, and compute hours are what the free Neon plan meters.
// Most runs find nothing: no order is waiting on a payment and the code version has already been dealt with. Those runs now cost two
// KV reads and no database wake-up.
//
// HOW (two markers in KV, both cheap and self-expiring):
//   - "work seen": set whenever a customer starts or finishes something that can leave payment work behind (an order, a cart checkout,
//     a Paystack callback or webhook). It lives six hours, so any payment is followed by plenty of full runs.
//   - "rebuild settled": set once the page rebuild for the current Worker version has finished (or never needed to run). A new deploy has a
//     new version id, so it is automatically "not settled" until the rebuild has been handled once.
//
// SAFETY: every failure means "run the jobs". A heartbeat window also forces a full run every six hours no matter what the markers
// say, so a marker that was never written (a missed request, a KV hiccup) delays reconciliation by at most six hours, never forever.
import type { Env } from "../env";

export const WORK_KEY = "ops:work-seen";
export const SETTLED_PREFIX = "ops:rebuild-settled:";
export const WORK_TTL_SECONDS = 6 * 3600;
export const SETTLED_TTL_SECONDS = 30 * 24 * 3600;
/** A full run is forced when the UTC hour is a multiple of this and the minute is inside HEARTBEAT_MINUTES (one cron slot). */
export const HEARTBEAT_EVERY_HOURS = 6;
export const HEARTBEAT_MINUTES = 15;
/** Marking costs a KV write, so one Worker instance marks at most this often (a burst of orders is one write). */
const MARK_GAP_MS = 5 * 60 * 1000;

type Kv = Pick<Env, "RATE_LIMIT_KV">;
let lastMarkedAt = 0;

/** Test helper: forget this instance's throttle. */
export function resetMarkThrottle(): void { lastMarkedAt = 0; }

/** Records that payment work may now exist. Never throws and never delays the request. */
export async function markWork(env: Kv, now = Date.now()): Promise<void> {
  if (now - lastMarkedAt < MARK_GAP_MS) return;
  lastMarkedAt = now;
  try { await env.RATE_LIMIT_KV.put(WORK_KEY, String(now), { expirationTtl: WORK_TTL_SECONDS }); } catch { lastMarkedAt = 0; }
}

/** Records that the rebuild for this Worker version needs no further attention. */
export async function markRebuildSettled(env: Kv, versionId: string): Promise<void> {
  try { await env.RATE_LIMIT_KV.put(SETTLED_PREFIX + versionId, "1", { expirationTtl: SETTLED_TTL_SECONDS }); } catch { /* the next run simply checks the database again */ }
}

export function inHeartbeatWindow(now: number): boolean {
  const d = new Date(now);
  return d.getUTCHours() % HEARTBEAT_EVERY_HOURS === 0 && d.getUTCMinutes() < HEARTBEAT_MINUTES;
}

/** True only when it is safe to skip everything: no recent customer activity, this version's rebuild settled, and not a heartbeat run. */
export async function isIdle(env: Kv & Pick<Env, "CF_VERSION_METADATA">, now = Date.now()): Promise<boolean> {
  try {
    if (inHeartbeatWindow(now)) return false;
    const versionId = env.CF_VERSION_METADATA?.id;
    if (!versionId) return false;
    const [work, settled] = await Promise.all([env.RATE_LIMIT_KV.get(WORK_KEY), env.RATE_LIMIT_KV.get(SETTLED_PREFIX + versionId)]);
    return !work && !!settled;
  } catch { return false; }
}
