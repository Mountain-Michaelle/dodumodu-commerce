import type { Env } from "../env";
import { isUsableSecret, secureEqual } from "../shared/secureEqual";
import {
  PaymentProviderError,
  type InitializePaymentInput,
  type InitializedPayment,
  type NormalizedWebhookEvent,
  type PaymentProvider,
  type VerifiedPayment,
  type WebhookVerification,
} from "./types";

const API_BASE = "https://api.paystack.co";
const REQUEST_TIMEOUT_MS = 10_000;
const WEBHOOK_TOLERANCE_SECONDS = 300;

type PaystackEnvelope<T> = {
  status?: boolean;
  message?: string;
  data?: T;
};

type PaystackInitializeData = {
  authorization_url?: string;
  access_code?: string;
  reference?: string;
};

type PaystackTransactionData = {
  id?: number | string;
  domain?: string;
  status?: string;
  reference?: string;
  amount?: number;
  currency?: string;
  subaccount?: string | null;
  metadata?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseEnvelope<T>(value: unknown): PaystackEnvelope<T> {
  if (!isRecord(value)) throw new PaymentProviderError("Paystack returned an invalid response.", "invalid_response", true);
  return value as PaystackEnvelope<T>;
}

function requireSecret(env: Env): string {
  if (!isUsableSecret(env.PAYSTACK_SECRET_KEY)) {
    throw new PaymentProviderError("Paystack is not configured.", "not_configured", false);
  }
  return env.PAYSTACK_SECRET_KEY;
}

function mapStatus(status: string | undefined): VerifiedPayment["status"] {
  if (status === "success") return "success";
  if (status === "failed" || status === "abandoned") return "failed";
  // A reversal may represent a refund or chargeback: it is never a payment failure transition.
  if (status === "reversed") return "unknown";
  if (status === "pending" || status === "ongoing" || status === "processing" || status === "queued") return "pending";
  return "unknown";
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hmacSha512(secret: string, message: Uint8Array): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const messageBuffer = new ArrayBuffer(message.byteLength);
  new Uint8Array(messageBuffer).set(message);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, messageBuffer)));
}

function parseModernSignature(header: string): { timestamp: number; entries: Array<{ keyId: string; signature: string }> } | null {
  let timestamp: number | null = null;
  const entries: Array<{ keyId: string; signature: string }> = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator < 1) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t") {
      if (timestamp !== null || !/^\d{1,12}$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === "v1") {
      const colon = value.indexOf(":");
      if (colon < 1) continue;
      const keyId = value.slice(0, colon);
      const signature = value.slice(colon + 1);
      if (/^whk_[A-Za-z0-9_-]{4,80}$/.test(keyId) && /^[a-f0-9]{128}$/.test(signature)) {
        entries.push({ keyId, signature });
      }
    }
  }
  if (timestamp === null || entries.length === 0) return null;
  return { timestamp, entries };
}

/** Verifies Paystack's timestamped signing-secret header, including rotation signatures. */
export async function verifyPaystackWebhookSignature(
  rawBody: string,
  modernHeader: string | null,
  legacyHeader: string | null,
  signingSecret: string | undefined,
  apiSecret: string | undefined,
  allowLegacy: boolean,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<WebhookVerification> {
  if (modernHeader && isUsableSecret(signingSecret)) {
    const parsed = parseModernSignature(modernHeader);
    if (!parsed || Math.abs(nowSeconds - parsed.timestamp) > WEBHOOK_TOLERANCE_SECONDS) {
      return { valid: false, signatureVersion: null, keyId: null };
    }
    const message = new TextEncoder().encode(`${parsed.timestamp}.${rawBody}`);
    const expected = await hmacSha512(signingSecret, message);
    for (const entry of parsed.entries) {
      if (secureEqual(entry.signature, expected)) {
        return { valid: true, signatureVersion: "v1", keyId: entry.keyId };
      }
    }
    return { valid: false, signatureVersion: null, keyId: null };
  }

  // Deprecated X-Paystack-Signature is only accepted during an explicit migration window.
  if (allowLegacy && legacyHeader && isUsableSecret(apiSecret) && /^[a-f0-9]{128}$/i.test(legacyHeader)) {
    const expected = await hmacSha512(apiSecret, new TextEncoder().encode(rawBody));
    if (secureEqual(legacyHeader.toLowerCase(), expected)) {
      return { valid: true, signatureVersion: "legacy", keyId: null };
    }
  }
  return { valid: false, signatureVersion: null, keyId: null };
}

async function paystackRequest<T>(env: Env, path: string, init: RequestInit): Promise<T> {
  const secret = requireSecret(env);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${secret}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...init.headers,
      },
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new PaymentProviderError(
      timeout ? "Paystack request timed out." : "Paystack could not be reached.",
      timeout ? "timeout" : "http_error",
      true,
    );
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // "No such transaction" on a verify call is a definite answer, not an outage: Paystack never created that session (for example the
    // initialize call failed before it did). It is reported separately so the caller can tell "never existed" from "could not ask".
    if (response.status === 404 && path.startsWith("/transaction/verify/")) {
      throw new PaymentProviderError("Paystack has no transaction with this reference.", "not_found", false);
    }
    // Never copy provider response text into logs/errors: it may contain customer or account data.
    throw new PaymentProviderError(`Paystack request failed (HTTP ${response.status}).`, "http_error", response.status >= 500 || response.status === 429);
  }
  const envelope = parseEnvelope<T>(body);
  if (envelope.status !== true || envelope.data === undefined) {
    throw new PaymentProviderError("Paystack rejected the payment request.", "invalid_response", true);
  }
  return envelope.data;
}

export function createPaystackProvider(env: Env): PaymentProvider {
  return {
    id: "paystack",

    async initialize(input: InitializePaymentInput): Promise<InitializedPayment> {
      if (!/^\S+@\S+\.\S+$/.test(input.customerEmail)) {
        throw new PaymentProviderError("A valid customer email is required for Paystack.", "invalid_response", false);
      }
      if (!Number.isSafeInteger(input.amountKobo) || input.amountKobo <= 0) {
        throw new PaymentProviderError("The server supplied an invalid payment amount.", "invalid_response", false);
      }
      if (!/^[A-Z]{3}$/.test(input.currency)) {
        throw new PaymentProviderError("The server supplied an invalid currency.", "invalid_response", false);
      }
      const data = await paystackRequest<PaystackInitializeData>(env, "/transaction/initialize", {
        method: "POST",
        body: JSON.stringify({
          email: input.customerEmail.trim().toLowerCase(),
          amount: String(input.amountKobo),
          currency: input.currency,
          reference: input.reference,
          ...(input.callbackUrl || env.PAYSTACK_CALLBACK_URL
            ? { callback_url: input.callbackUrl ?? env.PAYSTACK_CALLBACK_URL }
            : {}),
          metadata: input.metadata,
        }),
      });
      if (
        typeof data.authorization_url !== "string" ||
        !data.authorization_url.startsWith("https://checkout.paystack.com/") ||
        typeof data.access_code !== "string" ||
        data.reference !== input.reference
      ) {
        throw new PaymentProviderError("Paystack returned incomplete checkout details.", "invalid_response", true);
      }
      return {
        provider: "paystack",
        reference: input.reference,
        providerReference: data.reference,
        checkoutUrl: data.authorization_url,
        accessCode: data.access_code,
      };
    },

    async verify(reference: string): Promise<VerifiedPayment> {
      if (!/^[A-Za-z0-9_-]{8,100}$/.test(reference)) {
        throw new PaymentProviderError("Invalid payment reference.", "invalid_response", false);
      }
      const data = await paystackRequest<PaystackTransactionData>(
        env,
        `/transaction/verify/${encodeURIComponent(reference)}`,
        { method: "GET" },
      );
      if (
        typeof data.reference !== "string" ||
        !Number.isSafeInteger(data.amount) ||
        typeof data.currency !== "string" ||
        typeof data.status !== "string"
      ) {
        throw new PaymentProviderError("Paystack returned incomplete verification details.", "invalid_response", true);
      }
      const domain = data.domain === "test" || data.domain === "live" ? data.domain : null;
      if (env.PAYSTACK_EXPECTED_DOMAIN && domain !== env.PAYSTACK_EXPECTED_DOMAIN) {
        throw new PaymentProviderError("Paystack transaction belongs to the wrong account environment.", "mismatch", false);
      }
      return {
        provider: "paystack",
        reference: data.reference,
        providerReference: data.reference,
        transactionId: data.id === undefined ? null : String(data.id),
        amountKobo: data.amount as number,
        currency: data.currency.toUpperCase(),
        status: mapStatus(data.status),
        providerDomain: domain,
        rawStatus: data.status,
      };
    },

    async verifyWebhook(rawBody: string, headers: Headers, currentEnv: Env, nowSeconds?: number): Promise<WebhookVerification> {
      return verifyPaystackWebhookSignature(
        rawBody,
        headers.get("paystack-signature"),
        headers.get("x-paystack-signature"),
        currentEnv.PAYSTACK_WEBHOOK_SECRET,
        currentEnv.PAYSTACK_SECRET_KEY,
        currentEnv.PAYSTACK_ALLOW_LEGACY_SIGNATURE === "true",
        nowSeconds,
      );
    },

    parseWebhook(rawBody: string): NormalizedWebhookEvent | null {
      let parsed: unknown;
      try { parsed = JSON.parse(rawBody); } catch { return null; }
      if (!isRecord(parsed) || typeof parsed.event !== "string" || !isRecord(parsed.data)) return null;
      const data = parsed.data;
      if (typeof data.reference !== "string" || data.reference.length < 8 || data.reference.length > 100) return null;
      const eventType = parsed.event;
      const status = eventType === "charge.success"
        ? "success"
        : eventType === "charge.failed" ? "failed" : "unknown";
      const id = data.id;
      return {
        provider: "paystack",
        eventId: typeof id === "string" || typeof id === "number" ? `${eventType}:${String(id)}` : `${eventType}:${data.reference}`,
        eventType,
        reference: data.reference,
        transactionId: typeof id === "string" || typeof id === "number" ? String(id) : null,
        status,
        amountKobo: Number.isSafeInteger(data.amount) ? data.amount as number : null,
        currency: typeof data.currency === "string" ? data.currency.toUpperCase() : null,
      };
    },
  };
}
