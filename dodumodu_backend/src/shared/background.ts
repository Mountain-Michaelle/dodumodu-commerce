import type { Context } from "hono";
import { swallow } from "./logger";

// Work that must still happen but must never make a customer wait: run through the Worker's own background mechanism
// (`executionCtx.waitUntil`, which keeps the invocation alive until the promise settles) and, on Node (tests, local dev),
// detached. A failure is LOGGED under the given event name, never thrown and never silent.
//
// Tracked in `pending` so tests and a graceful shutdown can wait for everything that was started (flushBackground).
const pending = new Set<Promise<unknown>>();

export async function flushBackground(): Promise<void> {
  while (pending.size > 0) await Promise.allSettled([...pending]);
}

/** Start `work` now, off the response path. `work` may be a promise or a function returning one (errors thrown synchronously are caught too). */
export function runInBackground(c: Context, work: Promise<unknown> | (() => Promise<unknown>), event: string): void {
  let p: Promise<unknown>;
  try { p = typeof work === "function" ? work() : work; } catch (err) { p = Promise.reject(err); }
  const tracked: Promise<unknown> = p.catch(swallow(event)).finally(() => pending.delete(tracked));
  pending.add(tracked);
  try {
    const ctx = (c as Context & { executionCtx?: { waitUntil?: (x: Promise<unknown>) => void } }).executionCtx;
    if (ctx?.waitUntil) ctx.waitUntil(tracked);
  } catch {
    /* Node: the executionCtx getter throws; the promise simply runs detached */
  }
}
