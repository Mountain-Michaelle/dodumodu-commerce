// Real-browser check of the cart journey on a phone-sized screen, under the pages' real Content-Security-Policy:
// add from a card -> header count -> cart page (server-quoted lines with thumbnails) -> quantity / package / remove -> delivery form
// validation -> payment hand-off -> thank-you page (pending, then confirmed, then the cart is cleared).
// The API is a stand-in that prices like the real one (the real pricing, one-payment checkout and settlement are proven against a
// database in src/services/cartService.db.spec.ts); what is proven HERE is that the pages, their CSP and their scripts work together.
// Run: node --import tsx --test src/storefront-ui/cart.browser.spec.mjs   (needs `npm run build` in dodumodu_site first)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderHome } from "../../build/render-home.mjs";
import { renderCartPages } from "../../build/render-cart.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const DIST = join(dirname(fileURLToPath(import.meta.url)), "../../../dodumodu_site/dist");
const read = (f) => readFileSync(join(DIST, f), "utf8");
const HOME = read("home/frame.html"), CART = read("cart/frame.html");
const HOME_CSS = HOME.match(/<link rel="stylesheet" href="\/([^"]+)">/)[1], HOME_JS = HOME.match(/<script src="\/([^"]+)"/)[1];
const CART_CSS = CART.match(/<link rel="stylesheet" href="\/([^"]+)">/)[1], CART_JS = CART.match(/<script src="\/([^"]+)"/)[1];
const SPRITE = read("products/glow-serum/index.html").match(/<svg class="dm-defs"[\s\S]*?<\/svg>/)?.[0] ?? '<svg class="dm-defs" width="0" height="0" aria-hidden="true"></svg>';
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const CATALOG = {
  "glow-serum": { name: "Glow Serum", packages: [{ id: "p1", label: "1 bottle", price: 1000000 }, { id: "p2", label: "2 bottles", price: 1800000 }] },
  "night-cream": { name: "Night Cream", packages: [] , price: 750000 },
};
const rows = Object.entries(CATALOG).map(([slug, p]) => ({ slug, name: p.name, price: p.price ?? 1000000, snapshot: { product: { slug, name: p.name, price: p.price ?? 1000000, packageOptions: p.packages.map((x) => ({ id: x.id, label: x.label, quantity: 1, price: x.price })) }, page: {}, images: [{ r2Key: "uploads/a.jpg", altText: p.name, width: 800, height: 800 }] } }));
const homePage = renderHome(HOME, rows, { css: read(HOME_CSS), sprite: SPRITE, deliveryBase: "/media", imageMode: "transform", siteUrl: "http://localhost", flagshipSlug: "glow-serum" });
const cartPages = renderCartPages(CART, rows, { css: read(CART_CSS), sprite: SPRITE, deliveryBase: "/media", imageMode: "transform", apiBase: "", turnstileSiteKey: "", flagshipSlug: "glow-serum" });

let paid = false, checkoutBodies = [], server, base, browser;
function quote(items) {
  const lines = items.map((i) => {
    const p = CATALOG[i.slug];
    if (!p) return { slug: i.slug, packageId: i.packageId ?? "", quantity: i.quantity, available: false };
    const pkg = p.packages.length ? (p.packages.find((x) => x.id === i.packageId) ?? p.packages[0]) : null;
    const unit = pkg ? pkg.price : p.price;
    const subtotal = unit * i.quantity, discountAmount = i.quantity >= 3 ? Math.round(subtotal * 0.1) : 0;
    return { slug: i.slug, packageId: pkg?.id ?? "", quantity: i.quantity, available: true, name: p.name, href: `/${i.slug}/`, image: { key: "uploads/a.jpg" }, packageLabel: pkg?.label ?? "", packages: p.packages, subtotal, discountAmount, amount: subtotal - discountAmount };
  });
  const ok = lines.filter((l) => l.available);
  return { lines, subtotal: ok.reduce((n, l) => n + l.subtotal, 0), discountAmount: ok.reduce((n, l) => n + l.discountAmount, 0), total: ok.reduce((n, l) => n + l.amount, 0), currency: "NGN", allAvailable: ok.length === lines.length };
}
const body = (req) => new Promise((r) => { let s = ""; req.on("data", (c) => (s += c)); req.on("end", () => r(s ? JSON.parse(s) : null)); });
before(async () => {
  server = http.createServer(async (req, res) => {
    const u = req.url.split("?")[0];
    const html = (h, csp) => res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": csp }).end(h);
    const json = (code, o) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
    if (u === "/") html(homePage.html, homePage.csp);
    else if (u === "/cart/") html(cartPages.cart.html, cartPages.cart.csp);
    else if (u === "/cart/thank-you/") html(cartPages.done.html, cartPages.done.csp);
    else if (u === `/${HOME_JS}`) res.writeHead(200, { "content-type": "text/javascript" }).end(read(HOME_JS));
    else if (u === `/${CART_JS}`) res.writeHead(200, { "content-type": "text/javascript" }).end(read(CART_JS));
    else if (u.startsWith("/media/")) res.writeHead(200, { "content-type": "image/png" }).end(PNG);
    else if (u === "/api/cart/quote") json(200, quote((await body(req)).items));
    else if (u === "/api/cart/checkout") { const b = await body(req); checkoutBodies.push(b); json(200, { reference: "ddmc-0123456789abcde", checkoutUrl: `${base}/pay-stub`, amount: quote(b.items).total }); }
    else if (u === "/pay-stub") html("<!doctype html><title>Paystack</title><p>pay</p>", "default-src 'none'");
    else if (u.startsWith("/api/cart/status/")) json(200, { reference: "ddmc-0123456789abcde", state: paid ? "success" : "pending", amount: 1000000, currency: "NGN", deliveryDate: "tomorrow", items: [{ name: "Glow Serum", href: "/glow-serum/", image: { key: "uploads/a.jpg" }, packageLabel: "1 bottle", quantity: 1, amount: 1000000, reference: "x" }] });
    else res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

async function open(width = 390) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(String(e)));
  return { ctx, page, problems };
}
const count = (page) => page.evaluate(() => { const e = document.querySelector("[data-cart-count]"); return e && !e.hidden ? e.textContent : ""; });

test("adding from a card fills the header count and the cart, and survives a reload", async () => {
  const { ctx, page, problems } = await open();
  await page.goto(base + "/");
  assert.equal(await count(page), "");
  const btn = page.locator('[data-cart-add="glow-serum"]');
  const box = await btn.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44, "tap target is at least 44px");
  await page.evaluate(() => document.querySelector('[data-cart-add="glow-serum"]').click());
  await page.evaluate(() => document.querySelector('[data-cart-add="glow-serum"]').click());
  assert.equal(await count(page), "1", "adding the same product again does nothing");
  assert.match(await page.locator("[data-cart-toast]").innerText(), /already in your cart/);
  await page.evaluate(() => document.querySelector('[data-cart-add="night-cream"]').click());
  assert.equal(await count(page), "2");
  assert.match(await page.locator("[data-cart-toast]").innerText(), /added to cart/);
  await page.reload();
  assert.equal(await count(page), "2", "the cart is remembered");
  assert.equal(await page.evaluate(() => document.querySelector(".hd-cart").getAttribute("aria-label")), "Cart, 2 items");
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("the cart page shows server-priced lines with thumbnails and edits them", async () => {
  const { ctx, page, problems } = await open();
  await page.goto(base + "/");
  await page.evaluate(() => { document.querySelector('[data-cart-add="glow-serum"]').click(); document.querySelector('[data-cart-add="night-cream"]').click(); });
  await page.goto(base + "/cart/");
  await page.waitForSelector(".line");
  assert.equal(await page.locator(".line").count(), 2);
  assert.equal(await page.locator(".line img.thumb").count(), 2, "every line has a thumbnail");
  assert.match(await page.locator(".sum-row.total").innerText(), /₦17,500/);
  await page.setViewportSize({ width: 320, height: 700 });
  await page.evaluate(() => { const o = document.querySelector(".pkg option"); o.textContent = "12 bottles - extra long package label for narrow phones - ₦123,456"; });
  const over = await page.evaluate(() => { const l = document.querySelector(".line").getBoundingClientRect(), p = document.querySelector(".pkg").getBoundingClientRect(); return { inside: p.right <= l.right + 0.5, page: document.documentElement.scrollWidth <= innerWidth }; });
  assert.deepEqual(over, { inside: true, page: true }, "the package select stays inside its box at 320px");
  await page.setViewportSize({ width: 390, height: 844 });
  // quantity: 3 of the night cream triggers the stand-in discount, and the total follows the server
  await page.evaluate(() => { const b = [...document.querySelectorAll(".line")][1].querySelector('.q-btn[aria-label^="Increase"]'); b.click(); });
  await page.evaluate(() => { const b = [...document.querySelectorAll(".line")][1].querySelector('.q-btn[aria-label^="Increase"]'); b.click(); });
  await page.waitForFunction(() => /Discount/.test(document.querySelector(".sum")?.innerText || ""));
  assert.match(await page.locator(".sum").innerText(), /−₦2,250/);
  // package change
  await page.evaluate(() => { const s = document.querySelector("select.pkg"); s.value = "p2"; s.dispatchEvent(new Event("change", { bubbles: true })); });
  await page.waitForFunction(() => /₦18,000/.test(document.querySelector(".line")?.innerText || ""));
  // remove
  await page.evaluate(() => document.querySelectorAll(".line-x")[1].click());
  await page.waitForFunction(() => document.querySelectorAll(".line").length === 1);
  await page.evaluate(() => document.querySelector(".line-x").click());
  await page.waitForSelector(".empty");
  assert.match(await page.locator(".empty").innerText(), /Your cart is empty/);
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("checkout validates the form, sends only slug/package/quantity, and hands over to the payment page", async () => {
  const { ctx, page, problems } = await open();
  checkoutBodies = [];
  await page.goto(base + "/");
  await page.evaluate(() => document.querySelector('[data-cart-add="glow-serum"]').click());
  await page.goto(base + "/cart/");
  await page.waitForSelector("form.ck");
  await page.evaluate(() => document.querySelector("form.ck .pay").click());
  assert.equal(checkoutBodies.length, 0, "an empty form sends nothing");
  assert.match(await page.locator("#f-customerName-err").innerText(), /full name/);
  await page.evaluate(() => {
    const set = (id, v) => { const e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); };
    set("f-customerName", "Ada Obi"); set("f-phone", "0803 123 4567"); set("f-address", "12 Test Road, Ikeja"); set("f-state", "Lagos"); set("f-day", "tomorrow");
    document.querySelector("form.ck .pay").click();
  });
  await page.waitForURL("**/pay-stub");
  assert.equal(checkoutBodies.length, 1);
  const sent = checkoutBodies[0];
  assert.deepEqual(sent.items, [{ slug: "glow-serum", quantity: 1, packageId: "p1" }]);
  assert.equal(sent.phone, "08031234567");
  assert.match(sent.idempotencyKey, /^[0-9a-f-]{36}$/);
  assert.equal("amount" in sent || "total" in sent || "price" in sent, false, "no money figure ever leaves the browser");
  assert.deepEqual(problems.filter((p) => !/pay-stub/.test(p)), []);
  await ctx.close();
});

test("the thank-you page waits while pending, then confirms and empties the cart", async () => {
  const { ctx, page, problems } = await open();
  paid = false;
  await page.goto(base + "/");
  await page.evaluate(() => document.querySelector('[data-cart-add="glow-serum"]').click());
  await page.goto(base + "/cart/thank-you/?reference=ddmc-0123456789abcde");
  await page.waitForSelector(".done.wait");
  assert.match(await page.locator("h1").innerText(), /Confirming/);
  assert.equal(await page.evaluate(() => localStorage.getItem("dm.cart.v1") !== null), true, "the cart is kept until the payment is confirmed");
  paid = true;
  await page.waitForSelector(".done.ok", { timeout: 8000 });
  assert.match(await page.locator("h1").innerText(), /Thank you/);
  assert.equal(await page.locator(".done img.thumb").count(), 1);
  assert.equal(await count(page), "");
  assert.equal(JSON.parse(await page.evaluate(() => localStorage.getItem("dm.cart.v1"))).items.length, 0);
  await page.goto(base + "/cart/thank-you/?reference=bad");
  await page.waitForURL("**/cart/");
  assert.deepEqual(problems, []);
  await ctx.close();
});

test("desktop: the cart link sits at the right end of the header and the summary is a side column", async () => {
  const { ctx, page } = await open(1280);
  await page.goto(base + "/");
  await page.evaluate(() => document.querySelector('[data-cart-add="glow-serum"]').click());
  const link = await page.locator(".hd-cart").boundingBox();
  const cta = await page.locator(".hd-cta").boundingBox();
  assert.ok(link.x > cta.x, "cart is to the right of Shop now");
  const row = await page.locator(".hd-in").boundingBox();
  assert.ok(row.x + row.width - (link.x + link.width) <= 32, "and at the right end of the header row");
  await page.goto(base + "/cart/");
  await page.waitForSelector(".cart-side");
  const side = await page.locator(".cart-side").boundingBox(), main = await page.locator(".cart-main").boundingBox();
  assert.ok(side.x > main.x + main.width - 1, "summary beside the lines");
  assert.equal(await page.locator(".bar").count() ? await page.locator(".bar").isVisible() : false, false, "the sticky bar is for phones");
  await ctx.close();
});
