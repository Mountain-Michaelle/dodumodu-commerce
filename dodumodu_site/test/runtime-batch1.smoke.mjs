import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync, readdirSync } from "node:fs";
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
  const warnings = []; // what the page REPORTED (silently, to the server), worded like the old console line so the checks below read the same
  const consoleOut = []; // what the page wrote to the browser console: must stay empty
  const navigations = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => {
    if (/Not implemented: navigation/.test(e.message)) navigations.push(e.message);
    else warnings.push(`jsdomError ${e.message}`);
  });
  vc.on("warn", (m) => consoleOut.push(m));
  vc.on("error", (m) => consoleOut.push(m));
  vc.on("log", (m) => consoleOut.push(m));
  const dom = new JSDOM(html, { url: "https://shop.example/products/glow-serum/", runScripts: "dangerously", pretendToBeVisual: true, virtualConsole: vc });
  const { window } = dom;
  const posts = [];
  window.navigator.sendBeacon = (url, blob) => { // the silent error reporter
    const r = JSON.parse(blob.__text ?? "{}");
    if (r.kind === "stage") warnings.push(`[storefront] ${r.critical ? "critical" : "optional"} ${r.stage}: ${r.message}`);
    else warnings.push(`[report] ${r.kind}: ${r.message}`);
    return true;
  };
  window.Blob = class { constructor(parts, o) { this.__text = parts.join(""); this.type = o && o.type; } };
  window.fetch = async (url, o) => {
    if (String(url).includes("/page-data/")) return { ok: true, json: async () => DATA };
    if (String(url).includes("/create-order") || String(url).includes("rfdgttddj_fggfghhjh")) { const body = JSON.parse(o.body); posts.push(body); (window.__orderUrls ??= []).push(String(url)); return respond ? respond(posts.length, body, o) : { ok: true, status: 200, json: async () => OK }; }
    throw new Error(`unexpected fetch ${url}`);
  };
  window.requestIdleCallback = (fn) => fn();
  window.Element.prototype.scrollIntoView = function () {};
  if (!window.crypto?.randomUUID) window.crypto = Object.assign(window.crypto ?? {}, { randomUUID: () => "key-0001" });
  // Test-only clock changes: the order form's 10 s wait for the check runs as 300 ms, and there is an idle slot a few ms after a request
  // (jsdom has no requestIdleCallback). Nothing else about timing is altered.
  const realSetTimeout = window.setTimeout.bind(window);
  window.setTimeout = (fn, ms, ...a) => realSetTimeout(fn, ms === 10000 ? 300 : ms === 600 ? 40 : ms, ...a);
  window.requestIdleCallback = (fn) => realSetTimeout(() => fn({ didTimeout: false }), 5);
  window.cancelIdleCallback = (id) => window.clearTimeout(id);
  // jsdom fetches no external script: the bot check's own file (check.<hash>.min.js, fetched at the first form selection) is served from dist.
  const checkName = readdirSync(new URL(".", DIST)).find((f) => /^check\.[a-f0-9]{8}\.min\.js$/.test(f));
  const headAppend = window.document.head.appendChild.bind(window.document.head);
  window.document.head.appendChild = (node) => {
    if (node && node.tagName === "SCRIPT" && /\/check\.[a-f0-9]{8}\.min\.js$/.test(node.src || "")) {
      (window.__checkRequests ??= []).push(node.src);
      realSetTimeout(() => { window.eval(readFileSync(new URL(checkName, DIST), "utf8")); node.onload && node.onload(); }, 5);
      return node;
    }
    return headAppend(node);
  };
  if (mutate) mutate(window, window.document);
  window.eval(js);
  await sleep(60);
  return { window, doc: window.document, posts, warnings, consoleOut, navigations };
}

function fill(doc) {
  const set = (n, v) => {
    if (n === "paymentMethod") {
      const radio = doc.querySelector(`input[name='paymentMethod'][value='${v}']`);
      if (radio) radio.checked = true;
      return;
    }
    const el = doc.querySelector(`[name='${n}']`);
    el.value = v;
    el.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
  };
  set("customerName", "Chioma Adeyemi"); set("phone", "08012345678"); set("whatsapp", "08012345678");
  set("address", "12 Allen Avenue, Ikeja");
  // leaving the address field (or an autofill) raises `change`: the one event that starts the human check
  doc.querySelector("[name='address']").dispatchEvent(new doc.defaultView.Event("change", { bubbles: true }));
  set("state", "Lagos"); set("deliveryDate", "tomorrow"); set("paymentMethod", "cod");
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
  const benefits = doc.querySelector("[data-stick-sentinel]");
  assert.ok(bar && benefits, "the page has the sticky header and the intro-end sentinel it anchors to");
  assert.ok(doc.getElementById("benefits"), "the benefits section is still present on this page");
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
  assert.equal(bar.classList.contains("is-on"), false, "far from the sentinel: the bar is not pinned");

  // Crossing the threshold pins it; height is measured and written once, however many frames follow.
  benefitsTop = 50; writes = 0;
  window.dispatchEvent(new window.Event("scroll")); runFrames(); runFrames();
  assert.equal(bar.classList.contains("is-on"), true, "within 100px of the sentinel: pinned");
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
  const { doc, window, warnings, consoleOut } = await boot({ mutate(w, d) { d.getElementById("manual-retry-button").remove(); }, respond: undefined });
  const form = doc.getElementById("order-form");
  assert.notEqual(form.dataset.enhanced, "true", "a failed start must not claim the form");
  assert.ok(warnings.some((w) => /critical init/.test(w)), `the failure is reported, once, as critical (${JSON.stringify(warnings)})`);
  assert.equal(warnings.filter((w) => /critical init/.test(w)).length, 1);
  assert.ok(!warnings.join(" ").includes("Chioma"), "diagnostics carry no customer data");
  assert.deepEqual(consoleOut, [], "a failure writes nothing to the browser console");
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

// 3b. the optional check cannot even request its script: the order is unaffected (one tokenless request, nothing thrown into the submit)
{
  const t = await boot({ mutate(w, d) { d.getElementById("cf-turnstile").dataset.sitekey = "0xKEY"; } });
  const set = (n, v) => { if (n === "paymentMethod") t.doc.querySelector(`input[name='paymentMethod'][value='${v}']`).checked = true; else t.doc.querySelector(`[name='${n}']`).value = v; };
  set("customerName", "Chioma Adeyemi"); set("phone", "08012345678"); set("whatsapp", "08012345678");
  set("address", "12 Allen Avenue, Ikeja"); set("state", "Lagos"); set("deliveryDate", "tomorrow"); set("paymentMethod", "cod");
  t.doc.head.appendChild = () => { throw new Error("script boom"); };
  submit(t.doc); await sleep(150);
  assert.equal(t.posts.length, 1, "the order is sent regardless of the check");
  assert.equal(t.posts[0].turnstileToken, "", "...without a token");
  assert.deepEqual(t.warnings.filter((w) => /critical/.test(w)), [], "nothing critical was reported");
  t.window.close();
}

// 3c. response handling throws AFTER the order was recorded: never re-sent, never stuck, thank-you handed the result
{
  const t = await boot();
  fill(t.doc);
  const form = t.doc.getElementById("order-form");
  // The page-leaving reset now happens at pagehide, so the response handler fails when it registers it.
  const realAdd = t.window.addEventListener.bind(t.window);
  t.window.addEventListener = (name, ...rest) => { if (name === "pagehide") throw new Error("reset boom"); return realAdd(name, ...rest); };
  submit(t.doc); await sleep(200);
  expectRecovered("response", t, 1);
  const key = t.window.sessionStorage.getItem("skincare_order_idempotency_key");
  assert.equal(key, t.posts[0].idempotencyKey, "the same key is kept, so a second tap can only ever be the SAME order");
  assert.equal(JSON.parse(t.window.sessionStorage.getItem("skincare_last_order")).reference, OK.reference, "thank-you still gets the server's answer");
  assert.match(t.doc.querySelector(".form-status").textContent, /order saved/i);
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
  const realAdd2 = t.window.addEventListener.bind(t.window);
  t.window.addEventListener = (name, ...rest) => { if (name === "pagehide") throw new Error("retry boom"); return realAdd2(name, ...rest); };
  t.doc.getElementById("manual-retry-button").click(); await sleep(200);
  assert.equal(t.posts.length, 4, "one more request for the manual retry");
  assert.equal(new Set(t.posts.map((p) => p.idempotencyKey)).size, 1, "every attempt, manual retry included, carried the SAME key");
  expectRecovered("manual retry", t, 4);
  t.window.close();
}
console.log("PASS  submission: unexpected exceptions (payload, token, response, manual retry) restore the UI, keep the key, never duplicate");

/* ---------- 4. The order never waits for the optional human check ---------- */
async function withCheck(opts = {}) {
  const t = await boot({
    ...opts,
    mutate(w, d) {
      d.getElementById("cf-turnstile").dataset.sitekey = "0xKEY";
      w.__cfgs = [];
      w.turnstile = { execute() { w.__executes = (w.__executes || 0) + 1; }, render(_el, cfg) { w.__cfgs.push(cfg); return "w" + w.__cfgs.length; }, remove() { w.__removed = (w.__removed || 0) + 1; }, reset() { w.__resets = (w.__resets || 0) + 1; } };
    },
  });
  const status = () => t.doc.querySelector(".form-status").textContent;
  const button = t.doc.querySelector(".submit-button");
  const solve = (token) => t.window.__cfgs.at(-1).callback(token);
  const last = () => { try { return JSON.parse(t.window.sessionStorage.getItem("skincare_last_order")); } catch { return null; } };
  return { ...t, status, button, solve, last };
}

// 4-lazy. the bot check's own file is not fetched at load; the first selection in the form fetches it once, and the check then runs as before
{
  const t = await withCheck();
  await sleep(200);
  assert.equal((t.window.__checkRequests || []).length, 0, "nothing for the check is requested at page load");
  const field = t.doc.querySelector("[name='customerName']");
  field.dispatchEvent(new t.window.FocusEvent("focusin", { bubbles: true })); await sleep(60);
  field.dispatchEvent(new t.window.FocusEvent("focusin", { bubbles: true })); await sleep(60);
  assert.equal(t.window.__checkRequests.length, 1, "the first selection fetches it, once");
  assert.ok(t.window.document.head.querySelector('script[src*="challenges.cloudflare.com"]'));
  t.window.close();
}
console.log("PASS  bot check file: not fetched at load, fetched once at the first form selection");

// 4a. a fresh token is already in the form: it goes out with the order, straight away
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(1500); // typing paused
  t.window.__turnstileLoaded?.(); await sleep(60);
  assert.equal(t.window.__cfgs.length, 1, "the widget was drawn once, after the script loaded");
  t.solve("tok-early"); await sleep(30);
  submit(t.doc); await sleep(150);
  assert.equal(t.posts.length, 1, "with a fresh token in hand the order goes straight out");
  assert.equal(t.posts[0].turnstileToken, "tok-early");
  assert.ok(t.last()?.reference, "and the customer is on their way to the thank-you page");
  t.window.close();
}


// 4a2. Pay Now never waits for a Turnstile token: submit immediately and hand off to hosted Paystack checkout.
{
  const t = await withCheck({
    respond: () => ({
      ok: true, status: 200,
      json: async () => ({ ...OK, paymentMethod: "pay_now", checkoutUrl: "https://checkout.paystack.com/test-session" }),
    }),
  });
  fill(t.doc);
  assert.equal(t.doc.querySelector('[name="customerEmail"]'), null, "the order form has no email field");
  t.doc.getElementById("order-form").elements["paymentMethod"].value = "pay_now";
  assert.equal(t.doc.getElementById("order-form").elements["paymentMethod"].value, "pay_now");
  submit(t.doc);
  await sleep(80);
  assert.equal(t.posts.length, 1, "Pay Now posts immediately without waiting for the challenge");
  assert.equal(t.posts[0].paymentMethod, "pay_now");
  assert.equal("customerEmail" in t.posts[0] && t.posts[0].customerEmail !== undefined, false, "no email is sent");
  assert.equal(t.posts[0].turnstileToken, "", "no fresh token means no wait and no token");
  assert.equal(t.posts[0].checkSignal, "slow", "script still loading at tap time: main's evidence taxonomy");
  const order = t.last();
  assert.ok(order?.reference, "the saved order remains available for the callback");
  assert.ok(t.navigations.length > 0, "the browser starts navigation to hosted checkout");
  const source = readFileSync(new URL("../shared/scripts/orchestrate.js", import.meta.url), "utf8");
  assert.match(source, /window\.location\.href = result\.checkoutUrl/, "Pay Now uses the backend-provided checkout URL directly");
  t.window.close();
}

// 4b. NO token yet on Pay on Delivery: the order goes out at once without one, exactly like Pay Now. No waiting words, no countdown.
{
  const t = await withCheck();
  fill(t.doc);
  const seen = []; new t.window.MutationObserver(() => seen.push(t.status())).observe(t.doc.querySelector(".form-status"), { childList: true, characterData: true, subtree: true, attributes: true });
  const t0 = performance.now();
  submit(t.doc); await sleep(60);
  assert.equal(t.posts.length, 1, "exactly one request, sent in the same tap: nothing is waited for");
  assert.ok(performance.now() - t0 < 200, "no multi-second window");
  assert.equal(t.posts[0].turnstileToken, "", "...without a token (the server classifies it)");
  assert.equal(t.posts[0].checkSignal, "slow", "evidence: Cloudflare's script never finished loading (a slow network), so no challenge could appear");
  assert.ok(!seen.some((m) => /Securing|Please tick|Stay calm/.test(m)), `no waiting message: ${JSON.stringify(seen)}`);
  submit(t.doc); submit(t.doc); await sleep(30); // taps while the order is on its way start nothing
  assert.equal(t.posts.length, 1);
  assert.ok(t.last()?.reference, "the thank-you page is reached as soon as the server accepted the order");
  assert.equal(t.doc.querySelector("#retry-banner").dataset.visible, "false", "no retry banner for a check that did not finish");
  assert.notEqual(t.doc.querySelector(".form-status").dataset.tone, "error", "never an error banner");
  t.window.close();
}

// 4b2. the check ran while the form was filled and issued a token: it goes out with the order, straight away
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(100); t.window.__turnstileLoaded?.(); await sleep(60);
  t.solve("tok-in-time"); await sleep(30);
  submit(t.doc); await sleep(30);
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].turnstileToken, "tok-in-time");
  assert.equal(t.posts[0].checkSignal, "auto", "evidence: a token with no box shown");
  t.window.close();
}

// 4b3. Cloudflare's box is up when Place order is tapped: no scrolling, no countdown, the order goes at once as "refused"
{
  const t = await withCheck();
  let scrolled = 0;
  t.doc.getElementById("cf-turnstile").scrollIntoView = () => { scrolled += 1; };
  fill(t.doc);
  await sleep(100); t.window.__turnstileLoaded?.(); await sleep(60);
  t.window.__cfgs.at(-1)["before-interactive-callback"]();
  submit(t.doc); await sleep(60);
  assert.equal(scrolled, 0, "the page is never scrolled to the box");
  assert.equal(t.posts.length, 1, "submitted at once");
  assert.equal(t.posts[0].turnstileToken, "");
  assert.equal(t.posts[0].checkSignal, "refused", "evidence: challenge shown, not completed");
  assert.ok(t.window.__removed >= 1, "the widget is removed before the order goes out");
  assert.ok(t.last()?.reference, "straight to the thank-you page");
  assert.equal(t.doc.querySelector("#retry-banner").dataset.visible, "false");
  t.window.close();
}

// 4b4. nothing started the check (no phone change): Place order sends at once; it does not start a check it will not wait for
{
  const t = await withCheck();
  const set = (n, v) => { if (n === "paymentMethod") t.doc.querySelector(`input[name='paymentMethod'][value='${v}']`).checked = true; else t.doc.querySelector(`[name='${n}']`).value = v; };
  set("customerName", "Chioma Adeyemi"); set("phone", "08012345678"); set("whatsapp", "08012345678");
  set("address", "12 Allen Avenue, Ikeja"); set("state", "Lagos"); set("deliveryDate", "tomorrow"); set("paymentMethod", "cod");
  assert.equal(t.window.__cfgs.length, 0);
  submit(t.doc); await sleep(60);
  assert.equal(t.posts.length, 1, "sent in the same tap");
  assert.equal(t.posts[0].turnstileToken, "");
  t.window.close();
}

// 4b6. a click that fails before Place order: no reload, no retry, recorded as failed_click, the order goes at once
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(100); t.window.__turnstileLoaded?.(); await sleep(60);
  const drawn = t.window.__cfgs.length;
  const host = t.doc.getElementById("cf-turnstile");
  const frame = t.doc.createElement("iframe"); host.appendChild(frame);
  t.window.__cfgs.at(-1)["before-interactive-callback"]();
  frame.focus(); t.window.dispatchEvent(new t.window.Event("blur")); await sleep(10); // the customer clicked inside Cloudflare's frame
  t.window.__cfgs.at(-1)["error-callback"]("300030");
  submit(t.doc); await sleep(60);
  assert.equal(t.posts.length, 1, "submitted at once");
  assert.equal(t.posts[0].checkSignal, "failed_click");
  assert.equal(t.posts[0].turnstileToken, "");
  assert.equal(t.window.__cfgs.length, drawn, "the widget was NOT drawn again (no reload)");
  assert.ok(t.last()?.reference, "straight to the thank-you page");
  t.window.close();
}

// 4b7. an error before the customer touched anything does not claim a click
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(100); t.window.__turnstileLoaded?.(); await sleep(60);
  t.window.__cfgs.at(-1)["before-interactive-callback"]();
  t.window.__cfgs.at(-1)["error-callback"]("300030");
  submit(t.doc); await sleep(60);
  assert.equal(t.posts.length, 1);
  assert.notEqual(t.posts[0].checkSignal, "failed_click");
  assert.equal(t.posts[0].checkSignal, "error");
  t.window.close();
}

// 4d. the form arrives already filled (a saved draft; the same for browser restore / autofill): no event, so the page looks
// at the values and starts the check once
{
  const t = await boot({ mutate(w, d) {
    d.getElementById("cf-turnstile").dataset.sitekey = "0xKEY";
    w.__cfgs = [];
    w.turnstile = { execute() {}, render(_el, cfg) { w.__cfgs.push(cfg); return "w" + w.__cfgs.length; }, remove() {}, reset() {} };
    w.localStorage.setItem("skincare_order_draft:glow-serum", JSON.stringify({ savedAt: Date.now(), customerName: "Chioma", phone: "08012345678", address: "12 Allen Avenue, Ikeja" }));
  } });
  await sleep(150);
  assert.equal(typeof t.window.__turnstileLoaded, "function", "a restored draft with an address requested Cloudflare's script by itself");
  t.window.__turnstileLoaded(); await sleep(60);
  assert.equal(t.window.__cfgs.length, 1, "and the widget is drawn exactly once");
  t.window.close();
}
{
  const t = await boot({ mutate(w, d) { d.getElementById("cf-turnstile").dataset.sitekey = "0xKEY"; w.turnstile = { execute() {}, render() { return "w1"; }, remove() {}, reset() {} };
    w.localStorage.setItem("skincare_order_draft:glow-serum", JSON.stringify({ savedAt: Date.now() })); } });
  await sleep(150);
  assert.equal(typeof t.window.__turnstileLoaded, "undefined", "nothing restored (an empty draft) starts nothing");
  t.window.close();
}

// 4b8. the script loaded and the widget ran, but no token and no box existed at the tap: "none"
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(100); t.window.__turnstileLoaded?.(); await sleep(60);
  submit(t.doc); await sleep(60);
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].checkSignal, "none", "evidence: nothing was shown and nothing was issued");
  t.window.close();
}

// 4d2. a tokenless order that is rejected: the next tap is again instant, and its evidence is what really happened
{
  let n = 0;
  const t = await withCheck({ respond: () => (++n === 1 ? { ok: false, status: 400, json: async () => ({ error: "Bad", fields: { phone: ["Check this number"] } }) } : { ok: true, status: 200, json: async () => OK }) });
  fill(t.doc);
  submit(t.doc); await sleep(60);
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].checkSignal, "slow");
  submit(t.doc); await sleep(60);
  assert.equal(t.posts.length, 2, "the corrected order is sent at once too");
  assert.equal(t.posts[1].checkSignal, "slow", "evidence of the second attempt is what really happened, not an error left over from the first");
  t.window.close();
}

// 4e. a token that was issued on its own goes straight to the order: no waiting words at any point
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(1500); t.window.__turnstileLoaded?.(); await sleep(60);
  t.solve("tok-auto"); await sleep(30);
  const seen = []; new t.window.MutationObserver(() => seen.push(t.status())).observe(t.doc.querySelector(".form-status"), { childList: true, characterData: true, subtree: true });
  submit(t.doc); await sleep(300);
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].checkSignal, "auto");
  assert.ok(!seen.some((m) => /Securing|Please tick|Stay calm/.test(m)), `no waiting message: ${JSON.stringify(seen)}`);
  t.window.close();
}

// 4c. a token that arrives AFTER the order was accepted can never send anything
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(1500);
  t.window.__turnstileLoaded?.(); await sleep(60);
  submit(t.doc); await sleep(450);
  assert.equal(t.posts.length, 1);
  t.solve("tok-late"); await sleep(300);
  assert.equal(t.posts.length, 1, "a late token does not send a second order, and does not replay the first");
  submit(t.doc); await sleep(100);
  assert.equal(t.posts.length, 1, "the page is leaving: another tap sends nothing");
  t.window.close();
}

// 4d. the server rejects the order: no false thank-you, details kept, token spent so a fresh one is needed, same-key rules unchanged
{
  const t = await withCheck({ respond: () => ({ ok: false, status: 400, json: async () => ({ error: "Bad", fields: { phone: ["Check this number"] } }) }) });
  fill(t.doc);
  await sleep(1500);
  t.window.__turnstileLoaded?.(); await sleep(60);
  t.solve("tok-a"); await sleep(30);
  submit(t.doc); await sleep(150);
  assert.equal(t.posts.length, 1, "one request, no retry of a real rejection");
  assert.equal(t.last(), null, "no thank-you for an order the server refused");
  assert.equal(t.doc.querySelector("[name='customerName']").value, "Chioma Adeyemi", "details kept");
  assert.equal(t.doc.querySelector('input[name="turnstileToken"]').value, "", "the spent token is dropped");
  assert.equal(t.button.disabled, false);
  t.window.close();
}

// 4e. double submit (two taps / Enter twice) sends one order
{
  const t = await withCheck({ respond: async (n) => { await sleep(80); return { ok: true, status: 200, json: async () => OK }; } });
  fill(t.doc);
  submit(t.doc); submit(t.doc); submit(t.doc); await sleep(300);
  assert.equal(t.posts.length, 1, "duplicate submissions are ignored while one is in flight");
  t.window.close();
}

// 4f. the network drops: the SAME idempotency key (and the same payload) is retried, never a new key
{
  const t = await withCheck({ respond: (n) => (n <= 2 ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => OK }) });
  fill(t.doc);
  submit(t.doc); await sleep(3300);
  assert.equal(t.posts.length, 3);
  assert.equal(new Set(t.posts.map((p) => p.idempotencyKey)).size, 1, "every network retry carried the same key");
  assert.ok(t.last()?.reference);
  t.window.close();
}

// 4f2. a gateway timeout / bad gateway from a weak network is retried with the SAME key, like a dropped connection
{
  const t = await withCheck({ respond: (n) => (n === 1 ? { ok: false, status: 504, json: async () => ({}) } : n === 2 ? { ok: false, status: 502, json: async () => ({}) } : { ok: true, status: 200, json: async () => OK }) });
  fill(t.doc);
  submit(t.doc); await sleep(3300);
  assert.equal(t.posts.length, 3, "504 then 502 were retried");
  assert.equal(new Set(t.posts.map((p) => p.idempotencyKey)).size, 1);
  assert.ok(t.last()?.reference);
  t.window.close();
}

// 4f3. a plain 500 is a server fault: one request, then the retry button (not three blind tries)
{
  const t = await withCheck({ respond: () => ({ ok: false, status: 500, json: async () => ({ error: "Boom" }) }) });
  fill(t.doc);
  submit(t.doc); await sleep(300);
  assert.equal(t.posts.length, 1);
  t.window.close();
}

// 4f4. the browser is offline: no try is wasted; the order goes the moment the connection is back, same key
{
  const t = await withCheck();
  fill(t.doc);
  Object.defineProperty(t.window.navigator, "onLine", { configurable: true, get: () => false });
  submit(t.doc); await sleep(150);
  assert.equal(t.posts.length, 0, "nothing is sent into a connection that is known to be down");
  assert.match(t.status(), /offline/i);
  Object.defineProperty(t.window.navigator, "onLine", { configurable: true, get: () => true });
  t.window.dispatchEvent(new t.window.Event("online")); await sleep(150);
  assert.equal(t.posts.length, 1, "sent as soon as the browser is back online");
  assert.ok(t.last()?.reference);
  t.window.close();
}

// 4f5. a stalled request is cut off (it would otherwise hang forever) and the same order is sent again; late bytes are ignored
{
  const { createOrder } = await import("../shared/scripts/apiClient.js").catch(() => ({}));
  if (createOrder) {
    globalThis.window = globalThis.window || {}; globalThis.document = globalThis.document || { querySelector: () => null };
    let calls = 0;
    globalThis.fetch = (url, o) => { calls += 1; return new Promise((_, rej) => o.signal.addEventListener("abort", () => rej(new Error("aborted")))); };
    const t0 = Date.now();
    const err = await createOrder({ a: 1 }, "k", { timeoutMs: 60 }).catch((e) => e);
    assert.equal(err.timedOut, true, "a stalled request ends with a timeout error (no status = transient)");
    assert.equal(err.status, undefined);
    assert.ok(Date.now() - t0 < 500);
    assert.equal(calls, 1);
  }
}

// 4g. a misconfigured site key (permanent) never blocks ordering and is not retried
{
  const t = await withCheck();
  fill(t.doc);
  await sleep(1500);
  t.window.__turnstileLoaded?.(); await sleep(60);
  const before = t.window.__cfgs.length;
  assert.equal(t.window.__cfgs.at(-1)["error-callback"]("110200"), true);
  await sleep(100);
  submit(t.doc); await sleep(150);
  assert.equal(t.window.__cfgs.length, before, "a permanent error is never rebuilt or retried");
  assert.equal(t.posts.length, 1);
  assert.equal(t.posts[0].turnstileToken, "");
  t.window.close();
}
console.log("PASS  checkout: one request, fresh token or none, accepted order proceeds at once, late token inert, rejection never thanks, same key on retries");

/* ---------- 5. Refusals are final, transient failures are retried with the same key, messages tell the truth ---------- */
const stat = (t) => t.doc.querySelector(".form-status");
const refusal = (extra = {}) => ({ ok: false, status: 429, headers: { get: (k) => (k === "Retry-After" ? "300" : null) }, json: async () => ({ error: "ORDER_NOT_ACCEPTED", message: "We are not able to accept another order from you right now. Please try again in a few minutes.", retryAfterSeconds: 300, contactUrl: "https://wa.me/2348000000000", ...extra }) });

// 5a. an intentional admission refusal: ONE request, the server's own words, the wait in plain language, a real https link, details kept
{
  const t = await boot({ respond: () => refusal() });
  fill(t.doc);
  submit(t.doc); await sleep(400);
  assert.equal(t.posts.length, 1, "an intentional refusal is never retried");
  const s = stat(t);
  assert.match(s.textContent, /not able to accept another order/, "the server's own message");
  assert.doesNotMatch(s.textContent, /ORDER_NOT_ACCEPTED/, "never the raw code");
  assert.match(s.textContent, /wait about 5 minutes/, "the wait, in words");
  assert.equal(s.dataset.tone, "warning");
  assert.equal(s.getAttribute("aria-live"), "polite");
  const a = s.querySelector("a");
  assert.equal(a.href, "https://wa.me/2348000000000");
  assert.equal(a.rel, "noopener noreferrer");
  assert.equal(t.doc.querySelector("[name='customerName']").value, "Chioma Adeyemi", "details kept");
  assert.equal(t.doc.getElementById("retry-banner").dataset.visible, "false", "no automatic-retry banner for a refusal");
  assert.equal(t.doc.querySelector(".submit-button").disabled, false);
  t.window.close();
}
// 5b. a contact link that is not https (or HTML in the message) is never turned into markup
{
  const t = await boot({ respond: () => refusal({ contactUrl: "javascript:alert(1)", message: "<img src=x onerror=alert(1)> Sorry." }) });
  fill(t.doc);
  submit(t.doc); await sleep(300);
  const s = stat(t);
  assert.equal(s.querySelector("a"), null, "no link for a non-https URL");
  assert.equal(s.querySelector("img"), null, "the message is text, never HTML");
  assert.match(s.textContent, /<img/);
  t.window.close();
}
// 5c. a transient 429 (plain rate limit, short Retry-After) is retried with the same key; 503 likewise; both end in the retry banner
{
  const t = await boot({ respond: (n) => (n === 1 ? { ok: false, status: 429, headers: { get: () => "1" }, json: async () => ({ error: "Too many requests" }) } : { ok: true, status: 200, json: async () => OK }) });
  fill(t.doc);
  const t0 = Date.now();
  submit(t.doc); await sleep(2500);
  assert.equal(t.posts.length, 2);
  assert.ok(Date.now() - t0 >= 1000, "Retry-After was respected");
  assert.equal(t.posts[0].idempotencyKey, t.posts[1].idempotencyKey, "same key");
  t.window.close();
}
{
  const t = await boot({ respond: () => ({ ok: false, status: 503, json: async () => ({ error: "Service unavailable" }) }) });
  fill(t.doc);
  submit(t.doc); await sleep(3300);
  assert.equal(t.posts.length, 3, "bounded: three tries");
  assert.equal(new Set(t.posts.map((p) => p.idempotencyKey)).size, 1);
  assert.equal(stat(t).textContent, "Our service is busy right now.", "says only what is known");
  assert.equal(stat(t).dataset.tone, "warning");
  assert.equal(t.doc.getElementById("retry-banner").dataset.visible, "true");
  assert.equal(t.doc.querySelector("[name='customerName']").value, "Chioma Adeyemi");
  t.window.close();
}
// 5d. the network itself fails: bounded retries, honest message; a long Retry-After is not waited out
{
  const t = await boot({ respond: () => { throw new TypeError("Failed to fetch"); } });
  fill(t.doc);
  submit(t.doc); await sleep(3300);
  assert.equal(t.posts.length, 3);
  assert.equal(stat(t).textContent, "We could not reach the server.");
  t.window.close();
}
{
  const t = await boot({ respond: () => ({ ok: false, status: 429, headers: { get: () => "120" }, json: async () => ({ error: "Slow down" }) }) });
  fill(t.doc);
  submit(t.doc); await sleep(500);
  assert.equal(t.posts.length, 1, "a 2-minute wait is not waited out automatically");
  assert.equal(t.doc.getElementById("retry-banner").dataset.visible, "true");
  t.window.close();
}
// 5e. a terminal validation rejection: one request, field error, plain message, no banner
{
  const t = await boot({ respond: () => ({ ok: false, status: 400, json: async () => ({ error: "Invalid request", fields: { phone: ["Enter a valid Nigerian phone number"] } }) }) });
  fill(t.doc);
  submit(t.doc); await sleep(300);
  assert.equal(t.posts.length, 1);
  assert.equal(stat(t).dataset.tone, "error");
  assert.equal(stat(t).getAttribute("aria-live"), "assertive");
  assert.match(stat(t).textContent, /check the highlighted field/i);
  assert.match(t.doc.querySelector('[data-field="phone"] .field-error').textContent, /valid Nigerian phone/);
  assert.equal(t.doc.getElementById("retry-banner").dataset.visible, "false");
  t.window.close();
}
// 5f. the checkout's own messages: loading while in flight, success after a lost-response recovery
{
  const t = await boot({ respond: async () => { await sleep(150); return { ok: true, status: 200, json: async () => OK }; } });
  fill(t.doc);
  submit(t.doc); await sleep(40);
  assert.equal(stat(t).dataset.tone, "loading");
  assert.equal(stat(t).textContent, "Placing your order...");
  t.window.close();
}
console.log("PASS  failures: refusal final + real link + no markup; 429/503/network retried with the same key, bounded, Retry-After respected; validation final");


// 6. the order address: the page posts to <meta name="rt"> when the Worker wrote one, and to /create-order when it did not
{
  const plain = await boot();
  fill(plain.doc); submit(plain.doc); await sleep(80);
  assert.equal(plain.posts.length, 1);
  assert.match(plain.window.__orderUrls[0], /\/create-order$/, "no meta: the default address");
  plain.window.close();

  const hidden = await boot({ mutate(w, d) { d.head.insertAdjacentHTML("afterbegin", '<meta name="rt" content="/rfdgttddj_fggfghhjh">'); } });
  fill(hidden.doc); submit(hidden.doc); await sleep(80);
  assert.equal(hidden.posts.length, 1);
  assert.match(hidden.window.__orderUrls[0], /\/rfdgttddj_fggfghhjh$/, "meta present: the configured address");
  assert.ok(!/create-order/.test(hidden.window.__orderUrls[0]), "the word create-order is not sent");
  hidden.window.close();
}
console.log("PASS  order address: default /create-order without the meta; the configured address with it");
