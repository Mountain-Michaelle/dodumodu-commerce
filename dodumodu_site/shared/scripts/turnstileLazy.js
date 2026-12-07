// The small part of the bot check that lives in the main bundle. The real module (turnstile.js, ~40% of the bundle's logic) is a
// separate file, check.<hash>.min.js, fetched ONCE at the first selection in the order form (or a form that arrives filled in).
// Page load, reload and scrolling download nothing for it. Cloudflare's own api.js is still requested by that module afterwards.
//
// The order never waits for any of this: until the module has loaded there is no token, so Place order sends without one
// (the same as a check that could not start), and checkSignal() says so ("slow" while the file is arriving, "script" if it failed).
// Same exports as turnstile.js, so orchestrate.js does not know the difference.
/* global __CHECK_JS__ */
// @ts-ignore: replaced at build time by esbuild `define` (bundle.mjs); absent when the source runs unbundled
const SRC = typeof __CHECK_JS__ === "string" ? __CHECK_JS__ : "";
const MAX_TRIES = 3; // file requests per visit (a dropped connection retries at the customer's next selection)

let core = null;
let loading = false;
let tries = 0;
let failed = false;
let pending = null; // { form, ready } from armTurnstile
let off = false; // the order went without a token (abandonCheck) before the module arrived: do not start it until a reset
let gone = false; // the order was accepted and the page is leaving

const hostEl = () => document.getElementById("cf-turnstile");
const configured = () => { const h = hostEl(); return Boolean(h && h.dataset.sitekey); };

function onSelect(e) {
  const t = e && e.target;
  if ((e.type === "focusin" || e.type === "change") && t && t.matches && t.matches("input,textarea,select")) start();
}

function start() {
  if (gone || off || !SRC || !configured()) return;
  if (core) return void core.startTurnstile();
  if (loading || tries >= MAX_TRIES) return;
  loading = true;
  tries++;
  const script = document.createElement("script");
  script.src = SRC;
  script.async = true;
  script.onload = () => {
    loading = false;
    core = window.__turnstileCore || null;
    if (!core) { failed = true; return; }
    failed = false;
    if (pending && pending.form && pending.form.removeEventListener) {
      for (const ev of ["focusin", "change"]) pending.form.removeEventListener(ev, onSelect);
    }
    if (gone) return;
    core.armTurnstile(pending && pending.form, pending && pending.ready);
    if (!off) core.startTurnstile();
  };
  script.onerror = () => { loading = false; failed = true; if (script.remove) script.remove(); };
  document.head.appendChild(script);
}

export function armTurnstile(formEl, ready) {
  if (pending || !configured()) return;
  pending = { form: formEl, ready };
  if (formEl && formEl.addEventListener) for (const ev of ["focusin", "change"]) formEl.addEventListener(ev, onSelect, { passive: true });
}

export function syncTurnstile(formEl) {
  if (core) return void core.syncTurnstile(formEl);
  const f = formEl && formEl.elements;
  if (f && ["customerName", "phone", "address"].some((n) => f[n] && String(f[n].value || "").trim())) start();
}

export const freshToken = () => (core ? core.freshToken() : "");
export const checkSignal = () => (core ? core.checkSignal() : !configured() ? "" : failed ? "script" : loading ? "slow" : "none");
export function abandonCheck() { if (core) core.abandonCheck(); else off = true; }
export function resetTurnstile() { off = false; gone = false; if (core) core.resetTurnstile(); }
export function disposeTurnstile() { gone = true; if (core) core.disposeTurnstile(); }
export function trace(event, detail) { if (core) core.trace(event, detail); }
export const traceTail = () => (core ? core.traceTail() : "");
