import test from "node:test";
import assert from "node:assert/strict";
import { failedPaymentWaitSeconds, failedPaymentLimit, FAILED_PAYMENT_WINDOW_MS } from "./failedPayments";

const now = new Date("2026-11-30T12:00:00Z");
const ago = (h: number) => new Date(now.getTime() - h * 3_600_000);

test("fewer than the limit: allowed", () => {
  assert.equal(failedPaymentWaitSeconds([ago(1), ago(2), ago(3), ago(4)], now), 0);
});
test("five in 24h: wait until the oldest of the five leaves the window", () => {
  const wait = failedPaymentWaitSeconds([ago(1), ago(2), ago(3), ago(4), ago(20)], now);
  assert.equal(wait, 4 * 3600);
});
test("older than 24h do not count", () => {
  assert.equal(failedPaymentWaitSeconds([ago(1), ago(2), ago(3), ago(4), ago(25)], now), 0);
});
test("more than the limit: the fifth most recent decides", () => {
  assert.equal(failedPaymentWaitSeconds([ago(1), ago(2), ago(3), ago(4), ago(5), ago(23)], now), 19 * 3600);
});
test("the limit is configurable and bad values fall back to 5", () => {
  assert.equal(failedPaymentLimit("3"), 3);
  assert.equal(failedPaymentLimit("0"), 5);
  assert.equal(failedPaymentLimit(undefined), 5);
  assert.ok(FAILED_PAYMENT_WINDOW_MS === 86_400_000);
});
