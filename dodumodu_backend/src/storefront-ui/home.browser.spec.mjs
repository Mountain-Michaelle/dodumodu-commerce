// Real-browser check of the homepage (/): the sticky header, the search, hiding and showing the hero, and the not-found state.
// What it proves, on a phone-sized screen: the header never leaves the top and never changes height or position while scrolling,
// opening the menu moves nothing, a search from ANY scroll position moves the product list into view in ONE smooth motion (never
// a jump or a reversal), the hero going away and coming back moves nothing the visitor can see, and a search with no match shows a
// proper message without shifting the page. Run: node --import tsx --test src/storefront-ui/home.browser.spec.mjs
// (needs `npm run build` in dodumodu_site first).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderHome } from "../../build/render-home.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const DIST = join(dirname(fileURLToPath(import.meta.url)), "../../../dodumodu_site/dist");
const FRAME = readFileSync(join(DIST, "home/frame.html"), "utf8");
const CSSFILE = FRAME.match(/<link rel="stylesheet" href="\/([^"]+)">/)[1];
const JSFILE = FRAME.match(/<script src="\/([^"]+)"/)[1];
const SPRITE = readFileSync(join(DIST, "products/glow-serum/index.html"), "utf8").match(/<svg class="dm-defs"[\s\S]*?<\/svg>/)?.[0] ?? '<svg class="dm-defs" width="0" height="0" aria-hidden="true"><symbol id="dm-logo" viewBox="0 0 10 10"/><symbol id="icon-chevron-left"/><symbol id="icon-chevron-right"/></svg>';
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const NAMES = ["Glow Serum", "Vitamin C Toner", "Night Repair Cream", "Gentle Cleanser", "Daily Sunscreen", "Eye Brightener", "Lip Balm Plus", "Body Butter"];
const row = (name, i) => {
  const slug = name.toLowerCase().replace(/[^a-z]+/g, "-");
  return { slug, name, price: 1000000 + i * 100000, snapshot: { product: { slug, name, price: 1000000 + i * 100000, packageOptions: [] }, page: { ratingValue: "4.8", ratingCount: "120" }, images: [{ r2Key: `uploads/${slug}.png`, altText: "", width: 800, height: 800 }], testimonials: [{ author: "Ada", text: "Lovely product, my skin feels great after two weeks of use." }], paymentRules: { codStates: ["Lagos"] } } };
};
const page0 = renderHome(FRAME, NAMES.map(row), { css: readFileSync(join(DIST, CSSFILE), "utf8"), sprite: SPRITE, deliveryBase: "/media", imageMode: "transform", siteUrl: "http://localhost", flagshipSlug: "glow-serum" });

let server, base, browser;
before(async () => {
  server = http.createServer((req, res) => {
    const u = req.url.split("?")[0];
    if (u === "/") res.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": page0.csp }).end(page0.html);
    else if (u === `/${JSFILE}`) res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(DIST, JSFILE)));
    else if (u.startsWith("/media/")) res.writeHead(200, { "content-type": "image/png" }).end(PNG);
    else res.writeHead(404).end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch();
});
after(async () => { await browser?.close(); server?.close(); });

async function open(width = 390, height = 800) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const problems = [];
  page.on("console", (m) => { if (["error", "warning"].includes(m.type())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(String(e)));
  await page.addInitScript(() => { window.__v = []; document.addEventListener("securitypolicyviolation", (e) => window.__v.push(e.violatedDirective)); });
  await page.goto(base + "/", { waitUntil: "load" });
  // Frame-by-frame probe: where the header and the first product card are, every animation frame, until stopped.
  await page.evaluate(() => {
    window.__s = []; window.__run = true;
    const h = document.querySelector("[data-home-header]"), slot = h.parentElement;
    const card = () => [...document.querySelectorAll("[data-home-product]")].find((x) => !x.hidden);
    (function f() {
      if (!window.__run) return;
      const c = card();
      window.__s.push({ y: Math.round(scrollY), slot: Math.round(slot.getBoundingClientRect().top), hh: h.offsetHeight, card: c ? Math.round(c.getBoundingClientRect().top) : null, hero: document.querySelector("[data-home-hero]").hidden });
      requestAnimationFrame(f);
    })();
  });
  return { ctx, page, problems };
}
const samples = async (page) => page.evaluate(() => { const s = window.__s; window.__s = []; return s; });
const settle = async (page, ms = 1400) => { await page.waitForTimeout(ms); };
// (Playwright's fill() scrolls the box into view on its own, which would move the page; set the value like a person's edit instead.)
const clearBox = (page) => page.evaluate(() => { const i = document.querySelector("[data-home-search]"); i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); });
const type = async (page, text) => { await clearBox(page); await page.focus("[data-home-search]"); await page.keyboard.type(text, { delay: 30 }); };

test("the sticky header never leaves the top, never changes height, and opening the menu moves nothing", async () => {
  const { ctx, page, problems } = await open();
  const alignment = await page.evaluate(() => {
    const menu = document.querySelector(".hd-menu");
    const icon = menu.querySelector("svg").getBoundingClientRect();
    const button = menu.getBoundingClientRect();
    const logo = document.querySelector(".logo").getBoundingClientRect();
    return { iconLeft: icon.left, buttonLeft: button.left, buttonRight: button.right, buttonWidth: button.width, logoLeft: logo.left };
  });
  assert.equal(alignment.iconLeft, alignment.buttonLeft, "the menu glyph aligns with the header's left edge");
  assert.equal(alignment.buttonWidth, 44, "the menu retains its touch target");
  assert.equal(alignment.logoLeft, alignment.buttonRight, "the logo starts directly beside the menu target");
  const heights = new Set();
  for (let y = 0; y <= 4000; y += 250) {
    await page.evaluate((v) => window.scrollTo(0, v), y);
    await page.waitForTimeout(40);
    const r = await page.evaluate(() => { const h = document.querySelector("[data-home-header]"); return { top: Math.round(h.parentElement.getBoundingClientRect().top), h: h.offsetHeight }; });
    assert.equal(r.top, 0, `header pinned at scroll ${y}`);
    heights.add(r.h);
  }
  assert.equal(heights.size, 1, "header height is constant: " + [...heights]);
  await page.evaluate(() => window.scrollTo(0, 1500));
  await page.waitForTimeout(100);
  const before = await page.evaluate(() => ({ y: scrollY, p: document.getElementById("products").getBoundingClientRect().top, h: document.querySelector("[data-home-header]").offsetHeight }));
  const mb = await page.locator(".hd-menu").boundingBox(); // (a plain tap at the button: Playwright's own click() scrolls first)
  await page.mouse.click(mb.x + mb.width / 2, mb.y + mb.height / 2);
  await page.waitForTimeout(150);
  const open1 = await page.evaluate(() => ({ y: scrollY, p: document.getElementById("products").getBoundingClientRect().top, h: document.querySelector("[data-home-header]").offsetHeight, nav: getComputedStyle(document.querySelector(".nav")).display }));
  assert.deepEqual([open1.y, open1.p, open1.h], [before.y, before.p, before.h], "the open menu takes no room: nothing moved");
  assert.equal(open1.nav, "block");
  await page.keyboard.press("Escape");
  assert.equal(await page.getAttribute("[data-home-header]", "data-menu-open"), null, "Escape closes the menu");
  assert.deepEqual(problems, []);
  assert.deepEqual(await page.evaluate(() => window.__v), [], "no CSP violation");
  await ctx.close();
});

test("the search pill keeps the same appearance while its input is focused", async () => {
  const { ctx, page } = await open();
  const appearance = () => page.locator(".hd-search").evaluate((el) => {
    const style = getComputedStyle(el);
    return { borderColor: style.borderColor, borderWidth: style.borderWidth, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth, backgroundColor: style.backgroundColor };
  });
  const before = await appearance();
  await page.focus("[data-home-search]");
  assert.deepEqual(await appearance(), before);
  const inputStyle = await page.locator("[data-home-search]").evaluate((el) => {
    const style = getComputedStyle(el);
    return { borderWidth: style.borderWidth, outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
  });
  assert.deepEqual(inputStyle, { borderWidth: "0px", outlineStyle: "none", outlineWidth: "0px" });
  await ctx.close();
});

test("search from the top: one smooth downward motion, the hero leaves unseen, the results end just under the header", async () => {
  const { ctx, page } = await open();
  await samples(page);
  await type(page, "serum");
  await settle(page);
  const s = await samples(page);
  const cards = s.filter((x) => x.card !== null).map((x) => x.card);
  for (let i = 1; i < cards.length; i += 1) assert.ok(cards[i] <= cards[i - 1] + 1, `the list only ever moves up the screen (frame ${i}: ${cards[i - 1]} -> ${cards[i]})`);
  assert.ok(s.every((x) => x.slot === 0), "header stayed pinned the whole time");
  assert.ok(s.every((x) => x.hh === s[0].hh), "header height never changed");
  const end = await page.evaluate(() => ({ hero: document.querySelector("[data-home-hero]").hidden, h: document.querySelector("[data-home-header]").offsetHeight, head: document.querySelector("#products .sec-head").getBoundingClientRect().top, shown: [...document.querySelectorAll("[data-home-product]")].filter((x) => !x.hidden).length, status: document.querySelector("[data-home-search-status]").textContent }));
  assert.equal(end.hero, true, "hero hidden");
  assert.equal(end.shown, 1);
  assert.equal(end.status, "1 result");
  assert.ok(Math.abs(end.head - (end.h + 12)) <= 3, `heading rests just below the header: ${end.head} vs ${end.h + 12}`);
  // The biggest single-frame step while the hero was dropped must be no bigger than the smooth scroll's own steps.
  const steps = cards.slice(1).map((v, i) => Math.abs(v - cards[i]));
  assert.ok(Math.max(...steps) < 160, "no single-frame jump: " + Math.max(...steps));
  await ctx.close();
});

test("search from far down the page scrolls back up to the results in one smooth motion", async () => {
  const { ctx, page } = await open();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(700);
  await samples(page);
  await type(page, "toner");
  await settle(page, 1800);
  const s = await samples(page);
  const ys = s.map((x) => x.y);
  for (let i = 1; i < ys.length; i += 1) assert.ok(ys[i] <= ys[i - 1] + 1, `scrolls one way only (${ys[i - 1]} -> ${ys[i]})`);
  assert.ok(s.every((x) => x.slot === 0));
  const end = await page.evaluate(() => ({ h: document.querySelector("[data-home-header]").offsetHeight, head: document.querySelector("#products .sec-head").getBoundingClientRect().top, hero: document.querySelector("[data-home-hero]").hidden }));
  assert.equal(end.hero, true);
  assert.ok(Math.abs(end.head - (end.h + 12)) <= 3, `heading rests just below the header: ${end.head}`);
  await ctx.close();
});

test("changing and clearing the search never moves the results; the hero returns above them without a shift", async () => {
  const { ctx, page } = await open();
  await type(page, "serum");
  await settle(page);
  const pos = () => page.evaluate(() => ({ y: scrollY, head: Math.round(document.querySelector("#products .sec-head").getBoundingClientRect().top), hero: document.querySelector("[data-home-hero]").hidden }));
  const a = await pos();
  await samples(page);
  await type(page, "cream");
  await settle(page, 700);
  const b = await pos();
  assert.ok(Math.abs(b.head - a.head) <= 3, `typing another word keeps the results where they are: ${a.head} -> ${b.head}`);
  // clear
  await samples(page);
  await clearBox(page);
  await settle(page, 700);
  const s = await samples(page);
  const c = await pos();
  assert.equal(c.hero, false, "hero is back");
  assert.ok(Math.abs(c.head - b.head) <= 2, `the products did not move when the hero came back: ${b.head} -> ${c.head}`);
  const cards = s.map((x) => x.card).filter((v) => v !== null);
  assert.ok(Math.max(...cards) - Math.min(...cards) <= 2, `the first product stayed put on every frame while clearing: ${Math.min(...cards)}..${Math.max(...cards)}`);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("[data-home-product]")].filter((x) => x.hidden).length), 0, "every product is back");
  assert.equal(await page.textContent("[data-home-search-status]"), "");
  await ctx.close();
});

test("no match: a clear not-found message, nothing shifts, and one tap shows everything again", async () => {
  const { ctx, page, problems } = await open();
  await type(page, "serum");
  await settle(page);
  const before = await page.evaluate(() => ({ head: Math.round(document.querySelector("#products .sec-head").getBoundingClientRect().top), h: document.querySelector("[data-home-header]").offsetHeight, h2: document.documentElement.scrollHeight }));
  await samples(page);
  await type(page, "zzzxqj");
  await settle(page, 700);
  const s = await samples(page);
  const nf = await page.evaluate(() => { const e = document.querySelector("[data-home-empty]"); const r = e.getBoundingClientRect(); return { shown: !e.hidden, title: e.querySelector(".nf-t").textContent, text: e.querySelector("[data-home-empty-text]").textContent, top: r.top, bottom: r.bottom, vh: innerHeight, status: document.querySelector("[data-home-search-status]").textContent, products: [...document.querySelectorAll("[data-home-product]")].filter((x) => !x.hidden).length, head: Math.round(document.querySelector("#products .sec-head").getBoundingClientRect().top), hero: document.querySelector("[data-home-hero]").hidden }; });
  assert.equal(nf.shown, true);
  assert.equal(nf.title, "No matching products");
  assert.match(nf.text, /zzzxqj/);
  assert.equal(nf.status, "No results");
  assert.equal(nf.products, 0);
  assert.equal(nf.hero, true, "hero stays away");
  assert.ok(nf.top > 0 && nf.bottom < nf.vh, "the message is on screen");
  assert.ok(Math.abs(nf.head - before.head) <= 3, `the heading did not move: ${before.head} -> ${nf.head}`);
  assert.ok(s.every((x) => x.slot === 0 && x.hh === before.h), "header untouched");
  await page.evaluate(() => document.querySelector("[data-home-clear]").click());
  await page.waitForTimeout(300);
  const back = await page.evaluate(() => ({ shown: document.querySelector("[data-home-empty]").hidden, value: document.querySelector("[data-home-search]").value, products: [...document.querySelectorAll("[data-home-product]")].filter((x) => !x.hidden).length, head: Math.round(document.querySelector("#products .sec-head").getBoundingClientRect().top), hero: document.querySelector("[data-home-hero]").hidden }));
  assert.deepEqual([back.shown, back.value, back.products, back.hero], [true, "", 8, false]);
  assert.ok(Math.abs(back.head - nf.head) <= 2, "showing everything again moved nothing");
  assert.deepEqual(problems, []);
  assert.deepEqual(await page.evaluate(() => window.__v), []);
  await ctx.close();
});
