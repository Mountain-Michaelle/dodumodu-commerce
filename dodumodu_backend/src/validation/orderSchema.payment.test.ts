import { test } from "node:test";
import assert from "node:assert/strict";
import { orderSchema, orderCreateSchema } from "./orderSchema";

const baseOrder = {
  idempotencyKey: "4c4a9c6a-42a9-4b17-a3a6-10c86f77d62e",
  productId: 1,
  quantity: 1,
  customerName: "Ada Buyer",
  phone: "08012345678",
  whatsapp: "08012345678",
  address: "12 Example Street, Ikeja",
  state: "Lagos",
  deliveryDate: "tomorrow",
  paymentMethod: "cod",
};

test("COD orders remain valid without a customer email", () => {
  const result = orderCreateSchema.safeParse(baseOrder);
  assert.equal(result.success, true);
});

test("online payment no longer needs an email (the form does not ask; Paystack gets a configured default)", () => {
  const missing = orderCreateSchema.safeParse({ ...baseOrder, paymentMethod: "pay_now" });
  assert.equal(missing.success, true);
  if (missing.success) assert.equal(missing.data.customerEmail, undefined);
});

test("an email that IS sent (an older cached page, an API client) is still validated", () => {
  const malformed = orderCreateSchema.safeParse({
    ...baseOrder, paymentMethod: "pay_now", customerEmail: "not-an-email",
  });
  assert.equal(malformed.success, false);

  const valid = orderCreateSchema.safeParse({
    ...baseOrder, paymentMethod: "pay_now", customerEmail: "buyer@example.com",
  });
  assert.equal(valid.success, true);
});

test("email is normalized by the order service boundary only when supplied", () => {
  const result = orderCreateSchema.safeParse({
    ...baseOrder, paymentMethod: "pay_now", customerEmail: "  buyer@example.com  ",
  });
  assert.equal(result.success, true);
  if (result.success) assert.equal(result.data.customerEmail, "buyer@example.com");
});

test("base order schema remains composable for admin-derived schemas", () => {
  assert.doesNotThrow(() => orderSchema.omit({ turnstileToken: true }));
});
