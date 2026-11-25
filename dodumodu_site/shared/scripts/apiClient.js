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

// The order address is written into the page by the Worker (ORDER_PUBLIC_API) as <meta name="order-api">. Absent = the default.
const orderPath = () => document.querySelector('meta[name="order-api"]')?.content || "/create-order";

export async function createOrder(payload, idempotencyKey) {
  const res = await fetch(`${API_BASE}${orderPath()}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...payload, idempotencyKey }),
  });

  let data = null;
  try { data = await res.json(); } catch { /* non-JSON error body */ }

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
