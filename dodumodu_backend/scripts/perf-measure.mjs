// Measures how fast the PUBLISHED storefront page loads in real Chromium on slow phones' conditions, and writes the medians as JSON.
//   node scripts/perf-measure.mjs --label before --images /tmp/perfimg/cur --out /tmp/before.json [--runs 7]
// Needs `npm run build` in dodumodu_site first. Each run is a brand-new browser context (cold cache) with network and CPU throttled
// through the DevTools protocol. It measures the page, not Cloudflare: the Worker's own placement/cold-start time is NOT in these numbers.
import { writeFileSync } from "node:fs";
import { chromium, startServer } from "./perf-lib.mjs";
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const LABEL = arg("label", "run"), IMAGES = arg("images", "/tmp/perfimg2/cur"), OUT = arg("out", ""), RUNS = Number(arg("runs", "7"));
const { server, base } = startServer({ images: IMAGES });

// down/up in bytes per second; latency is the round-trip added to every request.
const PROFILES = {
  "4G, mid phone (1.6 Mbps, 150 ms RTT, CPU 4x)": { down: 1.6e6 / 8, up: 0.75e6 / 8, latency: 150, cpu: 4 },
  "Slow 3G, low-end phone (400 kbps, 400 ms RTT, CPU 6x)": { down: 0.4e6 / 8, up: 0.4e6 / 8, latency: 400, cpu: 6 },
};
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

async function once(browser, p) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("Network.enable"); await cdp.send("Performance.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, downloadThroughput: p.down, uploadThroughput: p.up, latency: p.latency });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: p.cpu });
  let bytes = 0, imgBytes = 0; const imgs = [];
  cdp.on("Network.loadingFinished", (e) => { bytes += e.encodedDataLength; });
  cdp.on("Network.responseReceived", (e) => { if (e.type === "Image") imgs.push(e.requestId); });
  const sizes = {}; cdp.on("Network.loadingFinished", (e) => { sizes[e.requestId] = e.encodedDataLength; });
  await page.addInitScript(() => {
    window.__m = { lcp: 0, fcp: 0, ready: 0 };
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__m.lcp = e.startTime; }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.name === "first-contentful-paint") window.__m.fcp = e.startTime; }).observe({ type: "paint", buffered: true });
    const t = setInterval(() => { const f = document.getElementById("order-form"); if (f && f.dataset.enhanced === "true") { window.__m.ready = performance.now(); clearInterval(t); } }, 5);
  });
  await page.goto(`${base}/p/`, { waitUntil: "load", timeout: 120000 });
  await page.waitForFunction(() => window.__m.ready > 0, null, { timeout: 120000 });
  await page.waitForTimeout(800);
  const m = await page.evaluate(() => { const n = performance.getEntriesByType("navigation")[0]; return { ...window.__m, ttfb: n.responseStart, dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd }; });
  const metrics = Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));
  for (const id of imgs) imgBytes += sizes[id] || 0;
  await ctx.close();
  return { ...m, scriptMs: metrics.ScriptDuration * 1000, taskMs: metrics.TaskDuration * 1000, kb: bytes / 1024, imgKb: imgBytes / 1024 };
}

const browser = await chromium.launch();
const result = { label: LABEL, runs: RUNS, images: IMAGES, profiles: {} };
for (const [name, p] of Object.entries(PROFILES)) {
  const rows = [];
  for (let i = 0; i < RUNS; i++) rows.push(await once(browser, p));
  const keys = Object.keys(rows[0]);
  result.profiles[name] = Object.fromEntries(keys.map((k) => [k, Math.round(median(rows.map((r) => r[k])) * 10) / 10]));
  console.log(`\n${LABEL} | ${name}`);
  console.table(result.profiles[name]);
}
await browser.close(); server.close();
if (OUT) writeFileSync(OUT, JSON.stringify(result, null, 2));
