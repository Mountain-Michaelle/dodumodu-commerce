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

  const href = await page.evaluate(() => document.querySelector(".order-dock-btn").getAttribute("href"));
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
} finally {
  await browser.close(); srv.server.close();
}
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
