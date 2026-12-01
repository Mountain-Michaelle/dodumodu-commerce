// Repeated cancelled/declined Pay now payments. A person (an address or a phone number) whose payments failed or were cancelled
// FAILED_PAYMENT_LIMIT times in the last 24 hours may not start another Pay now checkout until the oldest of those drops out of
// the window. Pay on delivery is never affected, and nothing is blocked for good: the answer is a number of seconds to wait.
//
// PURE: the guard reads the failed orders' times (newest first) and asks how long to wait. Fail open on any error (see orderGuard).
export const FAILED_PAYMENT_LIMIT = 5;
export const FAILED_PAYMENT_WINDOW_MS = 24 * 3_600_000;

export function failedPaymentLimit(raw: string | undefined): number {
  const n = Number.parseInt(raw ?? "", 10);
  return Number.isInteger(n) && n >= 1 && n <= 50 ? n : FAILED_PAYMENT_LIMIT;
}

/** Seconds until another Pay now attempt is allowed; 0 when it is allowed now. `failedAt` is newest first. */
export function failedPaymentWaitSeconds(failedAt: Date[], now: Date, limit = FAILED_PAYMENT_LIMIT): number {
  const inWindow = failedAt.filter((t) => now.getTime() - t.getTime() < FAILED_PAYMENT_WINDOW_MS)
    .sort((a, b) => b.getTime() - a.getTime());
  if (inWindow.length < limit) return 0;
  const frees = inWindow[limit - 1].getTime() + FAILED_PAYMENT_WINDOW_MS - now.getTime();
  return Math.max(1, Math.ceil(frees / 1000));
}
