// The public order endpoint's address (ORDER_PUBLIC_API) and the browser-origin gate that goes with it.
//
// WHAT IT IS: by default the storefront posts orders to "/create-order", which names itself in the browser's network tab. Setting
// ORDER_PUBLIC_API makes the address an opaque single segment of your choosing (CRAUHTKUIOJGFRGFDIGF, rfdgttddj_fggfghhjh,
// 12343-6654, ...). The Worker writes it into every storefront page it serves; the page script reads it from there. Unset = nothing
// changes: "/create-order" keeps working exactly as before and no gate runs.
//
// WHAT IT IS NOT: a lock. Whatever the storefront can send, a determined person can copy from the network tab. A hidden address and
// an Origin check stop casual scripting (Postman, curl, a guessed URL, another website's page) - they do not stop someone who copies
// the address and the headers. What actually limits abuse is the layer behind it (orderGuard, Turnstile, idempotency).
//
// ORDER_PUBLIC_API is a comma-separated list. The FIRST value is the active address (the one pages are given). Further values are
// still ACCEPTED but never handed out: they let pages already cached by customers keep working while you rotate the address
// (pages are cached up to an hour). "create-order" may appear after the first value to keep the old address alive during a rotation.
// Once the active value is set, "/create-order" is a generic 404 unless it is listed.
import { LEGACY_ADMIN_PATHS, RESERVED_ROUTES } from "./adminBase";
import { isOriginAllowed } from "../originAllowed";

export const LEGACY_ORDER_PATH = "/create-order";

// One segment: letters, digits, "_", "-", "~". Long enough that it cannot be guessed, short enough to stay a tidy URL.
const ORDER_SEGMENT = /^[A-Za-z0-9\-_~]{8,80}$/;

export type OrderApi = { active: string; accepted: string[] } | null;

/** Normalises "abc", "/abc" to "/abc"; returns null when the value is not an acceptable address. */
export function normaliseOrderPath(raw: string, allowLegacy = false): string | null {
  const value = raw.trim().replace(/^\//, "");
  if (allowLegacy && value === "create-order") return LEGACY_ORDER_PATH;
  const path = `/${value}`;
  if (!ORDER_SEGMENT.test(value)) return null;
  if ((RESERVED_ROUTES as readonly string[]).includes(path)) return null;
  if ((LEGACY_ADMIN_PATHS as readonly string[]).includes(path)) return null;
  return path;
}

const cache = new Map<string, OrderApi>();

/**
 * The configured order address(es), or null when ORDER_PUBLIC_API is unset/empty (legacy behaviour).
 * An INVALID value also yields null and is logged once: a typo must never take checkout down, it only leaves the address as it was.
 */
export function resolveOrderApi(env: { ORDER_PUBLIC_API?: string; ADMIN_BASE_PATH?: string }): OrderApi {
  const raw = (env.ORDER_PUBLIC_API ?? "").trim();
  if (raw === "") return null;
  const key = `${raw}\0${env.ADMIN_BASE_PATH ?? ""}`;
  if (cache.has(key)) return cache.get(key)!;

  const parts = raw.split(",").map((p) => p.trim()).filter(Boolean);
  const active = parts[0] ? normaliseOrderPath(parts[0]) : null;
  let result: OrderApi = null;
  if (active && active !== env.ADMIN_BASE_PATH) {
    const accepted = new Set<string>([active]);
    for (const p of parts.slice(1)) { const n = normaliseOrderPath(p, true); if (n) accepted.add(n); }
    result = { active, accepted: [...accepted] };
  }
  if (!result) {
    console.warn(JSON.stringify({ event: "order_api_invalid", reason: "ORDER_PUBLIC_API is not one valid opaque segment (8-80 of A-Z a-z 0-9 _ - ~), or collides with a reserved/admin path; falling back to /create-order" }));
  }
  cache.set(key, result);
  return result;
}

/** Whether `path` (a request path) is an address that currently accepts orders. */
export function isOrderPath(path: string, api: OrderApi): boolean {
  return api === null ? path === LEGACY_ORDER_PATH : api.accepted.includes(path);
}

export type OriginVerdict = { ok: true } | { ok: false; reason: "origin_missing" | "origin_not_allowed" };

/**
 * The browser-origin gate. A browser always attaches the page's Origin to a cross-origin or POST fetch and page script cannot change
 * it; Postman, curl and most scripts send none, or whatever they like. Accepted: the exact origin of this Worker, SITE_URL's origin,
 * or any ALLOWED_ORIGINS entry (the same list CORS already uses).
 */
export function checkOrderOrigin(
  headers: { origin?: string | null },
  ctx: { requestOrigin: string; siteUrl?: string; allowedOrigins?: string },
): OriginVerdict {
  const origin = (headers.origin ?? "").trim();
  if (!origin) return { ok: false, reason: "origin_missing" };
  let siteOrigin = "";
  try { siteOrigin = ctx.siteUrl ? new URL(ctx.siteUrl).origin : ""; } catch { /* unusable SITE_URL: ignored */ }
  if (origin === ctx.requestOrigin || (siteOrigin && origin === siteOrigin) || isOriginAllowed(origin, ctx.allowedOrigins)) return { ok: true };
  return { ok: false, reason: "origin_not_allowed" };
}

/**
 * Adds the address to a storefront page as <meta name="order-api">. A meta tag, not a script: the pages' CSP only allows inline
 * scripts by hash, and a runtime-written script would be refused. With no configured address the HTML is returned untouched.
 */
export function injectOrderApi(html: string, api: OrderApi): string {
  if (!api) return html;
  const tag = `<meta name="order-api" content="${api.active}">`;
  const bare = html.replace(/<meta name="order-api" content="[^"]*">/g, "");
  return /<head[^>]*>/i.test(bare) ? bare.replace(/<head[^>]*>/i, (m) => `${m}${tag}`) : bare;
}

/** A short, stable ETag fragment: the cached page must be revalidated when the address changes (not reversible; the address is public to any visitor anyway). */
export function orderApiEtagTag(api: OrderApi): string {
  if (!api) return "";
  let h = 2166136261;
  for (let i = 0; i < api.active.length; i++) { h ^= api.active.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `-o${(h >>> 0).toString(36)}`;
}
