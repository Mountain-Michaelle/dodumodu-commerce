// The app leaves the "work seen" marker for customer payment traffic, and only for that.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { app } from "../app";
import { resetMarkThrottle, WORK_KEY } from "./idleGate";

beforeEach(() => resetMarkThrottle());
async function hit(method: string, path: string) {
  const puts: string[] = []; const waits: Array<Promise<unknown>> = [];
  const env = { RATE_LIMIT_KV: { get: async () => null, put: async (k: string) => { puts.push(k); } }, ENVIRONMENT: "test", DATABASE_URL: "postgresql://u:p@127.0.0.1:1/none" } as never;
  try { await app.fetch(new Request("https://x.test" + path, { method }), env, { waitUntil: (p: Promise<unknown>) => { waits.push(p); }, passThroughOnException() {} } as never); } catch { /* the route itself may fail without a database */ }
  await Promise.all(waits);
  return puts;
}
test("a Paystack callback, a cart checkout and a webhook leave the marker", async () => {
  for (const [m, p] of [["GET", "/paystack/callback?reference=r"], ["POST", "/api/cart/checkout"], ["POST", "/paystack-webhook"]]) {
    resetMarkThrottle();
    assert.deepEqual(await hit(m, p), [WORK_KEY], `${m} ${p}`);
  }
});
test("page reads and probes leave nothing", async () => {
  for (const [m, p] of [["GET", "/"], ["GET", "/.env"], ["GET", "/page-data/x"]]) assert.deepEqual(await hit(m, p), [], `${m} ${p}`);
});
