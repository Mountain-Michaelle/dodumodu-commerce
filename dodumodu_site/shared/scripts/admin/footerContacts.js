// The footer's two customer-care links (support email, support phone) edited as plain fields, over the same `footer.links` list the page stores.
// Nothing new is saved: the email is the page's first mailto: link and the phone its first tel: link, so older pages and the generic list keep
// working. A saved "Home" link ("/") is what the storefront now shows as the support email (storefrontSections.SUPPORT_EMAIL), so it is read
// the same way here and the field shows what visitors see.
import { SUPPORT_EMAIL, SUPPORT_EMAIL_LABEL } from "../storefrontSections.js";

const MAIL = /^mailto:/i;
const TEL = /^tel:/i;
const PHONE_LABEL = "Customer Support";

const hrefOf = (link) => String((link && link.href) || "").trim();

/** Splits the stored links into the two contact links and everything else, remembering where each contact sat so saving puts it back there. */
export function splitFooterLinks(links) {
  const list = Array.isArray(links) ? links : [];
  const mailAt = list.findIndex((l) => MAIL.test(hrefOf(l)));
  const homeAt = mailAt === -1 ? list.findIndex((l) => hrefOf(l) === "/") : -1;
  const emailAt = mailAt !== -1 ? mailAt : homeAt;
  const phoneAt = list.findIndex((l) => TEL.test(hrefOf(l)));
  const others = list.filter((_, i) => i !== emailAt && i !== phoneAt);
  const before = (index) => list.slice(0, index).filter((_, i) => i !== emailAt && i !== phoneAt).length;
  return {
    email: mailAt !== -1 ? hrefOf(list[mailAt]).replace(MAIL, "") : (homeAt !== -1 ? SUPPORT_EMAIL : ""),
    emailLabel: mailAt !== -1 ? (list[mailAt].label || SUPPORT_EMAIL_LABEL) : SUPPORT_EMAIL_LABEL, // a Home link's label ("Home") is not carried over
    emailSlot: emailAt === -1 ? 0 : before(emailAt),
    phone: phoneAt !== -1 ? hrefOf(list[phoneAt]).replace(TEL, "") : "",
    phoneLabel: phoneAt !== -1 ? (list[phoneAt].label || PHONE_LABEL) : PHONE_LABEL,
    phoneSlot: phoneAt === -1 ? others.length : before(phoneAt),
    others,
  };
}

/** Puts the two contact links back among the other links, at the places they were. A blank field leaves its link out. */
export function joinFooterLinks({ email, emailLabel, emailSlot, phone, phoneLabel, phoneSlot, others }) {
  const out = others.map((l) => ({ label: l.label, href: l.href }));
  const inserts = [];
  const e = String(email || "").trim();
  const p = String(phone || "").trim();
  if (e) inserts.push({ at: emailSlot, link: { label: String(emailLabel || SUPPORT_EMAIL_LABEL).trim() || SUPPORT_EMAIL_LABEL, href: `mailto:${e}` } });
  if (p) inserts.push({ at: phoneSlot, link: { label: String(phoneLabel || PHONE_LABEL).trim() || PHONE_LABEL, href: `tel:${p}` } });
  // Later slots first, so an earlier insert does not shift where a later one goes.
  inserts.sort((a, b) => b.at - a.at || (a.link.href.startsWith("mailto:") ? 1 : -1));
  for (const { at, link } of inserts) out.splice(Math.min(at, out.length), 0, link);
  return out;
}

/** The message to show for a bad value, or "" when both are fine (each may be blank to hide that link). */
export function contactProblem({ email, phone }) {
  const e = String(email || "").trim();
  const p = String(phone || "").trim();
  if (e && !/^[^\s@?<>]+@[^\s@?<>]+\.[^\s@?<>]+$/.test(e)) return "That support email does not look right. Use a plain address such as support@dodumo.com.";
  if (p && !/^\+?[0-9(). -]{3,40}$/.test(p)) return "That support phone number does not look right. Use digits, for example +2348012345678.";
  return "";
}
