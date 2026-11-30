import { PaymentProviderError } from "./types";

const EMAIL = /^[^\s@+]+(\+[^\s@]*)?@[^\s@]+\.[^\s@]+$/;

/**
 * Paystack needs an email per transaction and keys its customer record by it. The checkout form asks for none, so every order gets
 * `<local>+<order reference>@<domain>`, built from the one address in PAYSTACK_DEFAULT_EMAIL. The reference makes each order its own
 * Paystack customer and shows up in Paystack's dashboard and receipts. There is no built-in fallback and the order's own email is
 * not used: an unset or invalid env value fails closed (definite, non-retryable) so the order is saved and nothing is sent to Paystack.
 */
export function resolveCheckoutEmail(orderReference: string, env: { PAYSTACK_DEFAULT_EMAIL?: string }): string {
  const configured = (env.PAYSTACK_DEFAULT_EMAIL ?? "").trim().toLowerCase();
  if (!EMAIL.test(configured)) {
    throw new PaymentProviderError("PAYSTACK_DEFAULT_EMAIL is not set to a valid address (for example payment@dodumo.com).", "not_configured", false);
  }
  const at = configured.lastIndexOf("@");
  const local = configured.slice(0, at).split("+")[0];
  const domain = configured.slice(at + 1);
  const tag = orderReference.trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
  const email = `${local}+${tag}@${domain}`;
  if (!tag || local.length + 1 + tag.length > 64 || email.length > 254) {
    throw new PaymentProviderError("Cannot build a per-order checkout email within address length limits.", "not_configured", false);
  }
  return email;
}
