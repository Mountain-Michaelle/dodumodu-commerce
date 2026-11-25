// The one way the storefront shows a message (look: `[data-tone]` in form.css).  say(el, text, tone, link)
// tone: success | warning | error | info | loading (aliases: ok, alert, wait). Missing/unknown = error, never good news.
// Text is set as text, never HTML. `link` { href, label }: only an https URL becomes a real link. Empty text clears message and tone.
const ALIAS = { ok: "success", alert: "error", wait: "loading" };
const TONES = "success warning info loading";

export function say(el, text, tone, link) {
  if (!el) return;
  if (!text) { el.textContent = ""; el.removeAttribute("data-tone"); return; }
  const t = ALIAS[tone] || (TONES.includes(tone) && tone) || "error";
  // Only a failure interrupts a screen reader; progress, success and guidance are announced politely.
  // The page markup supplies role="status" and aria-atomic; only a failure is raised to assertive.
  el.setAttribute("aria-live", t === "error" ? "assertive" : "polite");
  el.dataset.tone = t;
  el.textContent = text;
  try {
    const u = new URL(link.href);
    if (u.protocol !== "https:") return;
    const a = el.appendChild(document.createElement("a"));
    el.insertBefore(document.createTextNode(" "), a);
    a.href = u.href; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = link.label || "Contact us";
  } catch { /* no link, or not a URL: the message stands alone */ }
}
