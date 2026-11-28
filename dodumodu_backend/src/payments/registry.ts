import type { Env } from "../env";
import { createPaystackProvider } from "./paystack";
import { PaymentProviderError, type PaymentProvider, type PaymentProviderId } from "./types";

/** Register adapters here; orchestration depends only on this contract. */
export function createPaymentProviderRegistry(env: Env): ReadonlyMap<PaymentProviderId, PaymentProvider> {
  const providers = new Map<PaymentProviderId, PaymentProvider>();
  providers.set("paystack", createPaystackProvider(env));
  return providers;
}

export function resolvePaymentProvider(
  env: Env,
  registry: ReadonlyMap<PaymentProviderId, PaymentProvider> = createPaymentProviderRegistry(env),
): PaymentProvider {
  const configured = (env.PAYMENT_DEFAULT_PROVIDER ?? "paystack").trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{1,31}$/.test(configured)) {
    throw new PaymentProviderError("The configured payment provider is invalid.", "not_configured", false);
  }
  const providerId = configured as PaymentProviderId;
  const enabled = (env.PAYMENT_ENABLED_PROVIDERS ?? "").split(",").map((item) => item.trim().toLowerCase()).filter(Boolean);
  if (!enabled.includes(providerId)) {
    throw new PaymentProviderError("The configured payment provider is not enabled.", "not_configured", false);
  }
  const provider = registry.get(providerId);
  if (!provider) {
    throw new PaymentProviderError("The configured payment provider has no installed adapter.", "not_configured", false);
  }
  return provider;
}
