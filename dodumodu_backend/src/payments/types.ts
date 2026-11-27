import type { Env } from "../env";

export type PaymentProviderId = "paystack" | "opay" | "monnify" | "flutterwave";
export type PaymentProviderStatus = "success" | "failed" | "pending" | "unknown";

export type InitializePaymentInput = {
  reference: string;
  amountKobo: number;
  currency: string;
  customerEmail: string;
  callbackUrl?: string;
  metadata: Record<string, string | number | boolean>;
};

export type InitializedPayment = {
  provider: PaymentProviderId;
  reference: string;
  providerReference: string | null;
  checkoutUrl: string;
  accessCode: string | null;
};

export type VerifiedPayment = {
  provider: PaymentProviderId;
  reference: string;
  providerReference: string | null;
  transactionId: string | null;
  amountKobo: number;
  currency: string;
  status: PaymentProviderStatus;
  providerDomain: "test" | "live" | null;
  rawStatus: string;
};

export type NormalizedWebhookEvent = {
  provider: PaymentProviderId;
  eventId: string;
  eventType: string;
  reference: string;
  transactionId: string | null;
  status: PaymentProviderStatus;
  amountKobo: number | null;
  currency: string | null;
};

export type WebhookVerification = {
  valid: boolean;
  signatureVersion: "v1" | "legacy" | null;
  keyId: string | null;
};

export interface PaymentProvider {
  readonly id: PaymentProviderId;
  initialize(input: InitializePaymentInput): Promise<InitializedPayment>;
  verify(reference: string): Promise<VerifiedPayment>;
  verifyWebhook(rawBody: string, headers: Headers, env: Env, nowSeconds?: number): Promise<WebhookVerification>;
  parseWebhook(rawBody: string): NormalizedWebhookEvent | null;
}

export class PaymentProviderError extends Error {
  constructor(
    message: string,
    readonly code: "not_configured" | "timeout" | "http_error" | "invalid_response" | "mismatch" = "http_error",
    readonly retryable = true,
  ) {
    super(message);
    this.name = "PaymentProviderError";
  }
}
