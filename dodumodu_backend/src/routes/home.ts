// The homepage (/): one pre-rendered string and one hashed script, both produced at build time. Serving them is a lookup:
// no database, no snapshot, no order API, no Turnstile. The page is static, so the browser revalidates it with its ETag and a
// matching If-None-Match gets a body-less 304.
import type { Context } from "hono";

export interface HomePage {
  html: string;
  etag: string;
  /** The page's own Content-Security-Policy (built with the page, so the inline sheet's hash always matches). */
  csp: string;
}

export interface HomeAsset {
  body: string;
  etag: string;
}

// Same freshness as the product pages: a minute fresh, then an hour served stale while the browser revalidates in the background.
export const HOME_CACHE_CONTROL = "public, max-age=60, stale-while-revalidate=3600";
export const HOME_ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** True when the request's If-None-Match names this ETag (a list, a weak "W/" prefix and "*" are all valid forms). */
export function etagMatches(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header.split(",").some((part) => {
    const v = part.trim().replace(/^W\//, "");
    return v === "*" || v === etag;
  });
}

export function homeHandler(page: HomePage) {
  const headers = {
    ETag: page.etag,
    "Cache-Control": HOME_CACHE_CONTROL,
    "Content-Security-Policy": page.csp,
  };
  return (c: Context) => {
    if (etagMatches(c.req.header("if-none-match"), page.etag)) return c.body(null, 304, headers);
    return c.html(page.html, 200, headers);
  };
}

export function homeAssetHandler(asset: HomeAsset) {
  const headers = {
    "Content-Type": "application/javascript; charset=utf-8",
    "Cache-Control": HOME_ASSET_CACHE_CONTROL,
    ETag: asset.etag,
    "X-Content-Type-Options": "nosniff",
  };
  return (c: Context) => (etagMatches(c.req.header("if-none-match"), asset.etag) ? c.body(null, 304, headers) : c.body(asset.body, 200, headers));
}
