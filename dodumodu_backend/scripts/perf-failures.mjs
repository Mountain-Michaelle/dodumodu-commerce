// Does the storefront still WORK when the phone and the network are bad? Real Chromium, throttled network + CPU, faults injected
// at the local server (so the throttle really applies), each scenario repeated and scored pass/fail.
//   node scripts/perf-failures.mjs [--runs 4] [--only name] [--out /tmp/failures.json]
// A scenario passes only if its assertion holds AND the page threw no uncaught error. "Low RAM" is approximated with a 32 MB JS heap cap
// and 20x CPU slowdown; Chromium cannot emulate a real 1-2 GB phone, so that row says what it is.
import { writeFileSync } from "node:fs";
import { chromium, startServer } from "./perf-lib.mjs";
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const RUNS = Number(arg("runs", "4")), ONLY = arg("only", ""), OUT = arg("out", "");
const IMAGES = "/tmp/perfimg2/cur";
const G3 = { down: 0.4e6 / 8, up: 0.4e6 / 8, latency: 400, cpu: 6 }; // slow 3G, low-end phone
const G4 = { down: 1.6e6 / 8, up: 0.75e6 / 8, latency: 150, cpu: 4 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms, step = 100) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; await sleep(step); } return false; };

// Per-scenario server behaviour. `st` is fresh for every run; `st.orders` records every POST like the real server would.
const mk = (over = {}) => {
  const st = { orders: [], pageData: "off", jsMode: "ok", imgMode: "ok", orderMode: "ok", orderCalls: 0, ...over };
  const handle = (req, res) => {
    const u = req.url.split("?")[0];
    if (u.startsWith("/page-data/")) {
      if (st.pageData === "500") return res.writeHead(500).end("x"), true;
      if (st.pageData === "hang") return true;
      return false;
    }
    if (u.endsWith(".min.js")) {
      if (st.jsMode === "drop") return req.socket.destroy(), true;
      if (st.jsMode === "slow") { setTimeout(() => { st.jsMode = "ok"; require_pass(req, res); }, 12000); return true; }
    }
    if (u.startsWith("/media/") && st.imgMode === "drop") return req.socket.destroy(), true;
    if (u === "/create-order" && req.method === "POST") {
      let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
        let j = {}; try { j = JSON.parse(b); } catch {}
        st.orderCalls++; st.orders.push(j.idempotencyKey);
        const n = st.orderCalls;
        if (st.orderMode === "down") return req.socket.destroy();
        if (st.orderMode === "reset-first" && n === 1) return req.socket.destroy();
        if (st.orderMode === "503-twice" && n <= 2) return res.writeHead(503, { "content-type": "application/json", "retry-after": "1" }).end('{"error":"Busy"}');
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ orderId: 1, reference: "R1", status: "confirmed_cod", amount: 1500000 }));
      });
      return true;
    }
    if ((u === "/thank-you" || u === "/thank-you.html")) return res.writeHead(200, { "content-type": "text/html" }).end("<p>thanks</p>"), true;
    return false;
  };
  return { st, handle };
};
let passthrough;
const require_pass = (req, res) => passthrough(req, res);

async function fillAndSubmit(page, { taps = 1 } = {}) {
  await page.fill("[name=customerName]", "Ada Obi"); await page.fill("[name=phone]", "08012345678"); await page.fill("[name=whatsapp]", "08012345678");
  await page.fill("[name=address]", "12 Allen Avenue, Ikeja"); await page.selectOption("[name=state]", "Lagos"); await page.selectOption("[name=deliveryDate]", { index: 1 });
  await page.check('[name="paymentMethod"][value="cod"]');
  for (let i = 0; i < taps; i++) { await page.click("button[type=submit]", { timeout: 60000 }).catch(() => {}); }
}
const ready = (page, ms) => page.waitForFunction(() => document.getElementById("order-form")?.dataset.enhanced === "true", null, { timeout: ms }).then(() => true, () => false);
const orderLanded = (page, st) => until(() => st.orders.length > 0 && /thank-you/.test(page.url()), 90000, 250);

// name, throttle, chromium args, server state, body(page, st) -> boolean
const S = [
  ["3G phone: page loads, customer orders, order lands once", G3, [], {}, async (p, st) => { if (!(await ready(p, 60000))) return false; await fillAndSubmit(p); return (await orderLanded(p, st)) && new Set(st.orders).size === 1; }],
  ["4G phone: page loads, customer orders, order lands once", G4, [], {}, async (p, st) => { if (!(await ready(p, 30000))) return false; await fillAndSubmit(p); return (await orderLanded(p, st)) && new Set(st.orders).size === 1; }],
  ["Script download dropped: product, price and form are still on screen", G3, [], { jsMode: "drop" }, async (p) => { await sleep(4000); return (await p.locator("h1").isVisible()) && (await p.locator("#order-form").isVisible()) && (await p.locator("button[type=submit]").isVisible()); }],
  ["Script takes 12 s (stalled mobile data): text paints first, form works when it arrives", G3, [], { jsMode: "slow" }, async (p, st) => { const fcp = await p.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime || 0); await sleep(500); const fc = fcp || (await p.evaluate(() => performance.getEntriesByName("first-contentful-paint")[0]?.startTime || 0)); if (!(fc > 0 && fc < 4000)) return false; if (!(await ready(p, 90000))) return false; await fillAndSubmit(p); return orderLanded(p, st); }],
  ["Every image connection dropped: form still ready and order lands, no layout jump", G3, [], { imgMode: "drop" }, async (p, st) => { if (!(await ready(p, 60000))) return false; const cls = await p.evaluate(() => new Promise((r) => { let v = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) v += e.value; }).observe({ type: "layout-shift", buffered: true }); setTimeout(() => r(v), 300); })); await fillAndSubmit(p); return cls < 0.1 && (await orderLanded(p, st)); }],
  ["Page-data API returns 500: form still works", G3, [], { pageData: "500" }, async (p, st) => { if (!(await ready(p, 60000))) return false; await fillAndSubmit(p); return orderLanded(p, st); }],
  ["Page-data API hangs forever: form still works", G3, [], { pageData: "hang" }, async (p, st) => { if (!(await ready(p, 60000))) return false; await fillAndSubmit(p); return orderLanded(p, st); }],
  ["Order request reset mid-flight, then retried: ONE order (same key)", G3, [], { orderMode: "reset-first" }, async (p, st) => { if (!(await ready(p, 60000))) return false; await fillAndSubmit(p); return (await orderLanded(p, st)) && st.orders.length >= 2 && new Set(st.orders).size === 1; }],
  ["Server busy (503 twice): retries on its own, ONE order", G3, [], { orderMode: "503-twice" }, async (p, st) => { if (!(await ready(p, 60000))) return false; await fillAndSubmit(p); return (await orderLanded(p, st)) && new Set(st.orders).size === 1; }],
  ["Customer taps Place order 3 times fast: ONE order", G3, [], {}, async (p, st) => { if (!(await ready(p, 60000))) return false; await fillAndSubmit(p, { taps: 3 }); await orderLanded(p, st); return new Set(st.orders).size === 1 && st.orders.length === 1; }],
  ["Signal lost at the moment of tapping, then back: input kept, order lands once", G3, [], {}, async (p, st) => { if (!(await ready(p, 60000))) return false; st.orderMode = "down"; await fillAndSubmit(p); await sleep(3000); const vals = await p.evaluate(() => [document.querySelector("[name=customerName]")?.value, document.querySelector("[name=address]")?.value]); if (process.env.DBG) console.log("vals", JSON.stringify(vals), p.url()); const kept = await p.evaluate(() => document.querySelector("[name=customerName]")?.value === "Ada Obi" && (document.querySelector("[name=address]")?.value || "").startsWith("12 Allen")); await sleep(14000); /* past the automatic tries, so the customer really sees the failure */ const shown = await p.evaluate(() => document.getElementById("retry-banner")?.dataset.visible === "true"); st.orderMode = "ok"; const retry = p.locator("#manual-retry-button"); if (await until(async () => (await retry.isVisible()) && (await retry.isEnabled()), 60000, 300)) await retry.click(); const landed = await orderLanded(p, st); if (process.env.DBG) console.log("kept", kept, "landed", landed, "keys", st.orders.length, new Set(st.orders).size, p.url()); return kept && shown && landed && new Set(st.orders).size === 1; }],
  ["Very slow CPU (20x) + 32 MB JS heap cap (low-RAM stand-in): ready and order lands", { ...G3, cpu: 20 }, ["--js-flags=--max-old-space-size=32"], {}, async (p, st) => { if (!(await ready(p, 120000))) return false; await fillAndSubmit(p); return orderLanded(p, st); }],
];

const results = [];
for (const [name, prof, args, over, body] of S) {
  if (ONLY && !name.toLowerCase().includes(ONLY.toLowerCase())) continue;
  let pass = 0; const why = [];
  for (let i = 0; i < RUNS; i++) {
    const { st, handle } = mk(over);
    const srv = startServer({ images: IMAGES, handle });
    passthrough = (req, res) => { const { handle: _h, ...rest } = {}; res.writeHead(200, { "content-type": "text/javascript", "content-encoding": "gzip" }).end(srv.jsGz); };
    const browser = await chromium.launch({ args });
    const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
    await page.route(/challenges\.cloudflare\.com/, (r) => r.abort()); // Turnstile unreachable in every scenario: the hardest case for Place order
    const cdp = await ctx.newCDPSession(page);
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, downloadThroughput: prof.down, uploadThroughput: prof.up, latency: prof.latency });
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: prof.cpu });
    await page.addInitScript(() => { Object.defineProperty(window, "__x", { value: 1 }); });
    let ok = false;
    try { await page.goto(`${srv.base}/p/`, { waitUntil: "commit", timeout: 60000 }); ok = await body(page, st); } catch (e) { why.push(String(e).slice(0, 80)); }
    if (ok && errors.length) { ok = false; why.push("uncaught: " + errors[0].slice(0, 80)); }
    if (ok) pass++; else if (!why.length) why.push("assertion false");
    await browser.close(); srv.server.close();
  }
  results.push({ name, pass, runs: RUNS, why: [...new Set(why)].slice(0, 2) });
  console.log(`${pass === RUNS ? "PASS" : "FAIL"}  ${pass}/${RUNS}  ${name}${why.length ? "   <- " + [...new Set(why)][0] : ""}`);
}
const total = results.reduce((a, r) => a + r.pass, 0), runs = results.reduce((a, r) => a + r.runs, 0);
console.log(`\nreliability: ${total}/${runs} = ${(100 * total / runs).toFixed(1)}%  (${results.filter((r) => r.pass === r.runs).length}/${results.length} scenarios perfect)`);
if (OUT) writeFileSync(OUT, JSON.stringify({ total, runs, results }, null, 2));
process.exit(0);
