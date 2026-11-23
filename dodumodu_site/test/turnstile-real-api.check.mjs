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
let renders = 0;
let executes = 0;
const restarts = () => resets + renders; // a restart is a reset of the widget or a clean rebuild (a new widget)
globalThis.window = {
  turnstile: {
    ready() { /* real api.js: never calls back for async/defer scripts */ },
    render(_el, opts) { rendered = opts; renders += 1; return "w1"; },
    reset() { resets += 1; input.value = ""; },
    execute() { executes += 1; },
    remove() { /* real api.js: frees the frame */ },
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
assert.deepEqual(Object.keys(formListeners).sort(), ["change", "focusin", "focusout", "input"], "the ONLY triggers are focus, input and change events (focusout only re-checks that the form is filled in)");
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

// A transient widget error while a customer waits: NO box pops up (nothing flickers in and out), and the solve is restarted
// quietly by the page within a couple of seconds, not left dead behind an invisible widget.
input.value = "";
host.dataset.ready = "false";
const waiting = ensureToken(5000);
const resetsBefore = restarts();
assert.equal(rendered["error-callback"]("300030"), false, "transient errors are left to Cloudflare as well");
assert.equal(host.dataset.ready, "false", "an error never pops a box open by itself");
await new Promise((r) => setTimeout(r, 1900));
assert.ok(restarts() > resetsBefore, "the page restarted the solve by itself after the error");
rendered.callback("tok-after-error");
await waiting;
assert.equal(input.value, "tok-after-error");
assert.equal(host.dataset.ready, "false", "the box is hidden again once a token arrives");

// A round of waiting that failed starts the check over at once, and again at the customer's next tap.
input.value = "";
{ // a solve that is still working (no error) is NOT torn down when the wait gives up: its late token completes the parked order
  const alive = ensureToken(300);
  const keep = restarts();
  checkFailed();
  assert.equal(restarts(), keep, "a working solve keeps running after the wait ended");
  await assert.rejects(alive);
}
rendered.callback("tok-x"); await new Promise((r) => setTimeout(r, 20)); input.value = ""; // ...but a widget that is gone is started over, quietly, at once
const beforeFail = restarts();
checkFailed();
await new Promise((r) => setTimeout(r, 30)); // the redraw is scheduled for an idle moment, not run inside the call
assert.ok(restarts() > beforeFail, "a failed round restarts the check immediately");
const beforeTap = restarts();
const tap = ensureToken(300);
assert.equal(restarts(), beforeTap, "a tap right after a clean rebuild leaves that fresh solve alone (it is already working for them)");
await assert.rejects(tap);
{ // ...but a solve that has had its chance (older than FRESH_SOLVE_MS) and produced nothing is rebuilt at the tap
  checkFailed();
  const realNow = Date.now; Date.now = () => realNow() + 9000;
  const before = restarts();
  const again = ensureToken(300);
  await new Promise((r) => realSetTimeout(r, 30));
  assert.ok(restarts() > before, "the tap rebuilds a solve that is old and still has no token");
  Date.now = realNow;
  await assert.rejects(again);
}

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
  assert.equal(scripts.length, before + 1, "the first interaction injects Cloudflare's small script, once, at low priority (no extra quiet wait: drawing the widget is what waits)");
  await new Promise((r) => realSetTimeout(r, 300));
  for (const fn of [...listeners.input]) fn({ type: "input" }); // still typing
  await new Promise((r) => realSetTimeout(r, 500));
  assert.equal(scripts.length, before + 1, "still typing: the script is not injected again");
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
  window.turnstile = { ready() {}, execute() { (window.__executes = (window.__executes || 0) + 1); }, render(_e, o) { calls.render += 1; opts = o; return `x${++n}`; }, remove() { calls.remove += 1; }, reset() { calls.reset += 1; } };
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
    window.turnstile = { ready() {}, execute() { (window.__executes = (window.__executes || 0) + 1); }, render(_e, o) { c.render += 1; c.opts = o; return `u-${tag}-${++c.n}`; }, remove() {}, reset() {} };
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
    assert.ok(scripts.length <= before + 1, "after a failure the next interaction re-requests the small script at most once (the widget draw is what waits for a pause)"); }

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

// ---- A visible tap box is never destroyed; a failed round rebuilds from a clean, always-visible widget; the heavy draw waits for a filled form ----
{
  const wait = (ms) => new Promise((r) => realSetTimeout(r, ms));
  await wait(4000); // timers left running by the earlier blocks' module instances share the global widget mock: let them drain first
  async function fresh(tag, ready) {
    const mod = await import(`../shared/scripts/turnstile.js?box-${tag}`);
    const listeners = {};
    const form = { addEventListener(ev, fn) { (listeners[ev] ||= []).push(fn); }, removeEventListener() {} };
    const c = { render: 0, remove: 0, reset: 0, opts: null, n: 0 };
    window.turnstile = { ready() {}, execute() { (window.__executes = (window.__executes || 0) + 1); }, render(_e, o) { c.render += 1; c.opts = o; return `b-${tag}-${++c.n}`; }, remove() { c.remove += 1; }, reset() { c.reset += 1; } };
    input.value = ""; host.dataset.ready = "false"; host.firstChild = null;
    mod.armTurnstile(form, ready);
    const fire = (ev = "input") => { for (const fn of listeners[ev] || []) fn({ type: ev }); };
    return { mod, c, fire };
  }

  // (1) THE BUG: the customer ignores the visible box for a long time, then taps Place order. The box must survive the tap.
  {
    const t = await fresh("ignored");
    const first = t.mod.verifiedToken(300); // Place order before anything loaded: starts the check
    window.__turnstileLoaded(); await wait(20);
    assert.equal(t.c.render, 1);
    let tapNeeded = []; t.mod.onNeedsTap((v) => tapNeeded.push(v));
    t.c.opts["before-interactive-callback"](); // Cloudflare shows the tap box
    assert.deepEqual(tapNeeded, [true], "the page is told a tap is needed (it can say so)");
    assert.equal(host.dataset.ready, "true");
    let firstDone = false; first.then(() => { firstDone = true; });
    await wait(450); // the first wait's own time (300 ms) is over while the box is up...
    assert.equal(firstDone, false, "...and it is NOT given up on: a customer looking at a working box keeps their wait");
    const realNow = Date.now; Date.now = () => realNow() + 120_000; // ...two minutes pass with the box on screen, ignored
    const before = t.c.render + t.c.remove + t.c.reset;
    const again = t.mod.verifiedToken(300); // the customer taps Place order
    await wait(450);
    assert.equal(t.c.render + t.c.remove + t.c.reset, before, "the visible box is NOT reset, removed or redrawn by the tap (that was the bug)");
    assert.equal(host.dataset.ready, "true", "and it is still shown");
    t.c.opts.callback("tok-after-ignoring"); // the customer finally taps the box
    Date.now = realNow;
    assert.deepEqual(await again, { token: "tok-after-ignoring" }, "the wait kept going and completed from the very same box");
    assert.deepEqual(await first, { token: "tok-after-ignoring" }, "and so did the first one");
    assert.deepEqual(tapNeeded, [true, false], "the page is told the tap is done");
  }

  // (2) Even a check that has been quietly solving for a long time is left alone once its box is up (watchdog included).
  {
    const t = await fresh("watchdog");
    const w = t.mod.verifiedToken(4000); window.__turnstileLoaded(); await wait(20);
    t.c.opts["before-interactive-callback"]();
    const realNow = Date.now; Date.now = () => realNow() + 60_000;
    await wait(3300); // one watchdog tick (3 s) with a stalled-looking solve
    Date.now = realNow;
    assert.equal(t.c.reset + t.c.remove, 0, "the stall watchdog does not restart a solve that is waiting for the customer's tap");
    t.c.opts.callback("tok-w"); await w;
  }

  // (3) A failed round: a solve that is still working is left alone (its late token completes the parked order); one that has errored is
  //     rebuilt QUIETLY (interaction-only, no box pops up); only the customer's own retry tap draws an always-visible widget.
  {
    const t = await fresh("rebuild");
    const w = t.mod.verifiedToken(200); window.__turnstileLoaded(); await wait(20);
    assert.equal(t.c.opts.appearance, "interaction-only", "the first widget is invisible unless a tap is needed");
    await w; t.mod.checkFailed();
    assert.equal(t.c.render, 1, "a solve that is still working is not torn down when the wait ended");
    t.c.opts["error-callback"]("300030"); t.mod.checkFailed();
    assert.equal(t.c.render, 2, "an errored solve is rebuilt from a clean container");
    assert.equal(t.c.opts.appearance, "interaction-only", "...quietly: invisible unless Cloudflare itself needs a tap");
    assert.equal(host.dataset.ready, "false", "no box pops up by itself");
    const realNow = Date.now; Date.now = () => realNow() + 9000;
    const tap = t.mod.verifiedToken(300); // the customer's own retry
    assert.equal(t.c.render, 3, "the customer's own retry starts over once more");
    assert.equal(t.c.opts.appearance, "always", "...and only that one is always visible");
    Date.now = realNow;
    t.c.opts.callback("tok-r"); await tap;
    assert.equal(host.dataset.ready, "false", "a token hides it again");
  }

  // (4) STAGED START. Unfinished form: after a pause in typing the widget is only LOADED (execution "execute": the slow network part is done
  //     ahead of time) and the challenge is NOT started; once the form is complete it is started; Place order starts it at once.
  {
    let valid = false;
    const ex = () => window.__executes || 0; window.__executes = 0;
    const t = await fresh("gate", () => valid);
    t.fire("input"); await wait(100);
    window.__turnstileLoaded();
    assert.equal(t.c.render, 0, "never between keystrokes: the customer is still typing");
    await wait(1800);
    assert.equal(t.c.render, 1, "after a pause the widget is loaded ahead of time");
    assert.equal(t.c.opts.execution, "execute", "...but only loaded: its challenge is not running yet");
    assert.equal(ex(), 0, "no challenge CPU work while the form is incomplete");
    t.fire("input"); await wait(1500);
    assert.equal(ex(), 0, "still incomplete after another pause");
    valid = true; t.fire("change"); await wait(1500);
    assert.equal(ex(), 1, "the form is complete and quiet: the challenge starts now");
    assert.equal(t.c.render, 1, "...on the SAME widget (no second frame)");
    // Place order pressed on an unfinished form starts everything at once.
    const u = await fresh("gate-urgent", () => false);
    const v = u.mod.verifiedToken(500); window.__turnstileLoaded();
    assert.equal(u.c.render, 1, "Place order bypasses the pauses (the customer is waiting)");
    assert.equal(u.c.opts.execution, "render", "...and runs the challenge immediately");
    u.c.opts.callback("t"); await v;
    // The widget was loaded ahead and Place order is pressed: it is started at once, not drawn again.
    const w = await fresh("gate-staged-then-urgent", () => false);
    w.fire("input"); window.__turnstileLoaded(); await wait(1800);
    const before = ex(), renders0 = w.c.render;
    const x = w.mod.verifiedToken(500);
    assert.equal(ex(), before + 1, "Place order starts the already-loaded widget immediately");
    assert.equal(w.c.render, renders0, "...without building another frame");
    w.c.opts.callback("t2"); await x;
  }

  // (5) A customer is waiting and the phone's link keeps dropping (frame did not load, challenge timed out): the check keeps trying,
  //     with growing pauses, instead of giving up after one quiet retry. Nobody waiting: still one retry only.
  {
    const t = await fresh("persist", () => true);
    const w = t.mod.verifiedToken(30000); window.__turnstileLoaded(); await wait(30);
    const base = t.c.reset + t.c.render;
    for (let i = 0; i < 3; i++) { t.c.opts["error-callback"]("200500"); await wait(1700); }
    assert.ok(t.c.reset + t.c.render - base >= 3, `three errors while waiting -> three restarts (got ${t.c.reset + t.c.render - base})`);
    t.c.opts.callback("tok-persist"); await w;
    const q = await fresh("quiet", () => true);
    q.fire("input"); window.__turnstileLoaded(); await wait(1800);
    const base2 = q.c.reset + q.c.render;
    for (let i = 0; i < 3; i++) { q.c.opts["error-callback"]("200500"); await wait(1700); }
    assert.ok(q.c.reset + q.c.render - base2 <= 1, "nobody waiting: at most one quiet retry (no battery burn)");
  }
}
console.log("PASS  a visible box survives a tap and the watchdog; failed rounds rebuild quietly (visible only on the customer's own retry); the heavy draw waits for a filled form");
process.exit(0); // pending Cloudflare-restart timers are not waited for
