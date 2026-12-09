import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { productPageHandler } from "../routes/productPage";
import { buildAssetFiles, finalizePage, type AssetInput } from "./storefrontAssets";

const CSP = "default-src 'none'; script-src 'self' 'sha256-aaa' https://challenges.cloudflare.com; style-src 'sha256-bbb'; frame-src https://challenges.cloudflare.com; base-uri 'none'";
const page = (key = "") => `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}"></head><body><div id="cf-turnstile" data-sitekey="${key}"></div>serum</body></html>`;
const input = (over: Partial<AssetInput> = {}): AssetInput => ({
  pages: [{ slug: "glow-serum", html: page(), botCheckEnabled: true }, { slug: "night-cream", html: page(), botCheckEnabled: false }],
  flagshipSlug: "glow-serum", thankYouHtml: "<html><body><script>1</script>thanks</body></html>", js: "console.log(1)", jsPath: "/site.0123abcd.min.js",
  siteUrl: "https://shop.example.com", imageOrigin: "", runtime: { turnstileSiteKey: "0x4AAAAAAAAAAAAAAA", orderPublicApi: "" }, ...over,
});

test("the bot check's own file is shipped with immutable headers when there is one", async () => {
  const files = await buildAssetFiles(input({ checkJs: "window.__turnstileCore={}", checkJsPath: "/check.0123abcd.min.js" }));
  assert.equal(files["check.0123abcd.min.js"], "window.__turnstileCore={}");
  assert.match(files["_headers"], /\/check\.0123abcd\.min\.js\n  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'\n  Cache-Control: public, max-age=31536000, immutable/);
});

test("every page, the flagship, the thank-you page, the JS bundle, robots and sitemap become files; the flagship is the home page", async () => {
  const files = await buildAssetFiles(input());
  assert.deepEqual(Object.keys(files).sort(), ["_headers", "glow-serum/index.html", "index.html", "night-cream/index.html", "robots.txt", "site.0123abcd.min.js", "sitemap.xml", "thank-you.html"]);
  assert.equal(files["index.html"], files["glow-serum/index.html"]);
  assert.match(files["sitemap.xml"], /shop\.example\.com\/night-cream\//);
});

test("a static page is byte-for-byte what the Worker's page handler serves for the same settings", async () => {
  for (const orderPublicApi of ["", "rfdgttddj_fggfghhjh"]) {
    for (const botCheckEnabled of [true, false]) {
      const runtime = { turnstileSiteKey: "0x4AAAAAAAAAAAAAAA", orderPublicApi };
      const html = page();
      const app = new Hono<{ Bindings: { TURNSTILE_SITE_KEY?: string; ORDER_PUBLIC_API?: string } }>();
      app.get("/:slug/", productPageHandler(async () => ({ html, etag: '"e"', publishRef: "pub_00000000000000000001", publishId: 1, source: "baked" as const, botCheckEnabled })) as never);
      const served = await (await app.request("/x/", {}, { TURNSTILE_SITE_KEY: runtime.turnstileSiteKey, ORDER_PUBLIC_API: orderPublicApi })).text();
      assert.equal(finalizePage(html, botCheckEnabled, runtime), served, `bot check ${botCheckEnabled}, order address "${orderPublicApi}"`);
    }
  }
});

test("the Turnstile key and the order address are baked in; a product with the check off gets an empty widget", async () => {
  const files = await buildAssetFiles(input({ runtime: { turnstileSiteKey: "0x4AAAAAAAAAAAAAAA", orderPublicApi: "rfdgttddj_fggfghhjh" } }));
  assert.match(files["glow-serum/index.html"], /data-sitekey="0x4AAAAAAAAAAAAAAA"/);
  assert.match(files["glow-serum/index.html"], /<meta name="rt" content="\/rfdgttddj_fggfghhjh">/);
  assert.match(files["night-cream/index.html"], /data-sitekey=""/);
});

test("_headers: security headers on everything, a policy and a cache rule per kind of file, no two rules for one path", async () => {
  const headers = (await buildAssetFiles(input()))["_headers"];
  const paths = headers.split("\n").filter((l) => l && !l.startsWith(" "));
  assert.equal(new Set(paths).size, paths.length, "a path appears once");
  assert.ok(paths.length <= 20, "far below Cloudflare's 100-rule limit");
  for (const h of ["X-Content-Type-Options: nosniff", "X-Frame-Options: DENY", "Strict-Transport-Security", "Cross-Origin-Opener-Policy: same-origin"]) assert.ok(headers.includes(h), h);
  assert.match(headers, /\/site\.0123abcd\.min\.js\n  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'\n  Cache-Control: public, max-age=31536000, immutable/);
  assert.match(headers, /\/:slug\/\n  Content-Security-Policy: frame-ancestors 'none'\n  Cache-Control: public, max-age=60, stale-while-revalidate=3600/);
  assert.match(headers, /\/thank-you\n  Content-Security-Policy: default-src 'none'; script-src 'self' 'sha256-/);
  for (const line of headers.split("\n")) assert.ok(line.length < 2000, "Cloudflare's per-line limit");
});

test("no pages given (a build that could not bake them): no page, robots.txt or sitemap.xml, so the Worker keeps serving those", async () => {
  const files = await buildAssetFiles(input({ pages: [], siteUrl: "" }));
  assert.deepEqual(Object.keys(files).sort(), ["_headers", "site.0123abcd.min.js", "thank-you.html"]);
});

test("a JS bundle without a content hash is never cached as immutable", async () => {
  const headers = (await buildAssetFiles(input({ jsPath: "/app.js" })))["_headers"];
  assert.match(headers, /\/app\.js\n  Content-Security-Policy: [^\n]*\n  Cache-Control: no-cache/);
});

import { collectMediaKeys } from "./storefrontAssets";

test("collectMediaKeys: only this site's own uploaded images, as object keys", () => {
  const html = [
    '<img src="/media/uploads/2026/a-480.webp" srcset="/media/uploads/2026/a-480.webp 480w, /media/uploads/2026/a-768.webp 768w">',
    '<meta property="og:image" content="https://shop.example.com/media/uploads/2026/a-1200.webp">',
    '<img src="https://pub-abc.r2.dev/media/uploads/2026/other.webp">',          // someone else's host
    '<img src="/media/uploads/2026/a-480.webp?v=2">',                              // same key again
    '<img src="/media/branding/logo.png">',                                        // outside the uploads prefix: its name can be reused
    '<img src="/media/uploads/../secret.png"><img src="/media/uploads/x.svg"><img src="/media/uploads/%E0%A4%A.webp">',
  ].join("\n");
  assert.deepEqual(collectMediaKeys([html], ["shop.example.com"], "uploads"), [
    "uploads/2026/a-1200.webp", "uploads/2026/a-480.webp", "uploads/2026/a-768.webp",
  ]);
});

test("the media prefix gets an immutable cache rule in _headers, and none when images are not shipped", async () => {
  assert.match((await buildAssetFiles(input({ mediaPrefix: "uploads" })))["_headers"], /\/media\/uploads\/\*\n  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'\n  Cache-Control: public, max-age=31536000, immutable/);
  assert.ok(!(await buildAssetFiles(input()))["_headers"].includes("/media/"));
});

const INL_CSP = "default-src 'none'; script-src 'self' 'sha256-aaa'; style-src 'sha256-bbb'";
const inlinePage = (key = "") => `<!doctype html><html lang="en"><head><meta name="robots" content="index, follow"><meta http-equiv="Content-Security-Policy" content="${INL_CSP.replace(/'/g, "&#39;")}"></head><body><div id="cf-turnstile" data-sitekey="${key}"></div><script src="/site.0123abcd.min.js" defer></script></body></html>`;
const inlineInput = (inlineMode: "off" | "ab" | "on") => input({ inlineMode, js: "console.log(1)", pages: [{ slug: "glow-serum", html: inlinePage(), botCheckEnabled: true }, { slug: "night-cream", html: inlinePage(), botCheckEnabled: false }] });

test("INLINE_JS=off: the pages load the script as a file and there is no /fast/ copy", async () => {
  const files = await buildAssetFiles(inlineInput("off"));
  assert.match(files["glow-serum/index.html"], /<script src="\/site\.0123abcd\.min\.js" defer><\/script>/);
  assert.ok(!Object.keys(files).some((f) => f.includes("/fast/")));
  assert.ok(!files["_headers"].includes("/fast/"));
});

test("INLINE_JS=ab: the main page is untouched and each product also gets a noindex inline copy at /<slug>/fast/ with its own headers rule", async () => {
  const files = await buildAssetFiles(inlineInput("ab"));
  assert.match(files["glow-serum/index.html"], /src="\/site\.0123abcd\.min\.js"/);
  assert.equal(files["index.html"], files["glow-serum/index.html"], "the home page stays the control");
  const v = files["glow-serum/fast/index.html"];
  assert.ok(v && v.includes('id="app-src" type="text/plain">console.log(1)</script>') && !v.includes("src=\"/site."));
  assert.match(v, /noindex/);
  assert.ok(files["night-cream/fast/index.html"]);
  assert.match(files["_headers"], /\/:slug\/fast\/\n  Content-Security-Policy: frame-ancestors 'none'/);
  assert.ok(!files["sitemap.xml"].includes("fast"), "the copy is not advertised to search engines");
});

test("INLINE_JS=on: every page, and the home page, carry the script inline; no /fast/ copy", async () => {
  const files = await buildAssetFiles(inlineInput("on"));
  for (const f of ["glow-serum/index.html", "night-cream/index.html", "index.html"]) {
    assert.ok(files[f].includes('id="app-src" type="text/plain">console.log(1)</script>'), f);
    assert.match(files[f], /name="robots" content="index, follow"/);
  }
  assert.ok(!Object.keys(files).some((f) => f.includes("/fast/")));
});

test("the inline page still gets what the Worker writes in (bot check key) exactly like the file page", async () => {
  const on = await buildAssetFiles(inlineInput("on"));
  const off = await buildAssetFiles(inlineInput("off"));
  assert.match(on["glow-serum/index.html"], /data-sitekey="0x4AAAAAAAAAAAAAAA"/);
  const back = on["glow-serum/index.html"]
    .replace(/<script id="app-src" type="text\/plain">console\.log\(1\)<\/script><script>[^<]*<\/script>/, '<script src="/site.0123abcd.min.js" defer></script>')
    .replace(/<html data-pv="i"/, "<html").replace(/&#39;sha256-[^&]*&#39; &#39;sha256-[^&]*&#39; /, "");
  assert.equal(back, off["glow-serum/index.html"]);
});

// ---- IMAGE_AVIF -----------------------------------------------------------------------------------------------------------------
const avPage = () => `<!doctype html><html lang="en"><head><meta name="robots" content="index, follow"><meta http-equiv="Content-Security-Policy" content="${INL_CSP.replace(/'/g, "&#39;")}"><link rel="preload" as="image" href="/media/uploads/h.w640.webp" imagesrcset="/media/uploads/h.w320.webp 320w, /media/uploads/h.w640.webp 640w" imagesizes="100vw" fetchpriority="high"></head><body><div class="carousel-slide"><img src="/media/uploads/h.w640.webp" srcset="/media/uploads/h.w320.webp 320w, /media/uploads/h.w640.webp 640w" sizes="100vw" alt="x" width="960" height="960" fetchpriority="high"></div><div id="cf-turnstile" data-sitekey=""></div><script src="/site.0123abcd.min.js" defer></script></body></html>`;
const TWINS = new Set(["/media/uploads/h.w320.avif", "/media/uploads/h.w640.avif"]);
const avInput = (avifMode: "off" | "ab" | "on", inlineMode: "off" | "on" = "off", avifFiles: Set<string> = TWINS, avifHero = true) =>
  input({ avifMode, avifFiles, avifHero, inlineMode, js: "console.log(1)", mediaPrefix: "uploads", pages: [{ slug: "glow-serum", html: avPage(), botCheckEnabled: true }] });

test("IMAGE_AVIF=off: the page is the WebP page, there is no /avif/ copy and no rule for one", async () => {
  const files = await buildAssetFiles(avInput("off"));
  assert.ok(!/<picture>|image\/avif/.test(files["glow-serum/index.html"]));
  assert.ok(!Object.keys(files).some((f) => f.includes("/avif/")) && !files["_headers"].includes("/avif/"));
});

test("IMAGE_AVIF=ab: the main page stays WebP; /<slug>/avif/ is a noindex AVIF copy with its own headers rule; the two differ only in the photos", async () => {
  const files = await buildAssetFiles(avInput("ab"));
  assert.ok(!/<picture>/.test(files["glow-serum/index.html"]), "control unchanged");
  const copy = files["glow-serum/avif/index.html"];
  assert.match(copy, /<picture><source type="image\/avif" srcset="[^"]*h\.w320\.avif 320w, [^"]*h\.w640\.avif 640w"/);
  assert.match(copy, /<meta name="robots" content="noindex, follow">/);
  assert.match(files["_headers"], /\/:slug\/avif\/\n  Content-Security-Policy: frame-ancestors 'none'/);
  assert.equal(copy.replace(/<picture><source [^>]*>/, "").replace("</picture>", "").replace(/<link rel="preload"[^>]*>/, "").replace(/noindex, follow/, "index, follow"), files["glow-serum/index.html"].replace(/<link rel="preload"[^>]*>/, ""));
  assert.ok(!files["sitemap.xml"].includes("/avif/"), "the test copy is not in the sitemap");
});

test("IMAGE_AVIF=on: every page and the home page use AVIF; no /avif/ copy", async () => {
  const files = await buildAssetFiles(avInput("on"));
  for (const f of ["glow-serum/index.html", "index.html"]) assert.match(files[f], /<picture><source type="image\/avif"/);
  assert.ok(!Object.keys(files).some((f) => f.includes("/avif/")));
});

test("IMAGE_AVIF with no twins that ship (nothing encoded): on/ab change nothing and emit no copy, so nothing can name a missing file", async () => {
  const none = new Set<string>();
  const off = await buildAssetFiles(avInput("off", "off", none));
  for (const m of ["ab", "on"] as const) {
    const files = await buildAssetFiles(avInput(m, "off", none));
    assert.equal(files["glow-serum/index.html"], off["glow-serum/index.html"]);
    assert.ok(!Object.keys(files).some((f) => f.includes("/avif/")));
  }
});

test("IMAGE_AVIF with INLINE_JS=on: the AVIF copy is inlined too (same script setting as the control), and still noindex", async () => {
  const files = await buildAssetFiles(avInput("ab", "on"));
  assert.match(files["glow-serum/avif/index.html"], /id="app-src"/);
  assert.match(files["glow-serum/avif/index.html"], /noindex, follow/);
  assert.match(files["glow-serum/avif/index.html"], /<picture><source type="image\/avif"/);
  assert.ok(!/<picture>/.test(files["glow-serum/index.html"]));
});

test("IMAGE_AVIF: the first-screen photo stays WebP unless avifHero is set (so a page with only that photo gets no AVIF copy)", async () => {
  const files = await buildAssetFiles(avInput("ab", "off", TWINS, false));
  assert.ok(!Object.keys(files).some((f) => f.includes("/avif/")));
  assert.ok(!/<picture>/.test((await buildAssetFiles(avInput("on", "off", TWINS, false)))["glow-serum/index.html"]));
});
