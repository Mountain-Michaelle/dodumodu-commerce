import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderEmptyCatalog, extractPageParts, buildCsp, inlineScriptHashes, assertScriptsCovered } from "./build-site.mjs";
import { renderProduct } from "../build/render-product.mjs";

test("renderEmptyCatalog produces valid HTML with no product data", () => {
  const css = "body{color:red}";
  const jsPath = "/site.abc123.min.js";
  const csp = "default-src 'none'; script-src 'self' 'sha256-abc'";
  const buildId = "build_123";

  const html = renderEmptyCatalog({ css, jsPath, csp, buildId });

  assert.ok(html.includes("<!doctype html>"));
  assert.ok(html.includes("<title>Storefront — DODUMODU</title>"));
  assert.ok(html.includes("No products are published yet."));
  assert.ok(html.includes(`<style>${css}</style>`));
  assert.ok(html.includes(`<script src="site.abc123.min.js" defer></script>`));
  assert.ok(
    html.includes(
      `<meta http-equiv="Content-Security-Policy" content="${csp}">`
    )
  );
  assert.ok(html.includes('<meta name="robots" content="noindex">'));
  // No product name, price, or publish id is fabricated.
  assert.ok(!html.includes("Radiance Glow Serum"));
  assert.ok(!html.includes("pub_"));
  // No unreplaced template slots.
  assert.ok(!html.match(/\{\{[A-Z_]+\}\}/));
});

test("renderEmptyCatalog strips leading slash from jsPath", () => {
  const html = renderEmptyCatalog({
    css: "",
    jsPath: "/site.js",
    csp: "default-src 'none'",
    buildId: "b",
  });
  assert.ok(html.includes('<script src="site.js" defer></script>'));
  assert.ok(!html.includes('<script src="/site.js"'));
});

test("renderEmptyCatalog output is well-formed HTML", () => {
  const html = renderEmptyCatalog({
    css: "a{}",
    jsPath: "/app.xyz.js",
    csp: "default-src 'self'",
    buildId: "build_1",
  });
  assert.equal(
    html.match(/<html/g)?.length,
    1,
    "exactly one opening html tag"
  );
  assert.equal(
    html.match(/<\/html>/g)?.length,
    1,
    "exactly one closing html tag"
  );
  assert.equal(
    html.match(/<head>/g)?.length,
    1,
    "exactly one opening head tag"
  );
  assert.equal(
    html.match(/<\/head>/g)?.length,
    1,
    "exactly one closing head tag"
  );
  assert.equal(
    html.match(/<body>/g)?.length,
    1,
    "exactly one opening body tag"
  );
  assert.equal(
    html.match(/<\/body>/g)?.length,
    1,
    "exactly one closing body tag"
  );
});


const builtPage = [
  '<!doctype html><html><head>',
  '<script type="application/ld+json">{"a":1}</script>',
  '<script>window.API_BASE="https://api.example.com",window.IMAGE_DELIVERY_BASE="https://media.example.com";</script>',
  '</head><body><svg class="dm-defs" width="0"></svg><svg id="icons"></svg><a href="#order-form" class="skip-link">Skip</a>',
  '<div class="cf-turnstile" data-sitekey="0xSITEKEY" data-callback="cb"></div>',
  '<script data-role="production">(function(){var guard=1})()</script><script data-role="preview">(function(){var form=1})()</script><script data-role="preview">(function(){var stick=1})()</script>',
  '<script src="/site.js" defer></script></body></html>',
].join("");

test("extractPageParts takes the sprite, runtime config and inline scripts from the built page", () => {
  const parts = extractPageParts(builtPage);
  assert.equal(parts.sprite, '<svg class="dm-defs" width="0"></svg><svg id="icons"></svg>');
  assert.equal(parts.runtimeConfig, '<script>window.API_BASE="https://api.example.com",window.IMAGE_DELIVERY_BASE="https://media.example.com";</script>');
  // only the production-classified script; not the preview ones, the JSON-LD, the runtime config or the external bundle
  assert.equal(parts.inlineScripts, '<script data-role="production">(function(){var guard=1})()</script>');
  assert.equal(parts.previewScripts, 2);
  assert.equal(parts.turnstileSiteKey, "0xSITEKEY");
  assert.equal(parts.apiBase, "https://api.example.com");
  assert.equal(parts.imageDeliveryBase, "https://media.example.com");
});

test("extractPageParts refuses a page missing something published pages need", () => {
  assert.throws(() => extractPageParts(builtPage.replace(/<script>window\.API_BASE[^<]*<\/script>/, "")), /runtime config/);
  assert.throws(() => extractPageParts(builtPage.replace('<svg class="dm-defs"', '<svg class="other"')), /sprite/);
  assert.throws(() => extractPageParts(builtPage.replace(/<script data-role="production">[^<]*<\/script>/g, "")), /production inline scripts/);
});

test("buildCsp is strict by default and allows only what the page really loads", () => {
  const base = { scriptHashes: ["'sha256-a'"], styleHashes: ["'sha256-b'"] };
  const plain = buildCsp(base);
  assert.match(plain, /^default-src 'none'; script-src 'self' 'sha256-a'; style-src 'self' 'sha256-b'; img-src 'self' data:; connect-src 'self'; base-uri 'none'/);
  assert.ok(!plain.includes("challenges.cloudflare.com") && !plain.includes("frame-src"));
});

test("buildCsp lets Turnstile and an off-origin image host load, and nothing else", () => {
  const csp = buildCsp({
    scriptHashes: ["'sha256-a'"],
    styleHashes: ["'sha256-b'"],
    imgOrigins: ["https://media.example.com"],
    connectOrigins: ["https://api.example.com"],
    turnstile: true,
  });
  assert.match(csp, /script-src 'self' 'sha256-a' https:\/\/challenges\.cloudflare\.com;/);
  assert.match(csp, /frame-src https:\/\/challenges\.cloudflare\.com;/);
  assert.match(csp, /img-src 'self' data: https:\/\/media\.example\.com;/);
  assert.match(csp, /connect-src 'self' https:\/\/api\.example\.com;/);
  assert.match(csp, /default-src 'none'/);
  // Turnstile needs only script-src and frame-src. connect-src stays exactly as the page needs it: antivirus software
  // (Kaspersky) rewrites this directive in the page, and an extra origin there made it drop 'self' and block /create-order.
  assert.ok(!/connect-src[^;]*challenges\.cloudflare\.com/.test(csp));
});

// ---------------------------------------------------------------------------
// Batch 1: the production / preview boundary
// ---------------------------------------------------------------------------
const SOURCE_PAGE = readFileSync(new URL("../../dodumodu_site/products/glow-serum/index.html", import.meta.url), "utf8");
// The built page is the source plus the runtime config the site build injects.
const SOURCE_AS_BUILT = SOURCE_PAGE.replace("</head>", '<script>window.API_BASE="";window.IMAGE_DELIVERY_BASE="/media"</script></head>');

test("an inline script with no data-role fails the build instead of being guessed at", () => {
  assert.throws(
    () => extractPageParts(builtPage.replace('<script data-role="preview">(function(){var form=1})()', "<script>(function(){var form=1})()")),
    /no data-role/,
  );
  assert.throws(() => extractPageParts(builtPage.replace('data-role="preview">(function(){var stick', 'data-role="whatever">(function(){var stick')), /no data-role/);
});

test("the real product source: preview-only inline scripts are not copied into published pages", () => {
  const parts = extractPageParts(SOURCE_AS_BUILT);
  assert.equal(parts.previewScripts, 2, "the form fallback and the sticky fallback are the preview scripts");
  const shipped = parts.inlineScripts;
  // the form fallback: validation, preview price, textarea sizing and the hardcoded glow-serum draft
  for (const preview of ["skincare_order_draft", "PREVIEW_TIERS", "el.style.height", "Preview mode"]) {
    assert.ok(!shipped.includes(preview), `published pages must not carry preview code (${preview})`);
  }
  // the sticky fallback
  assert.ok(!shipped.includes("--stick-h") && !shipped.includes("stick-on"), "no inline sticky controller is published");
  // what production does need survives
  assert.ok(!shipped.includes("onTurnstileToken"), "no legacy global Turnstile callback: the widget's callbacks are set where it is rendered");
  assert.ok(shipped.includes("dataset.enhanced"), "the not-yet-owned submit guard is production");
  assert.ok(parts.runtimeConfig.includes("window.API_BASE"), "runtime config is kept");
});

const SNAPSHOT = {
  publishRef: "pub_0123456789abcdef0123",
  slug: "other-product",
  product: { id: 2, slug: "other-product", name: "Other Product", description: "d", price: 1000000, packageOptions: [], seoTitle: null, seoDescription: null },
  page: { summaryHtml: "<p>s</p>", benefits: [], howToUse: [], faq: [], sectionTitles: {}, ratingValue: "4.9", ratingCount: "10", heroAlt: "h", ctaText: "Order" },
  images: [{ r2Key: "uploads/h.jpg", altText: "h", width: 640, height: 640, variants: [] }],
  testimonials: [], discountTiers: [], deliveryOptions: ["tomorrow"], paymentRules: { codStates: ["Lagos"], codBulkThreshold: 5 }, maxOrderQuantity: 20,
};

function publishedPage(slug = "other-product") {
  const parts = extractPageParts(SOURCE_AS_BUILT);
  const csp = buildCsp({ scriptHashes: inlineScriptHashes(parts.runtimeConfig + parts.inlineScripts), styleHashes: ["'sha256-x'"] });
  const html = renderProduct({ ...SNAPSHOT, slug, product: { ...SNAPSHOT.product, slug } }, {
    css: "a{}", jsPath: "/site.abcd.min.js", csp, buildId: "b", maxOrderQuantity: "20", siteUrl: "https://shop.example",
    deliveryBase: "/media", imageMode: "transform", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig,
    inlineScripts: parts.inlineScripts, turnstileSiteKey: parts.turnstileSiteKey,
  });
  return { html, csp, parts };
}

test("a published page for another product carries no draft key of Glow Serum (draftStore.js owns drafts, per slug)", () => {
  const { html } = publishedPage("other-product");
  assert.ok(!html.includes("skincare_order_draft"), "no hardcoded draft key anywhere in the page");
  assert.ok(!html.includes("glow-serum"), "nothing of the flagship leaks into another product's page");
  assert.match(html, /<body[^>]*data-slug="other-product"/, "the page tells the bundle its own slug, which draftStore.js puts in the key");
});

test("a published page has no inline sticky controller: stick.js (in the bundle) is the only one", () => {
  const { html } = publishedPage();
  const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n");
  assert.ok(!/stick-h|stick-on|is-on|data-stick/.test(inline), "no inline script touches the sticky bar");
  assert.equal(html.match(/<script[^>]*\bsrc=/g)?.length, 1, "exactly one external script: the bundle that contains stick.js");
});

test("the CSP script hashes are those of the scripts actually emitted, no more and no fewer", () => {
  const { html, csp, parts } = publishedPage();
  assert.doesNotThrow(() => assertScriptsCovered(html, csp, "page"));
  const emitted = inlineScriptHashes(html);
  const allowed = csp.match(/script-src[^;]*/)[0].match(/'sha256-[^']+'/g);
  assert.deepEqual([...allowed].sort(), [...emitted].sort(), "every allowed hash is an emitted script and the reverse");
  // a preview script's hash is NOT allowed: it is not in the page, so it must not be in the policy either
  const previewBodies = [...SOURCE_AS_BUILT.matchAll(/<script data-role="preview">([\s\S]*?)<\/script>/g)].map((m) => m[0]);
  assert.equal(previewBodies.length, 2);
  for (const h of inlineScriptHashes(previewBodies.join(""))) assert.ok(!csp.includes(h), "preview script hash must not be allowed");
  assert.ok(parts.inlineScripts.length > 0);
});

test("a script that reaches a page without a matching hash is caught at build time", () => {
  const { html, csp } = publishedPage();
  const tampered = html.replace("</body>", "<script>alert(1)</script></body>");
  assert.throws(() => assertScriptsCovered(tampered, csp, "page"), /not covered by the page CSP/);
});
