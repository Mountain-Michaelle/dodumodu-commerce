// Turnstile lifecycle, against a FAKE of Cloudflare's api.js. This proves OUR code's contract with the documented API
// (explicit loading through the `onload` callback, execution:"execute" + execute(), retry:"auto", token/error callbacks). It does
// NOT prove how real Cloudflare behaves, and nothing here measures a real phone: that needs a device (see docs/storefront-diagnostics.md).
// The fake's ready() never calls back, like the real one for async-loaded scripts, so anything that waited on it would fail here.
import assert from "node:assert/strict";

const input = { value: "" };
const host = { dataset: { sitekey: "0x4AAAAAAAtestkey" }, firstChild: null, parentNode: null, contains: (n) => n === host || n === frame, removeChild() {} };
const frame = { tag: "iframe" };
const scripts = [];
const docListeners = {};
const counts = () => Object.values(docListeners).reduce((n, l) => n + l.length, 0);
let activeEl = null;
const cf = { renders: 0, executes: 0, removes: 0, resets: 0, opts: null, id: 0, all: [] };
globalThis.window = {
  turnstile: {
    ready() { /* real api.js: never calls back for async scripts */ },
    render(_el, opts) { cf.renders += 1; cf.opts = opts; cf.all.push(opts); return `w${++cf.id}`; },
    execute() { cf.executes += 1; },
    remove() { cf.removes += 1; },
    reset() { cf.resets += 1; },
  },
};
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

async function page(tag, ready) {
  const mod = await import(`../shared/scripts/turnstile.js?${tag}`);
  const listeners = {};
  const form = { addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); } };
  Object.assign(cf, { renders: 0, executes: 0, removes: 0, resets: 0, opts: null, all: [] });
  scripts.length = 0; input.value = ""; host.dataset.ready = "false"; activeEl = null;
  mod.armTurnstile(form, ready);
  const fire = (ev = "input", target) => { for (const fn of listeners[ev] || []) fn({ type: ev, target }); };
  const pick = (value = "p1") => fire("change", { name: "packageId", value, checked: true, matches: () => true }); // the customer chooses a package
  return { mod, listeners, fire, pick };
}

// ---- 1. Nothing at load; the first interaction loads api.js once, at once, the documented way --------------------------------
{
  const t0 = timerCalls;
  const t = await page("lifecycle");
  assert.deepEqual(Object.keys(t.listeners).sort(), ["change", "focusin", "focusout", "input"], "four passive form listeners (activity only; only a package change loads)");
  assert.equal(scripts.length, 0, "nothing requested at page load");
  assert.equal(counts(), 0, "no document listener at load");
  assert.equal(timerCalls, t0, "no timer at load");
  await wait(300);
  assert.equal(scripts.length, 0, "and nothing starts by itself as time passes");
  // Focus, typing, and changing any other field never load it.
  const field = { tagName: "INPUT", type: "text", name: "customerName", matches: () => true };
  for (const ev of ["focusin", "input", "focusout"]) t.fire(ev, field);
  t.fire("change", field);
  t.fire("change", { name: "packageId", value: "", checked: false, matches: () => true }); // not a selection
  t.fire("change", { name: "packageId", value: "p1", checked: false, matches: () => true }); // not a selection
  t.fire("change", { name: "state", value: "Lagos", checked: true, matches: () => true });
  await wait(100);
  assert.equal(scripts.length, 0, "field focus/typing/other changes request nothing");
  t.pick(); // the first valid package selection
  assert.equal(scripts.length, 1, "it appends api.js immediately (no idle-callback delay)");
  assert.match(scripts[0].src, /render=explicit&onload=__turnstileLoaded/, "documented explicit loading with the onload callback");
  assert.equal(scripts[0].async, true);
  assert.equal(scripts[0].fetchPriority, "low", "low priority, set before it is appended");
  t.pick("p2"); t.pick("p1"); t.pick("p2"); // choosing again, or another package
  for (let i = 0; i < 5; i++) t.fire(["input", "change", "focusin"][i % 3], field);
  assert.equal(scripts.length, 1, "repeated selections and typing never load it again");
  assert.equal(cf.renders, 0, "no widget until the script reports it has loaded");
  window.__turnstileLoaded();
  await wait(20);
  assert.equal(cf.renders, 1, "the widget is rendered from onload (never from turnstile.ready())");
  assert.equal(cf.opts.appearance, "interaction-only");
  assert.equal(cf.opts.retry, "auto", "Cloudflare owns retrying");
  assert.equal(cf.opts["refresh-expired"], "manual");
}
t_after: {
  await wait(30);
  assert.equal(cf.renders, 1, "choosing packages again while it is live does not draw a second widget");
}
console.log("PASS  lifecycle: nothing at load or on focus/typing; the first package selection loads api.js once (low priority, async) via onload; widget rendered from the callback; repeats do nothing");

// ---- 2. Staged render/execute: execute only when the form is valid; typing pauses respected -----------------------------------
{
  let valid = false;
  const t = await page("staged", () => valid);
  const typing = { tagName: "INPUT", type: "text", matches: () => true };
  t.pick();
  activeEl = typing;
  t.fire("input", typing);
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
  t.pick(); window.__turnstileLoaded(); await wait(50);
  assert.equal(cf.opts.execution, "render", "a valid form is drawn running (nothing to stage)");
  assert.equal(cf.executes, 0);
}
console.log("PASS  staged: render at a pause, execute once when the form is valid, never during typing or repeatedly");

// ---- 3. Token: stored, widget removed after the callback (no race), reused while fresh, never after expiry/spend ---------------
{
  const t = await page("token", () => true);
  t.pick(); window.__turnstileLoaded(); await wait(30);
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
  t.pick(); window.__turnstileLoaded(); await wait(30);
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
  t.pick(); window.__turnstileLoaded(); await wait(30);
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
  t.pick(); window.__turnstileLoaded(); await wait(30);
  assert.equal(cf.opts["error-callback"]("110200"), true);
  assert.equal(cf.removes, 1);
  for (let i = 0; i < 5; i++) { t.fire("input"); t.pick(); }
  await wait(100);
  assert.equal(cf.renders, 1, "a permanent configuration error is never retried, however much the customer types");
  assert.equal(t.mod.freshToken(), "");
}
{
  const t = await page("clock", () => true);
  t.pick(); window.__turnstileLoaded(); await wait(30);
  cf.opts["error-callback"]("200100");
  t.fire("input"); await wait(50);
  assert.equal(cf.renders, 1, "a wrong clock is not retried either");
}
{ // widget cap: no rebuild loop however often it fails and the customer returns
  const t = await page("cap", () => true);
  t.pick(); window.__turnstileLoaded(); await wait(30);
  for (let i = 0; i < 12; i++) { for (let e = 0; e < 7; e++) cf.opts?.["error-callback"]?.("300030"); t.fire("input"); await wait(30); }
  assert.ok(cf.renders <= 4, `at most 4 widgets in one visit (saw ${cf.renders})`);
}
{ // the unsupported browser
  const t = await page("unsupported", () => true);
  t.pick(); window.__turnstileLoaded(); await wait(30);
  cf.opts["unsupported-callback"](); t.fire("input"); await wait(50);
  assert.equal(cf.renders, 1);
}
console.log("PASS  failures: retry:auto untouched, permanent errors never retried, bounded, one manual recovery, widget cap");

// ---- 6. Slow phone: the script is slow, the customer keeps typing, nothing piles up ---------------------------------------------
{
  const t = await page("slow", () => false);
  const typing = { tagName: "INPUT", type: "text", matches: () => true };
  t.pick();
  t.fire("focusin", typing);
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
  t.pick();
  scripts[0].onerror(); await wait(1600);
  assert.equal(scripts.length, 2, "a dropped script request is retried after a pause");
  scripts[1].onerror(); await wait(3100);
  assert.equal(scripts.length, 3);
  scripts[2].onerror(); await wait(100);
  assert.equal(scripts.length, 3, "bounded: no more automatic tries");
  t.fire("input"); await wait(20);
  assert.equal(scripts.length, 3, "typing never retries the script");
  t.pick("p2"); await wait(20);
  assert.equal(scripts.length, 4, "...the customer's next package selection may try again");
  t.pick("p1"); await wait(20);
  assert.equal(scripts.length, 4, "a repeat while the retry is in flight adds no second script");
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
    t.pick();
    activeEl = a; t.fire("focusin", a);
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
    t.pick();
    activeEl = a; t.fire("focusin", a);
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
    t.pick();
    activeEl = a; t.fire("focusin", a);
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
    t.pick();
    activeEl = a; t.fire("focusin", a);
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
  t.pick(); window.__turnstileLoaded(); await wait(30);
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
  t.pick();
  assert.equal(scripts.length, 1);
  scripts[0].onerror(); // a retry is now pending (1.5 s)
  t.mod.disposeTurnstile();
  await wait(1700);
  assert.equal(scripts.length, 1, "a pending script retry cannot run after disposal");
  t.pick(); window.__turnstileLoaded(); // a late onload (e.g. the first request finally arrived)
  t.fire("input"); await wait(1500);
  assert.equal(cf.renders, 0, "a late onload cannot start the check after the order was accepted");
  assert.equal(scripts.length, 1, "and interaction cannot load it again");
}
{ // disposal also frees a live widget, drops the token and silences its callbacks
  const t = await page("dispose-live", () => true);
  t.pick(); window.__turnstileLoaded(); await wait(30);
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
  t.fire("input"); await wait(50);
  assert.equal(cf.renders, 2, "reset re-enables a new cycle (also for a page restored from the back/forward cache)");
}
{ // 6. plain reset between two legitimate orders
  const t = await page("reset-cycle", () => true);
  t.pick(); window.__turnstileLoaded(); await wait(30);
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
  t.pick(); window.__turnstileLoaded(); await wait(30);
  assert.equal(window.__tsLog, undefined, "no trail is kept for a normal customer");
  location.hash = "#tsdebug";
  const u = await page("trace-on", () => true);
  u.pick(); window.__turnstileLoaded(); await wait(30);
  cf.opts.callback("SECRET-TOKEN-VALUE"); await wait(30);
  const events = window.__tsLog.map((r) => r[1]);
  for (const e of ["package-selected", "script-request", "script-loaded", "render", "token"]) assert.ok(events.includes(e), `trace has ${e}`);
  assert.ok(!JSON.stringify(window.__tsLog).includes("SECRET-TOKEN-VALUE"), "a token is never written to the trail");
  for (let i = 0; i < 100; i++) u.mod.trace("x", i);
  assert.ok(window.__tsLog.length <= 60, "bounded");
  location.hash = "";
}
console.log("PASS  diagnostics: off for customers, bounded and free of tokens with #tsdebug");
process.exit(0);
