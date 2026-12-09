// The "Review your order" card: light-green panel, dark-green header strip, readable lines, a one-time flash when it opens,
// and nothing that older browsers cannot paint.   node scripts/review-card.check.mjs [--shot dir]
import { mkdirSync } from "node:fs";
import { chromium, startServer } from "./perf-lib.mjs";
const shot = process.argv.includes("--shot") ? process.argv[process.argv.indexOf("--shot") + 1] : "";
if (shot) mkdirSync(shot, { recursive: true });
mkdirSync("/tmp/dockimg", { recursive: true });
const srv = startServer({ images: "/tmp/dockimg" });
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  " + d : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const rgb = (v) => v.match(/[\d.]+/g).slice(0, 3).map(Number);
const ratio = (a, b) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const browser = await chromium.launch();
try {
  for (const reduced of [false, true]) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, reducedMotion: reduced ? "reduce" : "no-preference" });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(`${srv.base}/p/`, { waitUntil: "load" }); await sleep(500);
    await page.evaluate(() => {
      const dl = document.getElementById("order-review-list");
      [["Product", "Radiance Glow Serum"], ["Package", "Sadoer collagen body lotion"], ["Quantity", "2"], ["Price per item", "₦28,000"], ["Subtotal", "₦56,000"], ["Discount saved", "₦5,600", "review-discount"], ["Total to pay", "₦50,400", "review-total"], ["Delivery Day", "Today"], ["Payment", "Pay Now"]]
        .forEach(([k, v, c]) => { const dt = document.createElement("dt"); dt.textContent = k; const dd = document.createElement("dd"); dd.textContent = v; if (c) dd.className = c; dl.append(dt, dd); });
      const r = document.getElementById("order-review"); r.setAttribute("data-open", ""); r.scrollIntoView({ block: "center" });
    });
    await sleep(reduced ? 600 : 150);
    const mid = await page.evaluate(() => getComputedStyle(document.querySelector(".order-review-box")).animationName);
    if (shot && !reduced) await page.screenshot({ path: `${shot}/review-card.png` });
    await sleep(1500);
    const s = await page.evaluate(() => {
      const c = (sel) => getComputedStyle(document.querySelector(sel));
      return { box: c(".order-review-box").backgroundColor, boxName: c(".order-review-box").animationName, hBg: c(".order-review h3").backgroundColor, hFg: c(".order-review h3").color,
        dt: c(".order-review-list dt").color, dd: c(".order-review-list dd").color, disc: c(".review-discount").color, overflow: c(".order-review-box").overflow };
    });
    const tag = reduced ? "[reduced motion] " : "";
    if (!reduced) {
      check(tag + "opening flashes once (animation runs)", mid === "review-flash", mid);
      check(tag + "settles on the very light green", s.box === "rgb(238, 248, 240)", s.box);
      check("header strip is dark green with white text, >= 7:1", ratio(s.hFg, s.hBg) >= 7, `${ratio(s.hFg, s.hBg).toFixed(2)}:1`);
      check("labels readable on the panel (>= 4.5:1)", ratio(s.dt, s.box) >= 4.5, `${ratio(s.dt, s.box).toFixed(2)}:1`);
      check("values strongly readable (>= 7:1)", ratio(s.dd, s.box) >= 7, `${ratio(s.dd, s.box).toFixed(2)}:1`);
      check("discount line readable (>= 4.5:1)", ratio(s.disc, s.box) >= 4.5, `${ratio(s.disc, s.box).toFixed(2)}:1`);
    } else {
      check(tag + "no animation when the visitor asked for less motion", mid === "none" && s.boxName === "none", mid);
    }
    check(tag + "no script errors", errors.length === 0, errors.join("|"));
    await ctx.close();
  }
} finally { await browser.close(); srv.server.close(); }
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
