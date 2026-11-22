// The widget must be created from api.js's `onload` callback. Cloudflare's turnstile.ready() never calls back for a
// script added with async/defer, so an implementation that waited for it never rendered the widget at all and every
// customer sat at "Place order" until the timeout. This fake behaves like that: ready() is a no-op.
import assert from "node:assert/strict";

const input = { value: "" };
const host = { dataset: { sitekey: "0x4AAAAAAAtestkey" }, scrollIntoView() {} };
const scripts = [];
const globalListeners = [];
let rendered = null;
let resets = 0;
globalThis.window = {
  turnstile: {
    ready() { /* real api.js: never calls back for async/defer scripts */ },
    render(_el, opts) { rendered = opts; return "w1"; },
    reset() { resets += 1; input.value = ""; },
  },
  addEventListener(ev) { globalListeners.push(`window:${ev}`); },
};
globalThis.document = {
  readyState: "complete",
  getElementById: (id) => (id === "cf-turnstile" ? host : null),
  querySelector: () => input,
  createElement: () => ({ remove() {} }),
  head: { appendChild: (el) => scripts.push(el) },
};
globalThis.requestIdleCallback = (fn) => fn();

// The challenge starts ONLY on genuine form interaction (focus, typing, changing a field): never on load, scroll, idle,
// a timer, or the form coming into view. Observers and timers are forbidden outright.
globalThis.IntersectionObserver = class { constructor() { throw new Error("IntersectionObserver must not be used"); } };
const timersBefore = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => { timersBefore.push(ms); return realSetTimeout(fn, ms, ...a); };
const formListeners = {};
const formEl = {
  addEventListener(ev, fn) { (formListeners[ev] ||= []).push(fn); },
  removeEventListener(ev, fn) { formListeners[ev] = (formListeners[ev] || []).filter((f) => f !== fn); },
};
globalThis.document.addEventListener = (ev) => { globalListeners.push(`document:${ev}`); };
globalThis.document.removeEventListener = () => {};

const { armTurnstile, ensureToken, checkFailed, verifiedToken, endUrgent, checkConfigured } = await import("../shared/scripts/turnstile.js");
armTurnstile(formEl);
assert.deepEqual(Object.keys(formListeners).sort(), ["change", "focusin", "input"], "the ONLY triggers are focusin, input and change");
assert.equal(scripts.length, 0, "nothing is requested at page load");
assert.deepEqual(globalListeners, [], "no window/document listener (scroll, visibility, online, load) exists before the first interaction");
assert.equal(timersBefore.length, 0, "no timer is scheduled by arming");
await new Promise((r) => realSetTimeout(r, 400));
assert.equal(scripts.length, 0, "and nothing starts on its own after load, idle or time passing");
assert.equal(checkConfigured(), true);
// Place order tapped before the check ever started: it starts the check and WAITS for it (an order is never sent without a token).
let early = null; verifiedToken(250).then((r) => { early = r; });
assert.equal(scripts.length, 1, "that tap starts the check, once");
await new Promise((r) => realSetTimeout(r, 60));
assert.equal(early, null, "...and it keeps waiting for the check instead of returning with no token");
// (the first interaction listeners fire later in the real page; arming again must not add a second script)
for (const fn of [...(formListeners.focusin || [])]) fn();
assert.equal(scripts.length, 1, "interaction after the check started does not load it a second time");
assert.ok(/onload=__turnstileLoaded/.test(scripts[0].src), "api.js is told to call us when it is ready");

window.__turnstileLoaded(); // what api.js does when it has loaded
assert.ok(rendered, "the widget is rendered from the onload callback, not from turnstile.ready()");
assert.equal(rendered.appearance, "interaction-only");

const pending = ensureToken();
rendered.callback("tok-123"); // Cloudflare solved the challenge
await pending;
assert.equal(input.value, "tok-123", "the token is in the form");

// A transient widget error while a customer waits: the box is shown (so Cloudflare's own message and Retry are reachable)
// and the solve is restarted by the page within about a second, not left dead behind an invisible widget.
input.value = "";
host.dataset.ready = "false";
const waiting = ensureToken(5000);
const resetsBefore = resets;
assert.equal(rendered["error-callback"]("300030"), false, "transient errors are left to Cloudflare as well");
assert.equal(host.dataset.ready, "true", "a customer who is waiting can see the box after an error");
await new Promise((r) => setTimeout(r, 1500));
assert.ok(resets > resetsBefore, "the page restarted the solve by itself after the error");
rendered.callback("tok-after-error");
await waiting;
assert.equal(input.value, "tok-after-error");
assert.equal(host.dataset.ready, "false", "the box is hidden again once a token arrives");

// A round of waiting that failed starts the check over at once, and again at the customer's next tap.
input.value = "";
const beforeFail = resets;
checkFailed();
assert.ok(resets > beforeFail, "a failed round restarts the check immediately");
const beforeTap = resets;
const tap = ensureToken(300);
assert.ok(resets > beforeTap, "the next tap restarts it again when there is still no token");
await assert.rejects(tap);

// A configuration error (bad key, hostname not allowed) fails at once with a distinct code, not after the timeout.
input.value = "";
const second = ensureToken();
assert.equal(rendered["error-callback"]("110200"), true);
await assert.rejects(second, (e) => e.code === "turnstile_config");

process.on("exit", () => {});
assert.equal(rendered.retry, "never", "Cloudflare's own endless retry is off: this module decides when to try again");
assert.equal(rendered["refresh-expired"], "manual", "Cloudflare's own endless refresh of expired tokens is off");
console.log("PASS  turnstile renders from onload, restarts after errors, and reports configuration errors immediately");

// A fresh page: the first genuine interaction (typing) starts the check exactly once, whichever event it is.
{
  const fresh = await import("../shared/scripts/turnstile.js?fresh-page");
  const listeners = {};
  const form = {
    addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); },
    removeEventListener(ev, fn) { listeners[ev] = (listeners[ev] || []).filter((f) => f !== fn); },
  };
  const before = scripts.length;
  const globalBefore = globalListeners.length;
  fresh.armTurnstile(form);
  assert.equal(scripts.length, before, "arming alone requests nothing");
  assert.equal(globalListeners.length, globalBefore, "arming alone registers no global listener");
  for (const fn of [...listeners.input]) fn({ type: "input" }); // the customer types one character
  assert.equal(scripts.length, before, "typing starts the check, but the script is NOT injected between keystrokes");
  await new Promise((r) => realSetTimeout(r, 300));
  for (const fn of [...listeners.input]) fn({ type: "input" }); // still typing: the pause timer restarts
  await new Promise((r) => realSetTimeout(r, 500));
  assert.equal(scripts.length, before, "still typing 800ms after the first key: nothing injected yet");
  await new Promise((r) => realSetTimeout(r, 1100));
  assert.equal(scripts.length, before + 1, "after a pause in typing the script is injected, once");
  for (const ev of ["input", "change", "focusin"]) for (const fn of listeners[ev] || []) fn();
  assert.equal(scripts.length, before + 1, "more typing, selecting or focusing never starts it again (once per lifecycle)");
  assert.equal(globalListeners.length, globalBefore, "no online/visibility/scroll listener ever: only form interaction wakes the check");
}
console.log("PASS  turnstile starts only on first form interaction, once, with no observer, timer or scroll trigger");


// ---- The widget is freed after each token, and nothing restarts forever --------------------------------------------------
{
  const f = await import("../shared/scripts/turnstile.js?lean-policy");
  const listeners = {};
  const form = { addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); }, removeEventListener() {} };
  const calls = { render: 0, remove: 0, reset: 0 };
  let opts = null; let n = 0;
  window.turnstile = {
    ready() {},
    render(_e, o) { calls.render += 1; opts = o; return `w${++n}`; },
    remove() { calls.remove += 1; },
    reset() { calls.reset += 1; },
  };
  input.value = "";
  const wait = (ms) => new Promise((r) => realSetTimeout(r, ms));
  const type = () => { for (const fn of listeners.input) fn({ type: "input" }); };
  f.armTurnstile(form);
  type(); await wait(1500); // pause -> script injected
  window.__turnstileLoaded(); await wait(1700); // gap + pause -> widget drawn
  assert.equal(calls.render, 1, "the widget is drawn once after the first pause");
  opts.callback("tok-1"); await wait(20);
  assert.equal(input.value, "tok-1");
  assert.equal(calls.remove, 1, "the iframe is removed as soon as its token is in the form (frees memory and CPU on a weak phone)");

  // Typing with a fresh token does nothing at all.
  type(); await wait(1500);
  assert.equal(calls.render, 1, "no new widget while the token is fresh");

  // The token expires. Nothing happens by itself...
  input.value = "";
  await wait(1500);
  assert.equal(calls.render, 1, "an expired token is NOT refreshed in the background (no timer, no auto-refresh)");
  // ...until the customer interacts with the form again.
  type(); await wait(1600);
  assert.equal(calls.render, 2, "the next form interaction draws a new widget to get a new token");

  // Errors: one automatic restart, then it goes quiet.
  const before = { reset: calls.reset, render: calls.render, remove: calls.remove };
  for (let i = 0; i < 6; i += 1) { opts["error-callback"]("300030"); await wait(1400); }
  const restarts = (calls.reset - before.reset) + (calls.render - before.render) + (calls.remove - before.remove);
  assert.ok(restarts > 0 && restarts <= 2, `a failing challenge is restarted ONCE automatically and then left alone (saw ${restarts} calls)`);
  const quiet = calls.reset + calls.render;
  await wait(2500);
  assert.equal(calls.reset + calls.render, quiet, "once out of restarts it stays quiet");
  // The customer keeps filling the form (30s later, wakes are spaced out): that wakes it again, with a fresh allowance.
  const realNow2 = Date.now; Date.now = () => realNow2() + 31_000;
  type(); await wait(1600);
  Date.now = realNow2;
  assert.ok(calls.reset + calls.render > quiet, "form interaction wakes a quiet check");
}
// ---- Typing never restarts a solve that is already running (the Android reload: one Cloudflare iframe per keystroke) --------
{
  const g = await import("../shared/scripts/turnstile.js?no-typing-restarts");
  const listeners = {};
  const form = { addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); }, removeEventListener() {} };
  const calls = { render: 0, remove: 0, reset: 0 };
  let opts = null; let n = 0;
  window.turnstile = { ready() {}, render(_e, o) { calls.render += 1; opts = o; return `x${++n}`; }, remove() { calls.remove += 1; }, reset() { calls.reset += 1; } };
  input.value = "";
  const wait = (ms) => new Promise((r) => realSetTimeout(r, ms));
  const type = () => { for (const fn of listeners.input) fn({ type: "input" }); };
  g.armTurnstile(form);
  type(); await wait(1500); window.__turnstileLoaded(); await wait(1700);
  assert.equal(calls.render, 1);
  // The solve is slow (no token yet). The customer keeps typing for a long time, with errors in between.
  const realNow = Date.now; let skew = 0; Date.now = () => realNow() + skew;
  for (let i = 0; i < 40; i += 1) { skew += 5000; type(); if (i % 7 === 3) opts["error-callback"]("300030"); await wait(30); }
  await wait(1700);
  const spent = calls.render + calls.remove + calls.reset;
  Date.now = realNow;
  assert.ok(spent <= 4, `40 keystrokes over 200s of a slow, erroring solve cost at most the capped restarts, not one each (saw ${spent})`);
}
// ---- Urgent scheduling is lifecycle-aware: on while an order needs the check, off at the right boundary ----------------------
// "Urgent" means heavy steps run at once instead of waiting for a pause in typing. It is observed through api.js's onload:
// urgent -> the widget is drawn synchronously; not urgent -> it is drawn after the usual gap. A failed check is observed through
// the next interaction: urgent -> the script request starts at once; not urgent -> it waits for a pause.
{
  const wait = (ms) => new Promise((r) => realSetTimeout(r, ms));
  async function fresh(tag) {
    const mod = await import(`../shared/scripts/turnstile.js?urgent-${tag}`);
    const listeners = {};
    const form = { addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); }, removeEventListener() {} };
    const c = { render: 0, opts: null, n: 0 };
    window.turnstile = { ready() {}, render(_e, o) { c.render += 1; c.opts = o; return `u-${tag}-${++c.n}`; }, remove() {}, reset() {} };
    input.value = "";
    mod.armTurnstile(form);
    const type = () => { for (const fn of listeners.input) fn({ type: "input" }); };
    // true when drawing the widget happens inside this very call (urgent); false when it is left for the usual gap and pause
    const drawsAtOnce = () => { const before = c.render; window.__turnstileLoaded(); return c.render > before; };
    return { mod, c, type, drawsAtOnce };
  }

  // Baseline: ordinary typing is never urgent.
  { const t = await fresh("baseline"); t.type(); await wait(1500);
    assert.equal(t.drawsAtOnce(), false, "typing alone does not make the check urgent"); }

  // Place order asks for the token (urgent) -> script loads -> widget drawn at once -> token -> the submission ends -> normal again.
  { const t = await fresh("flow");
    const check = t.mod.verifiedToken(5000); // the customer is waiting on the human check
    assert.equal(t.drawsAtOnce(), true, "while the customer waits, the widget is drawn at once (urgent)");
    t.c.opts.callback("tok-flow");
    assert.deepEqual(await check, { token: "tok-flow" }, "the check resolves with the fresh token");
    t.mod.endUrgent(); await wait(20);
    assert.equal(t.drawsAtOnce(), false, "after the submission ended scheduling is normal again (widget left for the usual gap)"); }

  // A token arriving while still waiting does not end urgency early for a later wait either: a LATER attempt is urgent again.
  { const t = await fresh("later");
    for (let i = 0; i < 3; i++) {
      const before = t.c.render;
      const check = t.mod.verifiedToken(5000);
      assert.equal(t.c.render > before || t.drawsAtOnce(), true, `attempt ${i + 1} is urgent while it waits (the widget is drawn at once)`);
      t.c.opts.callback(`tok-l${i}`); await check; t.mod.endUrgent(); await wait(20);
      assert.equal(t.drawsAtOnce(), false, `and normal again after attempt ${i + 1}`);
      await wait(900); t.c.opts.callback(`tok-l${i}b`); await wait(20); // let the deferred draw happen, then free the widget
      input.value = ""; // the spent token is gone before the next order
    } }

  // Failure: the challenge cannot start. The wait ends at once, says "config", and urgency ends with the submission.
  { const t = await fresh("failed");
    const check = t.mod.verifiedToken(5000); t.drawsAtOnce();
    t.c.opts["error-callback"]("110100");
    assert.deepEqual(await check, { token: "", config: true }, "a site-key problem is reported as such, immediately");
    const before = scripts.length; t.mod.endUrgent();
    t.type(); // a later interaction restarts the load; not urgent now, so it waits for a pause
    assert.equal(scripts.length, before, "after a failure and the end of the submission the next load waits for a pause in typing"); }

  // Timeout: the wait gives up, says "not finished" (try again), and urgency ends.
  { const t = await fresh("timeout");
    assert.deepEqual(await t.mod.verifiedToken(30), { token: "", config: false }, "a check that did not finish in time is 'try again', not 'config'");
    assert.equal(t.drawsAtOnce(), false, "a timed-out wait ends urgency"); }

  // A tap while a token is already there is instant and starts nothing.
  { const t = await fresh("ready");
    const first = t.mod.verifiedToken(5000); t.drawsAtOnce(); t.c.opts.callback("tok-ready"); await first;
    const n = scripts.length; const again = await t.mod.verifiedToken(5000);
    assert.deepEqual(again, { token: "tok-ready" }); assert.equal(scripts.length, n); }
}
console.log("PASS  turnstile frees its widget after a token, never refreshes on its own, restarts once automatically, and wakes only on form interaction");
process.exit(0); // pending Cloudflare-restart timers are not waited for
