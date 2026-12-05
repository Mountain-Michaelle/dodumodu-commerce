// Package cards must show what each package earns BY DEFAULT (quantity 1): the discount it has, or the next one it unlocks.
//   node scripts/package-teaser.check.mjs [--shot dir]
import { mkdirSync } from "node:fs";
import { chromium, startServer } from "./perf-lib.mjs";
const shot = process.argv.includes("--shot") ? process.argv[process.argv.indexOf("--shot") + 1] : "";
if (shot) mkdirSync(shot, { recursive: true });
mkdirSync("/tmp/dockimg", { recursive: true });
const srv = startServer({ images: "/tmp/dockimg" });
const PKGS = [
  { id: "pk-1", label: "Sadoer collagen face cream and serum", price: 2800000, quantity: 1, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 2, discountBps: 1500 }] },
  { id: "pk-2", label: "Sadoer collagen serum", price: 1900000, quantity: 1, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 2, discountBps: 2500 }] },
  { id: "pk-3", label: "Bundle: face cream, serum and body lotion", price: 5000000, quantity: 1, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 2, discountBps: 1500 }] },
  { id: "pk-4", label: "Already discounted from one", price: 3000000, quantity: 1, discountTiers: [{ minQuantity: 1, discountBps: 1000 }] },
  { id: "pk-5", label: "No discount at all", price: 1000000, quantity: 1, discountTiers: [{ minQuantity: 1, discountBps: 0 }] },
];
const results = [];
const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  " + d : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const rgb = (v) => v.match(/[\d.]+/g).slice(0, 3).map(Number);
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/p/", async (route) => {
    const res = await route.fetch(); let body = await res.text();
    body = body.replace('"packageOptions":[]', `"packageOptions":${JSON.stringify(PKGS)}`);
    await route.fulfill({ response: res, body });
  });
  await page.goto(`${srv.base}/p/`, { waitUntil: "load" }); await sleep(600);
  const cards = await page.evaluate(() => [...document.querySelectorAll(".package-option")].map((c) => ({
    name: c.querySelector(".package-name").textContent, badge: c.querySelector(".package-badge")?.textContent ?? null,
    next: !!c.querySelector(".package-badge--next"), was: !!c.querySelector(".package-was"),
    badgeColor: c.querySelector(".package-badge") ? getComputedStyle(c.querySelector(".package-badge")).color : null,
    cardBg: getComputedStyle(c).backgroundColor,
  })));
  check("5 package cards drawn", cards.length === 5, String(cards.length));
  check("'from 2' packages show their unlockable discount by default", cards[0].badge === "Buy 2, save 15%" && cards[1].badge === "Buy 2, save 25%" && cards[2].badge === "Buy 2, save 15%", cards.slice(0, 3).map((c) => c.badge).join(" | "));
  check("they are marked as 'next' (outline), with no crossed-out price yet", cards.slice(0, 3).every((c) => c.next && !c.was));
  check("a package already discounted at 1 still shows the active discount, struck price included", cards[3].badge === "10% off" && !cards[3].next && cards[3].was, JSON.stringify(cards[3]));
  check("a package with nothing to unlock shows no badge", cards[4].badge === null);
  const c0 = cards[0]; const bg = rgb(c0.cardBg.startsWith("rgba(0, 0, 0, 0)") ? "rgb(255,255,255)" : c0.cardBg);
  const ratio = (Math.max(lum(rgb(c0.badgeColor)), lum(bg)) + 0.05) / (Math.min(lum(rgb(c0.badgeColor)), lum(bg)) + 0.05);
  check("teaser text contrast >= 4.5:1 on its card", ratio >= 4.5, `${ratio.toFixed(2)}:1 (${c0.badgeColor} on ${c0.cardBg})`);
  await page.evaluate(() => document.getElementById("package-field")?.scrollIntoView({ block: "center" })); await sleep(300);
  if (shot) await page.screenshot({ path: `${shot}/package-teasers.png` });
  // Choosing quantity 2 turns the teaser into the real, applied discount.
  await page.click("label[for=package-1]"); await sleep(200);
  await page.evaluate(() => { const i = document.querySelector("input[name=quantity]"); i.value = "2"; i.dispatchEvent(new Event("input", { bubbles: true })); }); await sleep(300);
  const after = await page.evaluate(() => { const c = document.querySelectorAll(".package-option")[1]; return { b: c.querySelector(".package-badge")?.textContent, next: !!c.querySelector(".package-badge--next"), was: !!c.querySelector(".package-was") }; });
  check("at quantity 2 the teaser becomes the applied discount (filled badge + struck price)", after.b === "25% off" && !after.next && after.was, JSON.stringify(after));
  check("no script errors", errors.length === 0, errors.join("|"));
} finally { await browser.close(); srv.server.close(); }
const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
