// Real-browser verification of the PUBLISHED storefront page (Chromium via Playwright, mobile viewport), under the production CSP.
// jsdom cannot enforce a CSP, measure layout, scroll, load fonts/images or host a cross-origin iframe; this can. What is exercised:
//   * the page is built by the real pipeline (extractPageParts -> buildCsp -> renderProduct) from the built site bundle, and served the way
//     the Worker serves it: the page's own <meta> CSP plus the frame-ancestors header securityHeaders.ts adds for self-policed pages
//   * zero CSP violations and zero console errors/warnings from this origin across load, scroll, typing, a Turnstile solve and an order
//   * the CSP is really enforced here (an injected script / style attribute IS blocked), so "no violations" is not vacuous
//   * dynamic styles (CSSOM) work under it; fonts (there are none) and images; sticky-bar scrolling with measured layout
//   * Turnstile in a genuine cross-origin iframe allowed by frame-src; the order button recovers from an unexpected exception
//   * the main frame navigates exactly once for the whole session (no reload), and the renderer never crashes, even at 6x CPU slowdown
// The Cloudflare script/iframe is a local stand-in (the sandbox cannot reach challenges.cloudflare.com), routed by URL, so the page's own
// CSP and frame-src are what is tested, not Cloudflare's. Run: npm run test:storefront:browser   (needs `npm run build` in dodumodu_site first)
import { EFFECTS } from "../../../dodumodu_site/shared/effects/registry.js";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { extractPageParts, buildCsp, inlineScriptHashes, assertScriptsCovered } from "../../scripts/build-site.mjs";
import { renderProduct } from "../../build/render-product.mjs";
import { avifPage } from "../services/avifPage.ts";
import { trimPage } from "../services/htmlTrim.ts";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch { throw new Error("playwright is required for test:storefront:browser (npm i -D playwright && npx playwright install chromium)"); }

const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, "../../../dodumodu_site/dist");
if (!existsSync(DIST)) throw new Error("build the site first: (cd ../dodumodu_site && npm run build)");
const JS = readdirSync(DIST).find((f) => /^site\..*\.min\.js$/.test(f));
const CHECK = readdirSync(DIST).find((f) => /^check\..*\.min\.js$/.test(f)); // the bot check's own file, fetched at the first form selection
const FXFILES = readdirSync(DIST).filter((f) => /^fx[a-z]+(?:-[a-z0-9-]+)?\.[a-f0-9]{8}\.min\.(js|css)$/.test(f)); // the lazy effect chunks, fetched after load when idle
const CSS = readdirSync(DIST).find((f) => /^site\..*\.min\.css$/.test(f));
const SOURCE = readFileSync(join(DIST, "../products/glow-serum/index.html"), "utf8").replace("</head>", '<script>window.API_BASE="";window.IMAGE_DELIVERY_BASE="/media"</script></head>');
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const CF_ORIGIN = "https://challenges.cloudflare.com";
const SITEKEY = "0x4AAAAAAAtest123";

const parts = extractPageParts(SOURCE);
const snapshot = {
  publishRef: "pub_0123456789abcdef0123", slug: "serum-two",
  product: { id: 7, slug: "serum-two", name: "Serum Two", description: "d", price: 1500000, packageOptions: [{ id: "pkg-one", label: "One bottle" }, { id: "pkg-two", label: "Two bottles" }] /* string ids, as stored: a radio value is always a string */ },
  page: { benefits: [{ icon: "shield", title: "B1", body: "x" }, { icon: "shield", title: "B2", body: "y" }], faq: [{ q: "q?", a: "a" }], howToUse: [{ title: "t", body: "b" }] },
  images: [{ r2Key: "uploads/p0.png", altText: "hero", width: 640, height: 640 }],
  testimonials: Array.from({ length: 6 }, (_, i) => ({ r2Key: i % 2 ? `uploads/t${i}.png` : null, title: `Customer ${i}`, description: `Said ${i}`, kind: "review" })),
  deliveryOptions: [], discountTiers: [], maxOrderQuantity: 20, paymentRules: {}, freeDeliveryStates: [],
};
const csp = buildCsp({ scriptHashes: inlineScriptHashes(parts.runtimeConfig + parts.inlineScripts), styleHashes: inlineStyleHashes(), turnstile: true });
function inlineStyleHashes() {
  const probe = renderProduct(snapshot, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp: "", buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
  return [...probe.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].filter((m) => m[1].trim()).map((m) => `'sha256-${require("node:crypto").createHash("sha256").update(m[1]).digest("base64")}'`);
}
const HTML = renderProduct(snapshot, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
// Same page with Pay on Delivery offered in Lagos (the default snapshot publishes no COD states, i.e. COD off).
const HTML_TIERS = renderProduct({ ...snapshot, product: { ...snapshot.product, price: 3000000, packageOptions: [{ id: "pk-a", label: "A", price: 2800000, quantity: 1, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 2, discountBps: 1000 }, { minQuantity: 5, discountBps: 2500 }] }, { id: "pk-b", label: "B", price: 3000000, quantity: 1, badge: "Best Seller" }] }, discountTiers: [{ label: null, minQuantity: 1, discountPercent: 0 }, { label: "Buy 2, save 10%", minQuantity: 2, discountPercent: 10 }, { label: "Buy 5+, save 25%", minQuantity: 5, discountPercent: 25 }] }, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
const HTML_COD = renderProduct({ ...snapshot, paymentRules: { codStates: ["Lagos"], codBulkThreshold: 5 } }, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
// Pay on delivery for 1-5 items in Lagos only; 6 or more (or any other state) pays online.
const HTML_COD6 = renderProduct({ ...snapshot, paymentRules: { codStates: ["Lagos"], codBulkThreshold: 6 } }, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
const HTML_CHECKOUT = renderProduct({ ...snapshot, product: { ...snapshot.product, packageOptions: [] }, paymentRules: { codStates: ["Lagos"], codBulkThreshold: 5 }, freeDeliveryStates: ["Lagos", "Ogun"] }, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });

// The same page with the script INSIDE it (INLINE_JS=ab|on), made by the real build function, under the same enforced policy.
const { inlineAppScript } = await import("../services/inlineScriptPage.ts");
const APP_JS = readFileSync(join(DIST, JS), "utf8");
const HTML_INLINE = await inlineAppScript(HTML, { jsPath: `/${JS}`, js: APP_JS });
const HTML_INLINE_BROKEN = HTML_INLINE.replace('type="text/plain">' + APP_JS.slice(0, 20), 'type="text/plain">/*changed after the hash was taken*/' + APP_JS.slice(0, 20));

// A page whose packages carry discounts, so the discount badges and the price card (the small green text) are on screen for the a11y audit.
const PRICED = [
  { id: "pkg-one", label: "1 bottle", quantity: 1, price: 1500000, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 3, discountBps: 1000 }] },
  { id: "pkg-two", label: "Sadoer collagen face cream and serum", quantity: 2, price: 3000000, discountTiers: [{ minQuantity: 1, discountBps: 1000 }, { minQuantity: 2, discountBps: 2500 }] },
];
const HTML_GALLERY = renderProduct({ ...snapshot, images: Array.from({ length: 4 }, (_, i) => ({ r2Key: `uploads/g${i}.png`, altText: "g" + i })) }, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
// AVIF: the same gallery with AVIF twins (real AVIF files made by sharp), as the build would ship them; and a copy whose AVIF <source> has a
// type this browser cannot use, which is what a browser without AVIF sees: it must fall back to the WebP/PNG <img> and still show every photo.
const AVIF_BYTES = await (await import("sharp")).default({ create: { width: 8, height: 8, channels: 3, background: "#c33" } }).avif().toBuffer();
const gallerySnap = { ...snapshot, images: Array.from({ length: 4 }, (_, i) => ({ r2Key: `uploads/g${i}.png`, altText: "g" + i })) };
const galleryOpts = { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", imageMode: "derivative", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY };
const HTML_AVIF = avifPage(renderProduct(gallerySnap, galleryOpts), () => true, { hero: true }).html;
const HTML_AVIF_UNSUPPORTED = HTML_AVIF.replace(/type="image\/avif"/g, 'type="image/x-not-supported"');
// HTML trim: the same gallery page trimmed as the build does it (comments, unused icons, favicon moved to a file); it must look and behave the same.
const TRIMMED = trimPage(HTML_GALLERY, { faviconPath: (h) => `/fav.${h}.svg`, extraText: readFileSync(join(DIST, JS), "utf8") });
// Hero text that always fits: the same page with absurdly long dashboard text (a long unbroken word, a long badge, a long button label).
const LONG = "Supercalifragilisticexpialidocious".repeat(3);
const HTML_LONG = HTML
  .replace(/(<h1 id="product-title">)[^<]*/, `$1${LONG} Serum`)
  .replace(/(<span class="badge"><svg[^>]*><use[^>]*><\/use><\/svg>)[^<]*/, `$1 Free delivery everywhere in Lagos, Ogun, Oyo, Abuja and every other state we can reach ${LONG}`)
  .replace(/(<a class="cta-btn cta-summary"[^>]*>)[^<]*/, `$1Order Now · Pay on Delivery · ${LONG}`)
  .replace(/(<div class="trust-item" role="listitem"><svg[^>]*><use[^>]*><\/use><\/svg>)[^<]*/, `$1 ${LONG} tested`);
const HTML_PRICED = renderProduct({ ...snapshot, product: { ...snapshot.product, packageOptions: PRICED } }, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
// Packages as an admin sets them up with the highlight badge: one marked (with tiers), one plain with tiers, one with no discount at all.
const BADGED = [
  { id: "pkg-face", label: "Face package", quantity: 1, price: 1500000, badge: "Best for faces", discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 2, discountBps: 1000 }, { minQuantity: 4, discountBps: 3900 }] },
  { id: "pkg-body", label: "Beauty package", quantity: 2, price: 3000000, discountTiers: [{ minQuantity: 1, discountBps: 1000 }, { minQuantity: 3, discountBps: 2500 }] },
  { id: "pkg-plain", label: "Starter", quantity: 1, price: 900000, discountTiers: [] },
];
const HTML_BADGED = renderProduct({ ...snapshot, product: { ...snapshot.product, packageOptions: BADGED } }, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
// The same badged page with each offer-strip effect active (and one with none), exactly as the admin's choice reaches a published page.
const fxPage = (effects) => renderProduct({ ...snapshot, page: { ...snapshot.page, storefront: { effects } }, product: { ...snapshot.product, packageOptions: BADGED } }, { css: readFileSync(join(DIST, CSS), "utf8"), jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: SITEKEY });
const HTML_FX = { none: fxPage({ active: "" }), custom: fxPage({ active: "thunder-v1", items: { "thunder-v1": { texts: [{ main: "Only {discount}% off", sub: "today only", when: "any", on: true }, { main: "Hidden one", sub: "", when: "any", on: false }] } } }) };
for (const e of EFFECTS) HTML_FX[e.id] = fxPage({ active: e.id });
const axeSource = readFileSync(join(import.meta.dirname, "../../node_modules/axe-core/axe.min.js"), "utf8");

let server, base, browser;
before(async () => {
  server = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    if (u === "/serum-two-gallery") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_GALLERY);
    else if (u === "/serum-two-avif" || u === "/serum-two-noavif") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(u.endsWith("noavif") ? HTML_AVIF_UNSUPPORTED : HTML_AVIF);
    else if (u === "/serum-two-trim") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(TRIMMED.html);
    else if (/^\/fav\.[a-f0-9]{8}\.svg$/.test(u) && TRIMMED.files[u.slice(1)]) res.writeHead(200, { "content-type": "image/svg+xml" }).end(TRIMMED.files[u.slice(1)]);
    else if (u === "/serum-two-long") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_LONG);
    else if (u === "/serum-tiers-only") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_TIERS);
    else if (u === "/serum-two-priced") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_PRICED);
    else if (u.startsWith("/serum-fx-") && HTML_FX[u.slice(10)]) res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_FX[u.slice(10)]);
    else if (u === "/serum-two-badged") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_BADGED);
    else if (u === "/serum-two-inline") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_INLINE);
    else if (u === "/serum-two-inline-broken") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_INLINE_BROKEN);
    else if (u === "/serum-two-checkout") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_CHECKOUT);
    else if (u === "/serum-two-cod6") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_COD6);
    else if (u === "/serum-two-cod") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML_COD);
    else if (u === "/serum-two") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": "frame-ancestors 'none'" }).end(HTML);
    else if (FXFILES.includes(u.slice(1))) res.writeHead(200, { "content-type": u.endsWith(".css") ? "text/css" : "text/javascript" }).end(readFileSync(join(DIST, u.slice(1))));
    else if (CHECK && u === `/${CHECK}`) res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(DIST, CHECK)));
    else if (u === `/${JS}`) res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(DIST, JS)));
    else if (u.startsWith("/media/") && u.endsWith(".avif")) res.writeHead(200, { "content-type": "image/avif" }).end(AVIF_BYTES);
    else if (u.startsWith("/media/")) res.writeHead(200, { "content-type": "image/png" }).end(PNG);
    else if (u === "/order-timing") res.writeHead(204).end(); // the order-speed beacon
    else if (u === "/health") res.writeHead(200, { "content-type": "application/json" }).end("{\"ok\":true}"); // the connection warm-up GET
    else if ((u === "/thank-you" || u === "/thank-you.html")) res.writeHead(200, { "content-type": "text/html" }).end("<h1>THANKS</h1>");
    else res.writeHead(404).end();
  }).listen(0);
  base = `http://localhost:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

// The stand-in for api.js / the challenge frame: a real cross-origin iframe (https://challenges.cloudflare.com/frame) that the page's
// frame-src must allow; solving posts nothing to the page (Turnstile hands the token to its callback).
const CF_API = (delay) => `(function(){window.turnstile={ready:function(){},render:function(el,c){window.__cf={cfg:c,renders:(window.__cf&&window.__cf.renders||0)+1};var f=document.createElement('iframe');f.src='${CF_ORIGIN}/frame';f.setAttribute('sandbox','allow-scripts allow-same-origin');f.style.cssText='width:300px;height:65px;border:0';el.appendChild(f);window.__cf.run=function(){window.__cf.executes=(window.__cf.executes||0)+1;setTimeout(function(){c.callback('tok-'+Math.random())},${delay})};if(c.execution!=='execute')window.__cf.run();return 'w1'},execute:function(){window.__cf.run()},reset:function(){},remove:function(){var f=document.querySelector('#cf-turnstile iframe');if(f)f.remove()}};if(window.__turnstileLoaded)window.__turnstileLoaded();})();`;

async function open({ viewport = { width: 360, height: 640 }, mobile = true, cpu = 1, orderStatus = 200, cfDelay = 500, orderDelay = 0, orderBody, orderHeaders, tweak, path = "/serum-two" } = {}) {
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
  const page = await ctx.newPage();
  const log = { console: [], violations: [], navigations: 0, crashed: false, requests: [], failed: [], posts: [], reports: [], orders: new Map() };
  page.on("console", (m) => log.console.push({ type: m.type(), text: m.text(), url: m.location().url }));
  page.on("pageerror", (e) => log.console.push({ type: "pageerror", text: e.message }));
  page.on("crash", () => { log.crashed = true; });
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) log.navigations += 1; });
  page.on("request", (r) => log.requests.push({ url: r.url(), type: r.resourceType() }));
  page.on("requestfailed", (r) => log.failed.push(r.url()));
  await page.addInitScript(() => {
    window.__v = [];
    document.addEventListener("securitypolicyviolation", (e) => window.__v.push({ directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile || "", sample: e.sample || "" }));
    window.__rects = 0; window.__frames = 0;
    const orig = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function () { if (this.id === "benefits") window.__rects += 1; return orig.call(this); };
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => raf((t) => { window.__frames += 1; cb(t); });
  });
  await page.route(`${CF_ORIGIN}/**`, (rt) => (rt.request().url().includes("/frame")
    ? rt.fulfill({ contentType: "text/html", body: "<!doctype html><title>challenge</title><p>challenge frame</p>" })
    : rt.fulfill({ contentType: "text/javascript", body: CF_API(cfDelay) })));
  await page.route("**/client-error", (rt) => { try { log.reports.push(JSON.parse(rt.request().postData())); } catch { log.reports.push(null); } rt.fulfill({ status: 204 }); }); // the silent error reporter
  await page.route("**/create-order", async (rt) => { const b = JSON.parse(rt.request().postData()); log.posts.push(b); if (!log.orders.has(b.idempotencyKey)) log.orders.set(b.idempotencyKey, b); /* recorded on arrival, like the server */ if (orderDelay) await new Promise((r) => setTimeout(r, orderDelay)); rt.fulfill({ status: orderStatus, headers: orderHeaders, contentType: "application/json", body: JSON.stringify(orderStatus === 200 ? (orderBody || { orderId: 1, reference: "R1", status: "confirmed_cod", amount: 1500000 }) : (orderBody || { error: "Busy" })) }); });
  await page.route("https://checkout.paystack.com/mock-session", (rt) => rt.fulfill({ contentType: "text/html", body: "<h1>PAYSTACK CHECKOUT</h1>" }));
  if (cpu > 1) await (await ctx.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: cpu });
  if (tweak) await tweak(page);
  await page.goto(`${base}${path}`);
  await page.waitForFunction(() => document.getElementById("order-form")?.dataset.enhanced === "true");
  const violations = () => page.evaluate(() => window.__v);
  return { ctx, page, log, violations };
}
const fillForm = async (p, { keepKey = false } = {}) => { // keepKey: the order is the same one as before, so the choices are not "changed" (a changed radio starts a new order key by design)
  assert.equal(await p.locator("[name=customerEmail]").count(), 0, "the order form asks for no email"); await p.fill("[name=customerName]", "Ada Obi"); await p.fill("[name=phone]", "08012345678"); await p.fill("[name=whatsapp]", "08012345678");
  await p.fill("[name=address]", "12 Allen Avenue, Ikeja"); await p.locator("[name=address]").blur(); /* first interaction starts the check */ await p.selectOption("[name=state]", { index: 1 });
  await p.evaluate((keep) => { const d = document.querySelector("[name=deliveryDate]"); const o = [...d.options].find((x) => x.value); if (o) { d.value = o.value; if (!keep) d.dispatchEvent(new Event("change", { bubbles: true })); } const r = document.querySelector("[name=paymentMethod]"); if (r) { r.checked = true; if (!keep) r.dispatchEvent(new Event("change", { bubbles: true })); } const pk = document.querySelector("input[name=packageId]"); if (pk && !document.querySelector("input[name=packageId]:checked")) { pk.checked = true; if (!keep) pk.dispatchEvent(new Event("change", { bubbles: true })); } if (keep) document.querySelector("[name=customerName]").dispatchEvent(new Event("input", { bubbles: true })); }, keepKey); // a customer's choices fire change events; the check reacts to them
};
const ownErrors = (log) => log.console.filter((m) => /error|warning|pageerror/.test(m.type) && !/favicon/.test(m.text));

test("the generated page and its CSP are what the Worker will serve", () => {
  assert.doesNotThrow(() => assertScriptsCovered(HTML, csp, "product page"));
  const scriptSrc = csp.match(/script-src[^;]*/)[0];
  assert.ok(!/unsafe-inline|unsafe-eval|\*/.test(scriptSrc), "script-src has no blanket allowance");
  assert.ok(!/style-src[^;]*unsafe-inline/.test(csp), "style-src has no unsafe-inline");
  assert.ok(!/kaspersky/i.test(csp), "no antivirus origin is allowed");
  assert.ok(!/child-src/.test(csp), "the policy has no child-src source expression (a console warning about one is not about this page's policy)");
  assert.ok(csp.match(/connect-src[^;]*/)[0].split(" ").length <= 3, "connect-src is 'self' plus at most the media origin: the nine-origin connect-src in the reported console text is not this page's policy");
  assert.ok(/frame-src https:\/\/challenges\.cloudflare\.com/.test(csp) && !/frame-ancestors/.test(csp), "frames: only Turnstile; frame-ancestors lives in the header, not the ignored meta");
});

test("CSP is enforced in this browser, and the storefront itself raises no violation or console noise", async () => {
  const { ctx, page, log, violations } = await open();
  // enforcement is real: these must be blocked
  await page.evaluate(() => {
    const s = document.createElement("script"); s.textContent = "window.__injected = 1"; document.head.appendChild(s);
    const x = document.createElement("script"); x.src = "https://gc.kis.example/injected.js"; document.head.appendChild(x);
    document.body.setAttribute("style", "color:red");
  });
  await page.waitForTimeout(300);
  const injected = await violations();
  assert.ok(injected.some((v) => /script-src/.test(v.directive) && v.blocked === "inline"), "an injected inline script is blocked");
  assert.ok(injected.some((v) => /script-src/.test(v.directive) && /gc\.kis\.example/.test(v.blocked)), "an injected foreign script is blocked");
  assert.ok(injected.some((v) => /style-src/.test(v.directive)), "a style ATTRIBUTE is blocked by the page policy (the application sets none)");
  assert.equal(await page.evaluate(() => window.__injected), undefined);
  await ctx.close();

  // ...and a normal visit produces none of them: scroll, type, solve a challenge, place an order
  const t = await open();
  const p = t.page;
  for (let y = 0; y < 8; y++) { await p.mouse.wheel(0, 450); await p.waitForTimeout(60); }
  await p.locator("#order-form").scrollIntoViewIfNeeded();
  await fillForm(p);
  await p.waitForFunction(() => document.querySelector("#cf-turnstile iframe") !== null || document.querySelector("input[name='turnstileToken']")?.value, null, { timeout: 8000 }).catch(() => {});
  await p.waitForTimeout(900);
  assert.deepEqual(await t.violations(), [], "no CSP violation from the storefront on the form page (read before leaving it)");
  await p.click("button[type=submit]");
  await p.waitForURL("**/thank-you**", { timeout: 8000 });
  assert.deepEqual(ownErrors(t.log), [], "no console error or warning from the storefront");
  await t.ctx.close();
});

test("dynamic styles (CSSOM) apply under the policy; images load; the page uses no web fonts", async () => {
  const { ctx, page, log, violations } = await open();
  // render.js hides/shows the package field through style.display: this product has two packages -> visible
  assert.notEqual(await page.$eval("[data-field='packageId']", (e) => getComputedStyle(e).display), "none", "package field is shown for two packages");
  await page.evaluate(() => { document.querySelector("[data-field='packageId']").style.display = "none"; });
  assert.equal(await page.$eval("[data-field='packageId']", (e) => getComputedStyle(e).display), "none", "a CSSOM write takes effect under a hash-only style-src");
  assert.deepEqual(await violations(), []);
  // images (hero + testimonial photos) decoded
  await page.evaluate(() => document.querySelectorAll("img").forEach((i) => (i.loading = "eager")));
  await page.waitForFunction(() => [...document.images].filter((i) => i.currentSrc).every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 8000 });
  assert.ok(log.failed.every((u) => !/\/media\//.test(u)), "no image request failed");
  // fonts: the page declares none, asks for none, and the CSP has no font-src to violate
  assert.equal(await page.evaluate(() => document.fonts.size), 0, "no @font-face in the page");
  assert.equal(log.requests.filter((r) => r.type === "font" || /\.woff2?($|\?)/.test(r.url)).length, 0, "no font file is requested by the storefront");
  await ctx.close();
});

test("mobile sticky bar: pins after the benefits anchor, height matches, one rAF read per frame, unpins on the way back", async () => {
  const { ctx, page, violations } = await open({ cpu: 4 });
  const bar = "[data-stick]";
  assert.equal(await page.$eval(bar, (e) => e.classList.contains("is-on")), false, "not pinned at the top");
  const reads0 = await page.evaluate(() => ({ r: window.__rects, f: window.__frames }));
  for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 60); }  // a fast flick: many scroll events
  await page.waitForFunction((s) => document.querySelector(s).classList.contains("is-on"), bar, { timeout: 5000 });
  const m = await page.evaluate(() => ({ r: window.__rects, f: window.__frames, h: document.querySelector("[data-stick]").offsetHeight, v: getComputedStyle(document.documentElement).getPropertyValue("--stick-h"), top: document.querySelector("[data-stick]").getBoundingClientRect().top, on: document.body.classList.contains("stick-on") }));
  assert.ok(m.r - reads0.r <= m.f - reads0.f, `the anchor is read at most once per animation frame (${m.r - reads0.r} reads, ${m.f - reads0.f} frames)`);
  assert.equal(m.v, `${m.h}px`, "--stick-h equals the bar's real height");
  assert.ok(m.on && m.top >= 0 && m.top <= 1, "the bar is pinned to the top of the mobile viewport");
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForFunction((s) => !document.querySelector(s).classList.contains("is-on"), bar, { timeout: 5000 });
  // back/forward cache style restore: pageshow re-evaluates through the same path
  await page.evaluate(() => scrollTo(0, 1400)); await page.waitForTimeout(250);
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }))); await page.waitForTimeout(250);
  assert.equal(await page.$eval(bar, (e) => e.classList.contains("is-on")), true);
  assert.deepEqual(await violations(), []);
  await ctx.close();
});

test("Turnstile: a real cross-origin iframe is allowed by frame-src, freed after the token, and the order carries it", async () => {
  const { ctx, page, log, violations } = await open({ cfDelay: 2500 }); // the frame stays up long enough to be inspected
  await page.locator("#order-form").scrollIntoViewIfNeeded();
  await fillForm(page); // the heavy widget is drawn once the form is filled in (never between keystrokes)
  await page.waitForFunction(() => document.querySelector("#cf-turnstile iframe"), null, { timeout: 12000 });
  await page.waitForFunction(() => document.querySelector("#cf-turnstile iframe") !== null, null, { timeout: 4000 });
  await page.waitForTimeout(300); // let the frame commit its navigation
  const frame = page.frames().find((f) => f.url().startsWith(CF_ORIGIN));
  assert.ok(frame, "the challenge frame loaded from the Turnstile origin");
  assert.equal(await page.$eval("#cf-turnstile iframe", (f) => f.getAttribute("sandbox")), "allow-scripts allow-same-origin", "the sandbox attribute is Cloudflare's, set from outside the application's code");
  await page.waitForFunction(() => !document.querySelector("#cf-turnstile iframe") && document.querySelector("input[name='turnstileToken']")?.value, null, { timeout: 8000 });
  await page.click("button[type=submit]");
  await page.waitForURL("**/thank-you**", { timeout: 8000 });
  assert.match(log.posts[0].turnstileToken, /^tok-/, "the order carries the token");
  assert.equal(log.requests.filter((r) => /\/frame/.test(r.url)).length, 1, "one challenge frame for the whole visit");
  assert.deepEqual(await violations().catch(() => []), []);
  await ctx.close();
});

test("order button: an unexpected exception restores it in a real browser, and the retry is the same order", async () => {
  const { ctx, page, log } = await open();
  await fillForm(page);
  await page.waitForTimeout(700);
  await page.evaluate(() => {
    const form = document.getElementById("order-form"); const real = form.elements;
    window.__boom = true;
    Object.defineProperty(form, "elements", { configurable: true, get: () => new Proxy(real, { get: (t, k) => { if (window.__boom && k === "website") throw new Error("payload boom"); const v = Reflect.get(t, k); return typeof v === "function" ? v.bind(t) : v; } }) });
  });
  await page.click("button[type=submit]");
  await page.waitForFunction(() => { const b = document.querySelector(".submit-button"); return !b.disabled && b.dataset.loading === "false" && /tap Place order again/.test(document.querySelector(".form-status").textContent); }, null, { timeout: 5000 });
  assert.equal(log.posts.length, 0, "nothing was sent");
  assert.equal(await page.inputValue("[name=customerName]"), "Ada Obi", "details kept");
  await page.waitForTimeout(200);
  assert.equal(log.reports.filter((r) => r && r.kind === "stage" && r.stage === "submit" && r.critical === true).length, 1, "reported once, silently, to the server");
  assert.ok(!JSON.stringify(log.reports).match(/Ada|0801/), "the report carries no customer data");
  assert.deepEqual(log.console.filter((m) => !/favicon/.test(m.text)), [], "nothing at all was written to the browser console");
  await page.evaluate(() => { window.__boom = false; });
  await page.click("button[type=submit]");
  await page.waitForURL("**/thank-you**", { timeout: 8000 });
  assert.ok(log.posts.length >= 1 && log.posts.length <= 2, "one send, or a quiet send plus the token send");
  assert.equal(log.orders.size, 1, "the retry is the same order");
  await ctx.close();
});

test("a whole mobile session at 6x CPU slowdown: one document navigation (no reload), no renderer crash, no stray errors", async () => {
  const { ctx, page, log, violations } = await open({ cpu: 6 });
  for (let y = 0; y < 10; y++) { await page.mouse.wheel(0, 400); await page.waitForTimeout(80); }
  await page.locator("#order-form").scrollIntoViewIfNeeded();
  for (const sel of ["[name=customerName]", "[name=phone]", "[name=address]"]) { await page.click(sel); await page.keyboard.type("0801234567 Ada Obi", { delay: 15 }); }
  await page.waitForTimeout(3000);
  assert.equal(log.navigations, 1, "the main frame navigated once (the initial load): no reload happened");
  assert.equal(log.crashed, false, "the renderer did not crash");
  assert.deepEqual(await violations(), []);
  assert.deepEqual(ownErrors(log), []);
  await ctx.close();
});

test("desktop viewport: the same page is violation-free and the sticky bar behaves", async () => {
  const { ctx, page, log, violations } = await open({ viewport: { width: 1280, height: 800 }, mobile: false });
  await page.evaluate(() => scrollTo(0, 1600));
  await page.waitForFunction(() => document.querySelector("[data-stick]").classList.contains("is-on"), null, { timeout: 5000 });
  assert.deepEqual(await violations(), []);
  assert.deepEqual(ownErrors(log), []);
  await ctx.close();
});

test("Pay Now: an early tap submits immediately without waiting for a still-running Turnstile challenge", async () => {
  const { ctx, page, log } = await open({ cfDelay: 4000, orderBody: { orderId: 1, reference: "R1", status: "awaiting_payment", amount: 1500000, checkoutUrl: "https://checkout.paystack.com/mock-session" } });
  await fillForm(page);
  assert.equal(await page.locator('[name="paymentMethod"]:checked').inputValue(), "pay_now");
  const t0 = Date.now();
  await page.click("button[type=submit]");
  await page.waitForURL("https://checkout.paystack.com/mock-session", { timeout: 3000 });
  const took = Date.now() - t0;
  assert.ok(took < 2500, `Pay Now was not blocked on Turnstile (${took} ms)`);
  assert.equal(log.posts.length, 1, "exactly one order request");
  assert.equal(log.posts[0].turnstileToken, "", "a token that is not ready is not awaited");
  assert.equal(log.orders.size, 1, "one order is recorded");
  await ctx.close();
});

test("Pay on Delivery: an early tap never waits for the check: the order is sent at once, without a token", async () => {
  const { ctx, page, log } = await open({ cfDelay: 4000, path: "/serum-two-cod" });
  await fillForm(page);
  await page.selectOption("[name=state]", "Lagos"); // Pay on delivery is offered only in COD states
  await page.check('[name="paymentMethod"][value="cod"]');
  const t0 = Date.now();
  await page.click("button[type=submit]"); // tapped long before the human check can have finished
  await page.waitForURL("**/thank-you**", { timeout: 3000 });
  const took = Date.now() - t0;
  assert.ok(took < 2500, `COD was not blocked on Turnstile (${took} ms)`);
  assert.equal(log.posts.length, 1, "exactly one order request");
  assert.equal(log.posts[0].paymentMethod, "cod");
  assert.equal(log.posts[0].turnstileToken, "", "a token that is not ready is not awaited");
  assert.equal(log.orders.size, 1);
  await ctx.close();
});

test("Pay Now: a challenge that finishes later never causes a second order submission", async () => {
  const { ctx, page, log } = await open({ cfDelay: 16000, orderBody: { orderId: 1, reference: "R1", status: "awaiting_payment", amount: 1500000, checkoutUrl: "https://checkout.paystack.com/mock-session" } });
  await fillForm(page);
  assert.equal(await page.locator('[name="paymentMethod"]:checked').inputValue(), "pay_now");
  const t0 = Date.now();
  await page.click("button[type=submit]");
  await page.waitForURL("https://checkout.paystack.com/mock-session", { timeout: 3000 });
  const took = Date.now() - t0;
  assert.ok(took < 2500, `Pay Now proceeded immediately (${took} ms)`);
  assert.equal(log.posts.length, 1, "exactly one order request");
  assert.equal(log.posts[0].turnstileToken, "", "no waiting for the challenge");
  assert.equal(log.orders.size, 1, "the server holds one order");
  await page.waitForTimeout(500);
  assert.equal(log.posts.length, 1, "late token does not resubmit the order");
  await ctx.close();
});

test("an intentional 429 refusal is shown as a warning with a real link and is never retried automatically", async () => {
  const { ctx, page, log, violations } = await open({
    orderStatus: 429,
    orderHeaders: { "Retry-After": "600" },
    orderBody: { error: "ORDER_NOT_ACCEPTED", message: "We are not able to accept another order from you right now. Please try again in a few minutes.", retryAfterSeconds: 600, contactUrl: "https://wa.me/2348000000000" },
  });
  await fillForm(page);
  await page.click("button[type=submit]");
  await page.waitForFunction(() => document.querySelector(".form-status")?.dataset.tone === "warning");
  await page.waitForTimeout(4500); // longer than the whole automatic retry schedule
  assert.equal(log.posts.length, 1, "no automatic retry of an intentional refusal");
  const text = await page.locator(".form-status").innerText();
  assert.match(text, /not able to accept another order/);
  assert.match(text, /about 10 minutes/);
  assert.doesNotMatch(text, /ORDER_NOT_ACCEPTED/);
  assert.equal(await page.locator(".form-status a").getAttribute("href"), "https://wa.me/2348000000000");
  assert.equal(await page.locator("#retry-banner").getAttribute("data-visible"), "false");
  assert.equal(await page.locator("[name=customerName]").inputValue(), "Ada Obi", "details kept");
  assert.equal(log.navigations, 1, "no thank-you page");
  assert.deepEqual(await violations(), [], "no CSP violations");
  assert.deepEqual(log.console.filter((m) => m.type === "pageerror"), []);
  await ctx.close();
});

test("message tones look different from each other, empty messages take no space, and the loading wheel respects reduced motion", async () => {
  const { ctx, page } = await open();
  const look = (tone) => page.evaluate((t) => {
    const el = document.querySelector(".form-status");
    el.dataset.tone = t; el.textContent = "Message";
    const c = getComputedStyle(el), b = getComputedStyle(el, "::before");
    return { color: c.color, bg: c.backgroundColor, border: c.borderTopColor, display: c.display, anim: b.animationName, content: b.content };
  }, tone);
  const looks = {};
  for (const t of ["success", "warning", "error", "info", "loading"]) looks[t] = await look(t);
  assert.equal(new Set(Object.values(looks).map((l) => l.color)).size, 5, "five distinct text colours");
  assert.equal(new Set(Object.values(looks).map((l) => l.bg)).size, 5, "five distinct surfaces");
  for (const t of Object.keys(looks)) assert.match(looks[t].bg, /^rgba\(.*0\.14\)$/, `${t}: translucent, not solid`);
  assert.notEqual(looks.success.color, looks.error.color);
  assert.notEqual(looks.warning.color, looks.error.color);
  assert.equal(looks.loading.anim, "dm-r", "the loading message uses the existing leaf-wheel animation");
  assert.equal(looks.error.anim, "none");
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.equal((await look("loading")).anim, "none", "reduced motion stops the wheel");
  const empty = await page.evaluate(() => { const el = document.querySelector(".form-status"); el.textContent = ""; el.removeAttribute("data-tone"); return { h: el.getBoundingClientRect().height, bg: getComputedStyle(el).backgroundColor }; });
  assert.equal(empty.h, 0, "an empty message occupies no space");
  assert.equal(empty.bg, "rgba(0, 0, 0, 0)");
  const retry = await page.evaluate(() => { const b = document.getElementById("retry-banner"); b.dataset.visible = "true"; const c = getComputedStyle(b); return { color: c.color, border: c.borderTopColor, bg: c.backgroundColor }; });
  assert.equal(retry.color, looks.warning.color, "the retry modal shares the warning text colour");
  assert.equal(retry.border, looks.warning.border, "and its border");
  assert.equal(retry.bg, "rgb(255, 251, 235)", "but is solid, so the form behind it never shows through");
  await ctx.close();
});

test("a reload while the order is in flight cannot create a second order: the same key is reused", async () => {
  const { ctx, page, log } = await open({ orderDelay: 1500 });
  await fillForm(page);
  await page.waitForFunction(() => document.querySelector("input[name='turnstileToken']")?.value, null, { timeout: 8000 });
  await page.click("button[type=submit]");
  await page.waitForFunction(() => document.querySelector(".form-status").textContent.includes("Placing"), null, { timeout: 4000 });
  await page.waitForTimeout(200);
  assert.equal(log.posts.length, 1, "the order reached the server (recorded)");
  await page.reload(); // the customer reloads before any answer came back
  await page.waitForFunction(() => document.getElementById("order-form")?.dataset.enhanced === "true");
  await fillForm(page, { keepKey: true });
  await page.click("button[type=submit]"); // no token yet after the reload: Place order holds for the check, then sends under the same key
  await page.waitForURL("**/thank-you**", { timeout: 10000 });
  assert.equal(log.posts.length, 2, "the page did send again after the reload...");
  assert.equal(log.posts[1].idempotencyKey, log.posts[0].idempotencyKey, "...under the SAME idempotency key");
  assert.equal(log.orders.size, 1, "so the server holds exactly one order");
  await ctx.close();
});

test("reload with a saved draft: the check starts by itself (no phone or address event), and the widget is ready before the customer touches anything", async () => {
  const { ctx, page, log } = await open({ cfDelay: 300 });
  await fillForm(page);
  await page.waitForTimeout(1200); // the draft is saved 800 ms after the last edit
  await page.reload();
  await page.waitForFunction(() => document.querySelector("[name=address]").value.length > 10, null, { timeout: 5000 }); // restored
  // untouched since the reload: Cloudflare's script was requested and the widget drawn (staged: it runs once the rest of the form is chosen)
  await page.waitForFunction(() => document.querySelector("#cf-turnstile iframe"), null, { timeout: 8000 });
  assert.equal(log.posts.length, 0);
  await ctx.close();
});

test("Payment choice: nothing is pre-selected, every state is listed, and a missing choice is asked for kindly", async () => {
  const { ctx, page, log } = await open({ path: "/serum-two-cod6" });
  assert.equal(await page.locator('[name="paymentMethod"]:checked').count(), 0, "the customer chooses how to pay");
  const stateOptions = await page.$$eval("[name=state] option", (o) => o.map((x) => x.textContent));
  assert.equal(stateOptions[0], "Select your state");
  assert.equal(stateOptions.length, 38, "the placeholder plus 36 states and the FCT");
  for (const name of ["Lagos", "Kano", "Benue", "Ekiti", "Ondo", "Abuja (FCT)", "Zamfara"]) assert.ok(stateOptions.includes(name), `${name} is offered`);
  assert.ok(!stateOptions.some((x) => /^Other/.test(x)), "no catch-all bucket: the order keeps the real state");
  await page.fill("[name=customerName]", "Ada Obi"); await page.fill("[name=phone]", "08012345678"); await page.fill("[name=whatsapp]", "08012345678");
  await page.fill("[name=address]", "12 Allen Avenue, Ikeja"); await page.selectOption("[name=state]", "Lagos");
  await page.evaluate(() => { const d = document.querySelector("[name=deliveryDate]"); const o = [...d.options].find((x) => x.value); d.value = o.value; d.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.click("button[type=submit]");
  await page.waitForFunction(() => document.querySelector('[data-field="paymentMethod"]')?.dataset.invalid === "true");
  assert.equal(await page.locator('[data-field="paymentMethod"] .field-error').textContent(), "Please choose how you'd like to pay");
  assert.equal(log.posts.length, 0, "nothing is sent until a method is chosen");
  await page.check('[name="paymentMethod"][value="cod"]');
  assert.equal(await page.locator('[data-field="paymentMethod"]').getAttribute("data-invalid"), "false", "choosing clears the message");
  await ctx.close();
});

test("Payment choice: up to 5 items offer both options; 6 or more (or a state outside the list) leave only Pay now, with a friendly note where the customer acts", async () => {
  const { ctx, page } = await open({ path: "/serum-two-cod6" });
  const cod = page.locator('[name="paymentMethod"][value="cod"]');
  const note = page.locator("#cod-qty-note");
  await page.selectOption("[name=state]", "Lagos");
  await page.locator('label[for="package-0"]').click(); // a quantity only counts once a package is chosen: before that the page puts it back to 1
  const qty = page.locator("[name=quantity]");
  assert.ok(await qty.count() > 0, "the page has a quantity input");
  await qty.fill("5"); await qty.dispatchEvent("input");
  assert.equal(await qty.inputValue(), "5", "the quantity is kept once a package is chosen (the loop below would otherwise test nothing)");
  for (const n of [1, 5]) {
    await qty.fill(String(n)); await qty.dispatchEvent("input");
    assert.equal(await cod.isDisabled(), false, `${n} item(s): Pay on delivery is offered`);
    assert.equal(await page.locator('[name="paymentMethod"]:checked').count(), 0, `${n} item(s): the customer still chooses`);
    assert.equal(await note.textContent(), "");
  }
  await cod.check();
  await qty.fill("6"); await qty.dispatchEvent("input");
  assert.equal(await cod.isDisabled(), true, "6 items: Pay on delivery is switched off even though it was selected");
  assert.equal(await page.locator('[name="paymentMethod"]:checked').getAttribute("value"), "pay_now", "and Pay now is the one option");
  const text = await note.textContent();
  assert.ok(/up to 5/.test(text) && /pay now/i.test(text), `friendly note: ${text}`);
  assert.equal(await note.getAttribute("data-tone"), "info", "uses the existing message design, as information, not an error");
  await qty.fill("5"); await qty.dispatchEvent("input");
  assert.equal(await cod.isDisabled(), false, "back to 5: offered again");
  assert.equal(await note.textContent(), "");
  await page.selectOption("[name=state]", "Kano");
  assert.equal(await cod.isDisabled(), true, "'Other' pays online");
  assert.equal(await page.locator('[name="paymentMethod"]:checked').getAttribute("value"), "pay_now");
  await ctx.close();
});

test("Pay now lets the bot check go: its widget AND script are removed after the request, nothing loads again from Pay now, and choosing Pay on delivery starts it fresh", async () => {
  const { ctx, page } = await open({ cfDelay: 16000, path: "/serum-two-cod", tweak: (p) => p.route("**/create-order", (rt) => rt.fulfill({ contentType: "application/json", body: JSON.stringify({ orderId: 1, reference: "R1", paymentMethod: "pay_now", status: "awaiting_payment", amount: 1500000 }) })) });
  const cfScripts = () => page.evaluate(() => document.querySelectorAll('script[src*="challenges.cloudflare.com"]').length);
  const cfFrames = () => page.evaluate(() => document.querySelectorAll('iframe[src*="challenges.cloudflare.com"]').length);
  await fillForm(page);
  assert.equal(await cfScripts(), 1, "the check started when the form was used");
  await page.selectOption("[name=state]", "Kano");
  await page.check('[name="paymentMethod"][value="pay_now"]');
  await page.click("button[type=submit]");
  await page.waitForSelector("#retry-banner[data-visible=true]");
  await page.waitForFunction(() => !document.querySelector('script[src*="challenges.cloudflare.com"]') && !window.turnstile, null, { timeout: 3000 });
  assert.equal(await cfFrames(), 0, "no widget frame is left");
  await page.click("#retry-close");
  await page.fill("[name=address]", "13 Allen Avenue, Ikeja"); await page.focus("[name=customerName]");
  await page.waitForTimeout(300);
  assert.equal(await cfScripts(), 0, "Pay now never starts the check again, however the form is used");
  await page.selectOption("[name=state]", "Lagos");
  await page.check('[name="paymentMethod"][value="cod"]');
  await page.waitForFunction(() => document.querySelector('script[src*="challenges.cloudflare.com"]'), null, { timeout: 3000 });
  assert.equal(await cfScripts(), 1, "choosing Pay on delivery starts a fresh check");
  await ctx.close();
});

test("Pay now saved but no payment page: the customer stays on the order page, sees a modal, and Try again re-sends the SAME key and opens the payment page", async () => {
  const keys = [];
  const { ctx, page, log } = await open({ tweak: (p) => p.route("**/create-order", (rt) => {
    const b = JSON.parse(rt.request().postData()); keys.push(b.idempotencyKey);
    const saved = { orderId: 1, reference: "R1", paymentMethod: "pay_now", status: "awaiting_payment", amount: 1500000 };
    rt.fulfill({ contentType: "application/json", body: JSON.stringify(keys.length === 1 ? saved : { ...saved, checkoutUrl: "https://checkout.paystack.com/mock-session" }) });
  }) });
  await fillForm(page);
  await page.click("button[type=submit]");
  await page.waitForSelector("#retry-banner[data-visible=true]");
  assert.ok(!page.url().includes("thank-you"), "not sent to the thank-you page");
  const box = await page.locator("#retry-banner").boundingBox();
  const vp = page.viewportSize();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height, `the modal sits inside the screen ${JSON.stringify(box)}`);
  assert.equal(await page.locator("#retry-banner").evaluate((e) => getComputedStyle(e).position), "fixed");
  assert.equal(await page.evaluate(() => document.activeElement?.id), "manual-retry-button", "Try again is focused (Enter works)");
  assert.equal(await page.locator("#retry-banner").getAttribute("role"), "alertdialog");
  assert.equal(await page.locator("button[type=submit]").isDisabled(), false);
  await page.click("#manual-retry-button");
  await page.waitForURL("https://checkout.paystack.com/mock-session", { timeout: 4000 });
  assert.equal(keys.length, 2); assert.equal(keys[0], keys[1], "the same idempotency key: it can only ever be the same order");
  await ctx.close();
});

test("a Pay on delivery order is a success: it still goes to the thank-you page", async () => {
  const { ctx, page } = await open({ path: "/serum-two-cod", orderBody: { orderId: 1, reference: "R1", paymentMethod: "cod", status: "confirmed_cod", amount: 1500000 } });
  await fillForm(page);
  await page.selectOption("[name=state]", "Lagos");
  await page.check('[name="paymentMethod"][value="cod"]');
  await page.click("button[type=submit]");
  await page.waitForURL("**/thank-you**", { timeout: 9000 });
  await ctx.close();
});

test("an unchosen payment method shows its message like the other fields: red option borders, the message right under them, no empty gap", async () => {
  const { ctx, page } = await open({ path: "/serum-two-cod6" });
  await page.click("button[type=submit]");
  const f = page.locator('[data-field="paymentMethod"]');
  await f.scrollIntoViewIfNeeded();
  assert.equal(await f.getAttribute("data-invalid"), "true");
  await page.waitForFunction(() => document.getAnimations().every((x) => x.playState !== "running" || /^(dk|dt|shim)/.test(x.animationName || ""))); // the lazy effects (countdown dot, hero shimmer) loop by design: only the form's own motion is waited for // the borders ease over 0.15 s; read them once they have settled
  const radioBorder = await page.locator(".radio-option").first().evaluate((e) => getComputedStyle(e).borderColor);
  const nameBorder = await page.locator('[name="customerName"]').evaluate((e) => getComputedStyle(e).borderColor);
  assert.equal(radioBorder, nameBorder, "the options are marked in the same red as an invalid input");
  const gap = await page.evaluate(() => { const r = document.querySelector('[data-field="paymentMethod"] .radio-group').getBoundingClientRect(); const m = document.querySelector('[data-field="paymentMethod"] .field-error').getBoundingClientRect(); return m.top - r.bottom; });
  assert.ok(gap < 30, `the message sits right under the options (gap ${gap}px)`);
  assert.ok((await f.locator(".field-error").boundingBox()).height > 0 && (await f.locator(".field-error").textContent()).length > 0);
  await ctx.close();
});


test("Checkout UX: wording, optional WhatsApp, delivery note per state, order review, Delivery Day", async () => {
  const { ctx, page, log, violations } = await open({ path: "/serum-two-checkout", viewport: { width: 360, height: 800 } });
  const text = (sel) => page.locator(sel).textContent();
  assert.equal((await text(".order-head p")).trim(), "Complete the form below with your delivery details, review your order and choose how you would like to pay.");
  assert.ok(!/pay cash or transfer when your package arrives/i.test(await page.content()), "nothing implies every customer pays on delivery");
  assert.equal((await text('label[for="deliveryDate"]')).trim(), "Delivery Day");
  assert.deepEqual(await page.$$eval("[name=deliveryDate] option", (o) => o.map((x) => x.textContent)).then((all) => all.filter((x) => /^(Today|Tomorrow|Next Tomorrow)$/.test(x)).slice(-2)), ["Tomorrow", "Next Tomorrow"]);
  assert.equal(await page.locator("[name=whatsapp]").getAttribute("required"), null, "WhatsApp is not required");
  assert.equal(await page.locator("[name=phone]").getAttribute("required"), "", "the phone number is");

  // The review stays closed until the form would pass the submit check, and flags nothing while it waits.
  const review = async () => Object.fromEntries(await page.$$eval("#order-review-list dt", (dts) => dts.map((dt) => [dt.textContent, dt.nextElementSibling.textContent])));
  assert.equal(await page.locator("#order-review").isVisible(), false, "no review on an empty form");
  assert.equal(await page.locator("#order-review[data-open]").count(), 0);
  assert.equal(await page.locator('[data-field="customerName"][data-invalid="true"]').count(), 0, "opening and closing the review never marks a field invalid");
  assert.equal(await page.locator("#delivery-note").textContent(), "", "no state, no delivery sentence");

  // The delivery note follows the state, from the backend's own list.
  await page.selectOption("[name=state]", "Lagos");
  assert.equal(await text("#delivery-note"), "Free delivery.");
  await page.selectOption("[name=state]", "Ogun");
  assert.equal(await text("#delivery-note"), "Free delivery.");
  await page.selectOption("[name=state]", "Benue");
  assert.equal(await text("#delivery-note"), "Delivery may attract extra charges.");
  await page.selectOption("[name=state]", "Abuja");
  assert.equal(await text("#delivery-note"), "Delivery may attract extra charges.");
  // Every state the form offers, one by one: free delivery for exactly the backend's list (Lagos, Ogun), waybill for all the others.
  const offered = await page.$$eval("[name=state] option", (o) => o.map((x) => x.value).filter(Boolean));
  assert.equal(offered.length, 37);
  for (const st of offered) {
    await page.selectOption("[name=state]", st);
    const want = st === "Lagos" || st === "Ogun" ? "Free delivery." : "Delivery may attract extra charges.";
    assert.equal(await text("#delivery-note"), want, `delivery note for ${st}`);
  }
  assert.equal(await page.locator('[name="paymentMethod"][value="pay_now"]').isDisabled(), false, "Pay Now is available in every state");

  // The payment explainer, and the review follows the choices without touching the amount.
  assert.ok((await text('[data-pay-option="pay_now"]')).includes("Secure online payment. Your order is confirmed only after we verify the payment."));
  assert.ok((await text('[data-pay-option="cod"]')).includes("Pay when the package arrives, where available."));
  // The pay-on-delivery states are baked first, in their own group; every other state follows.
  const groups = await page.$$eval("#state optgroup", (gs) => gs.map((g) => [g.label, [...g.querySelectorAll("option")].length]));
  assert.deepEqual(groups, [["Pay on delivery available", 1], ["Other states (pay online)", 36]]);
  assert.equal(await page.$eval("#state optgroup option", (o) => o.textContent), "Lagos", "Lagos is the first state offered");
  await page.selectOption("[name=state]", "Kano");
  assert.equal(await page.locator('[name="paymentMethod"][value="cod"]').isDisabled(), true, "Kano is not on the backend's COD list");
  // Complete the form (no WhatsApp number): the review now opens, growing downward rather than jumping.
  await page.fill("[name=customerName]", "Ada Obi"); await page.fill("[name=phone]", "0801 234-5678"); await page.fill("[name=address]", "12 Allen Avenue, Ikeja");
  await page.locator("[name=deliveryDate]").selectOption("tomorrow");
  await page.waitForSelector("#order-review[data-open]", { timeout: 3000 });
  const h0 = await page.$eval("#order-review", (e) => e.getBoundingClientRect().height);
  await page.waitForFunction(() => document.getElementById("order-review").getBoundingClientRect().height > 80, null, { timeout: 3000 });
  await page.waitForTimeout(600);
  const h1 = await page.$eval("#order-review", (e) => e.getBoundingClientRect().height);
  assert.ok(h1 > h0 || h0 > 80, "the panel has grown to its full height");
  assert.equal(await page.locator("#order-review").isVisible(), true);
  assert.equal(await page.locator("#order-review [data-tone]").count(), 0, "no row borrows the site's message styling");
  let r = await review();
  assert.equal(r.Product, "Serum Two");
  assert.equal(r.Package, undefined, "no package row when the product has no packages");
  assert.equal(r.Quantity, "1");
  assert.equal(r["Price per item"], "₦15,000");
  assert.equal(r.Subtotal, "₦15,000");
  assert.equal(r["Discount saved"], "None");
  assert.equal(r["Product amount"], undefined, "the Product amount row is not part of the review");
  assert.equal(r.Payment, "Pay Now", "Pay Now was chosen for the customer, and the review says so");
  assert.equal(r.Delivery, undefined, "the review has no Delivery row");
  assert.equal(r["Total to pay"], "₦15,000");
  assert.equal(r["Delivery Day"], "Tomorrow");
  await page.locator("#order-review").screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/review-open.png` : "/tmp/review-open.png" });
  // Breaking the form closes it again.
  await page.fill("[name=customerName]", "");
  await page.waitForSelector("#order-review:not([data-open])", { timeout: 3000 });
  await page.waitForFunction(() => getComputedStyle(document.getElementById("order-review")).visibility === "hidden", null, { timeout: 3000 });
  await page.fill("[name=customerName]", "Ada Obi");
  await page.waitForSelector("#order-review[data-open]", { timeout: 3000 });
  // Payment option sizing the customer asked for, read from the browser's computed styles (not from the CSS text).
  const sizes = await page.evaluate(() => {
    const cs = (e) => getComputedStyle(e);
    const strong = document.querySelector('[data-pay-option="cod"] strong'), radio = document.querySelector('[data-pay-option="cod"] input'), legend = document.querySelector('[data-field="paymentMethod"] legend');
    return { font: cs(strong).fontSize, color: cs(strong).color, rw: cs(radio).width, rh: cs(radio).height, pad: cs(legend).padding };
  });
  assert.equal(sizes.font, "18px"); assert.equal(sizes.color, "rgb(106, 105, 105)");
  assert.equal(sizes.rw, "22px"); assert.equal(sizes.rh, "22px");
  assert.equal(sizes.pad, "10px");
  await page.locator('[data-field="paymentMethod"]').screenshot({ path: process.env.SHOTS_DIR ? `${process.env.SHOTS_DIR}/checkout-ux.png` : "/tmp/checkout-ux.png" });

  // Submit with no WhatsApp number: it is simply absent from the order, never copied from the phone.
  await page.selectOption("[name=state]", "Lagos");
  await page.check('[name="paymentMethod"][value="cod"]');
  await page.evaluate(() => { const d = document.querySelector("[name=deliveryDate]"); const o = [...d.options].find((x) => x.value === "next_tomorrow"); d.value = o.value; d.dispatchEvent(new Event("change", { bubbles: true })); });
  assert.equal((await review())["Delivery Day"], "Next Tomorrow");
  await page.click("button[type=submit]");
  await page.waitForURL("**/thank-you**", { timeout: 8000 });
  assert.equal(log.posts.length, 1, "exactly one order was sent");
  const sent = log.posts[0];
  assert.ok(!("whatsapp" in sent), "no WhatsApp number is sent when none is given");
  assert.equal(sent.phone, "08012345678");
  assert.equal(sent.state, "Lagos");
  assert.equal(sent.deliveryDate, "next_tomorrow", "the stored value is unchanged: only the label was renamed");
  assert.ok(!("expectedAmount" in sent) && !("deliveryFee" in sent), "no price or delivery fee travels from the page");
  assert.deepEqual(ownErrors(log), []);
  await ctx.close();
});

test("INLINE script page: runs under the enforced CSP with no violation, no console noise, and no request for the main script", async () => {
  const beacons = [];
  const { ctx, page, log, violations } = await open({ path: "/serum-two-inline", tweak: (p) => p.route("**/order-timing", (rt) => { beacons.push(rt.request().postData()); rt.fulfill({ status: 204 }); }) });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.pv), "i");
  assert.deepEqual(await violations(), [], "the inline script is allowed by the page's own policy");
  assert.deepEqual(ownErrors(log), []);
  assert.ok(!log.requests.some((r) => r.url.includes(`/${JS}`)), "the main script was never requested as a file");
  await fillForm(page);
  await page.click(".submit-button");
  await page.waitForFunction(() => location.pathname.startsWith("/thank-you"), null, { timeout: 8000 });
  assert.equal(log.posts.length, 1, "an order can be placed from the inline page");
  await page.waitForTimeout(300);
  const report = beacons.map((b) => { try { return JSON.parse(b); } catch { return null; } }).find((b) => b && b.pv);
  assert.ok(report, "the order-speed report carries the page kind");
  assert.equal(report.pv, "i");
  assert.ok(report.pr > 0 && report.pd > 0, "form-ready and DOMContentLoaded times are present");
  assert.equal(typeof report.pb, "number");
  assert.equal(report.rv, false, "first visit in a fresh browser");
  assert.deepEqual(Object.keys(report).filter((k) => /name|phone|address|email/i.test(k)), [], "no customer data in it");
  assert.deepEqual(ownErrors(log), []);
  await ctx.close();
});

test("INLINE script page: a script changed after its hash was taken is REFUSED by the browser (so the build check is not vacuous)", async () => {
  const ctx = await browser.newContext(); const page = await ctx.newPage();
  await page.addInitScript(() => { window.__v = []; document.addEventListener("securitypolicyviolation", (e) => window.__v.push(e.violatedDirective)); });
  await page.goto(`${base}/serum-two-inline-broken`);
  await page.waitForTimeout(500);
  assert.ok((await page.evaluate(() => window.__v)).some((d) => /script-src/.test(d)), "the browser blocked it");
  assert.notEqual(await page.evaluate(() => document.getElementById("order-form")?.dataset.enhanced), "true", "and the form was left to the page's own fallback");
  await ctx.close();
});

test("ACCESSIBILITY: axe finds no WCAG 2.2 AA violation on the page, with a package chosen, with its discount badge on screen, and after a refused submit (phone and desktop)", async () => {
  for (const vp of [{ width: 360, height: 740 }, { width: 1280, height: 900 }]) {
    const { ctx, page } = await open({ path: "/serum-two-priced", viewport: vp });
    await page.evaluate(axeSource);
    const audit = async (label) => {
      const res = await page.evaluate(() => axe.run(document, { rules: { "frame-title": { enabled: false } } /* the only iframe is the test double of Cloudflare's own challenge frame */, runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } }));
      assert.deepEqual(res.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 2).map((n) => n.target.join(" ")).join(" | ")}`), [], `${vp.width}px ${label}`);
    };
    assert.ok(await page.locator(".package-badge").count() > 0, "the discount badge is on the page, so its contrast is really audited");
    await audit("initial");
    await page.locator('label[for="package-1"]').click(); await page.waitForTimeout(150);
    await audit("package chosen (selected card tint behind the badge)");
    await page.click(".submit-button"); await page.waitForTimeout(400);
    await audit("after a refused submit");
    await ctx.close();
  }
});

test("ACCESSIBILITY: a refused field is announced (aria-invalid + the message as its description), focus lands on it, and both clear when it is fixed", async () => {
  const { ctx, page } = await open({ path: "/serum-two-priced" });
  await page.click(".submit-button"); await page.waitForTimeout(400);
  const first = await page.evaluate(() => {
    const el = document.activeElement;
    const msg = el && el.getAttribute("aria-describedby") ? document.getElementById(el.getAttribute("aria-describedby").split(" ").pop()) : null;
    return { tag: el && el.tagName, invalid: el && el.getAttribute("aria-invalid"), message: msg ? msg.textContent.trim() : null };
  });
  assert.equal(first.invalid, "true");
  assert.ok(first.message && first.message.length > 3, "the focused field points at its message: " + JSON.stringify(first));
  await page.fill("#customerName", "Chioma Adeyemi");
  const after = await page.evaluate(() => ({ invalid: document.getElementById("customerName").getAttribute("aria-invalid"), described: document.getElementById("customerName").getAttribute("aria-describedby") }));
  assert.deepEqual(after, { invalid: null, described: null });
  await ctx.close();
});

test("ACCESSIBILITY: every focusable control shows a solid focus ring of at least 3:1 against the page", async () => {
  const { ctx, page } = await open({ path: "/serum-two-priced" });
  const bad = [];
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press("Tab");
    const r = await page.evaluate(() => {
      const el = document.activeElement; if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number); const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(m[0]) + 0.7152 * f(m[1]) + 0.0722 * f(m[2]); };
      const ring = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 2 ? cs.outlineColor : null;
      const halo = cs.boxShadow !== "none" ? cs.boxShadow.match(/rgba?\([^)]+\)/)?.[0] : null;
      const color = ring || halo;
      if (!color) return { id: el.id || el.className || el.tagName, ring: "none" };
      const a = lum(color), b = lum("rgb(255, 248, 245)");
      return { id: el.id || el.className || el.tagName, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) };
    });
    if (r && (r.ring === "none" || r.ratio < 3)) bad.push(r);
  }
  assert.deepEqual(bad, [], "controls whose focus ring is missing or too faint");
  await ctx.close();
});

test("LCP: the first photo is fetched alone; the other photos are released once it has loaded, and every photo is then really on the page", async () => {
  const { ctx, page, log } = await open({ path: "/serum-two-gallery" });
  await page.waitForFunction(() => [...document.querySelectorAll(".carousel img")].every((i) => i.getAttribute("src")));
  const media = log.requests.filter((r) => r.type === "image" && r.url.includes("/media/")).map((r) => r.url);
  assert.ok(/g0\.png/.test(media[0]), "the hero is requested first: " + media[0]);
  const imgs = await page.evaluate(() => [...document.querySelectorAll(".carousel img")].map((i) => ({ held: i.hasAttribute("data-src"), src: i.getAttribute("src") })));
  assert.equal(imgs.length, 4);
  assert.ok(imgs.every((i) => !i.held && i.src), "no photo is left held");
  await ctx.close();
});

test("hero text always fits: very long titles, badges, buttons and trust lines never push the page sideways or leave the screen, at 320 px", async () => {
  assert.notEqual(HTML_LONG, HTML, "the stress text was applied");
  for (const width of [320, 360, 412]) {
    const { ctx, page } = await open({ viewport: { width, height: 700 }, path: "/serum-two-long" });
    const r = await page.evaluate(() => {
      const out = [];
      for (const e of document.querySelectorAll(".product-summary, .product-summary *")) {
        const b = e.getBoundingClientRect();
        if (b.width > 0 && (b.right > innerWidth + 0.5 || b.left < -0.5)) out.push(`${e.tagName.toLowerCase()}.${String(e.className).split(" ")[0]} ${Math.round(b.left)}..${Math.round(b.right)}`);
      }
      return { out: out.slice(0, 8), overflow: document.documentElement.scrollWidth - innerWidth, h1: getComputedStyle(document.querySelector("#product-title")).fontSize };
    });
    assert.equal(r.overflow, 0, `no sideways scroll at ${width}px`);
    assert.deepEqual(r.out, [], `nothing in the hero leaves the screen at ${width}px`);
    await ctx.close();
  }
});

test("tap targets: header, breadcrumb and header and breadcrumb links are at least 44 px tall, footer links at least 32 px, and carry a small icon from the shared sprite", async () => {
  const { ctx, page } = await open({ viewport: { width: 360, height: 640 } });
  const r = await page.evaluate(() => [...document.querySelectorAll(".site-logo, .site-nav a, .breadcrumbs a, .footer-links a, .footer-brand")].map((a) => ({ foot: a.matches(".footer-links a"), n: (a.textContent || "").trim().slice(0, 20) || a.className, h: Math.round(a.getBoundingClientRect().height), w: Math.round(a.getBoundingClientRect().width), icon: !!a.querySelector("svg use[href^='#icon-']") })));
  assert.ok(r.length >= 4, JSON.stringify(r));
  for (const x of r) assert.ok(x.h >= (x.foot ? 32 : 44) && x.w >= 24, `too small to tap: ${JSON.stringify(x)}`);
  assert.ok(r.filter((x) => /^(Home|Order|Customer Support)$/.test(x.n)).every((x) => x.icon), "text links carry their icon: " + JSON.stringify(r));
  await ctx.close();
});

test("HTML trim: the trimmed page paints pixel-for-pixel like the original, loads its favicon file under the CSP, and has no violations", async () => {
  assert.equal(TRIMMED.fellBack, null, String(TRIMMED.fellBack));
  assert.ok(TRIMMED.savedBytes > 0 && Object.keys(TRIMMED.files).length === 1);
  const shot = async (path) => {
    const { ctx, page, log, violations } = await open({ path });
    await page.waitForFunction(() => [...document.querySelectorAll(".carousel img")].every((i) => i.complete && !i.hasAttribute("data-src")));
    await page.emulateMedia({ reducedMotion: "reduce" }); // (an injected <style> would itself break the page's CSP)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const png = await page.screenshot({ fullPage: true });
    const v = await violations();
    await ctx.close();
    return { png, log, v };
  };
  const a = await shot("/serum-two-gallery");
  const a2 = await shot("/serum-two-gallery"); // the original against ITSELF: how much two loads of the same page differ on this machine
  const b = await shot("/serum-two-trim");
  assert.deepEqual(b.v, [], "no CSP violation on the trimmed page");
  const sharp = (await import("sharp")).default;
  const raw = (p) => sharp(p).raw().toBuffer({ resolveWithObject: true });
  const [ra, ra2, rb] = await Promise.all([raw(a.png), raw(a2.png), raw(b.png)]);
  const diffOf = (x, y) => {
    if (x.info.width !== y.info.width || x.info.height !== y.info.height) return Infinity;
    let n = 0;
    for (let i = 0; i < x.data.length; i += x.info.channels) if (x.data[i] !== y.data[i] || x.data[i + 1] !== y.data[i + 1] || x.data[i + 2] !== y.data[i + 2]) n += 1;
    return n;
  };
  const noise = diffOf(ra, ra2);
  const diff = diffOf(ra, rb);
  // The trimmed page may differ from the original by no more than two loads of the original differ from each other (plus 0.05% of the
  // pixels): a missing icon or a shifted line would exceed that many times over.
  assert.ok(diff <= noise + (ra.data.length / ra.info.channels) * 0.0005, `${diff} pixels differ between the original and the trimmed page (the original against itself: ${noise})`);
  assert.ok(!JSON.stringify(b.log.failed).includes("/fav."), "the favicon file did not fail: " + JSON.stringify(b.log.failed));
});

test("AVIF: an AVIF browser fetches the AVIF files only (hero first, the rest after it), every photo is decoded and shown, and none is left held", async () => {
  const { ctx, page, log, violations } = await open({ path: "/serum-two-avif" });
  await page.waitForFunction(() => [...document.querySelectorAll(".carousel img")].every((i) => i.currentSrc && i.complete && i.naturalWidth > 0));
  const media = log.requests.filter((r) => r.type === "image" && r.url.includes("/media/")).map((r) => r.url);
  assert.ok(media.length >= 4 && media.every((u) => /\.avif(\?|$)/.test(u)), "only AVIF files were downloaded: " + media.join(" "));
  assert.ok(/g0/.test(media[0]), "the hero is first");
  const state = await page.evaluate(() => [...document.querySelectorAll(".carousel picture")].map((p) => ({ held: !!p.querySelector("[data-srcset]") || p.querySelector("img").hasAttribute("data-src"), cur: p.querySelector("img").currentSrc })));
  assert.equal(state.length, 4); assert.ok(state.every((x) => !x.held && /\.avif$/.test(x.cur)), JSON.stringify(state));
  assert.deepEqual(await violations(), [], "no CSP violation");
  const box = await page.evaluate(() => { const s = document.querySelector(".carousel-slide"), i = s.querySelector("img"); return [Math.round(s.getBoundingClientRect().width), Math.round(i.getBoundingClientRect().width), Math.round(i.getBoundingClientRect().height)]; });
  assert.equal(box[0], box[1], "the photo fills its slide exactly as without <picture>"); assert.equal(box[1], box[2], "and stays square");
  await ctx.close();
});

test("AVIF: a browser that cannot use the AVIF source falls back to the same photos as before and shows all of them", async () => {
  const { ctx, page, log } = await open({ path: "/serum-two-noavif" });
  await page.waitForFunction(() => [...document.querySelectorAll(".carousel img")].every((i) => i.currentSrc && i.complete)); // (the test PNG is 1x1: no size check)
  assert.ok(await page.evaluate(() => [...document.querySelectorAll(".carousel img")].every((i) => /\.png$/.test(i.currentSrc))), "every photo came from the <img>, not the AVIF source");
  const media = log.requests.filter((r) => r.type === "image" && r.url.includes("/media/")).map((r) => r.url);
  assert.ok(media.length >= 4 && media.every((u) => !/\.avif/.test(u)), "no AVIF was requested: " + media.join(" "));
  await ctx.close();
});

// ---- Slow phones and slow networks: the order must never look like it failed ----
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const slowThankYou = (ms) => async (p) => { await p.route("**/thank-you", async (rt) => { await wait(ms); rt.fulfill({ contentType: "text/html", body: "<h1>THANKS</h1>" }); }); };
const tapSubmit = async (page) => { await page.locator(".submit-button").scrollIntoViewIfNeeded(); const b = await page.locator(".submit-button").boundingBox(); await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2); };

test("LOW-END: a slow next page after an accepted order never shows an emptied form; the details stay, the customer is told, and a link appears", async () => {
  const { ctx, page, log } = await open({ cpu: 6, tweak: slowThankYou(5000) });
  await fillForm(page);
  // The page is sampled from inside, every 150 ms, and reported out: a page waiting for its next document cannot be queried from outside.
  const seen = []; await page.exposeFunction("__seen", (v) => seen.push(JSON.parse(v)));
  await page.evaluate(() => setInterval(() => { const a = document.querySelector(".form-status a"); window.__seen(JSON.stringify({ name: document.querySelector("[name=customerName]").value, phone: document.querySelector("[name=phone]").value, disabled: document.querySelector(".submit-button").disabled, text: document.querySelector(".form-status").textContent, link: a ? a.getAttribute("href") : "" })); }, 150));
  await tapSubmit(page);
  await page.waitForURL("**/thank-you", { timeout: 9000 });
  const placed = seen.filter((v) => /Order received/.test(v.text));
  assert.ok(placed.length >= 3, "the customer saw the confirmation message while the next page loaded");
  assert.ok(placed.every((v) => v.name === "Ada Obi" && v.phone === "08012345678"), "the details stayed on screen the whole time");
  assert.ok(placed.every((v) => v.disabled), "no second order can be started");
  assert.ok(seen.every((v) => v.name === "Ada Obi"), "the form was never emptied before the page left");
  assert.ok(placed.some((v) => /thank-you/.test(v.link)), "a link to the confirmation appeared for a slow page");
  assert.equal(log.posts.length, 1, "exactly one order");
  await ctx.close();
});

test("LOW-END: reloading right after an accepted order says so instead of showing a blank form that invites a second order", async () => {
  const { ctx, page, log } = await open({ cpu: 4, tweak: async (p) => { await p.route("**/thank-you", () => {}); } }); // the next page never arrives
  await fillForm(page);
  await tapSubmit(page);
  await page.waitForFunction(() => /Order received/.test(document.querySelector(".form-status")?.textContent || ""), null, { timeout: 4000, polling: 100 });
  await page.reload({ waitUntil: "commit" }).catch(() => {}); // pull to refresh: the stuck next page is abandoned
  await page.waitForFunction(() => document.getElementById("order-form")?.dataset.enhanced === "true");
  await page.waitForFunction(() => /already received/.test(document.querySelector(".form-status")?.textContent || ""), null, { timeout: 3000 });
  assert.match(await page.locator(".form-status a").getAttribute("href"), /thank-you/);
  // the customer starts another order: the old note goes at once, so it cannot sit under the button claiming "received" over new details
  await page.fill("[name=customerName]", "Second Customer");
  await page.waitForFunction(() => !document.querySelector(".form-status a") && !/received/i.test(document.querySelector(".form-status")?.textContent || ""), null, { timeout: 2000 });
  assert.equal(log.posts.length, 1);
  await ctx.close();
});

test("a page opened afresh (not reloaded) right after an order starts clean: no stale 'received' note and no link to the old order", async () => {
  const { ctx, page, log } = await open({ cpu: 4, tweak: async (p) => { await p.route("**/thank-you", () => {}); } });
  await fillForm(page);
  await tapSubmit(page);
  await page.waitForFunction(() => /Order received/.test(document.querySelector(".form-status")?.textContent || ""), null, { timeout: 4000, polling: 100 });
  await page.goto(`${base}/serum-two`); // a new visit, not a refresh
  await page.waitForFunction(() => document.getElementById("order-form")?.dataset.enhanced === "true");
  await page.waitForTimeout(400);
  assert.equal(await page.locator(".form-status a").count(), 0, "no link to the previous order");
  assert.ok(!/received/i.test(await page.locator(".form-status").textContent()), "no stale note");
  assert.equal(log.posts.length, 1);
  await ctx.close();
});

test("LOW-END: the spinner is painted within 250 ms of the tap on a 6x slower CPU, and a full browser storage does not stop the order", async () => {
  const { ctx, page, log } = await open({ cpu: 6, tweak: async (p) => { await p.addInitScript(() => { Storage.prototype.setItem = function () { throw new DOMException("full", "QuotaExceededError"); }; }); } });
  await fillForm(page);
  let ms = -1; await page.exposeFunction("__ms", (v) => { ms = Math.round(v); });
  await page.evaluate(() => {
    const b = document.querySelector(".submit-button"); let down = 0;
    b.addEventListener("pointerdown", () => { down = performance.now(); }, true);
    new MutationObserver(() => { if (b.dataset.loading === "true" && down) { const d = down; down = 0; requestAnimationFrame(() => requestAnimationFrame(() => window.__ms(performance.now() - d))); } }).observe(b, { attributes: true });
  });
  await tapSubmit(page);
  await page.waitForURL("**/thank-you", { timeout: 8000 });
  assert.equal(log.posts.length, 1, "the order went through with storage full");
  assert.ok(ms > 0 && ms < 250, `spinner painted ${ms} ms after the tap`);
  await ctx.close();
});

test("Bottom button effects: lazy file after load on phones only, star from the build-time best discount, light only while the page is still, CSP clean", async () => {
  const idle = async (page) => { await page.evaluate(() => { document.body.classList.add("stick-on"); window.scrollTo(0, 500); }); await page.waitForTimeout(100); await page.evaluate(() => window.scrollBy(0, 3)); };
  // priced page: the star carries the highest quantity discount of any package (10% / 25% -> 25%)
  const a = await open({ viewport: { width: 360, height: 740 }, path: "/serum-two-priced" });
  await a.page.waitForLoadState("load");
  assert.equal(await a.page.$eval(".order-dock", (e) => e.dataset.off), "25", "the best percentage was baked into the page");
  await a.page.waitForTimeout(900);
  await a.page.waitForTimeout(4000); // the chunks arrive one after another, each when the browser is idle
  const fxReq = a.log.requests.map((r) => (/\/(fx[a-z]+)\.[a-f0-9]{8}\.min\.(js|css)/.exec(r.url) || [])[1] + "." + (/\.(js|css)$/.exec(r.url) || [])[1]).filter((x) => !x.startsWith("undefined"));
  assert.deepEqual(fxReq, ["fxdock.js", "fxdock.css", "fxstar.js", "fxstar.css", "fxform.js", "fxform.css"], "chunks by importance: button, star, form; each fetched once, after load");
  await idle(a.page);
  await a.page.waitForTimeout(400);
  assert.equal(await a.page.$eval(".order-dock", (e) => e.classList.contains("dkon")), false, "no star before the light has finished");
  await a.page.waitForTimeout(500); // light starts 0.7 s after the page is still
  assert.equal(await a.page.$eval(".order-dock", (e) => e.classList.contains("dkfx")), true, "light runs while still");
  await a.page.evaluate(() => window.scrollBy(0, 40));
  await a.page.waitForTimeout(100);
  assert.equal(await a.page.$eval(".order-dock", (e) => e.classList.contains("dkmv")), true, "scrolling stops the pointer at once");
  await idle(a.page);
  await a.page.waitForTimeout(6000);
  assert.equal(await a.page.$eval(".order-dock", (e) => e.classList.contains("dkon")), true, "star comes in once the light is done");
  assert.match(await a.page.$eval(".dkw", (e) => e.textContent), /25%\s*DISCOUNT\s*IF YOU ORDER NOW\s*FREE DELIVERY/);
  assert.deepEqual(await a.page.evaluate(() => document.adoptedStyleSheets.length), 0, "real stylesheets, not constructed ones (old Android has none)");
  // every rule of every effect stylesheet was accepted by the browser (one bad rule would silently drop an effect)
  const countRules = (t) => { let d = 0, n = 0; for (const ch of t) { if (ch === "{") { if (d === 0) n++; d++; } else if (ch === "}") d--; } return n; };
  for (const f of FXFILES.filter((x) => x.endsWith(".css") && !x.startsWith("fxthanks") && !x.startsWith("fxeff-"))) {
    const got = await a.page.evaluate((name) => { const sh = [...document.styleSheets].find((x) => (x.href || "").includes(name)); return sh ? sh.cssRules.length : -1; }, f);
    assert.equal(got, countRules(readFileSync(join(DIST, f), "utf8")), `${f}: all rules accepted`);
  }
  assert.equal(await a.page.$eval(".dkw", (e) => getComputedStyle(e).zIndex), "-1", "the star sits behind the button");
  assert.equal(await a.page.$eval(".dkw", (e) => e.querySelectorAll(".dks").length), 14, "sparks, dark-gold stars and puffs");
  assert.equal(await a.page.$eval(".dock-art", () => getComputedStyle(document.querySelector(".dkpz .dock-arrow") || document.body).animationName === "dkd"), true, "the pointer nudges on a pause (the rule comes from the lazy file)");
  assert.deepEqual(await a.page.evaluate(() => window.__v), [], "no CSP violation");
  assert.deepEqual(a.log.console.filter((c) => c.type === "error" || c.type === "pageerror"), [], "no console errors");
  await a.ctx.close();
  // no saving anywhere -> no data-off, and the star still comes, saying "HUGE DISCOUNT ... ON THE WAY"
  const b = await open({ viewport: { width: 360, height: 740 } });
  await b.page.waitForLoadState("load"); await b.page.waitForTimeout(5000);
  assert.equal(await b.page.$eval(".order-dock", (e) => e.hasAttribute("data-off")), false);
  assert.match(await b.page.$eval(".dkw", (e) => e.textContent), /HUGE\s*DISCOUNT\s*ON THE WAY\s*FREE DELIVERY/, "fallback words when no saving is worked out");
  assert.doesNotMatch(await b.page.$eval(".dkw", (e) => e.textContent), /%/);
  await b.ctx.close();
  // desktop: the button is not shown, so none of its effects run (the order form's extras still do)
  const c = await open({ viewport: { width: 1200, height: 800 }, mobile: false });
  await c.page.waitForLoadState("load"); await c.page.waitForTimeout(900);
  assert.equal(await c.page.$eval(".order-dock", (e) => e.hasAttribute("data-fx")), false, "the button's effects do not run on a desktop screen");
  await c.ctx.close();
});

test("Bottom button effects also load on data saver and when the script runs after the load event", async () => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { Object.defineProperty(navigator, "connection", { value: { saveData: true }, configurable: true }); Object.defineProperty(navigator, "deviceMemory", { value: 1, configurable: true }); });
  const reqs = []; page.on("request", (r) => reqs.push(r.url()));
  await page.goto(base + "/serum-two-priced");
  await page.waitForTimeout(1500);
  assert.equal(reqs.filter((u) => /fxdock\.[a-f0-9]+\.min\.js/.test(u)).length, 1, "data saver and a 1 GB phone still get the effects");
  assert.equal(await page.evaluate(() => document.querySelector(".order-dock").getAttribute("data-fx")), "1");
  await ctx.close();
});

test("Bottom button effects: when they play (the light on every pause)", async () => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { window.__r = 0; Math.random = () => window.__r; });
  await page.clock.install();
  await page.goto(base + "/serum-two-priced");
  await page.clock.runFor(6000); // load, then idle: the effects file arrives
  await page.waitForTimeout(600);
  const cls = (c) => page.$eval(".order-dock", (e, k) => e.classList.contains(k), c);
  const pause = async (ms) => { await page.evaluate(() => { document.body.classList.add("stick-on"); window.scrollTo(0, window.scrollY > 501 ? 500 : 503); }); await page.waitForTimeout(120); await page.clock.runFor(ms); };
  await page.evaluate(() => window.scrollTo(0, 500));
  await page.clock.runFor(800);
  await pause(800);
  assert.equal(await cls("dkfx"), true, "the light starts on the first pause");
  await page.clock.runFor(3000);
  assert.equal(await cls("dkon"), true, "the star follows on the first pause");
  await page.evaluate(() => window.scrollTo(0, window.scrollY > 501 ? 500 : 503)); await page.waitForTimeout(120); await page.clock.runFor(300);
  assert.equal(await cls("dkon"), true, "the star stays while the page scrolls");
  await page.clock.runFor(6000); // light (shortest hold 5 s) has gone
  assert.equal(await cls("dkfx"), false, "the light faded after its hold");
  await ctx.close();
});

test("Bottom button star: zooms in, then pulses and turns in a random order (text stays), goes when still; 10 s rest; stops when the button hides", async () => {
  const a = await open({ viewport: { width: 360, height: 740 }, mobile: true, path: "/serum-two-priced" });
  const { page } = a;
  await page.waitForLoadState("load"); await page.waitForTimeout(5000);
  const still = () => page.evaluate(() => { document.body.classList.add("stick-on"); window.scrollTo(0, window.scrollY > 501 ? 500 : 503); });
  const state = () => page.evaluate(() => { const d = document.querySelector(".order-dock"); return ["dkon", "dkz", "dkro"].filter((x) => d.classList.contains(x)).join("+"); });
  await still();
  const seen = []; let gone = -1, t = 0;
  for (; t < 200; t++) { // 100 ms steps, up to 20 s
    const c = await state();
    if (c && seen[seen.length - 1] !== c) seen.push(c);
    if (seen.length && !c) { gone = t / 10; break; }
    await page.waitForTimeout(100);
  }
  assert.ok(gone > 0, "the star disappears by itself once both movements are done; saw " + seen.join(" > "));
  assert.deepEqual(seen.filter((x) => x !== "dkon").sort(), ["dkon+dkro", "dkon+dkz"], "it both turns and pulses, once each: " + seen.join(" > "));
  assert.ok(gone < 20, "and it does not linger");
  // the words never turn: only the burst group has the rotation
  assert.equal(await page.evaluate(() => { const d = document.querySelector(".order-dock"); d.classList.add("dkon", "dkro"); const r = getComputedStyle(d.querySelector(".dkr")).animationName, t = getComputedStyle(d.querySelector(".dkt3")).animationName; d.classList.remove("dkon", "dkro"); return r + "|" + t; }), "dkrot|dkq", "the burst turns, the text only pulses in place");
  // 10 s of rest before it can come back
  await still(); await page.waitForTimeout(4000);
  assert.equal(await state(), "", "no star in the 10 s rest");
  // the button hides (the order form is on screen): everything stops at once
  await page.waitForTimeout(8000); await still(); await page.waitForTimeout(4200);
  assert.match(await state(), /^dkon/, "the star comes back after the rest");
  await page.evaluate(() => { document.body.classList.add("dock-off"); });
  await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => { const d = document.querySelector(".order-dock"); return ["dkon", "dkz", "dkro", "dkfx", "dkpz"].filter((x) => d.classList.contains(x)); }), [], "a hidden button plays nothing");
  assert.deepEqual(await page.evaluate(() => window.__v), [], "no CSP violation");
  await a.ctx.close();
});

test("Order form extras: best package ribbon + one pulse, live countdown to the 3 pm cutoff, nothing pushed around", async () => {
  const a = await open({ viewport: { width: 360, height: 740 }, path: "/serum-two-priced" });
  await a.page.waitForLoadState("load");
  await a.page.waitForTimeout(900);
  const best = await a.page.$$eval(".package-option.dkbest .package-name", (els) => els.map((e) => e.textContent));
  assert.equal(best.length, 1, "exactly one package carries the ribbon");
  assert.equal(await a.page.$eval(".package-option.dkbest", (e) => getComputedStyle(e, "::after").content), '"BEST VALUE"');
  const cut = await a.page.$eval(".dkcut", (e) => e.textContent);
  const dock = await a.page.evaluate(() => { const c = document.querySelector(".dkcut"), f = document.getElementById("order-form"), cr = c.getBoundingClientRect(), fr = f.getBoundingClientRect(), cs = getComputedStyle(c), fs = getComputedStyle(f); return { sib: c.nextElementSibling === f, left: Math.round(cr.left), fleft: Math.round(fr.left), w: Math.round(cr.width), fw: Math.round(fr.width), gap: Math.round(fr.top - cr.bottom), ctl: cs.borderTopLeftRadius, cbl: cs.borderBottomLeftRadius, ftl: fs.borderTopLeftRadius }; });
  assert.equal(dock.sib, true, "the countdown is docked on the form");
  assert.deepEqual([dock.left, dock.w, dock.gap], [dock.fleft, dock.fw, 0], "same width and position as the form, touching it");
  assert.notEqual(dock.ctl, "0px", "the strip carries the card's top corners");
  assert.equal(dock.cbl, "0px", "and no bottom corners");
  assert.equal(dock.ftl, "0px", "the form gives up its top corners to the strip");
  assert.match(cut, /^Order within (\d+h )?\d\d?m \d\ds for delivery today$|^Order now for delivery tomorrow$/);
  assert.equal(await a.page.$eval("#order-section .dkcut", (e) => getComputedStyle(e).color), "rgb(255, 212, 94)", "gold on dark: not overridden by the page's own paragraph colour");
  assert.equal(await a.page.$eval("#package-list", (e) => e.classList.contains("dkpulse")), false, "no pulse until the form is on screen");
  await a.page.evaluate(() => document.getElementById("package-field").scrollIntoView());
  await a.page.waitForTimeout(500);
  assert.equal(await a.page.$eval("#package-list", (e) => e.classList.contains("dkpulse")), true, "the ring pulses when the form first comes into view");
  await a.page.evaluate(() => document.querySelector(".dkcut").scrollIntoView());
  await a.page.waitForTimeout(400);
  const t1 = await a.page.$eval(".dkcut", (e) => e.textContent);
  await a.page.waitForTimeout(1300);
  const t2 = await a.page.$eval(".dkcut", (e) => e.textContent);
  if (/within/.test(t1)) assert.notEqual(t1, t2, "the countdown ticks while on screen");
  assert.deepEqual(await a.page.evaluate(() => window.__v), [], "no CSP violation");
  assert.deepEqual(a.log.console.filter((c) => c.type === "error" || c.type === "pageerror"), []);
  await a.ctx.close();
});

test("Highlighted packages: ember border and ribbon from the admin's badge, a live 'Add N more' line, and the form never moves as the quantity changes", async () => {
  const a = await open({ viewport: { width: 360, height: 740 }, path: "/serum-two-badged" });
  const { page } = a;
  await page.waitForLoadState("load");
  await page.waitForTimeout(900);
  // the ribbon carries the admin's own words, on the marked package only; the automatic one steps aside from it
  assert.deepEqual(await page.$$eval(".package-option--marked .package-ribbon", (els) => els.map((e) => e.textContent)), ["Best for faces"]);
  const marked = await page.$eval("label[for='package-0']", (e) => { const c = getComputedStyle(e), b = getComputedStyle(e, "::before"); return { border: c.borderTopColor, an: b.animationName, rib: getComputedStyle(e.querySelector(".package-ribbon")).position }; });
  assert.equal(marked.border, "rgb(247, 162, 27)", "golden-orange border");
  assert.equal(marked.an, "dkember", "the ember animation runs on the marked card");
  assert.equal(marked.rib, "absolute", "the ribbon takes no room in the card");
  assert.equal(await page.$eval("label[for='package-0']", (e) => e.classList.contains("dkbest")), false, "no second ribbon on a highlighted card");
  assert.equal(await page.$eval("label[for='package-1']", (e) => getComputedStyle(e).animationName === "none" && !e.classList.contains("package-option--marked")), true, "an unmarked package is untouched");
  // measure: card heights and everything under the cards, at every quantity of every package
  const snap = () => page.evaluate(() => ({
    cards: [...document.querySelectorAll(".package-option")].map((c) => Math.round(c.getBoundingClientRect().height * 10) / 10),
    form: Math.round((document.querySelector("[data-field='customerName']").getBoundingClientRect().top + scrollY) * 10) / 10,
    nudge: document.getElementById("package-nudge").textContent,
  }));
  const before = await snap();
  assert.equal(before.nudge, "", "nothing chosen, nothing to add");
  const heights = new Set(before.cards.map((h) => h));
  await page.locator("label[for='package-0']").click();
  await page.waitForTimeout(100);
  const first = await snap();
  assert.match(first.nudge, /^Add 1 more to save ₦[\d,]+$/, "the next tier of THIS package, from its own settings");
  const seen = [];
  for (let n = 1; n <= 6; n++) {
    seen.push((await snap()));
    await page.locator(".quantity-stepper-btn[data-action='increment']").click();
    await page.waitForTimeout(60);
  }
  assert.match(seen[0].nudge, /^Add 1 more to save ₦/);
  assert.match(seen[1].nudge, /^You saved ₦[\d,]+ · add 2 more to save ₦[\d,]+$/, "after the first tier is reached, the next one is offered");
  assert.match(seen[2].nudge, /^You saved ₦[\d,]+ · add 1 more to save ₦/);
  assert.match(seen[3].nudge, /^You saved ₦[\d,]+$/, "top tier reached: only what was saved, it never says 0 more");
  for (const s of seen) {
    s.cards.forEach((h, i) => assert.ok(Math.abs(h - first.cards[i]) < 1, "every card keeps its height at every quantity"));
    assert.ok(Math.abs(s.form - first.form) < 1, `the field under the quantity box stays where it was (${s.form} vs ${first.form}; under a pixel is font rounding, a real jump was 54)`);
  }
  before.cards.forEach((h, i) => assert.ok(Math.abs(h - first.cards[i]) < 1, "choosing a package does not resize the cards either"));
  assert.ok(heights.size <= 1, "all cards are the same height, with or without a discount to show");
  // a package with no discount: nothing is offered, the space stays
  await page.locator("label[for='package-2']").click();
  await page.waitForTimeout(100);
  const plain = await snap();
  assert.equal(plain.nudge, "");
  assert.ok(Math.abs(plain.form - first.form) < 1, "the form does not move for a package with no discounts");
  // reduced motion stills the embers
  const ctx2 = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, reducedMotion: "reduce" });
  const p2 = await ctx2.newPage();
  await p2.goto(base + "/serum-two-badged");
  await p2.waitForTimeout(900);
  assert.equal(await p2.$eval("label[for='package-0']", (e) => getComputedStyle(e, "::before").animationName), "none");
  await ctx2.close();
  assert.deepEqual(await page.evaluate(() => window.__v), [], "no CSP violation");
  assert.deepEqual(a.log.console.filter((c) => c.type === "error" || c.type === "pageerror"), []);
  await a.ctx.close();
});

test("Hero photo: a short gold loading shimmer that stops by itself, none for reduced motion", async () => {
  const a = await open({ viewport: { width: 360, height: 740 }, path: "/serum-two-priced" });
  const info = await a.page.$eval(".hero-fallback, #carousel .carousel-slide", (e) => { const c = getComputedStyle(e); return { an: c.animationName, it: c.animationIterationCount, bg: c.backgroundImage.slice(0, 15) }; });
  assert.equal(info.an, "shim"); assert.equal(info.it, "3"); assert.match(info.bg, /linear-gradient/);
  await a.ctx.close();
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, reducedMotion: "reduce" });
  const page = await ctx.newPage();
  await page.goto(base + "/serum-two-priced");
  assert.equal(await page.$eval(".hero-fallback, #carousel .carousel-slide", (e) => getComputedStyle(e).animationName), "none");
  await ctx.close();
});

test("Hero photo: while a slow photo downloads the shimmer is really painted (the box looks different a moment later)", async () => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.route(/\.(jpe?g|webp|avif|png)(\?|$)/, async (route) => { await new Promise((r) => setTimeout(r, 5000)); route.continue().catch(() => {}); });
  await page.goto(base + "/serum-two-priced", { waitUntil: "domcontentloaded" });
  const box = ".hero-fallback, #carousel .carousel-slide";
  await page.waitForTimeout(300);
  const s1 = await page.locator(box).first().screenshot();
  await page.waitForTimeout(500);
  const s2 = await page.locator(box).first().screenshot();
  assert.ok(!s1.equals(s2), "the sweep moved between two looks at the still-empty photo box");
  await ctx.close();
});

test("Sustained scrolling: the light and star keep going for 3 s, then the light fades and the sparks wait", async () => {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  await page.addInitScript(() => { Math.random = () => 0; Object.defineProperty(navigator, "hardwareConcurrency", { value: 8 }); Object.defineProperty(navigator, "deviceMemory", { value: 8 }); }); // a normal phone: the 3 s grace applies (a weak one gets none)
  await page.clock.install();
  await page.goto(base + "/serum-two-priced");
  await page.clock.runFor(6000); await page.waitForTimeout(600);
  const cls = (c) => page.$eval(".order-dock", (e, k) => e.classList.contains(k), c);
  const nudge = async () => { await page.evaluate(() => { document.body.classList.add("stick-on"); window.scrollTo(0, window.scrollY > 501 ? 500 : 503); }); await page.waitForTimeout(120); };
  await nudge(); await page.clock.runFor(3900); // pause: light + star
  assert.equal(await cls("dkon"), true); assert.equal(await cls("dkpz"), true, "the pointer nudges once the page has paused");
  for (let i = 0; i < 3; i++) { await nudge(); await page.clock.runFor(500); }
  assert.equal(await cls("dkmv"), true, "moving: the pointer goes back to rest");
  assert.equal(await cls("dkpz"), false, "scrolling ends the nudge: the pointer rests until the next pause");
  assert.equal(await cls("dksc"), false, "1.5 s into a scroll nothing has faded yet");
  for (let i = 0; i < 3; i++) { await nudge(); await page.clock.runFor(500); }
  assert.equal(await cls("dksc"), true, "after 3 s of scrolling the sparks wait");
  assert.equal(await cls("dkon"), true, "the star itself stays");
  await page.clock.runFor(1500); // the finger lifts: back to normal after the pause
  assert.equal(await cls("dkmv"), false);
  assert.equal(await cls("dkpz"), true, "the pause starts the nudge again");
  assert.equal(await page.$eval(".dock-arrow", (e) => e.getAttribute("style") || ""), "", "no leftover inline state after the glide back");
  await ctx.close();
});


test("Sundays: no countdown, a light ember-and-sparks strip with short messages that pop in and out (Lagos time)", async () => {
  for (const [time, sunday] of [["2026-12-27T11:10:56Z", true], ["2026-12-27T23:30:00Z", false], ["2026-12-26T23:30:00Z", true], ["2026-12-23T11:10:56Z", false]]) {
    const a = await open({ viewport: { width: 360, height: 740 }, path: "/serum-two-badged", tweak: (p) => p.clock.setFixedTime(new Date(time)) });
    const { page } = a;
    await page.waitForLoadState("load");
    await page.waitForTimeout(900);
    await page.evaluate(() => scrollTo(0, 99999));
    await page.waitForTimeout(400);
    await page.evaluate(() => scrollBy(0, -1));
    await page.waitForTimeout(300);
    await page.evaluate(() => document.querySelector(".dkcut").scrollIntoView());
    await page.waitForTimeout(700);
    const r = await page.evaluate(() => { const c = document.querySelector(".dkcut"); const m = c.querySelector(".snmsg"); return { sun: c.classList.contains("dkcut--sun"), text: (m ? m.textContent : "") + "|" + c.querySelector(".dktxt").textContent, stars: c.querySelectorAll(".sns").length, starVis: c.querySelector(".sns") ? getComputedStyle(c.querySelector(".sns")).visibility : "", h: Math.round(c.getBoundingClientRect().height), anim: m ? getComputedStyle(m).animationName : "" }; });
    if (sunday) {
      assert.equal(r.sun, true, time + ": Sunday strip");
      assert.doesNotMatch(r.text, /within|\d\ds/, "no countdown digits on a Sunday");
      assert.match(r.text, /Sunday blessings|Free delivery|\d+% discount/);
      assert.equal(r.stars, 9, "nine sparks are built");
      assert.equal(r.starVis, "visible", "the sparks are not hidden by another effect's stylesheet");
      assert.equal(r.anim, "snpop", "the message pops");
      assert.ok(r.h >= 60, "room for two lines, so nothing moves when a message changes");
    } else {
      assert.equal(r.sun, false, time + ": a normal day keeps its countdown");
      assert.match(r.text, /Order within|Order now for delivery tomorrow/);
      assert.equal(r.stars, 0, "no Sunday parts are built on a normal day");
    }
    assert.deepEqual(await page.evaluate(() => window.__v), [], "no CSP violation");
    assert.deepEqual(a.log.console.filter((c) => c.type === "error" || c.type === "pageerror"), []);
    await a.ctx.close();
  }
  // reduced motion: the words stay, nothing flies
  const b = await open({ viewport: { width: 360, height: 740 }, path: "/serum-two-badged", tweak: async (p) => { await p.clock.setFixedTime(new Date("2026-12-27T11:10:56Z")); await p.emulateMedia({ reducedMotion: "reduce" }); } });
  await b.page.waitForLoadState("load"); await b.page.waitForTimeout(900);
  await b.page.evaluate(() => scrollTo(0, 99999)); await b.page.waitForTimeout(400); await b.page.evaluate(() => scrollBy(0, -1)); await b.page.waitForTimeout(300);
  const rm = await b.page.evaluate(() => { const m = document.querySelector(".snmsg"); return m ? [getComputedStyle(m).opacity, getComputedStyle(document.querySelector(".snfx")).display] : null; });
  assert.deepEqual(rm, ["1", "none"], "reduced motion: message visible, sparks off");
  await b.ctx.close();
});

// ---- Offer-strip effects (admin-chosen; only the active effect's stylesheet is fetched) ----
const SUN = "2026-12-27T11:10:56Z", SAT_EVE = "2026-12-26T15:30:00Z", SAT_AM = "2026-12-26T09:00:00Z", MON = "2026-12-28T11:10:56Z";
async function stripAt(path, time, { reduced = false, wait = 1200 } = {}) {
  const a = await open({ viewport: { width: 360, height: 740 }, path, tweak: async (p) => { await p.clock.setFixedTime(new Date(time)); if (reduced) await p.emulateMedia({ reducedMotion: "reduce" }); } });
  const { page } = a;
  await page.waitForLoadState("load"); await page.waitForTimeout(900);
  await page.evaluate(() => scrollTo(0, 99999)); await page.waitForTimeout(400);
  await page.evaluate(() => scrollBy(0, -1)); await page.waitForTimeout(300);
  await page.evaluate(() => { const c = document.querySelector(".dkcut"); if (c) c.scrollIntoView(); });
  await page.waitForTimeout(wait);
  const r = await page.evaluate(() => {
    const c = document.querySelector(".dkcut"); const vis = Boolean(c) && getComputedStyle(c).display !== "none";
    const sheets = [...document.styleSheets].map((s) => s.href || "").filter((h) => /fxeff-/.test(h)).map((h) => /fxeff-([a-z0-9-]+)\./.exec(h)[1]);
    return { vis, text: vis ? c.textContent : "", sheets, parts: vis ? [...c.querySelectorAll(".snfx > *")].map((n) => n.className) : [], msg: vis && c.querySelector(".snmsg b") ? getComputedStyle(c.querySelector(".snmsg b")).textShadow : "" };
  });
  return { a, r };
}

test("Offer strip effects: each effect ships alone, with its own parts, dark text outline and no CSP violation (Sunday)", async () => {
  for (const e of EFFECTS) {
    const { a, r } = await stripAt("/serum-fx-" + e.id, SUN);
    assert.equal(r.vis, true, e.id + ": strip shows on a Sunday");
    assert.deepEqual(r.sheets, [e.id], e.id + ": only the active effect's stylesheet is fetched");
    assert.equal(r.parts.length, e.parts.reduce((n, p) => n + p[1], 0), e.id + ": parts built from the registry");
    assert.match(r.text, /Sunday blessings|Free delivery|\d+% discount/, e.id + ": default messages");
    assert.doesNotMatch(r.text, /tomorrow|within|\d\ds/, e.id + ": no delivery promise or countdown on a Sunday");
    assert.match(r.msg, /rgb\(26, 10, 0\)/, e.id + ": dark text outline");
    assert.deepEqual(await a.page.evaluate(() => window.__v), [], e.id + ": no CSP violation");
    assert.deepEqual(a.log.console.filter((c) => c.type === "error" || c.type === "pageerror"), []);
    await a.ctx.close();
  }
});

test("Offer strip: Saturday evening shows only the promo messages (no 'tomorrow'); Saturday morning and Monday keep the countdown", async () => {
  for (let i = 0; i < 3; i++) { // random message each time: none of them may promise tomorrow
    const { a, r } = await stripAt("/serum-fx-thunder-v1", SAT_EVE, { wait: 600 });
    assert.equal(r.vis, true); assert.deepEqual(r.sheets, ["thunder-v1"]);
    assert.doesNotMatch(r.text, /tomorrow|within|\d\ds/, "Saturday evening: no delivery-tomorrow promise");
    assert.doesNotMatch(r.text, /Sunday blessings/, "the Sunday-only message does not show on Saturday");
    await a.ctx.close();
  }
  for (const t of [SAT_AM, MON]) {
    const { a, r } = await stripAt("/serum-fx-thunder-v1", t, { wait: 600 });
    assert.match(r.text, /Order within|Order now for delivery tomorrow/, t + ": countdown");
    assert.deepEqual(r.sheets, [], t + ": no effect stylesheet is fetched on a countdown day");
    await a.ctx.close();
  }
});

test("Offer strip: admin texts are used, a switched-off text is not, none means no strip on promo days", async () => {
  const { a, r } = await stripAt("/serum-fx-custom", SUN, { wait: 800 });
  assert.match(r.text, /Only \d+% off/, "custom text with the discount filled in");
  assert.doesNotMatch(r.text, /Hidden one|Free delivery|Sunday blessings/);
  assert.equal(await a.page.evaluate(() => (JSON.parse(document.getElementById("fx-data").textContent).texts || []).length), 1, "only enabled texts are shipped");
  await a.ctx.close();
  const n = await stripAt("/serum-fx-none", SUN, { wait: 500 });
  assert.equal(n.r.vis, false, "no effect chosen: no strip on a Sunday");
  assert.deepEqual(n.r.sheets, []);
  await n.a.ctx.close();
  const rm = await stripAt("/serum-fx-thunder-v1", SUN, { reduced: true, wait: 500 });
  assert.equal(rm.r.vis, true); assert.match(rm.r.text, /\w/, "reduced motion: the words stay");
  await rm.a.ctx.close();
});

test("Offer strip test mode: ?fxtest/?fxday plays the chosen effect as that day, for that visitor only", async () => {
  const run = async (query, wait = 1000) => {
    const a = await open({ viewport: { width: 360, height: 740 }, path: "/serum-fx-none" + query });
    await a.page.waitForLoadState("load"); await a.page.waitForTimeout(1500);
    await a.page.evaluate(() => { const c = document.querySelector(".dkcut"); if (c) c.scrollIntoView(); });
    await a.page.waitForTimeout(wait);
    const r = await a.page.evaluate(() => { const c = document.querySelector(".dkcut"); return { vis: Boolean(c) && getComputedStyle(c).display !== "none", text: c ? c.textContent : "", tag: (document.querySelector(".sntest") || {}).textContent || "", sheets: [...document.styleSheets].map((s) => s.href || "").filter((h) => /fxeff-/.test(h)) }; });
    return { a, r };
  };
  const words = encodeURIComponent(JSON.stringify([["Test word", "if you order now", "any"]]));
  for (const day of ["sat", "sun"]) {
    const { a, r } = await run(`?fxtest=thunder-v1&fxday=${day}&fxt=${words}`);
    assert.equal(r.vis, true, day + ": strip shows even though the page has no effect chosen");
    assert.match(r.text, /Test word/); assert.doesNotMatch(r.text, /tomorrow|within/);
    assert.match(r.tag, /Test: thunder-v1/); assert.equal(r.sheets.length, 1); assert.match(r.sheets[0], /fxeff-thunder-v1/);
    assert.deepEqual(await a.page.evaluate(() => window.__v), [], "no CSP violation");
    await a.ctx.close();
  }
  const m = await run("?fxtest=thunder-v1&fxday=mon");
  assert.match(m.r.text, /Order within|Order now for delivery tomorrow/, "Monday test: the normal countdown");
  assert.deepEqual(m.r.sheets, []); await m.a.ctx.close();
  const bad = await run("?fxtest=nope&fxday=sun", 500);
  assert.equal(bad.r.tag, "", "an unknown effect id is ignored"); await bad.a.ctx.close();
});

test("Offer strip placeholder: the form never moves when the strip arrives, and the placeholder becomes the strip", async () => {
  const a = await open({ viewport: { width: 360, height: 740 }, path: "/serum-fx-embers-v1", tweak: async (p) => { await p.clock.setFixedTime(new Date("2026-12-23T11:10:56Z")); } });
  const { page } = a;
  const y = () => page.evaluate(() => Math.round(document.getElementById("order-form").getBoundingClientRect().top + scrollY));
  assert.equal(await page.evaluate(() => document.querySelectorAll(".dkpre, .dkcut").length), 1, "one strip element from the first paint");
  const first = await y();
  await page.waitForFunction(() => document.querySelector(".dkcut .dktxt")?.textContent.length > 5, null, { timeout: 8000 });
  assert.equal(await y(), first, "the form did not move when the script filled the strip");
  assert.equal(await page.evaluate(() => document.querySelectorAll(".dkpre").length), 0, "the placeholder was adopted, not duplicated");
  assert.equal(await page.evaluate(() => document.querySelectorAll(".dkcut").length), 1);
  await a.ctx.close();
  const n = await open({ viewport: { width: 360, height: 740 }, path: "/serum-fx-none", tweak: async (p) => { await p.clock.setFixedTime(new Date(SUN)); } });
  await n.page.waitForTimeout(2500);
  assert.equal(await n.page.evaluate(() => document.querySelectorAll(".dkpre, .dkcut:not(.dkoff)").length), 0, "no effect chosen on a promo day: the placeholder is removed");
  await n.ctx.close();
});

test("Animations only run in view: the offer strip stops off screen and plays again when seen", async () => {
  const a = await open({ viewport: { width: 360, height: 740 }, path: "/serum-fx-thunder-v1", tweak: async (p) => { await p.clock.setFixedTime(new Date(SUN)); } });
  const { page } = a;
  await page.waitForLoadState("load"); await page.waitForTimeout(1500);
  const run = () => page.evaluate(() => document.querySelector(".dkcut").classList.contains("snrun"));
  await page.evaluate(() => document.querySelector(".dkcut").scrollIntoView({ block: "center" })); await page.waitForTimeout(1200);
  assert.equal(await run(), true, "playing while on screen");
  await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(1500);
  assert.equal(await run(), false, "stopped once it left the screen");
  await page.evaluate(() => document.querySelector(".dkcut").scrollIntoView({ block: "center" })); await page.waitForTimeout(1500);
  assert.equal(await run(), true, "plays again when seen");
  await page.evaluate(() => { Object.defineProperty(document, "hidden", { value: true, configurable: true }); document.dispatchEvent(new Event("visibilitychange")); }); await page.waitForTimeout(1300);
  assert.equal(await run(), false, "and stops when the tab is hidden");
  await a.ctx.close();
});

test("Bottom button star on a page whose savings come from the packages' own quantity discounts (the real Glow Serum shape)", async () => {
  const a = await open({ viewport: { width: 390, height: 800 }, mobile: true, path: "/serum-tiers-only" });
  const { page } = a;
  await page.waitForLoadState("load"); await page.waitForTimeout(5000);
  assert.equal(await page.$eval(".order-dock", (e) => e.getAttribute("data-off")), "25", "the biggest quantity discount is the star's number");
  await page.evaluate(() => { document.body.classList.add("stick-on"); window.scrollTo(0, 600); }); await page.waitForTimeout(300); await page.evaluate(() => scrollBy(0, 3));
  await page.waitForTimeout(4500);
  assert.equal(await page.$eval(".order-dock", (e) => e.classList.contains("dkon")), true, "the star shows");
  const box = await page.$eval(".order-dock .dkw", (e) => { const r = e.getBoundingClientRect(); return [r.width, getComputedStyle(e).opacity]; });
  assert.ok(box[0] > 80 && Number(box[1]) > 0.9, "and it is really visible: " + box.join(" / "));
  assert.match(await page.$eval(".order-dock .dkw", (e) => e.textContent), /25%/);
  await a.ctx.close();
});
