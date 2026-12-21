// The on/off switch for the Worker's five-minute background run (payment reconciliation + the page rebuild after a new deploy).
//
// WHY: every run is a Worker invocation and wakes the database, so during a paid campaign the operator wants it OFF. The switch lives in KV
// (not a Worker variable or the database) on purpose: flipping it needs no deploy, survives every deploy, and CHECKING it costs one KV read
// and never touches the database, so a paused run lets the database sleep.
//
// SAFETY: it fails OPEN. If KV cannot be read the jobs run; a broken switch must never be the reason a payment is not reconciled. A pause may
// carry an end time; it is stored with a KV expiry too, so it lifts itself even if nobody opens the console again.
import type { Env } from "../env";

export const PAUSE_KEY = "ops:background-jobs-paused";
/** The longest a pause may last: a month. Longer is a decision to turn the jobs off, not to pause them. */
export const MAX_PAUSE_HOURS = 24 * 30;

export interface BackgroundJobsState {
  paused: boolean;
  /** ISO time the pause ends by itself, or null for "until I resume". */
  until: string | null;
  pausedBy: string;
  pausedAt: string | null;
}

const RUNNING: BackgroundJobsState = { paused: false, until: null, pausedBy: "", pausedAt: null };

export async function readState(env: Pick<Env, "RATE_LIMIT_KV">, now = Date.now()): Promise<BackgroundJobsState> {
  const raw = await env.RATE_LIMIT_KV.get(PAUSE_KEY);
  if (!raw) return RUNNING;
  let parsed: Partial<BackgroundJobsState>;
  try { parsed = JSON.parse(raw); } catch { return RUNNING; }
  const until = typeof parsed.until === "string" ? parsed.until : null;
  if (until && Date.parse(until) <= now) return RUNNING; // expired; KV removes the key on its own shortly
  return { paused: true, until, pausedBy: String(parsed.pausedBy ?? ""), pausedAt: typeof parsed.pausedAt === "string" ? parsed.pausedAt : null };
}

/** True when the scheduled run should do nothing. Any failure to read the switch means "run". */
export async function isPaused(env: Pick<Env, "RATE_LIMIT_KV">, now = Date.now()): Promise<boolean> {
  try { return (await readState(env, now)).paused; } catch { return false; }
}

export async function pause(
  env: Pick<Env, "RATE_LIMIT_KV">, options: { hours: number | null; by: string }, now = Date.now(),
): Promise<BackgroundJobsState> {
  const hours = options.hours;
  if (hours !== null && (!Number.isFinite(hours) || hours < 1 || hours > MAX_PAUSE_HOURS)) {
    throw new RangeError(`hours must be between 1 and ${MAX_PAUSE_HOURS}`);
  }
  const state: BackgroundJobsState = {
    paused: true,
    until: hours === null ? null : new Date(now + hours * 3_600_000).toISOString(),
    pausedBy: options.by,
    pausedAt: new Date(now).toISOString(),
  };
  // KV's own expiry (seconds, at least 60) is the backstop for the end time kept in the value.
  await env.RATE_LIMIT_KV.put(PAUSE_KEY, JSON.stringify(state), hours === null ? undefined : { expirationTtl: Math.max(60, Math.round(hours * 3600)) });
  return state;
}

export async function resume(env: Pick<Env, "RATE_LIMIT_KV">): Promise<BackgroundJobsState> {
  await env.RATE_LIMIT_KV.delete(PAUSE_KEY);
  return RUNNING;
}
