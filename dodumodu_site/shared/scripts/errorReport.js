// Tells the server when this page's own script fails on a customer's phone. SILENT by design:
//   * nothing is ever written to the browser console and nothing is shown on the page (a visitor learns nothing about how the
//     page works from a failure, and the customer sees no technical text);
//   * what is sent is small and safe: the error's message (scrubbed of links, emails and long numbers), which of OUR files and
//     line it came from, the page path and the build marker. Never a form value, a token, a cookie or an order.
//   * at most 3 reports per page view, each message once, and only for errors that came from this site's own scripts
//     (an extension's or Cloudflare's error is not ours to report).
// Sending can never throw, wait or block: it is a beacon the browser sends in the background.

const MAX_REPORTS = 3;
const seen = new Set();
let sent = 0;
let trailOf = () => "";

const scrub = (value) =>
  String(value == null ? "" : value)
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/\+?\d[\d\s().-]{6,}\d/g, "[number]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);

const meta = (name) => ((document.querySelector(`meta[name="${name}"]`) || {}).content || "").slice(0, 40);

/** A script address is ours when it is on this site's own origin (or the API origin the page was configured with). */
function isOurs(src) {
  try {
    const url = new URL(src, location.href);
    if (url.origin === location.origin) return true;
    return Boolean(window.API_BASE) && url.origin === new URL(window.API_BASE, location.href).origin;
  } catch { return false; }
}

const baseName = (src) => { try { return new URL(src, location.href).pathname.split("/").pop().slice(0, 80); } catch { return ""; } };

/** Send one report. Safe to call from anywhere, any number of times: it caps itself and swallows every failure. */
export function reportClientError(kind, error, extra = {}) {
  try {
    if (sent >= MAX_REPORTS) return;
    const message = scrub(error && error.message ? error.message : error);
    if (!message) return;
    const key = `${kind}|${extra.stage || ""}|${message}`;
    if (seen.has(key)) return;
    seen.add(key);
    sent++;
    const body = JSON.stringify({
      kind, message,
      ...(extra.stage ? { stage: String(extra.stage).slice(0, 40) } : {}),
      ...(extra.critical !== undefined ? { critical: Boolean(extra.critical) } : {}),
      ...(extra.file ? { file: extra.file } : {}),
      ...(Number.isInteger(extra.line) ? { line: extra.line } : {}),
      ...(Number.isInteger(extra.col) ? { col: extra.col } : {}),
      path: location.pathname.slice(0, 80),
      build: meta("storefront-build-id"),
      ref: meta("storefront-publish-id"),
      trail: String(trailOf() || "").slice(0, 400),
    });
    const url = `${window.API_BASE || ""}/client-error`;
    // text/plain keeps it a "simple" request: no preflight round trip, which a failing phone does not need.
    if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: "text/plain" }))) return;
    fetch(url, { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(() => {});
  } catch { /* reporting must never cause a second error */ }
}

/** `trail` supplies a short string of the check's recent states (codes and counters only), attached to reports. */
export function installErrorReporter(trail) {
  if (typeof trail === "function") trailOf = trail;
  window.addEventListener("error", (e) => {
    // No filename = a cross-origin script's error with its details withheld ("Script error."): not ours, nothing to learn.
    if (!e.filename || !isOurs(e.filename)) return;
    reportClientError("error", e.error || e.message, { file: baseName(e.filename), line: e.lineno, col: e.colno });
  });
  window.addEventListener("unhandledrejection", (e) => {
    const reason = e.reason;
    const stack = reason && typeof reason.stack === "string" ? reason.stack : "";
    // A rejection has no filename: it is ours only if its stack names one of our own scripts.
    if (!stack || stack.indexOf(location.host) < 0) return;
    reportClientError("promise", reason);
  });
}
