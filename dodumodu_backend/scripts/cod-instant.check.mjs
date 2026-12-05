// Pay on delivery must not wait for the bot check: the order request starts in the same tap, with or without a token.
//   node scripts/cod-instant.check.mjs     (needs: cd ../dodumodu_site && npm run build)
import { mkdirSync } from "node:fs";
import { chromium, startServer } from "./perf-lib.mjs";
mkdirSync("/tmp/dockimg", { recursive: true });
const srv = startServer({ images: "/tmp/dockimg" });
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  " + d : ""}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = []; page.on("pageerror", (e) => errors.push(e.message));
  // Cloudflare is unreachable/slow here (the worst case for a customer): the script request hangs.
  await page.route("**/challenges.cloudflare.com/**", () => {});
  await page.addInitScript(() => {
    document.addEventListener("click", () => { sessionStorage.setItem("tc", String(performance.timeOrigin + performance.now())); }, true);
    const f = window.fetch; window.fetch = function (u, o) { if (/create-order/.test(String(u))) { sessionStorage.setItem("tf", String(performance.timeOrigin + performance.now())); sessionStorage.setItem("tb", String(o && o.body)); } return f.apply(this, arguments); };
  });
  await page.route("**/create-order", (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "Server-Timing": "app;dur=42" }, body: JSON.stringify({ reference: "R1", checkoutUrl: "" }) }));
  const health = [];
  await page.route("**/health", (r) => { health.push(Date.now()); r.fulfill({ status: 200, contentType: "application/json", body: "{\"ok\":true}" }); });
  const timings = [];
  await page.route("**/order-timing", (r) => { timings.push(r.request().postData()); r.fulfill({ status: 204 }); });
  await page.goto(`${srv.base}/p/`, { waitUntil: "load" }); await sleep(500);
  const hasForm = await page.evaluate(() => !!document.getElementById("order-form"));
  check("order form present", hasForm);
  const set = (n, v) => page.evaluate(([n, v]) => { const e = document.querySelector(`#order-form [name="${n}"]`); if (e) { e.value = v; e.dispatchEvent(new Event("input", { bubbles: true })); e.dispatchEvent(new Event("change", { bubbles: true })); } }, [n, v]);
  await set("customerName", "Chioma Adeyemi"); await set("phone", "08012345678"); await set("whatsapp", "08012345678");
  await set("address", "12 Allen Avenue, Ikeja"); await set("state", "Lagos"); await set("deliveryDate", "tomorrow");
  await page.evaluate(() => { const c = document.querySelector("#order-form input[name=paymentMethod][value=cod]"); if (c && !c.disabled) { c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); } });
  const pm = await page.evaluate(() => document.getElementById("order-form").elements["paymentMethod"].value);
  check("Pay on delivery selected", pm === "cod", pm);
  await sleep(900); // typing paused: the form is complete
  check("connection warm-up sent once the form was complete, before the tap", health.length === 1, String(health.length));
  await page.click("#order-form button[type=submit]"); await sleep(400);
  await page.waitForLoadState("load").catch(() => {});
  const t = await page.evaluate(() => ({ click: +sessionStorage.getItem("tc"), fetch: +sessionStorage.getItem("tf") || undefined, body: sessionStorage.getItem("tb") }));
  check("the order request started", typeof t.fetch === "number");
  const gap = t.fetch - t.click;
  check("click to request is far under the old 10 s wait", gap < 100, `${gap.toFixed(1)} ms (no token, Cloudflare hanging)`);
  check("sent without a token", JSON.parse(t.body).turnstileToken === "");
  check("one timing report was beaconed", timings.length === 1, String(timings.length));
  const tm = timings[0] ? JSON.parse(timings[0]) : {};
  check("report has numbers only and the right keys", tm.ref === "R1" && tm.attempts === 1 && tm.pay === "cod" && tm.warm === true && typeof tm.ttfb === "number" && typeof tm.total === "number" && tm.server === 42 && !/name|phone|address|token/i.test(JSON.stringify(Object.keys(tm))), JSON.stringify(tm));
  check("no script errors", errors.length === 0, errors.join("|"));
} finally { await browser.close(); srv.server.close(); }
const bad = results.filter((r) => !r).length; console.log(`\n${results.length - bad}/${results.length} passed`); process.exit(bad ? 1 : 0);
