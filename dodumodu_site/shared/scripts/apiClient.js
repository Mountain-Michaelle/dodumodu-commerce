// Only file allowed to call fetch(). orchestrate.js is the only caller of this file.
// API_BASE is injected into the page at build time (build/bundle.mjs). Empty
// means "same origin" — the local dev server serves the site and the API
// together, and so does a Worker route on your own domain. It is never a
// hardcoded host: the same file runs locally and in production.
const API_BASE = window.API_BASE || "";

export async function getPageData(slug) {
  const res = await fetch(`${API_BASE}/page-data/${encodeURIComponent(slug)}`);
  if (!res.ok) throw new Error(`page-data failed: ${res.status}`);
  return res.json();
}

// The order address is written into the page by the Worker (ORDER_PUBLIC_API) as <meta name="rt">. Absent = the default.
const orderPath = () => document.querySelector('meta[name="rt"]')?.content || "/create-order";

// How the last successful order request went (numbers only), read from the browser's own Resource Timing record. Used once, by
// sendOrderTiming(), so speed work can be decided from real orders. Never throws and never affects the order.
let lastNet = null;
function readNet(url) {
  try {
    const list = performance.getEntriesByName(new URL(url, location.href).href, "resource");
    const e = /** @type {any} */ (list[list.length - 1]); // PerformanceResourceTiming
    if (!e) return null;
    const r = (n) => (n > 0 ? Math.round(n) : 0);
    const st = (e.serverTiming || []).find((/** @type {any} */ t) => t.name === "app");
    const c = /** @type {any} */ (navigator).connection || {};
    return {
      dns: r(e.domainLookupEnd - e.domainLookupStart), connect: r(e.connectEnd - e.connectStart),
      tls: e.secureConnectionStart > 0 ? r(e.connectEnd - e.secureConnectionStart) : 0,
      ttfb: r(e.responseStart - e.requestStart), total: r(e.duration),
      // stall = the browser's own wait before the request could even start (queueing behind other requests, a connection race);
      // dl = the response arriving after its first byte. With dns, connect and ttfb these add up to total.
      stall: r(e.requestStart - e.startTime - (e.connectEnd - e.domainLookupStart)), dl: r(e.responseEnd - e.responseStart), ...(st ? { server: r(st.duration) } : {}),
      ...(e.nextHopProtocol ? { proto: String(e.nextHopProtocol).slice(0, 12) } : {}),
      ...(c.effectiveType ? { net: String(c.effectiveType).slice(0, 12) } : {}),
      ...(Number.isFinite(c.rtt) ? { rtt: Math.round(c.rtt) } : {}), ...(Number.isFinite(c.downlink) ? { down: c.downlink } : {}),
      ...(typeof c.saveData === "boolean" ? { save: c.saveData } : {}),
    };
  } catch { return null; }
}

// WARM-UP. Opening a connection to the site costs several round trips on a slow phone network (measured: ~0.9 s of a 1.75 s order on 3G).
// Once the form is first complete, one tiny same-origin GET (the Worker's /health, ~15 bytes) opens it while the customer reads the
// form over, so the order request finds a connection ready. Once per page, never when the customer asked to save data, never an error.
let warm = false;
export function warmConnection() {
  try {
    const c = /** @type {any} */ (navigator).connection;
    if (warm || (c && c.saveData)) return;
    warm = true;
    fetch(`${API_BASE}/health`, { cache: "no-store" }).catch(() => {});
  } catch { /* an optimisation, nothing more */ }
}

/** Sends the numbers for an ACCEPTED order, once, as a silent beacon (no preflight, survives the page change). */
// PAGE LOAD (numbers only, sent inside the same order-timing beacon, so it costs no request): which kind of page this was (script inside
// the page "i", or a separate file "e"), when the form became ready, when DOMContentLoaded finished, how many bytes the page document
// cost, and whether this browser had opened a product page before (a flag in its own storage; it identifies nobody).
let pageReadyMs = 0, repeatVisit;
export function markPageReady() {
  try {
    pageReadyMs = Math.round(performance.now());
    try { repeatVisit = localStorage.getItem("dm_seen") === "1"; localStorage.setItem("dm_seen", "1"); } catch { /* storage blocked: unknown */ }
  } catch { /* measuring must never matter */ }
}
function pageStats() {
  try {
    const n = /** @type {any} */ (performance.getEntriesByType("navigation")[0]);
    const r = (v) => (v > 0 && v < 600000 ? Math.round(v) : undefined);
    return {
      pv: document.documentElement.dataset.pv === "i" ? "i" : "e",
      ...(r(pageReadyMs) !== undefined ? { pr: r(pageReadyMs) } : {}),
      ...(n && r(n.domContentLoadedEventEnd) !== undefined ? { pd: r(n.domContentLoadedEventEnd) } : {}),
      ...(n && Number.isFinite(n.transferSize) && n.transferSize >= 0 && n.transferSize < 5000000 ? { pb: Math.round(n.transferSize) } : {}),
      ...(typeof repeatVisit === "boolean" ? { rv: repeatVisit } : {}),
    };
  } catch { return {}; }
}

export function sendOrderTiming(reference, attempts, payment) {
  try {
    if (!lastNet || !reference) return;
    const body = JSON.stringify({ ref: String(reference).slice(0, 40), attempts, pay: payment === "pay_now" ? "pay_now" : "cod", warm, ...lastNet, ...pageStats() });
    lastNet = null;
    const url = `${API_BASE}/order-timing`;
    if (navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: "text/plain" }))) return;
    fetch(url, { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(() => {});
  } catch { /* measuring must never matter */ }
}

export async function createOrder(payload, idempotencyKey, opts) {
  // A stalled connection (a dead zone, a captive Wi-Fi) never fails by itself: without a limit the customer would watch "Placing
  // your order..." forever and no retry would ever run. The limit aborts the attempt; the caller sends the SAME order (same key) again,
  // which the server answers from the order it may already have stored. Without AbortController (very old browsers) there is no limit.
  const timeoutMs = (opts && opts.timeoutMs) || 0;
  const ctl = timeoutMs && typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : 0;
  let res, data = null;
  try {
    res = await fetch(`${API_BASE}${orderPath()}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, idempotencyKey }),
      signal: ctl ? ctl.signal : undefined,
    });
    try { data = await res.json(); } catch (e) { if (ctl && ctl.signal.aborted) throw e; /* non-JSON error body */ }
  } catch (e) {
    if (ctl && ctl.signal.aborted) { const t = /** @type {any} */ (new Error("The request took too long")); t.timedOut = true; throw t; } // no status: treated as a dropped connection
    throw e;
  } finally { clearTimeout(timer); }

  if (!res.ok) {
    // Two shapes: { error: "Sentence", fields? } and the refusal { error: "ORDER_NOT_ACCEPTED", message, retryAfterSeconds, contactUrl }.
    // A SHOUTING_CASE `error` is a code, never text for the customer.
    const code = /^[A-Z][A-Z0-9_]+$/.test(data?.error) ? data.error : data?.code;
    const err = new Error(data?.message || (code ? "" : data?.error) || `create-order failed: ${res.status}`);
    err.status = res.status;
    err.fields = data?.fields;
    err.code = code;
    err.detail = data?.detail;
    const wait = Math.ceil(Number(res.headers?.get?.("Retry-After") ?? data?.retryAfterSeconds)); // the header is authoritative
    err.retryAfterSeconds = wait > 0 ? wait : undefined;
    err.contactUrl = data?.contactUrl;
    throw err;
  }
  lastNet = readNet(`${API_BASE}${orderPath()}`);
  return data;
}
