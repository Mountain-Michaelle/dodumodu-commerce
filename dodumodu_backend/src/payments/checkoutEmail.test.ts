import test from "node:test";
import assert from "node:assert/strict";
import { resolveCheckoutEmail } from "./checkoutEmail";
import { PaymentProviderError } from "./types";

const env = { PAYSTACK_DEFAULT_EMAIL: "payment@dodumo.com" };

test("every order gets the env address with its reference as a plus tag", () => {
  assert.equal(resolveCheckoutEmail("DDMD-ABC123", env), "payment+ddmd-abc123@dodumo.com");
  assert.equal(resolveCheckoutEmail("ddmd-1", { PAYSTACK_DEFAULT_EMAIL: " Pay@Shop.Example " }), "pay+ddmd-1@shop.example");
});
test("a plus tag already in the env value is replaced, not stacked", () => {
  assert.equal(resolveCheckoutEmail("ddmd-1", { PAYSTACK_DEFAULT_EMAIL: "pay+old@shop.example" }), "pay+ddmd-1@shop.example");
});
test("the same reference always gives the same email (retries stay one Paystack customer)", () => {
  assert.equal(resolveCheckoutEmail("ddmd-9", env), resolveCheckoutEmail("ddmd-9", env));
});
test("unset or invalid env fails closed: non-retryable not_configured, no fallback", () => {
  for (const v of [undefined, "", "  ", "not-an-email", "a@b", "two@@x.com", "sp ace@x.com"]) {
    assert.throws(() => resolveCheckoutEmail("ddmd-1", { PAYSTACK_DEFAULT_EMAIL: v }), (e: unknown) =>
      e instanceof PaymentProviderError && e.code === "not_configured" && e.retryable === false, JSON.stringify(v));
  }
});
test("addresses over the length limit fail closed", () => {
  assert.throws(() => resolveCheckoutEmail("x".repeat(80), env), PaymentProviderError);
});
