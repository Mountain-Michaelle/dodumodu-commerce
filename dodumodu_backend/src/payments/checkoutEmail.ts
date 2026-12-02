/**
 * Paystack needs an email per transaction and keys its customer record by it. The form asks for none, so every order gets
 * `<local>+<order reference>@<domain>`. The base address is PAYSTACK_DEFAULT_EMAIL; when it is unset or not a valid address the
 * built-in base below is used, so a missing setting can never fail a payment. This is a pure string function: no I/O, no added latency,
 * and it never throws. The reference (not customer input) is the only variable part, reduced to [a-z0-9._-].
 */
export const DEFAULT_BASE_EMAIL = "payment@dodumo.com";
const BASE = /^[^\s@+]+(\+[^\s@]*)?@[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/;

function parseBase(value: string | undefined): { local: string; domain: string } | null {
  const v = (value ?? "").trim().toLowerCase();
  if (!BASE.test(v)) return null;
  const at = v.lastIndexOf("@");
  const local = v.slice(0, at).split("+")[0];
  const domain = v.slice(at + 1);
  return local && local.length <= 32 && domain.length <= 120 ? { local, domain } : null;
}

export function resolveCheckoutEmail(orderReference: string, env: { PAYSTACK_DEFAULT_EMAIL?: string }): string {
  const base = parseBase(env.PAYSTACK_DEFAULT_EMAIL) ?? parseBase(DEFAULT_BASE_EMAIL)!;
  let tag = String(orderReference ?? "").trim().toLowerCase().replace(/[^a-z0-9._-]/g, "");
  const room = Math.min(64 - base.local.length - 1, 254 - base.local.length - base.domain.length - 2);
  if (tag.length > room) tag = tag.slice(-Math.max(room, 0));
  return tag ? `${base.local}+${tag}@${base.domain}` : `${base.local}@${base.domain}`;
}
