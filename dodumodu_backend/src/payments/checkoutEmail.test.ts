import test from "node:test";
import assert from "node:assert/strict";
import { resolveCheckoutEmail, DEFAULT_BASE_EMAIL } from "./checkoutEmail";

const env = { PAYSTACK_DEFAULT_EMAIL: "payment@dodumo.com" };
const EMAIL = /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/;

test("every order gets the env address with its reference as a plus tag", () => {
  assert.equal(resolveCheckoutEmail("DDMD-ABC123", env), "payment+ddmd-abc123@dodumo.com");
  assert.equal(resolveCheckoutEmail("ddmd-1", { PAYSTACK_DEFAULT_EMAIL: " Pay@Shop.Example " }), "pay+ddmd-1@shop.example");
});
test("a plus tag already in the env value is replaced, not stacked", () => {
  assert.equal(resolveCheckoutEmail("ddmd-1", { PAYSTACK_DEFAULT_EMAIL: "pay+old@shop.example" }), "pay+ddmd-1@shop.example");
});
test("the same reference always gives the same email", () => {
  assert.equal(resolveCheckoutEmail("ddmd-9", env), resolveCheckoutEmail("ddmd-9", env));
});
test("env unset or invalid never fails: the built-in base is used", () => {
  assert.equal(DEFAULT_BASE_EMAIL, "payment@dodumo.com");
  for (const v of [undefined, "", "  ", "not-an-email", "a@b", "two@@x.com", "sp ace@x.com", "+tag@x.com"]) {
    assert.equal(resolveCheckoutEmail("ddmd-1", { PAYSTACK_DEFAULT_EMAIL: v }), "payment+ddmd-1@dodumo.com", JSON.stringify(v));
  }
});
test("never throws and always yields a valid, length-safe address, whatever the input", () => {
  for (const ref of ["", "   ", "x".repeat(500), "ÄÖ ddmd 1!!", undefined as unknown as string, "ddmd-" + "f".repeat(15)]) {
    for (const v of [undefined, "payment@dodumo.com", "a".repeat(70) + "@dodumo.com"]) {
      const out = resolveCheckoutEmail(ref, { PAYSTACK_DEFAULT_EMAIL: v });
      assert.match(out, EMAIL, out);
      assert.ok(out.length <= 254 && out.split("@")[0].length <= 64, out);
    }
  }
});
