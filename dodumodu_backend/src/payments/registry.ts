import type { Env } from "../env";
import { createPaystackProvider } from "./paystack";
import { PaymentProviderError, type PaymentProvider, type PaymentProviderId } from "./types";

/**
 * The registry is the only place that resolves provider IDs to adapters.
 * New gateways implement PaymentProvider and are registered here; order and
 * storefront code should never branch on provider-specific fields.
 *
 * OPay remains a legacy verifier in paymentService until its regional API
 * contract is verified and migrated to this interface. It is deliberately not
 * advertised as an available new-checkout provider yet.
 */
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
  if (!/^(paystack|opay|monnify|flutterwave)$/.test(configured)) {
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
