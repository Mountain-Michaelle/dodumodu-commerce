// Turnstile lifecycle, against a FAKE of Cloudflare's api.js. This proves OUR code's contract with the documented API
// (explicit loading through the `onload` callback, execution:"execute" + execute(), retry:"auto", token/error callbacks). It does
// NOT prove how real Cloudflare behaves, and nothing here measures a real phone: that needs a device (see docs/storefront-diagnostics.md).
// The fake's ready() never calls back, like the real one for async-loaded scripts, so anything that waited on it would fail here.
import assert from "node:assert/strict";

const input = { value: "" };
let scrolls = 0;
const host = { scrollIntoView() { scrolls += 1; }, dataset: { sitekey: "0x4AAAAAAAtestkey" }, firstChild: null, parentNode: null, contains: (n) => n === host || n === frame, removeChild() {} };
const frame = { tag: "iframe" };
const scripts = [];
const docListeners = {};
const counts = () => Object.values(docListeners).reduce((n, l) => n + l.length, 0);
let activeEl = null;
const cf = { renders: 0, executes: 0, removes: 0, resets: 0, opts: null, id: 0, all: [] };
const winListeners = {};
const blurWindow = () => { for (const fn of winListeners.blur || []) fn({ type: "blur" }); };
globalThis.window = {
  addEventListener(ev, fn) { (winListeners[ev] ||= []).push(fn); },
  removeEventListener(ev, fn) { winListeners[ev] = (winListeners[ev] || []).filter((f) => f !== fn); },
  turnstile: {
    ready() { /* real api.js: never calls back for async scripts */ },
    render(_el, opts) { cf.renders += 1; cf.opts = opts; cf.all.push(opts); return `w${++cf.id}`; },
    execute() { cf.executes += 1; },
    remove() { cf.removes += 1; },
    reset() { cf.resets += 1; },
  },
};
const fakeCfGlobal = window.turnstile; // releaseScript() deletes the global after an abandoned/disposed check, as in a real page; each test page gets it back
globalThis.location = { hash: "" };
globalThis.document = {
  getElementById: (id) => (id === "cf-turnstile" ? host : null),
  querySelector: () => input,
  createElement: () => ({ remove() {} }),
  head: { appendChild: (el) => scripts.push(el) },
  get activeElement() { return activeEl; },
  addEventListener(ev, fn) { (docListeners[ev] ||= []).push(fn); },
  removeEventListener(ev, fn) { docListeners[ev] = (docListeners[ev] || []).filter((f) => f !== fn); },
};
globalThis.IntersectionObserver = class { constructor() { throw new Error("no observers"); } };
const realSetTimeout = globalThis.setTimeout;
let timerCalls = 0;
globalThis.setTimeout = (fn, ms, ...a) => { timerCalls += 1; return realSetTimeout(fn, ms, ...a); };
const wait = (ms) => new Promise((r) => realSetTimeout(r, ms));
// A browser with requestIdleCallback: the idle slot comes a few ms later (the mocked stand-in for "the main thread is free").
// Section 9 removes it to exercise the 500 ms timer fallback.
const idleCalls = [];
globalThis.requestIdleCallback = (fn, opts) => { idleCalls.push(opts); return realSetTimeout(() => fn({ didTimeout: false }), 5); };
globalThis.cancelIdleCallback = (id) => clearTimeout(id);

async function page(tag, ready) {
  await wait(70); // an earlier page's idle release (script + global) has run, as it would long before a real next visit
  const mod = await import(`../shared/scripts/turnstile.js?${tag}`);
  const listeners = {};
  const form = { addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); } };
  Object.assign(cf, { renders: 0, executes: 0, removes: 0, resets: 0, opts: null, all: [] });
  window.turnstile = fakeCfGlobal;
  scripts.length = 0; input.value = ""; host.dataset.ready = "false"; activeEl = null;
  mod.armTurnstile(form, ready);
  const fire = (ev = "input", target) => { for (const fn of listeners[ev] || []) fn({ type: ev, target }); };
  // the one thing that starts the script: the FIRST selection in the form (a change on a field; the helper is named phone from its old trigger)
  // matches() answers false the first time (the focus-field tracking: this stand-in must not become the tracked field) and true the second (the start check)
  const phone = () => { let n = 0; fire("change", { name: "customerName", value: "Ada", matches: () => n++ > 0 }); };
  return { mod, listeners, fire, phone, address: phone };
}

// ---- 1. Nothing at load; the first interaction loads api.js once, at once, the documented way --------------------------------
{
  const t0 = timerCalls;
  const t = await page("lifecycle");
  assert.deepEqual(Object.keys(t.listeners).sort(), ["change", "focusin", "focusout", "input"], "four passive form listeners (activity only; only the first selection in the form loads)");
  assert.equal(scripts.length, 0, "nothing requested at page load");
  assert.equal(counts(), 0, "no document listener at load");
  assert.equal(timerCalls, t0, "no timer at load");
  await wait(300);
  assert.equal(scripts.length, 0, "and nothing starts by itself as time passes");
  const other = { tagName: "INPUT", type: "text", name: "customerName", value: "Ada Obi", matches: () => true };
  // Typing and leaving a field alone never load it; neither does an event that is not from a form field.
  t.fire("input", { name: "address", value: "12 Test Street, Ikeja", matches: () => true });
  t.fire("focusout", { name: "address", matches: () => true });
  t.fire("focusin", { name: "x", matches: () => false });
  t.fire("change", { name: "y", value: "z", matches: () => false });
  await wait(100);
  assert.equal(scripts.length, 0, "no script from typing or from something that is not a field");
  t.fire("focusin", { name: "customerName", matches: () => true });
  assert.equal(scripts.length, 1, "the first selection (focusing any field) appends api.js immediately");
  assert.match(scripts[0].src, /render=explicit&onload=__turnstileLoaded/, "documented explicit loading with the onload callback");
  assert.equal(scripts[0].async, true);
  t.phone(); t.phone();
  for (let i = 0; i < 5; i++) t.fire(["input", "change", "focusin"][i % 3], { ...other, matches: () => true });
  assert.equal(scripts.length, 1, "more interaction, or more selections, never loads it again");
  assert.equal(cf.renders, 0, "no widget until the script reports it has loaded");
  window.__turnstileLoaded();
  await wait(20);
  assert.equal(cf.renders, 1, "the widget is rendered from onload (never from turnstile.ready())");
  assert.equal(cf.opts.appearance, "interaction-only");
  assert.equal(cf.opts.retry, "auto", "Cloudflare owns retrying");
  assert.equal(cf.opts["refresh-expired"], "manual");
}
console.log("PASS  lifecycle: nothing at load or on focus/typing/other fields; the first selection loads api.js once via onload; widget rendered from the callback");

// ---- 2. Staged render/execute: execute only when the form is valid; typing pauses respected -----------------------------------
{
  let valid = false;
  const t = await page("staged", () => valid);
  const typing = { tagName: "INPUT", type: "text", matches: () => true };
  activeEl = typing;
  t.fire("input", typing); t.phone();
  window.__turnstileLoaded();
  await wait(200);
  assert.equal(cf.renders, 0, "never while the customer is mid-keystroke");
  await wait(1300);
  assert.equal(cf.renders, 1, "rendered at the first pause");
  assert.equal(cf.opts.execution, "execute", "form incomplete: loaded only");
  assert.equal(cf.executes, 0, "no challenge work while the form is incomplete");
  activeEl = null;
  t.fire("change"); await wait(50);
  assert.equal(cf.executes, 0, "still incomplete");
  valid = true; t.fire("change"); await wait(50);
  assert.equal(cf.executes, 1, "the form is valid: the challenge executes");
  assert.equal(cf.renders, 1, "on the SAME widget");
  t.fire("change"); t.fire("input"); await wait(50);
  assert.equal(cf.executes, 1, "no repeated execution while the customer keeps filling");
  // valid before the widget is drawn: it runs straight away, no staging
  Object.assign(cf, { renders: 0, executes: 0 });
}
{
  const t = await page("valid-first", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(50);
  assert.equal(cf.opts.execution, "render", "a valid form is drawn running (nothing to stage)");
  assert.equal(cf.executes, 0);
}
console.log("PASS  staged: render at a pause, execute once when the form is valid, never during typing or repeatedly");

// ---- 3. Token: stored, widget removed after the callback (no race), reused while fresh, never after expiry/spend ---------------
{
  const t = await page("token", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  cf.opts.callback("tok-1");
  assert.equal(input.value, "tok-1");
  assert.equal(t.mod.freshToken(), "tok-1", "a fresh token is offered");
  assert.equal(cf.removes, 0, "the widget is not removed inside Cloudflare's own callback");
  await wait(30);
  assert.equal(cf.removes, 1, "it is removed right after, once the token is safely in the form");
  t.fire("input"); t.fire("change"); await wait(50);
  assert.equal(cf.renders, 1, "a valid token is reused: interaction does not start another cycle");
  assert.equal(t.mod.freshToken(), "tok-1");
  t.mod.resetTurnstile();
  assert.equal(t.mod.freshToken(), "", "a spent token is never offered again");
  t.fire("input"); await wait(50);
  assert.equal(cf.renders, 2, "a NEW cycle starts only because a new token is needed");
  // expiry: 4.5 minutes later the token is not offered
  cf.opts.callback("tok-2"); await wait(30);
  const realNow = Date.now; Date.now = () => realNow() + 280_000;
  assert.equal(t.mod.freshToken(), "", "an expired token is never sent");
  t.fire("input"); await wait(50);
  Date.now = realNow;
  assert.equal(cf.renders, 3, "...and the next interaction draws a replacement");
}
{ // a visible box is left up for the customer to see the check mark, and is never removed while the customer is being asked
  const t = await page("box", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  cf.opts["before-interactive-callback"]();
  assert.equal(host.dataset.ready, "true", "Cloudflare's box is shown normally");
  t.fire("input"); t.fire("change"); await wait(1500);
  assert.equal(cf.removes + cf.resets, 0, "nothing resets or removes a widget that is asking the customer");
  assert.equal(cf.renders, 1);
  cf.opts.callback("tok-box"); await wait(100);
  assert.equal(cf.removes, 0, "the check mark is left visible for a moment");
  await wait(1600);
  assert.equal(cf.removes, 1, "then the frame is removed");
}
console.log("PASS  token: stored, widget removed after delivery, reused while fresh, replaced only when expired or spent; box never removed while asking");

// ---- 4. Error classification (the one decision table) ----------------------------------------------------------------------
{
  const { classifyTurnstileError: k } = await import("../shared/scripts/turnstile.js");
  for (const c of ["110100", "110110", "110200", "400020", "400021", "400070"]) assert.deepEqual(k(c), { kind: "config", retryable: false }, c);
  assert.deepEqual(k("200100"), { kind: "clock", retryable: false });
  for (const c of ["110600", "110620", "200500", "300030", "300000", "600010", "600999"]) assert.deepEqual(k(c), { kind: "transient", retryable: true }, c);
  for (const c of ["110420", "102000", "106010", "120100", "200010", "110500", "400000", "999999", "", undefined, "abc"]) assert.equal(k(c).kind, "unknown", String(c));
  assert.equal(k(110200).kind, "config", "a numeric code is classified like a string");
  assert.notEqual(k("110600").kind, "config", "a transient timeout is NEVER a permanent-config error (the old regex swallowed all 110xxx)");
  assert.notEqual(k("110620").kind, "config");
  assert.notEqual(k("400000").kind, "config", "the old 4000xx range is not blanket-permanent either");
}
console.log("PASS  classification: config / clock / transient / unknown as documented; transient 110xxx never treated as config");

// ---- 5. Failures: Cloudflare retries (no custom resets); permanent errors never; bounded; recoverable --------------------------
{
  const t = await page("errors", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  const first = cf.opts;
  for (let i = 0; i < 6; i++) assert.equal(first["error-callback"]("200500"), false, "a transient error is left to Cloudflare's retry:auto");
  await wait(100);
  assert.equal(cf.resets + cf.removes, 0, "we never reset or remove a widget Cloudflare is retrying");
  assert.equal(cf.renders, 1, "and never rebuild it");
  assert.equal(first["error-callback"]("110620"), true, "the 7th error exceeds the bound: stop (handled)");
  assert.equal(cf.removes, 1, "the frame is freed after a final failure");
  const r0 = cf.renders;
  t.fire("input"); await wait(50);
  assert.equal(cf.renders, r0 + 1, "manual recovery: the customer's next interaction starts one fresh cycle after a transient final failure");
}
{
  const t = await page("permanent", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  assert.equal(cf.opts["error-callback"]("110200"), true);
  assert.equal(cf.removes, 1);
  for (let i = 0; i < 5; i++) { t.fire("input"); t.phone(); }
  await wait(100);
  assert.equal(cf.renders, 1, "a permanent configuration error is never retried, however much the customer types");
  assert.equal(t.mod.freshToken(), "");
}
{
  const t = await page("clock", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  cf.opts["error-callback"]("200100");
  t.fire("input"); await wait(50);
  assert.equal(cf.renders, 1, "a wrong clock is not retried either");
}
{ // widget cap: no rebuild loop however often it fails and the customer returns
  const t = await page("cap", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  for (let i = 0; i < 12; i++) { for (let e = 0; e < 7; e++) cf.opts?.["error-callback"]?.("300030"); t.fire("input"); await wait(30); }
  assert.ok(cf.renders <= 4, `at most 4 widgets in one visit (saw ${cf.renders})`);
}
{ // the unsupported browser
  const t = await page("unsupported", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  cf.opts["unsupported-callback"](); t.fire("input"); await wait(50);
  assert.equal(cf.renders, 1);
}
console.log("PASS  failures: retry:auto untouched, permanent errors never retried, bounded, one manual recovery, widget cap");

// ---- 6. Slow phone: the script is slow, the customer keeps typing, nothing piles up ---------------------------------------------
{
  const t = await page("slow", () => false);
  const typing = { tagName: "INPUT", type: "text", matches: () => true };
  t.fire("focusin", typing); t.phone();
  for (let i = 0; i < 30; i++) { activeEl = typing; t.fire("input", typing); await wait(10); } // typing while the script is still downloading
  assert.equal(scripts.length, 1, "typing while api.js downloads never requests it again");
  window.__turnstileLoaded();
  await wait(100);
  assert.equal(cf.renders, 0, "the script arrives mid-typing: still nothing drawn");
  activeEl = null; t.fire("change"); await wait(1400);
  assert.equal(cf.renders, 1, "drawn at the first pause");
  assert.equal(cf.executes, 0, "...but not executed on an incomplete form");
  // a challenge slower than any old watchdog threshold must not be touched
  const realNow = Date.now; Date.now = () => realNow() + 120_000;
  t.fire("input"); t.fire("change"); await wait(100);
  Date.now = realNow;
  assert.equal(cf.resets + cf.removes, 0, "a slow challenge is left alone; the stall watchdog only reports");
  cf.opts.callback("tok-slow"); await wait(30);
  assert.equal(t.mod.freshToken(), "tok-slow", "and it eventually delivers");
}
{ // intermittent connection: the script request itself fails
  const t = await page("script-fail", () => true);
  t.phone();
  scripts[0].onerror(); await wait(1600);
  assert.equal(scripts.length, 2, "a dropped script request is retried after a pause");
  scripts[1].onerror(); await wait(3100);
  assert.equal(scripts.length, 3);
  scripts[2].onerror(); await wait(100);
  assert.equal(scripts.length, 3, "bounded: no more automatic tries");
  t.fire("input"); await wait(20);
  assert.equal(scripts.length, 3, "typing never retries the script");
  t.phone(); await wait(20);
  assert.equal(scripts.length, 4, "...the customer's next phone entry may try again");
  window.__turnstileLoaded(); await wait(30);
  assert.equal(cf.renders, 1);
}
console.log("PASS  slow/intermittent: typing while loading, late script, slow challenge untouched, bounded script retries");

// ---- 7. Focus: handed back once, never against a deliberate choice -----------------------------------------------------------
{
  const mk = (n) => ({ n, tagName: "INPUT", type: "text", isConnected: true, matches: () => true, focus() { activeEl = this; focused.push(n); } });
  let focused = [];
  const a = mk("a"), b = mk("b");
  // (a) the frame steals focus from the field being typed in: given back, once
  {
    const t = await page("focus-auto", () => true);
    activeEl = a; t.fire("focusin", a); t.phone();
    window.__turnstileLoaded(); await wait(1400);
    activeEl = frame; focused = [];
    for (const fn of [...(docListeners.focusin || [])]) fn({ target: frame });
    assert.deepEqual(focused, ["a"], "automatic focus on the frame is handed straight back");
    for (const fn of [...(docListeners.focusin || [])]) fn({ target: frame });
    assert.deepEqual(focused, ["a"], "...once: no repeated stealing");
    assert.equal(counts(), 0, "the temporary listeners are gone");
  }
  // (b) the customer deliberately moved to another field: that one is never overridden
  {
    const t = await page("focus-other", () => true);
    activeEl = a; t.fire("focusin", a); t.phone();
    window.__turnstileLoaded(); await wait(1400);
    focused = [];
    activeEl = b; for (const fn of [...(docListeners.focusin || [])]) fn({ target: b });
    activeEl = frame; for (const fn of [...(docListeners.focusin || [])]) fn({ target: frame });
    assert.ok(!focused.includes("a"), "never back to the stale field");
    assert.ok(focused.every((n) => n === "b"), "focus is only ever returned to the field the customer chose last");
  }
  // (c) a tap on the box is deliberate
  {
    const t = await page("focus-tap", () => true);
    activeEl = a; t.fire("focusin", a); t.phone();
    window.__turnstileLoaded(); await wait(1400);
    focused = [];
    for (const fn of [...(docListeners.pointerdown || [])]) fn({ type: "pointerdown", target: frame });
    for (const fn of [...(docListeners.focusin || [])]) fn({ target: frame });
    assert.deepEqual(focused, [], "a deliberate tap on the box keeps focus there");
    assert.equal(counts(), 0, "and the listeners are removed");
  }
  // (d) Tab key navigation into the box is deliberate
  {
    const t = await page("focus-tab", () => true);
    activeEl = a; t.fire("focusin", a); t.phone();
    window.__turnstileLoaded(); await wait(1400);
    focused = [];
    for (const fn of [...(docListeners.keydown || [])]) fn({ type: "keydown", key: "Tab", target: a });
    for (const fn of [...(docListeners.focusin || [])]) fn({ target: frame });
    assert.deepEqual(focused, [], "keyboard navigation into the box is respected");
  }
}
console.log("PASS  focus: automatic steal returned once; deliberate tap / Tab / another field respected; listeners removed");

// ---- 8. Widget generations and terminal disposal (MOCKED Cloudflare: proves our guards, not Cloudflare's behaviour) ----------
{ // 1. a token callback after the widget was removed is ignored
  const t = await page("gen-token", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  const old = cf.all[0];
  t.mod.resetTurnstile(); // removes the widget
  old.callback("ghost-token");
  assert.equal(input.value, "", "a removed widget's token is never stored");
  assert.equal(t.mod.freshToken(), "");
  // 2. an old widget's error cannot touch a newer widget
  t.fire("input"); await wait(50);
  assert.equal(cf.all.length, 2, "a legitimate new cycle drew a second widget");
  const removesBefore = cf.removes;
  assert.equal(old["error-callback"]("110200"), true, "the old widget's error is swallowed");
  old["unsupported-callback"]();
  old["before-interactive-callback"]();
  old["timeout-callback"]?.();
  await wait(30);
  assert.equal(cf.removes, removesBefore, "the newer widget was not removed, reset or given up on");
  assert.notEqual(host.dataset.ready, "true", "the old widget's 'interactive' did not show a box");
  cf.all[1].callback("fresh-token");
  assert.equal(input.value, "fresh-token", "the newer widget still works (permanent error of the OLD widget did not poison it)");
  // 3. an old widget's expiry cannot clear a newer token
  old["expired-callback"]();
  assert.equal(input.value, "fresh-token", "an old widget's expiry leaves the newer token alone");
  assert.equal(t.mod.freshToken(), "fresh-token");
  // 7. the normal callback stores a fresh token and removes its widget safely, and the live widget's expiry does clear it
  await wait(30);
  assert.equal(cf.removes, removesBefore + 1, "token stored, then the widget removed once");
  cf.all[1]["expired-callback"]?.();
  assert.equal(t.mod.freshToken(), "fresh-token", "the removed widget's own late expiry is ignored too: the stored token stays until its real age");
}
{ // 4 + 5. terminal disposal: pending script retry and a late onload create nothing
  const t = await page("dispose", () => true);
  t.phone();
  assert.equal(scripts.length, 1);
  scripts[0].onerror(); // a retry is now pending (1.5 s)
  t.mod.disposeTurnstile();
  await wait(1700);
  assert.equal(scripts.length, 1, "a pending script retry cannot run after disposal");
  window.__turnstileLoaded(); // a late onload (e.g. the first request finally arrived)
  t.fire("input"); await wait(1500);
  assert.equal(cf.renders, 0, "a late onload cannot start the check after the order was accepted");
  assert.equal(scripts.length, 1, "and interaction cannot load it again");
}
{ // disposal also frees a live widget, drops the token and silences its callbacks
  const t = await page("dispose-live", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  const w = cf.opts;
  w.callback("tok-d"); await wait(30);
  t.mod.disposeTurnstile();
  assert.equal(t.mod.freshToken(), "", "no token survives disposal");
  w.callback("late"); w["error-callback"]("200500");
  assert.equal(input.value, "", "a callback after disposal does nothing");
  t.fire("input"); await wait(1500);
  assert.equal(cf.renders, 1, "nothing is drawn again");
  // 6. a normal reset (a failed order that may be retried) still permits a new cycle, even after a dispose in the same page
  t.mod.resetTurnstile();
  window.turnstile = fakeCfGlobal; // the page's script was released with the disposed check; the fresh cycle loads it again
  t.phone(); window.__turnstileLoaded(); await wait(50);
  assert.equal(cf.renders, 2, "reset re-enables a new cycle (also for a page restored from the back/forward cache)");
}
{ // 6. plain reset between two legitimate orders
  const t = await page("reset-cycle", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  cf.opts.callback("order-1"); await wait(30);
  assert.equal(t.mod.freshToken(), "order-1");
  t.mod.resetTurnstile();
  t.fire("input"); await wait(50);
  assert.equal(cf.renders, 2, "the next order that needs a token gets a new widget");
  cf.opts.callback("order-2"); await wait(30);
  assert.equal(t.mod.freshToken(), "order-2");
}
console.log("PASS  generations: stale token/error/expiry/interaction callbacks ignored; terminal disposal cancels retries and late onload; reset still allows a new cycle");

// ---- 9. Diagnostics are off for customers and bounded/safe with #tsdebug --------------------------------------------------------
{
  delete window.__tsLog;
  const t = await page("trace-off", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  assert.equal(window.__tsLog, undefined, "no trail is kept for a normal customer");
  location.hash = "#tsdebug";
  const u = await page("trace-on", () => true);
  u.phone(); window.__turnstileLoaded(); await wait(30);
  cf.opts.callback("SECRET-TOKEN-VALUE"); await wait(30);
  const events = window.__tsLog.map((r) => r[1]);
  for (const e of ["first-selection", "script-request", "script-loaded", "render", "token"]) assert.ok(events.includes(e), `trace has ${e}`);
  assert.ok(!JSON.stringify(window.__tsLog).includes("SECRET-TOKEN-VALUE"), "a token is never written to the trail");
  for (let i = 0; i < 100; i++) u.mod.trace("x", i);
  assert.ok(window.__tsLog.length <= 60, "bounded");
  location.hash = "";
}
console.log("PASS  diagnostics: off for customers, bounded and free of tokens with #tsdebug");
// ---- 9. The render waits for an idle slot (requestIdleCallback, 500 ms timeout; a 500 ms timer without it) -----------------------
{
  const t = await page("idle", () => true);
  idleCalls.length = 0;
  t.phone(); window.__turnstileLoaded();
  assert.equal(cf.renders, 0, "nothing is drawn inside the onload callback or the phone event");
  await wait(2);
  assert.equal(cf.renders, 0, "...it waits for the idle slot");
  await wait(40);
  assert.equal(cf.renders, 1, "drawn once the idle slot comes");
  assert.deepEqual(idleCalls, [{ timeout: 500 }], "one idle request, never later than 500 ms");

  const saved = { r: globalThis.requestIdleCallback, c: globalThis.cancelIdleCallback };
  delete globalThis.requestIdleCallback; delete globalThis.cancelIdleCallback;
  const u = await page("no-idle", () => true);
  u.phone(); window.__turnstileLoaded();
  await wait(300);
  assert.equal(cf.renders, 0, "no requestIdleCallback: not drawn before the 500 ms fallback");
  await wait(350);
  assert.equal(cf.renders, 1, "...and drawn by it");
  Object.assign(globalThis, { requestIdleCallback: saved.r, cancelIdleCallback: saved.c });
}
console.log("PASS  idle: the widget is drawn from an idle slot (500 ms bound) or the 500 ms timer fallback");

// ---- 10. waitForToken: never throws, never waits when it cannot help, and is released by a token / failure / disposal ------------
{
  const t = await page("wait-have", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  cf.opts.callback("tok-A"); await wait(30);
  const rendersBefore = cf.renders, scriptsBefore = scripts.length;
  const t0 = Date.now();
  assert.equal(await t.mod.waitForToken(10000), "tok-A", "a fresh token resolves at once");
  assert.ok(Date.now() - t0 < 50);
  t.phone(); t.fire("focusin"); t.fire("input"); await wait(60);
  assert.equal(await t.mod.waitForToken(10000), "tok-A");
  assert.equal(cf.renders, rendersBefore, "a customer who holds a fresh token is never given another widget, so never a challenge");
  assert.equal(scripts.length, scriptsBefore);
  assert.equal(cf.executes, 0, "and no execute() is issued: the widget (drawn running, form valid) is not touched");
}
{
  const t = await page("wait-token", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  scrolls = 0;
  const w1 = t.mod.waitForToken(5000), w2 = t.mod.waitForToken(5000);
  assert.equal(scrolls, 0, "no interactive box, no scrolling");
  await wait(20);
  cf.opts.callback("tok-B");
  assert.deepEqual(await Promise.all([w1, w2]), ["tok-B", "tok-B"], "every waiting submit gets the token");
}
{
  const t = await page("wait-timeout", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  const t0 = Date.now();
  const got = await t.mod.waitForToken(150);
  const took = Date.now() - t0;
  assert.equal(got, "", "no token in time: resolves with an empty string, never throws or rejects");
  assert.ok(took >= 140 && took < 400, `waited about the timeout (${took} ms)`);
  cf.opts.callback("late"); await wait(20);
  assert.equal(t.mod.freshToken(), "late", "a token that arrives after the wait is simply stored (the order form never uses it for that order)");
}
{
  // Cloudflare asks the customer to tick while Place order waits: the box is brought into view
  const t = await page("wait-box", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  scrolls = 0;
  cf.opts["before-interactive-callback"](); // while the customer is still filling the form: no scrolling
  assert.equal(scrolls, 0, "the page is never scrolled from under a customer who is still typing");
  const w = t.mod.waitForToken(5000);
  assert.equal(scrolls, 1, "a submit that starts while the box is up scrolls to it");
  cf.opts.callback("tok-C"); await w;
  const t2 = await page("wait-box2", () => true);
  t2.phone(); window.__turnstileLoaded(); await wait(30);
  scrolls = 0;
  const w2 = t2.mod.waitForToken(5000);
  cf.opts["before-interactive-callback"]();
  assert.equal(scrolls, 1, "the box appears while a submit waits: scrolled into view once");
  cf.opts.callback("tok-D"); await w2;
}
{
  // a permanent failure releases the wait at once and never starts a wait it cannot satisfy
  const t = await page("wait-fail", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  const w = t.mod.waitForToken(5000); const t0 = Date.now();
  cf.opts["error-callback"]("110200");
  assert.equal(await w, "");
  assert.ok(Date.now() - t0 < 100, "a configuration error releases the wait immediately");
  assert.equal(t.mod.canAwaitToken(), false);
  const t1 = Date.now();
  assert.equal(await t.mod.waitForToken(5000), "");
  assert.ok(Date.now() - t1 < 50, "and later submits do not wait at all");
}
{
  // no trigger ever fired (autofill that raised no change event, or a form with no phone): Place order starts the check itself, with no idle delay
  const t = await page("wait-start", () => true);
  assert.equal(scripts.length, 0);
  const w = t.mod.waitForToken(5000);
  assert.equal(scripts.length, 1, "the wait starts the script");
  window.__turnstileLoaded(); await wait(2);
  assert.equal(cf.renders, 1, "and, with a customer waiting, the widget is drawn without the idle delay");
  assert.equal(cf.opts.execution, "render", "the form is valid: the challenge runs straight away");
  cf.opts.callback("tok-E");
  assert.equal(await w, "tok-E");
}
{
  // script that never loads: bounded, then empty
  const t = await page("wait-noscript", () => true);
  const w = t.mod.waitForToken(200);
  assert.equal(await w, "", "a script that never arrives costs the customer at most the timeout");
}
{
  // not configured (no site key): nothing to wait for, nothing requested
  host.dataset.sitekey = "";
  const t = await page("wait-off", () => true);
  assert.equal(t.mod.canAwaitToken(), false);
  assert.equal(await t.mod.waitForToken(5000), "");
  assert.equal(scripts.length, 0);
  host.dataset.sitekey = "0x4AAAAAAAtestkey";
}
{
  // the page is leaving: waiters are released, nothing is drawn
  const t = await page("wait-dispose", () => true);
  t.phone(); window.__turnstileLoaded(); await wait(30);
  const w = t.mod.waitForToken(5000);
  t.mod.disposeTurnstile();
  assert.equal(await w, "");
  assert.equal(t.mod.canAwaitToken(), false);
}
console.log("PASS  waitForToken: immediate when fresh, released by token/failure/disposal, bounded, scrolls only for a waiting submit");
// ---- 11. checkSignal + the box window: what really happened, accurately -------------------------------------------------------
const startPage = async (tag) => { const t = await page(tag, () => true); t.phone(); window.__turnstileLoaded(); for (let i = 0; i < 100 && !(cf.opts && cf.opts.callback); i++) await wait(20); return t; }; // waits for the idle-drawn widget (slow machines too)
const clickBox = async () => { activeEl = frame; blurWindow(); await wait(5); }; // a click inside Cloudflare's frame: the page loses focus to the frame
{
  const t = await startPage("sig-auto");
  cf.opts.callback("tok"); await wait(5);
  assert.equal(t.mod.checkSignal(), "auto", "a token with no box ever shown is an auto verification");
}
{
  const t = await startPage("sig-clicked");
  cf.opts["before-interactive-callback"](); await clickBox();
  cf.opts["after-interactive-callback"](); cf.opts.callback("tok"); await wait(5);
  assert.equal(t.mod.checkSignal(), "clicked", "a token after the box is a click verification");
}
{
  const t = await startPage("sig-none");
  assert.equal(t.mod.checkSignal(), "none", "no box and no token yet: none");
}
{
  // box shown while waiting: the 10 s wait is replaced by a fresh box window with a countdown; the timeout then means refused
  const t = await startPage("sig-refused");
  const ticks = [];
  const t0 = Date.now();
  const w = t.mod.waitForToken(120, { boxMs: 2300, onCountdown: (n) => ticks.push(n) });
  await wait(60);
  cf.opts["before-interactive-callback"]();
  assert.deepEqual(ticks, [3], "the countdown starts the moment the box appears (rounded up)");
  await wait(150); // beyond the original 120 ms: the first timer was cancelled
  assert.equal(ticks.length >= 1, true);
  const got = await w;
  assert.equal(got, "");
  assert.ok(Date.now() - t0 >= 2300, "waited the whole box window, not just the first timeout");
  assert.ok(ticks.length >= 2 && ticks.every((n, i) => i === 0 || n <= ticks[i - 1]), `countdown only goes down (${ticks})`);
  assert.equal(t.mod.checkSignal(), "refused", "box shown, never touched, countdown over");
}
{
  // box already up when Place order is tapped: the box window starts at once
  const t = await startPage("sig-box-first");
  cf.opts["before-interactive-callback"]();
  const ticks = [];
  const w = t.mod.waitForToken(5000, { boxMs: 150, onCountdown: (n) => ticks.push(n) });
  assert.deepEqual(ticks, [1]);
  assert.equal(await w, "");
  assert.equal(t.mod.checkSignal(), "refused");
}
{
  // a click that Cloudflare then reports as failed: no reload, no retry, released at once, and it is called a failed click
  const t = await startPage("sig-failed");
  cf.opts["before-interactive-callback"]();
  const w = t.mod.waitForToken(5000, { boxMs: 5000 });
  await clickBox();
  const rendersBefore = cf.renders, scriptsBefore = scripts.length, resetsBefore = cf.resets, t0 = Date.now();
  const r = cf.opts["error-callback"]("300030");
  assert.equal(r, true, "handled: Cloudflare's own auto-retry is not allowed to run");
  assert.equal(await w, "");
  assert.ok(Date.now() - t0 < 100, "released at once");
  assert.equal(t.mod.checkSignal(), "failed_click");
  assert.equal(t.mod.canAwaitToken(), false, "nothing waits for another try");
  t.fire("input"); t.phone(); await wait(40);
  assert.equal(cf.renders, rendersBefore, "no new widget is drawn after a failed click (no reload)");
  assert.equal(cf.resets, resetsBefore);
  assert.equal(scripts.length, scriptsBefore);
  assert.equal(cf.removes >= 1, true, "the failed box is removed");
  const t1 = Date.now();
  assert.equal(await t.mod.waitForToken(5000), "");
  assert.ok(Date.now() - t1 < 50, "a second tap does not wait");
  t.mod.resetTurnstile();
  assert.equal(t.mod.checkSignal(), "none", "a reset (e.g. a rejected order) starts a clean check state");
}
{
  // an error with the box shown but never touched is NOT a failed click
  const t = await startPage("sig-err-box");
  cf.opts["before-interactive-callback"]();
  assert.equal(cf.opts["error-callback"]("300030"), false, "Cloudflare's retry proceeds");
  assert.notEqual(t.mod.checkSignal(), "failed_click");
  assert.equal(t.mod.checkSignal(), "error");
}
{
  // error with no box at all
  const t = await startPage("sig-err");
  cf.opts["error-callback"]("110200");
  assert.equal(t.mod.checkSignal(), "error");
}
{
  // interacted with the box but no token in time
  const t = await startPage("sig-stalled");
  cf.opts["before-interactive-callback"](); await clickBox();
  const w = t.mod.waitForToken(50, { boxMs: 100 });
  assert.equal(await w, "");
  assert.equal(t.mod.checkSignal(), "stalled");
}
{
  // the script never loads
  const t = await page("sig-script", () => true);
  t.phone();
  scripts[0].onerror(); await wait(5);
  assert.equal(t.mod.checkSignal(), "script", "the script request failed and no token exists: reported as script unavailable");
  host.dataset.sitekey = "0x4AAAAAAAtestkey";
}
{
  // the script request is still in flight when the wait ends: slow, not "no challenge"
  const t = await page("sig-slow", () => true);
  t.phone();
  assert.equal(t.mod.checkSignal(), "slow");
}
{
  // the check is not configured: no claim at all
  host.dataset.sitekey = "";
  const t = await page("sig-off", () => true);
  assert.equal(t.mod.checkSignal(), "");
  host.dataset.sitekey = "0x4AAAAAAAtestkey";
}
{
  // a customer who is holding a fresh token never sees the box window nor a countdown
  const t = await startPage("sig-have");
  cf.opts.callback("tok"); await wait(5);
  const ticks = [];
  assert.equal(await t.mod.waitForToken(5000, { onCountdown: (n) => ticks.push(n) }), "tok");
  assert.deepEqual(ticks, []);
}
console.log("PASS  checkSignal: auto / clicked / refused / stalled / failed_click / none / error, box window + countdown, no reload after a failed click");
// ---- 12. A form that arrives filled starts the check once; running out of time takes the widget away -----------------------------
{
  const t = await page("prefilled", () => true);
  const before = scripts.length;
  t.mod.syncTurnstile({ elements: { address: { value: "   " }, phone: { value: "" } } });
  t.mod.syncTurnstile({ elements: {} });
  t.mod.syncTurnstile(null);
  assert.equal(scripts.length, before, "nothing filled in: nothing starts, nothing throws");
  t.mod.syncTurnstile({ elements: { address: { value: "12 Test Street, Ikeja" } } });
  assert.equal(scripts.length, before + 1, "a restored draft / autofilled address starts the check");
  t.mod.syncTurnstile({ elements: { address: { value: "12 Test Street, Ikeja" } } });
  t.phone(); t.mod.syncTurnstile({ elements: { address: { value: "12 Test Street, Ikeja" } } });
  assert.equal(scripts.length, before + 1, "the catch-up, typing the address and repeats together still start it exactly once");
  window.__turnstileLoaded();
  for (let i = 0; i < 100 && !(cf.opts && cf.opts.callback); i++) await wait(20);
  assert.ok(cf.opts && cf.opts.callback, "and the widget is drawn once");
}
{
  const t = await startPage("abandon");
  const removes = cf.removes, renders = cf.renders;
  cf.opts["before-interactive-callback"]();
  const w = t.mod.waitForToken(50, { boxMs: 80 });
  assert.equal(await w, "");
  assert.equal(t.mod.checkSignal(), "refused", "read before abandoning");
  t.mod.abandonCheck();
  assert.ok(cf.removes > removes, "the widget is removed once the wait is over");
  assert.equal(t.mod.canAwaitToken(), false);
  t.fire("input"); t.phone(); await wait(40);
  assert.equal(cf.renders, renders, "nothing redraws it while the order is being sent");
  t.mod.resetTurnstile();
  assert.equal(t.mod.canAwaitToken(), true, "a rejected order resets: the next interaction can start a fresh check");
}
{
  // Pay now (or an out-of-time Pay on delivery) lets the check go: the widget AND Cloudflare's script go too, after the request starts,
  // nothing loads again by itself, and a way to pay that needs the check starts a fresh cycle.
  const t = await startPage("abandon-script");
  let removed = 0;
  scripts[0].remove = () => { removed += 1; };
  const before = scripts.length;
  t.mod.abandonCheck();
  assert.equal(removed, 0, "the script is not removed in front of the order request: it waits a moment");
  await wait(80);
  assert.equal(removed, 1, "then Cloudflare's script tag is taken away");
  assert.equal(window.turnstile, undefined, "and its global, so the page is as light as a new one");
  t.phone(); t.fire("input"); await wait(40);
  assert.equal(scripts.length, before, "an abandoned check never loads again by itself (Pay now never starts it again)");
  t.fire("change", { name: "paymentMethod", value: "cod", matches: () => true }); await wait(40);
  assert.equal(scripts.length, before + 1, "choosing Pay on delivery starts one fresh cycle");
}
{
  const t = await startPage("abandon-token");
  cf.opts.callback("tok"); await wait(5);
  const removes = cf.removes;
  t.mod.abandonCheck();
  assert.equal(await t.mod.waitForToken(50), "tok", "a held token is never thrown away");
  assert.equal(cf.removes, removes);
}
console.log("PASS  syncTurnstile starts a prefilled form once; abandonCheck removes the widget after the wait and never discards a token");
process.exit(0);
