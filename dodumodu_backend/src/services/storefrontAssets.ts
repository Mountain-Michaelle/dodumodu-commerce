// The storefront as STATIC ASSETS.
//
// Why: a request answered by the Worker counts against the Worker request quota; a request answered from Workers Static Assets does
// not (it never starts the Worker), and it is served from the visitor's nearest Cloudflare location instead of being routed to the
// Worker's pinned region. Every product page, the thank-you page, the JS bundle, robots.txt and sitemap.xml are fixed at build time,
// so they are written to a directory that `[assets]` in wrangler.toml serves BEFORE the Worker runs. What is left for the Worker is
// what must run code: the API, the order flow, payment callbacks, the admin, and the media route.
//
// This file is pure (no file system, no Cloudflare): scripts/build-site.mjs calls it and writes the result, and the tests call it
// directly. The page a visitor gets from an asset MUST be the page the Worker would have produced, so `finalizePage` is the single
// place that applies what the Worker used to apply per request (the Turnstile key, the order address), and the Worker's own page
// handler is tested to give identical bytes.
import { injectTurnstile, stripTurnstile } from "./turnstileInjection";
import { injectOrderApi, resolveOrderApi, type OrderApi } from "../config/orderApi";
import { robotsTxt, sitemapFiles, type SitemapExtra } from "../staticAssets";
import { htmlCsp } from "../middleware/securityHeaders";
import { inlineAppScript } from "./inlineScriptPage";
import { trimPage, type TrimMode } from "./htmlTrim";
import { avifPage, markNoindex, assertAvifShips, type AvifMode } from "./avifPage";

/** off: every page loads its script as a file. ab: plus an inline copy of each page at /<slug>/fast/ for split traffic. on: every page is inline. */
export type InlineMode = "off" | "ab" | "on";
export function parseInlineMode(raw: string | undefined): InlineMode {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "" || v === "off") return "off";
  if (v === "ab" || v === "on") return v;
  throw new Error(`INLINE_JS must be off, ab or on (got "${v.slice(0, 20)}")`);
}

/** What the Worker adds to a baked page at request time, from its own variables. Public values only. */
export type PageRuntime = { turnstileSiteKey: string; orderPublicApi: string; adminBasePath?: string };

/** The page exactly as the Worker serves it: the bot check on or off, the configured order address written in. */
export function finalizePage(html: string, botCheckEnabled: boolean, runtime: PageRuntime): string {
  const withCheck = botCheckEnabled ? injectTurnstile(html, runtime.turnstileSiteKey).html : stripTurnstile(html).html;
  const orderApi: OrderApi = resolveOrderApi({ ORDER_PUBLIC_API: runtime.orderPublicApi, ADMIN_BASE_PATH: runtime.adminBasePath });
  return injectOrderApi(withCheck, orderApi);
}

/**
 * The uploaded images the pages use that this Worker serves itself (`/media/<prefix>/...`, relative or on this site's own host), as
 * object keys. Anything on another host (an R2 public domain, a CDN) is not ours to copy and is left alone. Uploaded photos have a
 * unique name per upload, so a key never changes: that is what makes them safe to ship as immutable static files.
 */
export function collectMediaKeys(htmls: string[], ownHosts: string[], prefix: string): string[] {
  const hosts = new Set(ownHosts.map((h) => h.toLowerCase()).filter(Boolean));
  const clean = prefix.replace(/^\/+|\/+$/g, "") || "uploads";
  const keys = new Set<string>();
  for (const html of htmls) {
    for (const m of html.matchAll(/(https?:\/\/([^/\s"'<>]+))?(\/media\/[^\s"'<>),]+)/g)) {
      if (m[2] && !hosts.has(m[2].toLowerCase())) continue; // someone else's /media
      let key: string;
      try { key = decodeURIComponent(m[3].slice("/media/".length).split(/[?#]/)[0]); } catch { continue; }
      if (!key.startsWith(`${clean}/`) || key.includes("..") || key.includes("\\") || key.includes("\0")) continue;
      if (!/\.(jpe?g|png|webp|avif|gif)$/i.test(key)) continue; // a type Cloudflare serves with the right Content-Type from its extension
      keys.add(key);
    }
  }
  return [...keys].sort();
}

export type AssetPage = { slug: string; html: string; botCheckEnabled: boolean; lastmod?: string; images?: string[]; noindex?: boolean };
export type AssetInput = {
  pages: AssetPage[];                 // every published product page, as the build rendered it
  flagshipSlug: string;               // served at "/"
  productRedirects?: Array<{ from: string; to: string }>; // a product whose address changed keeps answering at the old one (301)
  thankYouHtml: string;
  js: string;
  jsPath: string;                     // "/site.<hash>.min.js"
  inlineMode?: InlineMode;            // see InlineMode; default off
  avifMode?: AvifMode;                // off: WebP only. ab: plus an AVIF copy at /<slug>/avif/. on: every page uses AVIF. default off
  avifHero?: boolean;                 // true: the first-screen photo is AVIF too (default false: it stays WebP, decoded instantly)
  trimMode?: TrimMode;                // off: pages untouched. ab: plus a trimmed copy at /<slug>/lean/. on: every page trimmed. default off
  onTrimReport?: (r: { pages: number; fellBack: string[]; savedBytes: number }) => void; // for build-meta and the build log
  avifFiles?: Set<string>;            // the AVIF twins that ship, as "/media/<key>.avif" (a page only ever names these)
  home?: { html: string; csp: string; js: string; jsPath: string }; // the homepage at "/": its own page, own policy (a header: the page has no <meta> one) and own hashed script. Absent = "/" is the flagship page
  cart?: { cartHtml: string; doneHtml: string; csp: string; js: string; jsPath: string }; // /cart/ and /cart/thank-you/: static shells, their own policy and hashed script
  checkJs?: string;                   // the bot check's own file, fetched at the first form selection
  checkJsPath?: string;               // "/check.<hash>.min.js"
  fxFiles?: Record<string, string>;   // the lazy effect chunks ("/fxdock.<hash>.min.js" and ".css", ...), fetched after load one after another
  siteUrl: string;                    // "" = do not emit robots.txt / sitemap.xml (the Worker keeps serving them)
  imageOrigin: string;                // the media host the thank-you page's own CSP may load from ("" = same origin)
  runtime: PageRuntime;
  brandFiles?: string[];              // site-root icon files (/favicon.ico ...): an icon changes rarely, so a day of cache, not a year
  mediaPrefix?: string;               // set when uploaded images are shipped as assets under /media/<prefix>/
  blog?: { files: Record<string, string>; entries: SitemapExtra[]; redirects?: Array<{ from: string; to: string }> }; // the blog: its static pages (blog/**/index.html, blog/rss.xml) and the sitemap lines. Absent = no blog
};

const HTML_CACHE = "public, max-age=60, stale-while-revalidate=3600"; // what the Worker's page handler sent
const IMMUTABLE = "public, max-age=31536000, immutable";
const NO_STORE_DRIFT = "no-cache";
const ONE_HOUR = "public, max-age=3600";
const FRAME_ONLY = "frame-ancestors 'none'";                         // pages carry their own <meta> CSP; this is the part a <meta> cannot set
const LOCKED = "default-src 'none'; frame-ancestors 'none'";           // a body that is not a page

/** A `_headers` rule block. One path per block, no two blocks overlap except `/*`, whose header names no other block uses. */
function rule(path: string, headers: Record<string, string>): string {
  return `${path}\n${Object.entries(headers).map(([k, v]) => `  ${k}: ${v}`).join("\n")}\n`;
}

/** Everything the Worker's securityHeaders middleware put on every response, for the assets that no longer reach it. */
const COMMON_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
};

export async function buildAssetFiles(input: AssetInput): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const jsFile = input.jsPath.replace(/^\//, "");
  const hashed = /\.[a-f0-9]{8}\.min\.js$/.test(input.jsPath);

  const mode = input.inlineMode ?? "off";
  const avifMode = input.avifMode ?? "off";
  const trimMode = input.trimMode ?? "off";
  const trimReport: { pages: number; fellBack: string[]; savedBytes: number } = { pages: 0, fellBack: [], savedBytes: 0 };
  for (const page of input.pages) {
    const finalized = finalizePage(page.html, page.botCheckEnabled, input.runtime);
    const has = (path: string) => input.avifFiles?.has(path) ?? false;
    const twinned = avifMode === "off" ? null : avifPage(finalized, has, { hero: input.avifHero === true });
    if (twinned) assertAvifShips(twinned.urls, has, `page ${page.slug}`);
    const useAvif = avifMode === "on" && twinned !== null && twinned.images > 0;
    const picked = useAvif ? twinned!.html : finalized;
    // Trimming is checked against the page it started from; if a check fails the page ships exactly as it was (the automatic fallback).
    const trim = trimMode === "off" ? null : trimPage(picked, { extraText: input.js });
    if (trim?.fellBack) trimReport.fellBack.push(`${page.slug}: ${trim.fellBack}`);
    const trimmed = trim && !trim.fellBack && trim.savedBytes > 0 ? trim : null;
    if (trimmed) { trimReport.pages += 1; trimReport.savedBytes += trimmed.savedBytes; }
    const base = trimMode === "on" && trimmed ? trimmed.html : picked;
    // Inlining happens AFTER finalizing: the policy and the page are final, so the hash written is the hash of what ships.
    files[`${page.slug}/index.html`] = mode === "on" ? await inlineAppScript(base, { jsPath: input.jsPath, js: input.js }) : base;
    if (mode === "ab") files[`${page.slug}/fast/index.html`] = await inlineAppScript(base, { jsPath: input.jsPath, js: input.js, variant: true });
    // The AVIF copy follows the control's script setting (inline or file), so the two differ in the photos only.
    // The trimmed copy: the control's photos and script setting, differing only by what trimming removed.
    if (trimMode === "ab" && trimmed) {
      files[`${page.slug}/lean/index.html`] = mode === "on"
        ? await inlineAppScript(trimmed.html, { jsPath: input.jsPath, js: input.js, variant: true })
        : markNoindex(trimmed.html);
    }
    if (avifMode === "ab" && twinned && twinned.images > 0) {
      files[`${page.slug}/avif/index.html`] = mode === "on"
        ? await inlineAppScript(twinned.html, { jsPath: input.jsPath, js: input.js, variant: true })
        : markNoindex(twinned.html);
    }
  }
  const flagship = input.pages.find((p) => p.slug === input.flagshipSlug);
  // "/" is the homepage when the build made one (the flagship product keeps its own /<slug>/ page); otherwise the flagship page.
  if (input.home) {
    files["index.html"] = input.home.html;
    files[input.home.jsPath.replace(/^\//, "")] = input.home.js;
  } else if (flagship) files["index.html"] = files[`${flagship.slug}/index.html`];
  // The blog is plain files too. A product page and a blog page can never want the same path (a product slug "blog" is refused when
  // the product is created), and if they somehow do, the build stops here instead of one silently overwriting the other.
  for (const [file, body] of Object.entries(input.blog?.files ?? {})) {
    if (files[file] !== undefined) throw new Error(`the blog wants ${file}, but another page already has it (a product with the slug "blog"?)`);
    files[file] = body;
  }
  files["thank-you.html"] = input.thankYouHtml;
  files[jsFile] = input.js;
  if (input.cart) {
    files["cart/index.html"] = input.cart.cartHtml;
    files["cart/thank-you/index.html"] = input.cart.doneHtml;
    files[input.cart.jsPath.replace(/^\//, "")] = input.cart.js;
  }
  if (input.checkJs && input.checkJsPath) files[input.checkJsPath.replace(/^\//, "")] = input.checkJs;
  for (const [path, body] of Object.entries(input.fxFiles ?? {})) files[path.replace(/^\//, "")] = body;
  if (input.siteUrl) {
    files["robots.txt"] = robotsTxt(input.siteUrl);
    Object.assign(files, sitemapFiles(input.siteUrl, Object.fromEntries(input.pages.map((p) => [p.slug, { lastmod: p.lastmod, images: p.images, noindex: p.noindex }])), input.blog?.entries));
  }

  // Permanent redirects (Cloudflare static assets read _redirects): an article whose address changed keeps answering at the old one, and
  // the numbered-page address that does not exist ("/blog/page/1/") goes to the archive. Capped at the platform's limit; newest wins.
  {
    const hasBlog = Boolean(input.blog && Object.keys(input.blog.files).length);
    const lines = [
      // Only to a page that is really baked: never a redirect into a 404.
      ...(input.productRedirects ?? []).filter((r) => input.pages.some((p) => p.slug === r.to)).map((r) => `/${r.from}/ /${r.to}/ 301`),
      ...(hasBlog ? [`/blog/page/1/ /blog/ 301`, ...(input.blog?.redirects ?? []).map((r) => `/blog/${r.from}/ /blog/${r.to}/ 301`)] : []),
    ];
    if (lines.length) files["_redirects"] = lines.slice(0, 2000).join("\n") + "\n";
  }

  input.onTrimReport?.(trimReport);
  const blocks = [
    rule("/*", COMMON_HEADERS),
    rule("/:slug/", { "Content-Security-Policy": FRAME_ONLY, "Cache-Control": HTML_CACHE }),
    ...(mode === "ab" ? [rule("/:slug/fast/", { "Content-Security-Policy": FRAME_ONLY, "Cache-Control": HTML_CACHE })] : []),
    ...(avifMode === "ab" ? [rule("/:slug/avif/", { "Content-Security-Policy": FRAME_ONLY, "Cache-Control": HTML_CACHE })] : []),
    // The thank-you page has no <meta> policy of its own, so it gets the full one the Worker used to compute for it.
    ...(trimMode === "ab" ? [rule("/:slug/lean/", { "Content-Security-Policy": FRAME_ONLY, "Cache-Control": HTML_CACHE })] : []),
    ...(input.brandFiles ?? []).map((f) => rule(`/${f}`, { "Cache-Control": "public, max-age=86400" })),
    rule("/thank-you", { "Content-Security-Policy": await htmlCsp(input.thankYouHtml, input.imageOrigin), "Cache-Control": NO_STORE_DRIFT }),
    rule(input.jsPath, { "Content-Security-Policy": LOCKED, "Cache-Control": hashed ? IMMUTABLE : NO_STORE_DRIFT }),
  ];
  if (input.checkJs && input.checkJsPath) {
    blocks.push(rule(input.checkJsPath, { "Content-Security-Policy": LOCKED, "Cache-Control": /\.[a-f0-9]{8}\.min\.js$/.test(input.checkJsPath) ? IMMUTABLE : NO_STORE_DRIFT }));
  }
  for (const path of Object.keys(input.fxFiles ?? {})) {
    blocks.push(rule(path, { "Content-Security-Policy": LOCKED, "Cache-Control": /\.[a-f0-9]{8}\.min\.(js|css)$/.test(path) ? IMMUTABLE : NO_STORE_DRIFT }));
  }
  if (input.cart) {
    blocks.splice(2, 0, rule("/cart/", { "Content-Security-Policy": input.cart.csp, "Cache-Control": HTML_CACHE }), rule("/cart/thank-you/", { "Content-Security-Policy": input.cart.csp, "Cache-Control": HTML_CACHE }));
    blocks.push(rule(input.cart.jsPath, { "Content-Security-Policy": LOCKED, "Cache-Control": /\.[a-f0-9]{8}\.min\.js$/.test(input.cart.jsPath) ? IMMUTABLE : NO_STORE_DRIFT }));
  }
  if (input.home) {
    blocks.splice(2, 0, rule("/", { "Content-Security-Policy": input.home.csp, "Cache-Control": HTML_CACHE }));
    blocks.push(rule(input.home.jsPath, { "Content-Security-Policy": LOCKED, "Cache-Control": /\.[a-f0-9]{8}\.min\.js$/.test(input.home.jsPath) ? IMMUTABLE : NO_STORE_DRIFT }));
  } else if (flagship) blocks.splice(2, 0, rule("/", { "Content-Security-Policy": FRAME_ONLY, "Cache-Control": HTML_CACHE }));
  if (input.blog && Object.keys(input.blog.files).length) {
    // "/blog/" itself is covered by the "/:slug/" rule above (its page carries its own <meta> policy, like a product page). These are
    // written so that NO two rules can match one path: a post is exactly two segments, a category or a numbered page exactly three.
    // (A post may therefore never be called "fast", "avif" or "lean": those would also match the A/B rules above. The post validator refuses.)
    blocks.push(rule("/blog/:slug/", { "Content-Security-Policy": FRAME_ONLY, "Cache-Control": HTML_CACHE }));
    blocks.push(rule("/blog/category/:slug/", { "Content-Security-Policy": FRAME_ONLY, "Cache-Control": HTML_CACHE }));
    blocks.push(rule("/blog/page/:slug/", { "Content-Security-Policy": FRAME_ONLY, "Cache-Control": HTML_CACHE }));
    blocks.push(rule("/blog/rss.xml", { "Content-Security-Policy": LOCKED, "Cache-Control": ONE_HOUR }));
    blocks.push(rule("/blog/search.json", { "Content-Security-Policy": LOCKED, "Cache-Control": ONE_HOUR }));
    // The archive's search script: hashed, so immutable. Only the index pages load it.
    for (const file of Object.keys(input.blog.files)) {
      if (/^blog(?:search|video)\.[a-f0-9]{8}\.min\.js$/.test(file)) blocks.push(rule(`/${file}`, { "Content-Security-Policy": LOCKED, "Cache-Control": IMMUTABLE }));
    }
  }
  if (input.siteUrl) {
    blocks.push(rule("/robots.txt", { "Content-Security-Policy": LOCKED, "Cache-Control": ONE_HOUR }));
    blocks.push(rule("/sitemap.xml", { "Content-Security-Policy": LOCKED, "Cache-Control": ONE_HOUR }));
    if (files["sitemap-1.xml"] !== undefined) blocks.push(rule("/sitemap-:n.xml", { "Content-Security-Policy": LOCKED, "Cache-Control": ONE_HOUR }));
  }
  if (input.mediaPrefix) {
    const prefix = input.mediaPrefix.replace(/^\/+|\/+$/g, "");
    // Same cache the Worker's /media route gave uploads: a key never changes, so a year and immutable.
    blocks.push(rule(`/media/${prefix}/*`, { "Content-Security-Policy": LOCKED, "Cache-Control": IMMUTABLE }));
  }
  files["_headers"] = blocks.join("\n");
  return files;
}
