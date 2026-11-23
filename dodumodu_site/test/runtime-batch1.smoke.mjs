import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

/* Batch 1 runtime corrections, against the BUILT page and bundle (npm run build first):
 *   - the sticky bar is one controller and its scheduling is genuinely coalesced (one read per frame, height written only on change)
 *   - the bundle owns the form (form[data-enhanced]) only after its handlers exist; a failed start leaves the guard in charge
 *   - an unexpected exception anywhere in a submission restores the buttons, keeps the customer's details and the SAME idempotency key
 * The page is loaded the way a published one is: the preview-only scripts (data-role="preview") are not run. */

const DIST = new URL("../dist/", import.meta.url);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DATA = {
  product: { id: 1, slug: "glow-serum", name: "Glow", price: 1500000, packageOptions: [] },
  images: [], testimonials: [], deliveryOptions: ["tomorrow", "next_tomorrow"],
  paymentRules: { codStates: ["Lagos"], codBulkThreshold: 5 },
  discountTiers: [{ minQuantity: 1, discountPercent: 0, label: null }], maxOrderQuantity: 20,
};
const OK = { reference: "ddmd-1", status: "confirmed_cod", unitPrice: 1500000, quantity: 1, subtotal: 1500000, discountPercent: 0, discountAmount: 0, amount: 1500000 };

async function boot({ mutate, respond } = {}) {
  let html = readFileSync(new URL("products/glow-serum/index.html", DIST), "utf8");
  const js = readFileSync(new URL(html.match(/site\.[a-f0-9]+\.min\.js/)[0], DIST), "utf8");
  html = html.replace(/<script data-role="preview">[\s\S]*?<\/script>/g, ""); // a published page does not carry them
  const warnings = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => { if (!/Not implemented: navigation/.test(e.message)) warnings.push(`jsdomError ${e.message}`); });
  vc.on("warn", (m) => warnings.push(m));
  vc.on("error", (m) => warnings.push(m));
  const dom = new JSDOM(html, { url: "https://shop.example/products/glow-serum/", runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc });
  const { window } = dom;
  const posts = [];
  window.fetch = async (url, o) => {
    if (String(url).includes("/page-data/")) return { ok: true, json: async () => DATA };
    if (String(url).includes("/create-order")) { const body = JSON.parse(o.body); posts.push(body); return respond ? respond(posts.length, body) : { ok: true, status: 200, json: async () => OK }; }
    throw new Error(`unexpected fetch ${url}`);
  };
  window.requestIdleCallback = (fn) => fn();
  window.Element.prototype.scrollIntoView = function () {};
  if (!window.crypto?.randomUUID) window.crypto = Object.assign(window.crypto ?? {}, { randomUUID: () => "key-0001" });
  if (mutate) mutate(window, window.document);
  window.eval(js);
  await sleep(60);
  return { window, doc: window.document, posts, warnings };
}

function fill(doc) {
  const set = (n, v) => { const el = doc.querySelector(`[name='${n}']`); el.value = v; el.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true })); };
  set("customerName", "Chioma Adeyemi"); set("phone", "08012345678"); set("whatsapp", "08012345678");
  set("address", "12 Allen Avenue, Ikeja"); set("state", "Lagos"); set("deliveryDate", "tomorrow"); set("paymentMethod", "cod");
}
const submit = (doc) => doc.getElementById("order-form").dispatchEvent(new doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));

/* ---------- 1. Sticky bar: one controller, one coalesced path ---------- */
{
  const { window, doc } = await boot({
    mutate(w, d) {
      const frames = (w.__frames = []);
      w.requestAnimationFrame = (cb) => frames.push(cb);
    },
  });
  const bar = doc.querySelector("[data-stick]");
  const benefits = doc.getElementById("benefits");
  assert.ok(bar && benefits, "the page has the sticky header and the benefits anchor");
  assert.equal(bar.getAttribute("data-stick-ready"), "1", "stick.js took the bar");
  assert.equal(doc.querySelectorAll("[data-stick]").length, 1, "one header in the markup, nothing cloned");

  let benefitsTop = 500, reads = 0, height = 70, writes = 0;
  benefits.getBoundingClientRect = () => { reads += 1; return { top: benefitsTop, bottom: benefitsTop + 100 }; };
  Object.defineProperty(bar, "offsetHeight", { get: () => height });
  const style = doc.documentElement.style;
  const setProperty = style.setProperty.bind(style);
  style.setProperty = (...a) => { writes += 1; return setProperty(...a); };
  const frames = window.__frames;
  const runFrames = () => { while (frames.length) frames.shift()(); };
  runFrames(); // anything booked while loading

  // 200 scroll events and 20 resize events inside one frame book ONE frame and cost ONE read.
  reads = 0;
  for (let i = 0; i < 200; i++) window.dispatchEvent(new window.Event("scroll"));
  for (let i = 0; i < 20; i++) window.dispatchEvent(new window.Event("resize"));
  assert.equal(frames.length, 1, "220 events book exactly one animation frame");
  assert.equal(reads, 0, "no layout read happens inside an event handler");
  runFrames();
  assert.equal(reads, 1, "one read of the anchor for the whole burst");
  assert.equal(bar.classList.contains("is-on"), false, "far from #benefits: the bar is not pinned");

  // Crossing the threshold pins it; height is measured and written once, however many frames follow.
  benefitsTop = 50; writes = 0;
  window.dispatchEvent(new window.Event("scroll")); runFrames(); runFrames();
  assert.equal(bar.classList.contains("is-on"), true, "within 100px of #benefits: pinned");
  assert.ok(doc.body.classList.contains("stick-on"));
  assert.equal(style.getPropertyValue("--stick-h"), "70px");
  for (let i = 0; i < 30; i++) { window.dispatchEvent(new window.Event("scroll")); runFrames(); }
  assert.equal(writes, 1, "the sticky height is written once, not on every frame");

  // Resize re-measures, and writes only because the height really changed.
  height = 84; window.dispatchEvent(new window.Event("resize")); runFrames(); runFrames();
  assert.equal(style.getPropertyValue("--stick-h"), "84px");
  assert.equal(writes, 2);
  window.dispatchEvent(new window.Event("resize")); runFrames(); runFrames();
  assert.equal(writes, 2, "a resize that changes nothing writes nothing");

  // Scroll reversal: the same threshold takes it off again.
  benefitsTop = 500; window.dispatchEvent(new window.Event("scroll")); runFrames();
  assert.equal(bar.classList.contains("is-on"), false, "scrolling back up unpins it at the same threshold");
  assert.ok(!doc.body.classList.contains("stick-on"));
  // Back/forward navigation: pageshow re-evaluates through the same path (setTimeout 100 -> one frame).
  benefitsTop = 50; window.dispatchEvent(new window.Event("pageshow")); await sleep(130); runFrames();
  assert.equal(bar.classList.contains("is-on"), true, "a page restored from the back/forward cache re-pins correctly");
  window.close();
  console.log("PASS  sticky bar: one controller, one coalesced frame per burst, height written only on change");
}

/* ---------- 2. Ownership is declared only after critical init succeeded ---------- */
{
  // Critical: the retry button the submit flow needs is missing -> init fails before any handler exists.
  const { doc, window, warnings } = await boot({ mutate(w, d) { d.getElementById("manual-retry-button").remove(); }, respond: undefined });
  const form = doc.getElementById("order-form");
  assert.notEqual(form.dataset.enhanced, "true", "a failed start must not claim the form");
  assert.ok(warnings.some((w) => /critical init/.test(w)), `the failure is reported, once, as critical (${JSON.stringify(warnings)})`);
  assert.equal(warnings.filter((w) => /critical init/.test(w)).length, 1);
  assert.ok(!warnings.join(" ").includes("Chioma"), "diagnostics carry no customer data");
  // The page's guard is still in charge: no reload through the browser's own submit, and the customer is told.
  fill(doc);
  const ev = new window.Event("submit", { bubbles: true, cancelable: true });
  form.dispatchEvent(ev);
  assert.equal(ev.defaultPrevented, true, "the guard stops the native submit");
  assert.match(doc.querySelector(".form-status").textContent, /still loading/i, "and says so");
  window.close();

  // Optional: the package/delivery lists fail; the order form itself is fine and the bundle owns it.
  const b = await boot({ mutate(w, d) { d.querySelector("[name='deliveryDate']").remove(); } });
  assert.equal(b.doc.getElementById("order-form").dataset.enhanced, "true", "an optional failure does not take the form away from the bundle");
  assert.ok(b.warnings.some((w) => /optional option-lists/.test(w)), "optional failure is reported as optional");
  b.window.close();

  // Healthy start: owned once, no diagnostics.
  const ok = await boot();
  assert.equal(ok.doc.getElementById("order-form").dataset.enhanced, "true");
  assert.deepEqual(ok.warnings.filter((w) => /storefront/.test(w)), [], "a healthy start is silent");
  const ev2 = new ok.window.Event("submit", { bubbles: true, cancelable: true });
  fill(ok.doc); ok.doc.getElementById("order-form").dispatchEvent(ev2);
  await sleep(150);
  assert.equal(ok.posts.length, 1, "when the bundle owns the form, the guard stays out and the order is placed");
  ok.window.close();
  console.log("PASS  init: ownership only after critical init, failure reported once, guard keeps the form safe, optional failures isolated");
}

/* ---------- 3. Unexpected exceptions in a submission restore the UI ---------- */
function expectRecovered(label, { window, doc, posts }, expectedPosts) {
  const button = doc.querySelector(".submit-button");
  assert.equal(button.disabled, false, `${label}: the submit button is live again`);
  assert.equal(button.dataset.loading, "false", `${label}: the spinner stopped`);
  assert.equal(doc.getElementById("manual-retry-button").disabled, false, `${label}: the retry button is live`);
  assert.equal(doc.querySelector("[name='customerName']").value, "Chioma Adeyemi", `${label}: the customer's details are still there`);
  assert.equal(posts.length, expectedPosts, `${label}: ${expectedPosts} order request(s), no duplicates`);
}

// 3a. payload preparation throws
{
  const t = await boot();
  fill(t.doc);
  const form = t.doc.getElementById("order-form");
  const realElements = form.elements; let boom = true;
  Object.defineProperty(form, "elements", { configurable: true, get: () => new Proxy(realElements, { get: (t, k) => { if (boom && k === "website") throw new Error("payload boom"); const v = Reflect.get(t, k); return typeof v === "function" ? v.bind(t) : v; } }) });
  submit(t.doc); await sleep(100);
  expectRecovered("payload", t, 0);
  assert.ok(t.warnings.some((w) => /critical submit: payload boom/.test(w)));
  assert.match(t.doc.querySelector(".form-status").textContent, /tap Place order again/);
  // ...and the next tap works and is a normal order.
  boom = false;
  submit(t.doc); await sleep(150);
  assert.equal(t.posts.length, 1, "after recovery the same form can be sent");
  t.window.close();
}

// 3b. token acquisition throws (bot check configured, its script cannot even be requested)
{
  const t = await boot({ mutate(w, d) { d.getElementById("cf-turnstile").dataset.sitekey = "0xKEY"; } });
  const set = (n, v) => { t.doc.querySelector(`[name='${n}']`).value = v; };
  set("customerName", "Chioma Adeyemi"); set("phone", "08012345678"); set("whatsapp", "08012345678");
  set("address", "12 Allen Avenue, Ikeja"); set("state", "Lagos"); set("deliveryDate", "tomorrow"); set("paymentMethod", "cod");
  t.doc.head.appendChild = () => { throw new Error("token boom"); };
  submit(t.doc); await sleep(100);
  expectRecovered("token", t, 0);
  assert.ok(t.warnings.some((w) => /critical submit: token boom/.test(w)));
  t.window.close();
}

// 3c. response handling throws AFTER the order was recorded: never re-sent, never stuck, thank-you handed the result
{
  const t = await boot();
  fill(t.doc);
  const form = t.doc.getElementById("order-form");
  form.reset = () => { throw new Error("reset boom"); };
  submit(t.doc); await sleep(200);
  expectRecovered("response", t, 1);
  const key = t.window.sessionStorage.getItem("skincare_order_idempotency_key");
  assert.equal(key, t.posts[0].idempotencyKey, "the same key is kept, so a second tap can only ever be the SAME order");
  assert.equal(JSON.parse(t.window.sessionStorage.getItem("skincare_last_order")).reference, OK.reference, "thank-you still gets the server's answer");
  assert.match(t.doc.querySelector(".form-status").textContent, /received your order|have your order/i);
  assert.ok(t.warnings.some((w) => /critical response: reset boom/.test(w)));
  t.window.close();
}

// 3d. manual retry: the same idempotency key, and an exception there restores both buttons
{
  const t = await boot({ respond: (n) => (n <= 3 ? { ok: false, status: 503, json: async () => ({ error: "Busy" }) } : { ok: true, status: 200, json: async () => OK }) });
  fill(t.doc);
  submit(t.doc); await sleep(3200); // 3 attempts with the 0.8s + 1.6s back-off
  assert.equal(t.posts.length, 3);
  assert.equal(t.doc.getElementById("retry-banner").dataset.visible, "true", "the retry banner is offered");
  t.doc.getElementById("order-form").reset = () => { throw new Error("retry boom"); };
  t.doc.getElementById("manual-retry-button").click(); await sleep(200);
  assert.equal(t.posts.length, 4, "one more request for the manual retry");
  assert.equal(new Set(t.posts.map((p) => p.idempotencyKey)).size, 1, "every attempt, manual retry included, carried the SAME key");
  expectRecovered("manual retry", t, 4);
  t.window.close();
}
console.log("PASS  submission: unexpected exceptions (payload, token, response, manual retry) restore the UI, keep the key, never duplicate");

/* ---------- 4. RECORD QUIETLY, THEN VERIFY: an early tap stores the order at once, the token upgrades the SAME order ---------- */
async function withCheck(opts = {}) {
  const t = await boot({
    ...opts,
    mutate(w, d) {
      d.getElementById("cf-turnstile").dataset.sitekey = "0xKEY";
      w.__cfgs = [];
      w.turnstile = { ready() {}, execute() { w.__executes = (w.__executes || 0) + 1; }, render(_el, cfg) { w.__cfgs.push(cfg); return "w" + w.__cfgs.length; }, remove() {}, reset() {} };
      const st = w.setTimeout.bind(w);
      w.setTimeout = (fn, ms, ...a) => st(fn, ms >= 40000 ? 700 : ms, ...a); // the 45s human-check wait, compressed for the test
    },
  });
  const status = () => t.doc.querySelector(".form-status").textContent;
  const button = t.doc.querySelector(".submit-button");
  const solve = (token) => t.window.__cfgs.at(-1).callback(token);
  return { ...t, status, button, solve };
}

// 4a. tap before the check is done: told to wait (never told it is recorded); one tokenless post under the key, then the same key with the token
{
  const t = await withCheck();
  fill(t.doc);
  submit(t.doc); await sleep(100);
  t.window.__turnstileLoaded?.(); await sleep(50);
  assert.match(t.status(), /completing the human verification/i, "the customer is told to wait for the human check");
  assert.equal(t.posts.length, 1, "the order is stored quietly while the check runs");
  assert.equal(t.posts[0].turnstileToken, "", "...without a token (the server flags it unverified)");
  assert.doesNotMatch(t.status(), /recorded|received|thank/i, "the customer is never shown that it is stored");
  assert.equal(t.button.disabled, true, "the button shows it is working (no second tap needed)");
  t.solve("tok-verified"); await sleep(250);
  assert.equal(t.posts.length, 2, "the token send follows once the check is done");
  assert.equal(t.posts[1].turnstileToken, "tok-verified", "...carrying the token");
  assert.equal(t.posts[1].idempotencyKey, t.posts[0].idempotencyKey, "...for the SAME order (same key), so the server upgrades it, never duplicates it");
  assert.equal(JSON.parse(t.window.sessionStorage.getItem("skincare_last_order")).reference, OK.reference, "and the customer proceeds to the thank-you page");
  assert.equal(t.doc.querySelector("[name='customerName']").value, "", "the form is cleared only after the order is in");
  t.window.close();
}

// 4b. the check does not finish: order stays stored, customer told to retry, details kept, every post shares one key
{
  const t = await withCheck();
  fill(t.doc);
  submit(t.doc); await sleep(100);
  t.window.__turnstileLoaded?.();
  await sleep(900); // the (compressed) wait runs out with no token
  assert.equal(t.posts.length, 1, "the order was stored quietly and nothing else was sent");
  assert.equal(t.posts[0].turnstileToken, "");
  assert.match(t.status(), /has not finished yet/i, "the customer is told, and what to do (honest: still trying, never a hard failure)");
  assert.equal(t.button.disabled, false, "the button is live again");
  assert.equal(t.doc.querySelector("[name='customerName']").value, "Chioma Adeyemi", "details kept");
  const key1 = t.window.sessionStorage.getItem("skincare_order_idempotency_key");
  submit(t.doc); await sleep(100);
  t.window.__turnstileLoaded?.(); await sleep(30);
  t.solve("tok-second"); await sleep(250);
  assert.ok(t.posts.every((x) => x.idempotencyKey === key1), "every send is under the key chosen at the first tap: a reload or repeat can never make a second order");
  assert.equal(t.posts.at(-1).turnstileToken, "tok-second", "the retry ends with the verified send");
  t.window.close();
}

// 4b2. the wait gave up, then the SAME widget delivers its token: the parked order completes by itself under the same key
{
  const t = await withCheck();
  fill(t.doc);
  submit(t.doc); await sleep(100);
  t.window.__turnstileLoaded?.();
  await sleep(900);
  assert.match(t.status(), /has not finished yet/i);
  const key = t.window.sessionStorage.getItem("skincare_order_idempotency_key");
  assert.equal(t.window.__cfgs.length, 1, "the working solve was not torn down and rebuilt just because the wait ended");
  t.solve("tok-late"); await sleep(300);
  assert.equal(t.posts.length, 2, "the late token sends the parked order");
  assert.equal(t.posts[1].turnstileToken, "tok-late");
  assert.equal(t.posts[1].idempotencyKey, key, "...as the SAME order");
  assert.ok(JSON.parse(t.window.sessionStorage.getItem("skincare_last_order")).reference, "and the customer proceeds to the thank-you page without tapping again");
  t.window.close();
}

// 4b3. a late token must NOT send an order the customer has since edited
{
  const t = await withCheck();
  fill(t.doc);
  submit(t.doc); await sleep(100);
  t.window.__turnstileLoaded?.();
  await sleep(900);
  t.doc.querySelector("[name='customerName']").value = "Someone Else";
  t.solve("tok-late"); await sleep(300);
  assert.equal(t.posts.length, 1, "an edited form is left for the customer to resubmit");
  t.window.close();
}

// 4b4. the message never says the check failed while a token is in the form
{
  const t = await withCheck();
  fill(t.doc);
  submit(t.doc); await sleep(100);
  t.window.__turnstileLoaded?.(); await sleep(50);
  t.solve("tok-now"); await sleep(250);
  assert.doesNotMatch(t.status(), /not finished|failed/i);
  t.window.close();
}

// 4c. a token that is already there: no waiting at all
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(1500); // typing paused: the check starts quietly in the background, as on a real visit
  t.window.__turnstileLoaded?.(); await sleep(1100); // not urgent: drawn after the usual gap
  t.solve("tok-early"); await sleep(30);
  submit(t.doc); await sleep(150);
  assert.equal(t.posts.length, 1, "with a fresh token in hand the order goes straight out");
  assert.equal(t.posts[0].turnstileToken, "tok-early");
  t.window.close();
}

// 4d. the site key itself is wrong (nobody can ever pass): taking no orders at all would be worse; the order goes through
//     without a token and the server stores it flagged as unverified
{
  const t = await withCheck();
  fill(t.doc);
  submit(t.doc); await sleep(100);
  t.window.__turnstileLoaded?.(); await sleep(30);
  t.window.__cfgs.at(-1)["error-callback"]("110200"); await sleep(250);
  assert.ok(t.posts.length >= 1 && t.posts.every((x) => x.turnstileToken === ""), "a misconfigured check does not take down ordering");
  assert.equal(new Set(t.posts.map((x) => x.idempotencyKey)).size, 1, "all under one key");
  assert.ok(t.warnings.some((w) => /human check is not set up/.test(w)), "and the owner can see why in the console");
  t.window.close();
}
console.log("PASS  record-quietly-then-verify: stored at once, upgraded with the token under one key, no duplicate on retry");
