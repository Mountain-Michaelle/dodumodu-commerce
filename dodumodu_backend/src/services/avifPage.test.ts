import { test } from "node:test";
import assert from "node:assert/strict";
import { avifPage, avifTwin, parseAvifMode, markNoindex, assertAvifShips } from "./avifPage";
// @ts-expect-error plain .mjs renderer
import { renderProduct } from "../../build/render-product.mjs";

const all = () => true;
const snapshot = {
  publishRef: "pub_0123456789abcdef0123", slug: "serum-two",
  product: { id: 7, slug: "serum-two", name: "Serum Two", description: "d", price: 1500000, packageOptions: [{ id: "a", label: "One" }, { id: "b", label: "Two" }] },
  page: { benefits: [], faq: [], howToUse: [] },
  images: [{ r2Key: "uploads/g0.webp", altText: "hero" }, { r2Key: "uploads/g1.webp", altText: "two" }],
  testimonials: [{ r2Key: "uploads/t0.webp", title: "Ada", description: "good", kind: "review" }],
  deliveryOptions: [], discountTiers: [], maxOrderQuantity: 20, paymentRules: {}, freeDeliveryStates: [],
};
const html = renderProduct(snapshot, { css: "", jsPath: "/site.js", siteUrl: "https://shop.example.com", deliveryBase: "/media", imageMode: "derivative" }) as string;

test("IMAGE_AVIF: off (also unset/blank), ab, on; anything else is refused", () => {
  assert.equal(parseAvifMode(undefined), "off"); assert.equal(parseAvifMode(" "), "off"); assert.equal(parseAvifMode("AB"), "ab"); assert.equal(parseAvifMode("on"), "on");
  assert.equal(parseAvifMode(undefined, "ab"), "ab", "the build's temporary default"); assert.equal(parseAvifMode("off", "ab"), "off", "an explicit off beats the default");
  assert.throws(() => parseAvifMode("yes"), /IMAGE_AVIF must be off, ab or on/);
});

test("a twin is named only for one of our own photos, and only when its file ships", () => {
  assert.equal(avifTwin("/media/uploads/a.w640.webp", all), "/media/uploads/a.w640.avif");
  assert.equal(avifTwin("https://shop.example.com/media/uploads/a.jpg", all), "https://shop.example.com/media/uploads/a.avif");
  assert.equal(avifTwin("https://other.example.com/x/a.webp", all), null, "not a /media photo");
  assert.equal(avifTwin("/media/uploads/a.w640.webp", () => false), null, "no file, no name");
});

test("every photo with twins becomes <picture>: AVIF <source> first, the same <img> after it, so a browser without AVIF loads the WebP as before", () => {
  const r = avifPage(html, all, { hero: true });
  assert.ok(r.images >= 3, "carousel photos and the review photo");
  assert.match(r.html, /<picture><source type="image\/avif" srcset="[^"]*\.w\d+\.avif \d+w[^"]*"[^>]*><img [^>]*src="[^"]*g0[^"]*\.webp"/, "hero: real srcset, untouched <img>");
  assert.ok(!/<img[^>]*\.avif/.test(r.html), "no <img> ever points at an AVIF directly");
  assert.equal(r.html.replace(/<picture><source [^>]*>/g, "").replace(/<\/picture>/g, ""), html.replace(/<link rel="preload"[^>]*>/, (m) => r.html.match(/<link rel="preload"[^>]*>/)?.[0] ?? m), "removing the wrappers gives back the original page (apart from the preload)");
});

test("HELD photos (data-src) get a HELD source (data-srcset); a real srcset would fetch them at once", () => {
  const r = avifPage(html, all, { hero: true });
  const held = [...r.html.matchAll(/<picture><source([^>]*)><img([^>]*)>/g)].filter((m) => /data-src=/.test(m[2]));
  assert.ok(held.length >= 2, "later carousel photo and review photo are held");
  for (const m of held) { assert.match(m[1], /data-srcset="/); assert.ok(!/ srcset="/.test(m[1]), "source of a held photo has no live srcset"); }
});

test("the hero preload names the AVIF and carries type=image/avif, so a browser without AVIF does not download it", () => {
  const r = avifPage(html, all, { hero: true });
  const pre = r.html.match(/<link rel="preload"[^>]*>/)![0];
  assert.match(pre, /type="image\/avif"/); assert.match(pre, /href="[^"]*\.avif"/); assert.match(pre, /imagesrcset="[^"]*\.avif \d+w/); assert.equal(r.preloads, 1);
});

test("candidates without a twin are dropped; a photo with no twin at all stays exactly as it was", () => {
  const some = (p: string) => /w640\.avif$/.test(p) && /g0/.test(p);
  const r = avifPage(html, some, { hero: true });
  const src = r.html.match(/<picture><source type="image\/avif" srcset="([^"]*)"/)![1];
  assert.match(src, /g0.*w640\.avif/); assert.ok(!/w320|w960/.test(src), "only the candidate that has a twin is listed");
  assert.equal(r.images, 1, "g1 and the review photo have no twin: untouched");
  assert.equal(avifPage(html, () => false, { hero: true }).html, html, "no twins: the page is byte-identical");
});

test("applying it twice changes nothing more", () => {
  const once = avifPage(html, all, { hero: true }).html;
  assert.equal(avifPage(once, all, { hero: true }).html, once);
});

test("a missing file is caught at build time; the AVIF copy is marked noindex", () => {
  assert.throws(() => assertAvifShips(["/media/uploads/a.avif"], () => false, "page x"), /not shipped/);
  assert.doesNotThrow(() => assertAvifShips(["https://shop.example.com/media/uploads/a.avif"], (p) => p === "/media/uploads/a.avif", "page x"));
  assert.match(markNoindex(html), /<meta name="robots" content="noindex, follow">/);
  assert.throws(() => markNoindex("<html></html>"), /no robots <meta>/);
});

test("by default the first-screen photo and its preload stay WebP (a phone decodes AVIF slower: a blank box before the hero); later photos are AVIF", () => {
  const r = avifPage(html, all);
  assert.ok(!/<link rel="preload"[^>]*avif/.test(r.html), "preload untouched");
  const slides = r.html.split('<div class="carousel-slide">').slice(1);
  assert.ok(!/<picture>/.test(slides[0]) && /<img src="[^"]*g0/.test(slides[0]), "hero is a plain <img>");
  assert.ok(slides.slice(1).every((x) => /<picture><source type="image\/avif" data-srcset/.test(x)), "later photos are AVIF");
  assert.equal(r.preloads, 0);
});
