import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyPaystackWebhookSignature, createPaystackProvider } from "./paystack";
import { resolvePaymentProvider } from "./registry";
import type { Env } from "../env";

const API_SECRET = "sk_test_unit_test_key";
const WEBHOOK_SECRET = "whsec_unit_test_secret";
const env = {
  PAYSTACK_SECRET_KEY: API_SECRET,
  PAYSTACK_WEBHOOK_SECRET: WEBHOOK_SECRET,
  PAYMENT_DEFAULT_PROVIDER: "paystack",
  PAYMENT_ENABLED_PROVIDERS: "paystack",
  PAYSTACK_EXPECTED_DOMAIN: "test",
} as unknown as Env;

async function signature(secret: string, timestamp: number, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${body}`));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

test("accepts a current Paystack signing-secret signature", async () => {
  const body = '{"event":"charge.success","data":{"reference":"ddmd-test-12345678"}}';
  const timestamp = 1_800_000_000;
  const digest = await signature(WEBHOOK_SECRET, timestamp, body);
  const result = await verifyPaystackWebhookSignature(
    body, `t=${timestamp},v1=whk_abcd1234:${digest}`, null,
    WEBHOOK_SECRET, API_SECRET, false, timestamp,
  );
  assert.deepEqual(result, { valid: true, signatureVersion: "v1", keyId: "whk_abcd1234" });
});

test("rejects a timestamp outside the replay window", async () => {
  const body = '{"event":"charge.success"}';
  const timestamp = 1_800_000_000;
  const digest = await signature(env.PAYSTACK_WEBHOOK_SECRET, timestamp, body);
  const result = await verifyPaystackWebhookSignature(
    body, `t=${timestamp},v1=whk_abcd1234:${digest}`, null,
    env.PAYSTACK_WEBHOOK_SECRET, env.PAYSTACK_SECRET_KEY, false, timestamp + 301,
  );
  assert.equal(result.valid, false);
});

test("does not accept deprecated signatures unless explicitly enabled", async () => {
  const body = '{"event":"charge.success"}';
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(API_SECRET), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  const digest = Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const denied = await verifyPaystackWebhookSignature(body, null, digest, env.PAYSTACK_WEBHOOK_SECRET, env.PAYSTACK_SECRET_KEY, false);
  const allowed = await verifyPaystackWebhookSignature(body, null, digest, env.PAYSTACK_WEBHOOK_SECRET, env.PAYSTACK_SECRET_KEY, true);
  assert.equal(denied.valid, false);
  assert.equal(allowed.valid, true);
  assert.equal(allowed.signatureVersion, "legacy");
});

test("provider registry refuses a provider that is not enabled or installed", () => {
  assert.throws(
    () => resolvePaymentProvider({ ...env, PAYMENT_ENABLED_PROVIDERS: "" } as Env),
    /not enabled/,
  );
  assert.throws(
    () => resolvePaymentProvider({ ...env, PAYMENT_DEFAULT_PROVIDER: "monnify", PAYMENT_ENABLED_PROVIDERS: "monnify" } as Env),
    /no installed adapter/,
  );
});

test("webhook parser normalizes successful charge events without trusting missing fields", () => {
  const provider = createPaystackProvider(env);
  const event = provider.parseWebhook(JSON.stringify({
    event: "charge.success",
    data: { id: 12345, reference: "ddmd-test-12345678", status: "success", amount: 125000, currency: "ngn" },
  }));
  assert.deepEqual(event, {
    provider: "paystack",
    eventId: "charge.success:12345",
    eventType: "charge.success",
    reference: "ddmd-test-12345678",
    transactionId: "12345",
    status: "success",
    amountKobo: 125000,
    currency: "NGN",
  });
});
