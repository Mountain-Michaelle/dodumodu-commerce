import test from "node:test";
import assert from "node:assert/strict";
import { resolveCheckoutEmail, FALLBACK_PAYSTACK_EMAIL } from "./checkoutEmail";

test("an order's own email is used when it has one (older orders, admin-entered orders), lower-cased", () => {
  assert.equal(resolveCheckoutEmail("  Buyer@Example.com ", { PAYSTACK_DEFAULT_EMAIL: "pay@shop.example" }), "buyer@example.com");
});
test("no email on the order: the configured default, cleaned up", () => {
  assert.equal(resolveCheckoutEmail(null, { PAYSTACK_DEFAULT_EMAIL: " Pay@Shop.Example " }), "pay@shop.example");
  assert.equal(resolveCheckoutEmail(undefined, { PAYSTACK_DEFAULT_EMAIL: "pay@shop.example" }), "pay@shop.example");
  assert.equal(resolveCheckoutEmail("", { PAYSTACK_DEFAULT_EMAIL: "pay@shop.example" }), "pay@shop.example");
});
test("nothing configured, or a configured value that is not an address: payment@dodumo.com", () => {
  assert.equal(FALLBACK_PAYSTACK_EMAIL, "payment@dodumo.com");
  for (const configured of [undefined, "", "   ", "not-an-email", "a@b", "two@@x.com", "spa ce@x.com"]) {
    assert.equal(resolveCheckoutEmail(null, { PAYSTACK_DEFAULT_EMAIL: configured }), "payment@dodumo.com", JSON.stringify(configured));
  }
});
test("a malformed email on the order never reaches Paystack: it falls back too", () => {
  assert.equal(resolveCheckoutEmail("garbage", {}), "payment@dodumo.com");
});
