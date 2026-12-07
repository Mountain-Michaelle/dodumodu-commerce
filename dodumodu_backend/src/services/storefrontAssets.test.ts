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
