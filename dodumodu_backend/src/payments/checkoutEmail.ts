// Paystack insists on an email for every transaction, but the order form no longer asks customers for one (fewer fields, more orders).
// So the email sent to Paystack is: the customer's own, if an older order or an admin-entered order has one, otherwise ONE shared
// address: PAYSTACK_DEFAULT_EMAIL, or payment@dodumo.com when that is unset or not a valid address.
export const FALLBACK_PAYSTACK_EMAIL = "payment@dodumo.com";
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function resolveCheckoutEmail(customerEmail: string | null | undefined, env: { PAYSTACK_DEFAULT_EMAIL?: string }): string {
  const own = (customerEmail ?? "").trim().toLowerCase();
  if (EMAIL.test(own)) return own;
  const configured = (env.PAYSTACK_DEFAULT_EMAIL ?? "").trim().toLowerCase();
  return EMAIL.test(configured) ? configured : FALLBACK_PAYSTACK_EMAIL;
}
