// The phone-only bottom "Order now" button: it must appear like the header does (past the intro, before the form), rest while the
// order form is on screen and after it, never cover the form, never exist on desktop, and take the visitor to the form.
//   node scripts/order-dock.check.mjs [--shot /path/dir]      (needs: cd ../dodumodu_site && npm run build)
import { mkdirSync } from "node:fs";
import { chromium, startServer } from "./perf-lib.mjs";
const shot = process.argv.includes("--shot") ? process.argv[process.argv.indexOf("--shot") + 1] : "";
if (shot) mkdirSync(shot, { recursive: true });
mkdirSync("/tmp/dockimg", { recursive: true });
const srv = startServer({ images: "/tmp/dockimg" });
const results = [];
const check = (name, ok, detail = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${srv.base}/p/`, { waitUntil: "load" });
  await sleep(500);

  const dock = () => page.evaluate(() => {
    const d = document.querySelector(".order-dock"), b = document.querySelector(".order-dock-btn");
    if (!d || !b) return null;
    const cs = getComputedStyle(d), r = b.getBoundingClientRect();
    return { visible: cs.visibility === "visible" && cs.display !== "none", top: r.top, bottom: r.bottom, h: r.height, vh: innerHeight, scrollH: document.documentElement.scrollHeight };
  });
  const scrollTo = async (sel, offset = 0) => { await page.evaluate(([s, o]) => { const e = document.querySelector(s); window.scrollTo(0, e.getBoundingClientRect().top + scrollY + o); }, [sel, offset]); await sleep(450); };

  const top = await dock();
  check("dock exists in the rendered page", top !== null);
  check("hidden at the top of the page", top && !top.visible);

  await scrollTo("#benefits", 300);
  const mid = await dock();
  check("appears once the intro is passed", mid.visible);
  check("sits at the bottom edge, fully inside the viewport", mid.bottom <= mid.vh && mid.bottom > mid.vh - 40, `bottom=${mid.bottom} of ${mid.vh}`);
  check("is slim (does not block the view)", mid.h <= 56, `height=${mid.h}px`);
  if (shot) await page.screenshot({ path: `${shot}/dock-visible.png` });

  await scrollTo("#order-form", -200);
  const nearForm = await dock();
  await scrollTo("#order-form", -20);
  const atForm = await dock();
  check("rests while the order form is on screen", !atForm.visible, `nearForm.visible=${nearForm.visible}`);
  if (shot) await page.screenshot({ path: `${shot}/dock-at-form.png` });

  await scrollTo(".site-footer", 0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await sleep(450);
  const foot = await dock();
  check("stays away over the footer (after the form)", !foot.visible);

  await scrollTo("#benefits", 300);
  const back = await dock();
  check("returns when scrolling back up above the form", back.visible);

  // Header button: no underline, and every part of the pill (all four corners and the centre) is the link, not just the words.
  await page.evaluate(() => window.scrollTo(0, 0)); await sleep(300);
  const hdr = await page.evaluate(() => {
    const a = document.querySelector(".site-header .nav-cta"), r = a.getBoundingClientRect(), cs = getComputedStyle(a);
    const pts = [[6, r.height / 2], [r.width - 6, r.height / 2], [r.width / 2, 3], [r.width / 2, r.height - 3], [r.width / 2, r.height / 2]]; // the pill is rounded: probe its four edges, not its (empty) corners
    const hits = pts.map(([x, y]) => { const e = document.elementFromPoint(r.left + x, r.top + y); return !!e && (e === a || a.contains(e)); });
    return { underline: cs.textDecorationLine, text: a.textContent.trim(), hits };
  });
  check("header button has no underline", hdr.underline === "none", hdr.underline);
  check("header button reads exactly 'Order Now'", hdr.text === "Order Now", JSON.stringify(hdr.text));
  check("every part of the header button is the link (left, right, top, bottom edge + centre)", hdr.hits.every(Boolean), hdr.hits.join());
  await scrollTo("#benefits", 300);
  const dockText = await page.evaluate(() => document.querySelector(".order-dock-btn").textContent.trim());
  check("bottom button reads 'Place your order now'", dockText === "Place your order now", JSON.stringify(dockText));
  const href = await page.evaluate(() => document.querySelector(".order-dock-btn").getAttribute("href"));
  // Contrast, worst case: the translucent fill composited over pure white (the lightest thing that can sit behind it).
  const col = await page.evaluate(() => { const c = getComputedStyle(document.querySelector(".order-dock-btn")); return { bg: c.backgroundColor, fg: c.color }; });
  const num = (v) => v.match(/[\d.]+/g).map(Number);
  const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const [br, bg, bb, ba = 1] = num(col.bg), over = [br, bg, bb].map((v) => v * ba + 255 * (1 - ba));
  const ratio = (1.05) / (lum(over) + 0.05);
  check("translucent (see-through) background", ba < 1 && ba > 0.5, `alpha=${ba}`);
  check("text contrast >= 7:1 even over a pure-white page", ratio >= 7, `${ratio.toFixed(2)}:1`);
  check("button points at the order form", href === "#order-form");
  await page.tap(".order-dock-btn");
  await sleep(800);
  const landed = await page.evaluate(() => { const r = document.querySelector("#order-form").getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; });
  check("tapping it brings the order form into view", landed);

  // Layout cost: the page is exactly as tall with the button as without it (the header's own few-px pin shift predates it).
  const withDock = await page.evaluate(() => document.documentElement.scrollHeight);
  const fixed = await page.evaluate(() => getComputedStyle(document.querySelector(".order-dock")).position);
  await page.evaluate(() => document.querySelector(".order-dock").remove()); await sleep(100);
  const without = await page.evaluate(() => document.documentElement.scrollHeight);
  check("adds no page height (out of flow, no layout shift)", fixed === "fixed" && withDock === without, `position=${fixed} ${withDock} vs ${without}`);

  check("no script errors", errors.length === 0, errors.join(" | "));

  const desk = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const dp = await desk.newPage();
  await dp.goto(`${srv.base}/p/`, { waitUntil: "load" });
  await dp.evaluate(() => window.scrollTo(0, 1500)); await sleep(450);
  const dshown = await dp.evaluate(() => getComputedStyle(document.querySelector(".order-dock")).display !== "none");
  check("never shown on desktop", !dshown);

  // A landscape phone has no height to spare: the button must not exist there.
  const land = await browser.newContext({ viewport: { width: 800, height: 390 }, isMobile: true, hasTouch: true });
  const lp = await land.newPage();
  await lp.goto(`${srv.base}/p/`, { waitUntil: "load" });
  await lp.evaluate(() => window.scrollTo(0, 1500)); await sleep(450);
  check("hidden on a landscape phone", await lp.evaluate(() => getComputedStyle(document.querySelector(".order-dock")).display === "none"));

  // Low-end phone: 6x CPU slowdown, 60 quick scroll flicks. The page must stay responsive: no long task over 200 ms from
  // the show/hide logic, and the button still shows afterwards.
  const slow = await browser.newContext({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });
  const sp = await slow.newPage();
  const cdp = await slow.newCDPSession(sp);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
  await sp.goto(`${srv.base}/p/`, { waitUntil: "load" }); await sleep(800);
  await sp.evaluate(() => { window.__long = []; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.__long.push(e.duration))).observe({ entryTypes: ["longtask"] }); });
  const t0 = Date.now();
  for (let i = 0; i < 60; i++) { await sp.evaluate((y) => window.scrollTo(0, y), 400 + (i % 2 ? 900 : 0) + i * 20); await sleep(16); }
  const flickMs = Date.now() - t0;
  await sp.evaluate(() => window.scrollTo(0, document.querySelector("#benefits").getBoundingClientRect().top + scrollY + 300)); await sleep(700);
  const long = await sp.evaluate(() => window.__long);
  const worst = Math.max(0, ...long);
  const stillOk = await sp.evaluate(() => getComputedStyle(document.querySelector(".order-dock")).visibility === "visible");
  check("responsive on a 6x-slower CPU (no long task > 200 ms while scrolling)", worst <= 200, `worst long task ${Math.round(worst)} ms, 60 flicks in ${flickMs} ms`);
  check("still shows correctly after rapid scrolling", stillOk);
} finally {
  await browser.close(); srv.server.close();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
