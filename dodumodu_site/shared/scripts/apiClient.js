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
    if (ctl && ctl.signal.aborted) { const t = new Error("The request took too long"); t.timedOut = true; throw t; } // no status: treated as a dropped connection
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
  return data;
}
