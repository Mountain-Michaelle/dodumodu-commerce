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
  const digest = await signature(env.PAYSTACK_WEBHOOK_SECRET ?? "", timestamp, body);
  const result = await verifyPaystackWebhookSignature(
    body, `t=${timestamp},v1=whk_abcd1234:${digest}`, null,
    env.PAYSTACK_WEBHOOK_SECRET ?? "", env.PAYSTACK_SECRET_KEY ?? "", false, timestamp + 301,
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


test("refund and dispute webhook events remain non-success events for operator review", () => {
  const provider = createPaystackProvider(env);
  for (const eventType of ["refund.processed", "refund.failed", "charge.dispute.create", "charge.dispute.resolve"]) {
    const event = provider.parseWebhook(JSON.stringify({
      event: eventType,
      data: { id: 9988, reference: "ddmp-123456789012345678901234", amount: 125000, currency: "NGN" },
    }));
    assert.equal(event?.eventType, eventType);
    assert.equal(event?.status, "unknown");
  }
});

test("initializes Paystack checkout with server-calculated kobo and a stable reference", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedInit: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedInit = init;
    return new Response(JSON.stringify({
      status: true,
      data: {
        authorization_url: "https://checkout.paystack.com/test-access",
        access_code: "access-test",
        reference: "ddmd-test-12345678",
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await createPaystackProvider(env).initialize({
      reference: "ddmd-test-12345678",
      amountKobo: 125050,
      currency: "NGN",
      customerEmail: "Buyer@Example.com",
      metadata: { orderReference: "ddmd-test-12345678", orderId: 42 },
    });
    assert.equal(capturedUrl, "https://api.paystack.co/transaction/initialize");
    assert.equal(capturedInit?.method, "POST");
    assert.equal(new Headers(capturedInit?.headers).get("Authorization"), `Bearer ${API_SECRET}`);
    const body = JSON.parse(String(capturedInit?.body)) as Record<string, unknown>;
    assert.equal(body.email, "buyer@example.com");
    assert.equal(body.amount, "125050");
    assert.equal(body.currency, "NGN");
    assert.equal(body.reference, "ddmd-test-12345678");
    assert.deepEqual(result, {
      provider: "paystack",
      reference: "ddmd-test-12345678",
      providerReference: "ddmd-test-12345678",
      checkoutUrl: "https://checkout.paystack.com/test-access",
      accessCode: "access-test",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("refuses invalid customer email and unsafe amounts before making a network request", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  };
  try {
    const provider = createPaystackProvider(env);
    await assert.rejects(() => provider.initialize({
      reference: "ddmd-test-12345678", amountKobo: 100, currency: "NGN",
      customerEmail: "not-an-email", metadata: {},
    }), /valid customer email/);
    await assert.rejects(() => provider.initialize({
      reference: "ddmd-test-12345678", amountKobo: Number.MAX_SAFE_INTEGER + 1, currency: "NGN",
      customerEmail: "buyer@example.com", metadata: {},
    }), /invalid payment amount/);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("verifies a transaction using the escaped reference and normalizes its server response", async () => {
  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  globalThis.fetch = async (input) => {
    capturedUrl = String(input);
    return new Response(JSON.stringify({
      status: true,
      data: {
        id: 987654, domain: "test", status: "success",
        reference: "ddmd-test-12345678", amount: 125050, currency: "ngn",
      },
    }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  try {
    const result = await createPaystackProvider(env).verify("ddmd-test-12345678");
    assert.equal(capturedUrl, "https://api.paystack.co/transaction/verify/ddmd-test-12345678");
    assert.deepEqual(result, {
      provider: "paystack",
      reference: "ddmd-test-12345678",
      providerReference: "ddmd-test-12345678",
      transactionId: "987654",
      amountKobo: 125050,
      currency: "NGN",
      status: "success",
      providerDomain: "test",
      rawStatus: "success",
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("rejects verification responses from the wrong Paystack environment", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    status: true,
    data: {
      id: 1, domain: "live", status: "success",
      reference: "ddmd-test-12345678", amount: 100, currency: "NGN",
    },
  }), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    await assert.rejects(
      () => createPaystackProvider(env).verify("ddmd-test-12345678"),
      /wrong account environment/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("treats provider HTTP errors as errors and never leaks response content", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(
    JSON.stringify({ message: "sensitive account details" }),
    { status: 503 },
  );
  try {
    await assert.rejects(
      () => createPaystackProvider(env).verify("ddmd-test-12345678"),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /HTTP 503/);
        assert.doesNotMatch(error.message, /sensitive account details/);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("verify: HTTP 404 is the definite answer 'no such transaction' (not_found), other errors stay generic and retry-classified", async () => {
  const originalFetch = globalThis.fetch;
  const provider = createPaystackProvider(env);
  try {
    globalThis.fetch = async () => new Response(JSON.stringify({ status: false, message: "Transaction reference not found" }), { status: 404 });
    await assert.rejects(() => provider.verify("ddmd-never-created-1"), (e: { code?: string; retryable?: boolean }) => e.code === "not_found" && e.retryable === false);
    globalThis.fetch = async () => new Response("{}", { status: 503 });
    await assert.rejects(() => provider.verify("ddmd-never-created-1"), (e: { code?: string; retryable?: boolean }) => e.code !== "not_found" && e.retryable === true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
