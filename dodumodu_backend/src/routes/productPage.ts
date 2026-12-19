import type { Context, Next } from "hono";
import type { Env } from "../env";
import type { LivePage } from "../services/livePage";
import { injectTurnstile, stripTurnstile } from "../services/turnstileInjection";
import { lazyName } from "../../build/rich-copy.mjs";
import { resolveOrderApi, injectOrderApi, orderApiEtagTag } from "../config/orderApi";

export type PrerenderedProduct = { html: string; etag: string; publishId: number; publishRef: string };

/**
 * Serves a prerendered product page from memory (no database read), with ETag revalidation.
 *
 * It is mounted at BOTH /:slug and /:slug/. Hono routing is strict, so those are two different routes, and the
 * trailing-slash form is the canonical one: the sitemap, the page's own links and the deploy verifier all use it.
 * Mounting only /:slug once made every product page a 404 at the address that matters. A slug that is not
 * prerendered falls through (static files in local dev, 404 on the Worker).
 */
export function productPageHandler(getPage: (env: Env, slug: string) => Promise<LivePage | null>) {
  return async (c: Context<{ Bindings: Env }>, next: Next) => {
    let entry: LivePage | null = null;
    try {
      entry = await getPage(c.env, c.req.param("slug") ?? "");
    } catch (err) {
      console.error(JSON.stringify({ event: "product_page_lookup_failed", error: String(err) }));
    }
    if (!entry) return await next();
    // The public site key is applied here, so the widget exists on every page whichever build made it.
    // A product with the check switched off in admin gets no site key: no widget, no challenge, no script.
    const on = entry.botCheckEnabled; // decided at publish and baked in: no database read on a page view
    const injectedPage = on ? injectTurnstile(entry.html, c.env?.TURNSTILE_SITE_KEY) : null;
    const strippedPage = on ? null : stripTurnstile(entry.html);
    // The configured order address (ORDER_PUBLIC_API) is handed to the page the same way; unset = page and ETag untouched.
    const orderApi = resolveOrderApi(c.env ?? {});
    const html = injectOrderApi(injectedPage?.html ?? strippedPage?.html ?? entry.html, orderApi);
    const etag = (injectedPage?.injected ? entry.etag.replace(/"$/, '-t"')
      : strippedPage?.stripped ? entry.etag.replace(/"$/, '-n"') : entry.etag).replace(/"$/, `${orderApiEtagTag(orderApi)}"`);
    // The snapshot is immutable, so the ETag changes iff content changed.
    if (c.req.header("if-none-match") === etag) return c.body(null, 304);
    return c.html(html, 200, {
      ETag: etag,
      "Cache-Control": "public, max-age=60, stale-while-revalidate=3600",
    });
  };
}

/**
 * The styling of formatted copy below the first screen (/rc/<slug>/<name>.css). The page names it with <link data-rc>; the name is a
 * fingerprint of the text, so it can be cached for good, and a stale or made-up name is simply a 404 (the copy then shows unstyled).
 */
export function richCopyHandler(getPage: (env: Env, slug: string) => Promise<LivePage | null>) {
  return async (c: Context<{ Bindings: Env }>) => {
    let css = "";
    try { css = (await getPage(c.env, c.req.param("slug") ?? ""))?.lazyCss ?? ""; } catch { css = ""; }
    const file = c.req.param("file") ?? "";
    if (!css || file !== `${lazyName(css)}.css`) return c.text("Not found", 404, { "Cache-Control": "no-store" });
    return c.body(css, 200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=31536000, immutable" });
  };
}
