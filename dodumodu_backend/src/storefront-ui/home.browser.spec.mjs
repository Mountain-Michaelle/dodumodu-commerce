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
      window.__s.push({ y: Math.round(scrollY), slot: Math.round(slot.offsetHeight), top: Math.round(h.getBoundingClientRect().top), pin: h.hasAttribute("data-pinned"), hh: h.offsetHeight, card: c ? Math.round(c.getBoundingClientRect().top) : null, hero: document.querySelector("[data-home-hero]").hidden });
      requestAnimationFrame(f);
    })();
  });
  return { ctx, page, problems };
}
const flips = (s) => s.reduce((n, x, i) => n + (i && x.pin !== s[i - 1].pin ? 1 : 0), 0); // how many times the header pinned/unpinned
const samples = async (page) => page.evaluate(() => { const s = window.__s; window.__s = []; return s; });
const settle = async (page, ms = 1400) => { await page.waitForTimeout(ms); };
// (Playwright's fill() scrolls the box into view on its own, which would move the page; set the value like a person's edit instead.)
const clearBox = (page) => page.evaluate(() => { const i = document.querySelector("[data-home-search]"); i.value = ""; i.dispatchEvent(new Event("input", { bubbles: true })); });
const type = async (page, text) => { await clearBox(page); await page.focus("[data-home-search]"); await page.keyboard.type(text, { delay: 30 }); };

test("the header is a plain header at the top and pins (sliding in) at the products, with no layout shift either way; the menu is a panel over the page", async () => {
  const { ctx, page, problems } = await open();
  const state = () => page.evaluate(() => { const h = document.querySelector("[data-home-header]"); return { top: Math.round(h.getBoundingClientRect().top), pin: h.hasAttribute("data-pinned"), h: h.offsetHeight, docTop: Math.round(scrollY + document.getElementById("products").getBoundingClientRect().top), total: document.documentElement.scrollHeight, y: Math.round(scrollY) }; });
  const top = await state();
  assert.deepEqual([top.top, top.pin], [0, false], "at the top it is the ordinary header");
  await page.evaluate(() => window.scrollTo(0, 300));
  await page.waitForTimeout(700);
  const hero = await state();
  assert.equal(hero.pin, false, "not pinned while the hero is on screen");
  assert.ok(hero.top < 0, "the plain header scrolled away with the page: " + hero.top);
  // go to the products: it pins, once, and the page does not move because of it
  await page.evaluate((y) => window.scrollTo(0, y), top.docTop - top.h - 12);
  await page.waitForTimeout(700);
  const at = await state();
  assert.deepEqual([at.pin, at.top], [true, 0], "pinned at the products");
  assert.equal(at.docTop, top.docTop, "pinning did not move the products");
  assert.equal(at.total, top.total, "the page did not get taller or shorter");
  const heights = new Set();
  for (let y = at.y; y <= 4000; y += 300) {
    await page.evaluate((v) => window.scrollTo(0, v), y);
    await page.waitForTimeout(60);
    const r = await state();
    assert.deepEqual([r.pin, r.top], [true, 0], `stays pinned at ${y}`);
    assert.equal(r.docTop, top.docTop);
    heights.add(r.h);
  }
  assert.equal(heights.size, 1, "constant header height");
  // the open menu is a panel over the page
  await page.evaluate(() => window.scrollTo(0, 1500));
  await page.waitForTimeout(500);
  const before = await state();
  const mb = await page.locator(".hd-menu").boundingBox(); // (a plain tap at the button: Playwright's own click() scrolls first)
  await page.mouse.click(mb.x + mb.width / 2, mb.y + mb.height / 2);
  await page.waitForTimeout(150);
  const open1 = await page.evaluate(() => ({ nav: getComputedStyle(document.querySelector(".nav")).display }));
  const after = await state();
  assert.deepEqual([after.y, after.docTop, after.h, after.total], [before.y, before.docTop, before.h, before.total], "the open menu took no room");
  assert.equal(open1.nav, "block");
  await page.keyboard.press("Escape");
  assert.equal(await page.getAttribute("[data-home-header]", "data-menu-open"), null, "Escape closes the menu");
  // back up: it slides out and the plain header is there again, nothing shifted
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(900);
  const home = await state();
  assert.deepEqual([home.pin, home.top, home.total, home.docTop], [false, 0, top.total, top.docTop], "back to the plain header");
  assert.deepEqual(problems, []);
  assert.deepEqual(await page.evaluate(() => window.__v), [], "no CSP violation");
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
  assert.ok(flips(s) <= 1, "the header pinned once (when the products arrived) and never flickered: " + flips(s));
  assert.ok(s.at(-1).pin && s.at(-1).top === 0, "pinned at the top at the end");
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
  assert.equal(flips(s), 0, "already pinned down there; it stays pinned the whole way up");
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
  assert.equal(flips(s), 0, "the header neither disappeared nor reappeared");
  assert.ok(s.every((x) => x.hh === before.h), "header height constant");
  await page.evaluate(() => document.querySelector("[data-home-clear]").click());
  await page.waitForTimeout(300);
  const back = await page.evaluate(() => ({ shown: document.querySelector("[data-home-empty]").hidden, value: document.querySelector("[data-home-search]").value, products: [...document.querySelectorAll("[data-home-product]")].filter((x) => !x.hidden).length, head: Math.round(document.querySelector("#products .sec-head").getBoundingClientRect().top), hero: document.querySelector("[data-home-hero]").hidden }));
  assert.deepEqual([back.shown, back.value, back.products, back.hero], [true, "", 8, false]);
  assert.ok(Math.abs(back.head - nf.head) <= 2, "showing everything again moved nothing");
  assert.deepEqual(problems, []);
  assert.deepEqual(await page.evaluate(() => window.__v), []);
  await ctx.close();
});

test("slow typing, deleting back to empty and typing again: the header never disappears and reappears, nothing jumps, and it slides in smoothly the one time it arrives", async () => {
  const { ctx, page } = await open();
  await samples(page);
  await clearBox(page);
  await page.focus("[data-home-search]");
  const sequence = [..."toner", "Backspace", "Backspace", "Backspace", "Backspace", "Backspace", ..."gl", "Backspace", "Backspace"];
  for (const key of sequence) { await page.keyboard.press(key); await page.waitForTimeout(260); } // slower than the 180 ms debounce: every key runs a search
  await settle(page, 900);
  const s = await samples(page);
  assert.equal(flips(s), 1, "pinned exactly once for the whole session of typing and clearing");
  const cards = s.map((x) => x.card).filter((v) => v !== null);
  // After the first scroll has landed, the first visible product only moves because the list itself changed (a different product is
  // first), never because the header or the hero moved: the heading stays put.
  const heads = await page.evaluate(() => Math.round(document.querySelector("#products .sec-head").getBoundingClientRect().top));
  assert.ok(heads > 100 && heads < 160, "the heading is where it was left: " + heads);
  assert.ok(s.every((x) => x.hh === s[0].hh), "header height never changed");
  assert.equal(await page.evaluate(() => document.querySelector("[data-home-header]").hasAttribute("data-pinned")), true);
  // The slide-in itself: from the hero, scroll to the products and watch the header's own position frame by frame.
  const fresh = await open();
  await fresh.page.evaluate(() => window.scrollTo(0, 400));
  await fresh.page.waitForTimeout(700);
  await samples(fresh.page);
  const y = await fresh.page.evaluate(() => scrollY + document.getElementById("products").getBoundingClientRect().top - 140);
  await fresh.page.evaluate((v) => { const root = document.documentElement; root.classList.add("jump"); window.scrollTo(0, v); root.classList.remove("jump"); }, y);
  await fresh.page.waitForTimeout(600);
  const slide = (await samples(fresh.page)).filter((x) => x.pin).map((x) => x.top);
  assert.ok(slide.length > 6 && slide[0] < -20 && slide.at(-1) === 0, "it starts above the screen and ends at the top: " + slide.slice(0, 5) + " ... " + slide.at(-1));
  for (let i = 1; i < slide.length; i += 1) assert.ok(slide[i] >= slide[i - 1], "slides down one way only: " + slide.join(","));
  await fresh.ctx.close();
  await ctx.close();
});
