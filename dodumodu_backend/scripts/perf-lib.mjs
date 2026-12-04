// Shared by perf-measure.mjs and perf-failures.mjs: assembles ONE published product page exactly like the build does and serves it
// (gzip, like production) from a local server whose behaviour a scenario can override per request through `hooks.handle`.
import http from "node:http";
import { gzipSync } from "node:zlib";
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { extractPageParts, buildCsp, inlineScriptHashes } from "./build-site.mjs";
import { renderProduct } from "../build/render-product.mjs";

export const require = createRequire(import.meta.url);
export const { chromium } = require("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, "../../dodumodu_site/dist");
if (!existsSync(DIST)) throw new Error("build the site first (cd ../dodumodu_site && npm run build)");
const JS = readdirSync(DIST).find((f) => /^site\..*\.min\.js$/.test(f));
const CSS = readdirSync(DIST).find((f) => /^site\..*\.min\.css$/.test(f));
const SOURCE = readFileSync(join(DIST, "../products/glow-serum/index.html"), "utf8").replace("</head>", '<script>window.API_BASE="";window.IMAGE_DELIVERY_BASE="/media"</script></head>');
const parts = extractPageParts(SOURCE);
const snapshot = {
  publishRef: "pub_0123456789abcdef0123", slug: "serum-two",
  product: { id: 7, slug: "serum-two", name: "Radiance Glow Serum", description: "A gentle brightening serum", price: 1500000, packageOptions: [] },
  page: { benefits: [{ icon: "shield", title: "Gentle", body: "For daily use" }, { icon: "shield", title: "Brightening", body: "Visible glow" }], faq: [{ q: "Is it safe?", a: "Yes" }], howToUse: [{ title: "Apply", body: "Twice daily" }] },
  images: [{ r2Key: "uploads/hero.webp", altText: "hero" }, { r2Key: "uploads/g1.webp", altText: "g1" }, { r2Key: "uploads/g2.webp", altText: "g2" }],
  testimonials: Array.from({ length: 6 }, (_, i) => ({ r2Key: i % 2 ? "uploads/t1.webp" : null, title: `Customer ${i}`, description: `Said ${i}`, kind: "review" })),
  deliveryOptions: [], discountTiers: [], maxOrderQuantity: 20, paymentRules: { codStates: ["Lagos"], codBulkThreshold: 5 }, freeDeliveryStates: ["Lagos", "Ogun"],
};
const css = readFileSync(join(DIST, CSS), "utf8");
const probe = renderProduct(snapshot, { css, jsPath: `/${JS}`, csp: "", buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", imageMode: "derivative", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts });
const styleHashes = [...probe.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].filter((m) => m[1].trim()).map((m) => `'sha256-${require("node:crypto").createHash("sha256").update(m[1]).digest("base64")}'`);
const csp = buildCsp({ scriptHashes: inlineScriptHashes(parts.runtimeConfig + parts.inlineScripts), styleHashes, turnstile: true });
const HTML = gzipSync(renderProduct(snapshot, { css, jsPath: `/${JS}`, csp, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", imageMode: "derivative", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts }), { level: 9 });
const JSGZ = gzipSync(readFileSync(join(DIST, JS)), { level: 9 });


export function startServer({ images, handle } = {}) {
  const server = http.createServer((req, res) => {
    if (handle && handle(req, res)) return;
    const u = req.url.split("?")[0];
    if (u === "/p/") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-encoding": "gzip" }).end(HTML);
    else if (u === `/${JS}`) res.writeHead(200, { "content-type": "text/javascript", "content-encoding": "gzip" }).end(JSGZ);
    else if (u.startsWith("/media/uploads/")) {
      const f = join(images, u.split("/").pop());
      existsSync(f) ? res.writeHead(200, { "content-type": "image/webp" }).end(readFileSync(f)) : res.writeHead(404).end();
    } else if (u === "/client-error") res.writeHead(204).end();
    else res.writeHead(404).end();
  }).listen(0);
  return { server, base: `http://localhost:${server.address().port}`, JS, jsGz: JSGZ };
}
