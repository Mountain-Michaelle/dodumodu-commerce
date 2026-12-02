// The bot check (Cloudflare Turnstile): optional evidence for the server, never a gate for the customer.
//
// THE ORDER IS NEVER REFUSED BECAUSE OF THIS MODULE. Place order sends the order with a fresh token if one is already in the form, and
// otherwise waits a bounded time for one (see PLACE ORDER MAY WAIT) and then sends it without (the server stores a tokenless order as
// "missing", internally). Nothing here repeats a submission, and a token that arrives after the order was sent is never used.
//
// LIFECYCLE (one cycle per order that needs a token):
//  1. NOTHING on page load, reload, scroll, or the form coming into view: no request, no timer, no observer.
//  2. The FIRST selection in the form (focus or change on any field) loads Cloudflare's api.js, once, as an async script with
//     `render=explicit&onload=__turnstileLoaded` (Cloudflare's documented explicit-loading pattern). A form that ARRIVES filled (saved
//     draft, browser restore, autofill) fires no event, so syncTurnstile() looks at the values once and starts it the same way. Typing
//     alone loads nothing. If no trigger ever fired, Place order starts it. turnstile.ready() is NOT used: it is not for async-loaded
//     scripts and may never call back.
//  3. When the script has loaded, the widget is RENDERED (execution:"execute": the frame loads, the challenge does not run)
//     at the first pause in typing, scheduled with requestIdleCallback (500 ms timeout; a plain 500 ms timer where it does not
//     exist) so the keyboard and typing never wait on it. The challenge is EXECUTED when the whole form is valid, again only at a pause in typing.
//     Staging is a deliberate, unmeasured bet: it moves the network part (frame + challenge page) into the time the customer
//     spends filling the form, so the CPU-heavy solve starts when they finish. Rendering an iframe is not free on a low-memory
//     phone; the trace below (window.__tsLog, open the page with #tsdebug) separates script load, render, execute and token
//     times so the bet can be checked on real devices instead of assumed.
//  4. The token is stored in the form, and the widget (a whole cross-origin iframe) is REMOVED right after the callback returns,
//     so token delivery and cleanup never race. A token stays reusable for TOKEN_FRESH_MS and works once: after the server has
//     seen it, resetTurnstile() drops it. Only a new order needing a token starts a new cycle (the next real interaction).
//
// PLACE ORDER MAY WAIT, A LITTLE. With no fresh token, the order form calls waitForToken(10000): a token that arrives in that time is
// sent with the order, otherwise the order goes without one (never an error, never a retry button). A customer who already holds a
// fresh token is never made to wait and never sees a challenge: the widget is not drawn while a fresh token exists. If Cloudflare shows
// its box, a second 10 s window starts with a countdown. When the time is up the widget and its timers are removed (abandonCheck) before
// the order goes out. checkSignal() records what really happened (auto / clicked / refused / stalled / failed_click / none / script /
// error) for the order's evidence; a failed click is never reloaded or retried.
//
// ONE SCHEDULER. `kick()`/`pump()` is the only place that decides when to render or execute. At most one timer exists, it exists
// only while the customer is mid-keystroke, and nothing polls. Without a complete form the execute step is parked with no timer.
//
// FAILURES. classifyTurnstileError() is the single decision table (below). Cloudflare's own `retry:"auto"` (default interval)
// does the retrying of transient failures; this module never resets or rebuilds a challenge that is progressing or that the
// customer is being asked to complete. A slow challenge is never touched: the trace timestamps (execute with no token) show a stall, nothing is reset. Retries are bounded
// (MAX_AUTO_ERRORS per cycle, MAX_DRAWS widgets per visit, MAX_SCRIPT_TRIES script requests per visit) so a bad network
// cannot keep a weak phone solving forever. The order does not depend on any of this succeeding.
// When Cloudflare needs a tap, its own box is shown normally (appearance:"interaction-only" only hides a check that needs none).
//
// No site key means the check is not configured for this build: nothing is requested and every helper is a no-op.
const ORIGIN = "https://challenges.cloudflare.com";
const API_SRC = `${ORIGIN}/turnstile/v0/api.js?render=explicit&onload=__turnstileLoaded`;
// A token is valid for 5 minutes; one older than this is not sent (the server would refuse it).
const TOKEN_FRESH_MS = 270_000;
// A customer still inside a text field gets this much quiet before the widget is rendered or executed.
const QUIET_MS = 1200;
// After a token, a visible box stays this long so the customer sees the check mark before the frame is removed.
const SUCCESS_LINGER_MS = 1500;
// Cloudflare's auto-retry stops being welcome after this many errors in one cycle (about a minute at its default interval).
const MAX_AUTO_ERRORS = 6;
// Widgets drawn in one visit: a safety cap against rebuild loops (each widget is an iframe).
const MAX_DRAWS = 4;
// Script requests in one visit (the first plus retries after a dropped connection).
const MAX_SCRIPT_TRIES = 6;
const SCRIPT_RETRIES_AT_ONCE = 2; // retried on a timer with a growing pause; later tries wait for the customer's next interaction

/**
 * THE decision table for Turnstile client-side errors (Cloudflare docs, "Client-side errors"). Returns { kind, retryable }:
 *  - "config":    the site key / domain is wrong; nothing the customer or a retry can fix. 110100 invalid sitekey, 110110 sitekey
 *                 not found, 110200 domain not authorized, 400020 invalid sitekey, 400021 sitekey/script region mismatch,
 *                 400070 sitekey disabled. Never retried.
 *  - "clock":     200100, the device clock is wrong or an intermediary cached the challenge. Retrying cannot help. Never retried.
 *  - "transient": 110600 challenge timed out, 110620 interaction timed out, 200500 iframe failed to load, and the generic
 *                 300xxx / 600xxx challenge failures. Cloudflare's retry:"auto" handles these, bounded by MAX_AUTO_ERRORS.
 *  - "unknown":   anything else (100xxx, 102xxx, 105xxx, 106xxx, 120xxx, 200010, other 110xxx / 400xxx ...). Not assumed to be
 *                 permanent and not assumed to be a configuration problem: Cloudflare's retry runs, with the same bound.
 * The code is always kept for diagnostics; it is never turned into a customer message.
 */
export function classifyTurnstileError(code) {
  const c = String(code ?? "");
  if (/^(110100|110110|110200|400020|400021|400070)$/.test(c)) return { kind: "config", retryable: false };
  if (c === "200100") return { kind: "clock", retryable: false };
  if (/^(110600|110620|200500)$/.test(c) || /^(300|600)\d{3}$/.test(c)) return { kind: "transient", retryable: true };
  return { kind: "unknown", retryable: true };
}

let scriptState = "idle"; // idle -> loading -> ready | failed
let scriptTries = 0;
let scriptEl = null; // the api.js tag this module added (taken away again by releaseScript)
let widgetId = null;
let issuedAt = 0;
let armed = false;
let isReady = null; // () => true once every required field of the form is valid
let draws = 0;
let errors = 0; // errors in this cycle
// null | "config" | "clock" (permanent for this visit) | "failed_click" | "abandoned" (until the next reset) | "exhausted" (a new cycle may start at the next interaction)
let gaveUp = null;
const stopped = () => ["config", "clock", "failed_click", "abandoned"].includes(gaveUp); // never started again until a reset
let started = true; // the current widget's challenge is running (false only for a staged widget waiting to execute)
let interactive = false; // Cloudflare is showing its box and waiting for the customer: nothing here touches it
let lastActivity = 0; // last keystroke/field change, so heavy work waits for a pause in typing
let lastField = null; // the field the customer was last in
let timer = null; // THE scheduler timer (exists only while the customer is mid-keystroke, or for the next macrotask)
let removeTimer = null;
let stopFocusGuard = null;
let renderHandle = null; // the pending idle/timeout that releases the render ({ idle: id } | { timeout: id })
let renderDue = false; // the idle slot came: the next pump may draw the widget
const waiters = new Set(); // Place order calls waiting in waitForToken; each takes the token or "" and removes itself
let gen = 0; // identity of the widgets rendered so far
let activeGen = 0; // the generation allowed to change state: 0 while no widget is live (removed, reset or disposed)
let scriptRetryTimer = null;
let boxSeen = false; // Cloudflare showed its box in this check cycle
let clicked = false; // the customer interacted with the box (inferred: focus moved into Cloudflare's frame, or the interaction ended)
let sawError = false; // Cloudflare reported an error in this cycle
let stopClickWatch = null;
let disposed = false; // terminal: the order was accepted and the page is leaving (see disposeTurnstile)
const T0 = typeof performance !== "undefined" ? performance.now() : 0;

const hostEl = () => document.getElementById("cf-turnstile");
const inputEl = () => document.querySelector('input[name="turnstileToken"]');
const turnstileConfigured = () => { const h = hostEl(); return Boolean(h && h.dataset.sitekey); };

/**
 * Timing trail (window.__tsLog), ONLY when the page was opened with #tsdebug: for everyone else this returns at once and keeps
 * nothing. Bounded to 60 rows of [ms since load, event, short detail]. Never given a name, address, phone, token or payload:
 * the only details passed are error codes, counters and states. Open with #tsdebug to see it printed under the form.
 */
export function trace(event, detail) {
  try {
    if (location.hash.indexOf("tsdebug") < 0) return;
    const log = window.__tsLog || (window.__tsLog = []);
    log.push([Math.round(performance.now() - T0), event, detail === undefined ? "" : String(detail).slice(0, 40)]);
    if (log.length > 60) log.shift();
    let pre = document.getElementById("ts-debug");
    if (!pre) { pre = document.createElement("pre"); pre.id = "ts-debug"; pre.style.cssText = "font:11px monospace;white-space:pre-wrap;color:#555"; hostEl().parentNode.appendChild(pre); }
    pre.textContent = log.map((r) => r.join(" ")).join("\n");
  } catch { /* diagnostics must never break the check */ }
}

function formValid() {
  if (!isReady) return true;
  try { return Boolean(isReady()); } catch { return true; }
}

/** The customer is inside a text field and has typed within the last QUIET_MS. */
function typingNow() {
  const a = document.activeElement;
  const inText = a && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && !/^(radio|checkbox|button|submit|hidden)$/i.test(a.type)));
  return Boolean(inText) && Date.now() - lastActivity < QUIET_MS;
}

function tokenIsFresh() {
  return Boolean((inputEl() || 0).value) && Date.now() - issuedAt < TOKEN_FRESH_MS;
}

function clearToken() {
  const input = inputEl();
  if (input) input.value = "";
  issuedAt = 0;
}

const showBox = (visible) => { const h = hostEl(); if (h) h.dataset.ready = String(visible); };

/** A fresh, unspent token (or ""). The order takes it if there is one and never waits for one. */
export const freshToken = () => (turnstileConfigured() && tokenIsFresh() ? inputEl().value : "");

/** True when this build has a bot check at all (a site key is configured). */

// ---- The scheduler ------------------------------------------------------------------------------------------------------

/** Ask for a look at what should happen next. Never runs heavy work inside the caller's event handler. */
function kick(delay = 0) {
  if (timer) return;
  timer = setTimeout(() => { timer = null; pump(); }, delay);
}

/**
 * The one decision: render a widget when the script is ready and a token is wanted; execute a staged widget when the form is
 * valid. Both wait for a pause in typing. Parked (no timer) when there is nothing to do.
 */
function pump() {
  if (disposed || !turnstileConfigured() || scriptState !== "ready" || !window.turnstile) return;
  if (typingNow()) return void kick(Math.max(50, QUIET_MS - (Date.now() - lastActivity)));
  if (widgetId === null) {
    if (tokenIsFresh() || stopped() || draws >= MAX_DRAWS) return;
    // Drawing the frame is the heavy step on a weak phone: wait for an idle moment (a customer who pressed Place order is not made to).
    if (!renderDue && waiters.size === 0) return void scheduleRender();
    renderDue = false;
    gaveUp = null; // "exhausted" ends here: this interaction starts a new cycle
    errors = 0;
    boxSeen = clicked = sawError = false;
    try { return void renderWidget(); } catch { return void giveUp("exhausted", "render-threw"); }
  }
  if (!started && formValid()) execute();
}

function scheduleRender() {
  if (renderHandle) return;
  const fire = () => { renderHandle = null; renderDue = true; if (!disposed) kick(); };
  if (typeof requestIdleCallback === "function") renderHandle = { idle: requestIdleCallback(fire, { timeout: 500 }) };
  else renderHandle = { timeout: setTimeout(fire, 500) };
}

function cancelRender() {
  if (renderHandle) {
    if (renderHandle.idle !== undefined) cancelIdleCallback(renderHandle.idle);
    else clearTimeout(renderHandle.timeout);
  }
  renderHandle = null;
  renderDue = false;
}

/** Hands the token (or "" when there will be none) to every Place order that is waiting, once. */
function releaseWaiters(value) { for (const w of [...waiters]) w(value); }

function scrollToBox() { try { hostEl().scrollIntoView({ behavior: "smooth", block: "center" }); } catch { /* cosmetic */ } }

/** Whether a token can still arrive: a site key exists, the page is not leaving, and the check has not given up for good. */
export function canAwaitToken() {
  return turnstileConfigured() && !disposed && !stopped() && !(scriptState === "failed" && !scriptRetryTimer && scriptTries >= MAX_SCRIPT_TRIES);
}

/**
 * The wait is over and the order is about to be sent without a token: take the widget, its timers and its listeners away so
 * nothing from the check can compete with the request or the page change. The signal is read BEFORE calling this; a later
 * reset (a rejected order) lets the next interaction start a fresh check.
 */
export function abandonCheck() {
  if (freshToken()) return;
  stopAll("abandon");
  gaveUp = "abandoned";
  releaseScript();
}

/**
 * After the check is abandoned (or the page is leaving): take Cloudflare's script and its global away too, AFTER the order request has
 * started (idle time, never in front of it), so the page is as light as a new one. Nothing loads again by itself: arm() ignores an
 * abandoned check. A later order that needs the check (resumeTurnstile, or a reset) starts a fresh cycle, bounded by MAX_SCRIPT_TRIES.
 */
function releaseScript() {
  setTimeout(() => {
    if (!disposed && gaveUp !== "abandoned") return; // a new cycle began in the meantime: leave it alone
    if (scriptEl && scriptEl.remove) scriptEl.remove();
    window.__turnstileLoaded = () => {};
    delete window.turnstile;
    scriptState = "idle";
  }, 50);
}

/**
 * What really happened with the check, for the order's evidence (never shown to the customer, never trusted by the server as proof):
 *  auto       a token was issued and no box was ever shown
 *  clicked    the box was shown and the customer completed it
 *  refused    the box was shown and the customer did not touch it before the countdown ended
 *  stalled    the box was shown, the customer interacted, but no token arrived in time
 *  failed_click  the customer interacted with the box and Cloudflare then reported a failure (no reload, no retry)
 *  slow       the script was still downloading when the wait ended
 *  none       no box and no token within the wait
 *  script     Cloudflare's script could not be loaded
 *  error      Cloudflare reported an error (or gave up) and nothing else explains it
 * "" when this build has no bot check. Call it after waitForToken() settles.
 */
export function checkSignal() {
  if (!turnstileConfigured()) return "";
  if (gaveUp === "failed_click") return "failed_click";
  if (freshToken()) return boxSeen ? "clicked" : "auto";
  if (boxSeen) return clicked ? "stalled" : sawError ? "error" : "refused";
  return scriptState === "failed" ? "script" : sawError || gaveUp ? "error" : scriptState === "loading" ? "slow" : "none";
}

/**
 * Resolves with a fresh token as soon as there is one, or "" after timeoutMs (default 10 s) or as soon as it is certain none will
 * come. It never rejects and never throws. A fresh token resolves at once. It starts the check if nothing has (a form that was
 * filled without any event). If Cloudflare asks the customer to tick its box (before or while this waits), the wait is restarted ONCE
 * with a fresh boxMs (default 10 s) window, the box is scrolled into view and opts.onCountdown(secondsLeft) is called now and then
 * once a second (the only interval, and only during that window). Total bound: timeoutMs + boxMs.
 */
export function waitForToken(timeoutMs = 10000, opts = {}) {
  const have = freshToken();
  if (have) return Promise.resolve(have);
  if (!canAwaitToken()) return Promise.resolve("");
  const boxMs = opts.boxMs || 10000;
  return new Promise((resolve) => {
    let done, boxed, to, tick;
    const finish = (value) => { if (done) return; done = true; clearTimeout(to); clearInterval(tick); waiters.delete(finish); resolve(value || ""); };
    const box = () => {
      if (done || boxed) return;
      boxed = true;
      clearTimeout(to);
      const end = Date.now() + boxMs;
      const say = () => { try { opts.onCountdown(Math.ceil((end - Date.now()) / 1000) || 1); } catch { /* cosmetic */ } };
      to = setTimeout(finish, boxMs);
      tick = setInterval(say, 1000);
      say();
      scrollToBox();
    };
    finish.box = box;
    to = setTimeout(finish, timeoutMs);
    waiters.add(finish);
    if (interactive) box();
    try { arm(); kick(); } catch { finish(); } // a script that cannot even be requested: nothing to wait for
  });
}

function execute() {
  if (started || widgetId === null || !window.turnstile) return;
  started = true;
  try { window.turnstile.execute(widgetId); } catch { giveUp("exhausted", "execute-threw"); }
}

/** Frees the widget's iframe. The token already in the form stays valid without it. */
function removeWidget() {
  clearTimeout(removeTimer);
  removeTimer = null;
  if (stopFocusGuard) stopFocusGuard();
  if (stopClickWatch) stopClickWatch();
  const id = widgetId;
  widgetId = null;
  activeGen = 0; // every callback of the removed widget is now ignored
  started = true;
  interactive = false;
  if (id !== null && window.turnstile && typeof window.turnstile.remove === "function") {
    try { window.turnstile.remove(id); } catch { /* it is going away anyway */ }
  }
  const host = hostEl();
  if (host) while (host.firstChild) host.removeChild(host.firstChild);
  showBox(false);
}

/** The cycle ended without a token and will not be retried further. The order is unaffected (it never depended on this). */
function giveUp(kind, detail) {
  gaveUp = kind;
  clearToken();
  removeWidget();
  trace("final-failure", `${kind}${detail ? ` ${detail}` : ""}`);
  releaseWaiters("");
}

// ---- Focus ------------------------------------------------------------------------------------------------------------

/**
 * Cloudflare's frame can take keyboard focus by itself when it is drawn. This hands focus back ONCE, and only if the customer
 * did not choose it: a tap/click on the box or Tab key counts as deliberate; so does the customer moving to another field
 * (that field, not an older one, is then the one focus would go back to). One correction at most, a few seconds of watching,
 * then every temporary listener is removed. It never disables a control and never scrolls.
 */
function guardFocus() {
  const host = hostEl();
  if (!host) return;
  if (stopFocusGuard) stopFocusGuard();
  let back = lastField && document.activeElement === lastField ? lastField : null;
  let gesture = 0;
  const give = () => { try { if (back && back.isConnected && document.activeElement !== back) back.focus({ preventScroll: true }); } catch { /* gone */ } };
  const on = {
    pointerdown: (e) => { if (host.contains(e.target)) gesture = Date.now(); },
    keydown: (e) => { if (e.key === "Tab") gesture = Date.now(); },
    focusin: (e) => {
      const t = e.target;
      if (!host.contains(t)) { back = t && t.matches && t.matches("input,textarea,select") ? t : null; return; } // they chose another field: that is where focus stays
      if (Date.now() - gesture >= 1500) give(); // the customer did not go there: hand focus back, once
      stop();
    },
  };
  const guardTimer = setTimeout(() => stop(), 6000);
  const stop = () => {
    for (const ev in on) document.removeEventListener(ev, on[ev], true);
    clearTimeout(guardTimer);
    if (stopFocusGuard === stop) stopFocusGuard = null;
  };
  stopFocusGuard = stop;
  for (const ev in on) document.addEventListener(ev, on[ev], true);
  if (host.contains(document.activeElement)) { give(); stop(); } // the frame already holds focus when render() returns
}

/**
 * Cloudflare gives no "clicked" event. Clicking inside its cross-origin frame moves focus into the frame, which the page sees as
 * the window losing focus while document.activeElement is the frame. That, or the end of the interaction, is what "clicked" means.
 */
function watchClick() {
  if (stopClickWatch) stopClickWatch();
  const on = () => setTimeout(() => { if (hostEl().contains(document.activeElement)) clicked = true; }, 0);
  window.addEventListener("blur", on);
  stopClickWatch = () => { window.removeEventListener("blur", on); stopClickWatch = null; };
}

// ---- The widget -----------------------------------------------------------------------------------------------------------

function renderWidget() {
  const host = hostEl();
  if (!host || !window.turnstile || widgetId !== null) return;
  draws += 1;
  const staged = !formValid(); // an incomplete form: load the frame now, run the challenge when the form is complete
  started = !staged;
  trace("render", staged ? "staged" : "running");
  // Each widget has its own generation. Every callback below checks it first, so a late callback of a removed or replaced widget
  // can neither store a token, clear a newer one, nor count an error against a newer widget.
  const g = ++gen;
  activeGen = g;
  let id;
  try { id = window.turnstile.render(host, {
    sitekey: host.dataset.sitekey,
    execution: staged ? "execute" : "render",
    appearance: "interaction-only", // invisible unless Cloudflare itself needs the customer; its box is then shown normally
    retry: "auto", // Cloudflare's own retry with its default interval; this module never resets a progressing challenge
    "refresh-expired": "manual", // an expired token is replaced at the next order that needs one, never on a timer
    callback(token) {
      if (g !== activeGen) return;
      const input = inputEl();
      if (input) input.value = token;
      issuedAt = Date.now();
      errors = 0;
      gaveUp = null;
      const sawBox = interactive;
      interactive = false;
      trace("token");
      releaseWaiters(token);
      if (!sawBox) showBox(false);
      // Out of Cloudflare's callback first, then free the iframe (after the check mark has been seen, if there was a box).
      clearTimeout(removeTimer);
      removeTimer = setTimeout(() => { removeTimer = null; if (tokenIsFresh()) removeWidget(); }, sawBox ? SUCCESS_LINGER_MS : 0);
    },
    "error-callback"(code) {
      if (g !== activeGen) return true; // an old widget's error: handled, and it changes nothing
      const c = classifyTurnstileError(code);
      trace("error", `${code} ${c.kind} #${errors + 1}`); // the next "retry" is Cloudflare's own
      sawError = true;
      if (boxSeen && clicked) { giveUp("failed_click", String(code)); return true; } // a person acted and it failed: no reload, no retry
      clearToken();
      interactive = false;
      if (!c.retryable) { giveUp(c.kind, String(code)); return true; }
      errors += 1;
      if (errors > MAX_AUTO_ERRORS) { giveUp("exhausted", `after ${errors - 1}`); return true; }
      // Cloudflare's retry:"auto" restarts the same widget; nothing is reset here
          return false;
    },
    "unsupported-callback"() { if (g !== activeGen) return true; giveUp("config", "unsupported browser"); return true; },
    "expired-callback"() { if (g !== activeGen) return; clearToken(); },
    "before-interactive-callback"() {
      if (g !== activeGen) return;
      interactive = boxSeen = true;
      try { watchClick(); } catch { /* best effort: without it a failed box is still never retried, only not called a click */ }
      showBox(true);
      trace("interaction-required");
      for (const w of [...waiters]) if (w.box) w.box(); // a Place order is waiting: restart its wait with the box window, scroll to it
    },
    "after-interactive-callback"() { if (g === activeGen) { interactive = false; clicked = true; } },
  }); } catch (e) { activeGen = 0; throw e; }
  widgetId = id;
  guardFocus();
}

// ---- The script -----------------------------------------------------------------------------------------------------------

function loadScript() {
  scriptTries += 1;
  scriptState = "loading";
  trace("script-request", scriptTries);
  window.__turnstileLoaded = () => {
    scriptState = "ready";
    trace("script-loaded");
    if (!disposed) kick(); // a late onload after an accepted order creates nothing
  };
  const script = document.createElement("script");
  script.src = API_SRC;
  script.async = true;
  scriptEl = script;
  script.onerror = () => {
    if (script.remove) script.remove();
    trace("script-failed", scriptTries);
    scriptState = "failed";
    if (scriptTries <= SCRIPT_RETRIES_AT_ONCE && !disposed) {
      scriptRetryTimer = setTimeout(() => { scriptRetryTimer = null; if (scriptState === "failed" && !disposed) loadScript(); }, 1500 * scriptTries); // dropped mobile data
    }
    else { trace("final-failure", "script"); releaseWaiters(""); }
  };
  document.head.appendChild(script);
}

function arm() {
  if (disposed || stopped() || !turnstileConfigured()) return; // an abandoned check never loads again by itself
  if (scriptState === "idle" || (scriptState === "failed" && !scriptRetryTimer && scriptTries < MAX_SCRIPT_TRIES)) loadScript();
}

/**
 * A form that arrives already filled (saved draft, browser restore, autofill) fires no event at all, so look at the values
 * instead: the same single start as a first selection, and a no-op when it already started or nothing is filled in.
 */
export function syncTurnstile(formEl) {
  const f = formEl && formEl.elements;
  if (f && ["customerName", "phone", "address"].some((n) => f[n] && String(f[n].value || "").trim()) && turnstileConfigured()) arm();
}

/**
 * Wires the order form. Four tiny passive listeners track activity; only ONE thing starts the script: the first selection in the
 * form (focusing or changing any field), or the form arriving already filled in (syncTurnstile). No observers, no scroll or pointer listener, no timer, no request until then.
 */
export function armTurnstile(formEl, ready) {
  if (armed || !turnstileConfigured()) return;
  armed = true;
  isReady = typeof ready === "function" ? ready : null;
  if (!formEl || !formEl.addEventListener) return;
  const go = (e) => {
    lastActivity = Date.now();
    const t = e && e.target;
    if (t && t.matches && t.matches("input,textarea,select")) lastField = t;
    if (e.type === "change" && t && t.name === "paymentMethod" && t.value !== "pay_now" && gaveUp === "abandoned") gaveUp = null; // Pay on delivery after a Pay now order let the check go: it may start again
    if ((e.type === "focusin" || e.type === "change") && t && t.matches && t.matches("input,textarea,select")) {
      trace("first-selection");
      arm(); // the FIRST selection in the form starts the script request; arm() is a no-op from then on
    }
    if (scriptState === "ready") kick(); // a parked step looks again: the form may now be complete, or a new order needs a token
  };
  for (const ev of ["focusin", "focusout", "input", "change"]) formEl.addEventListener(ev, go, { passive: true });
}

/**
 * The order the server saw (accepted, rejected or answered in any way) has used or may have used the token: drop it, and free
 * the frame. A later order that needs a token starts a new cycle at the customer's next interaction. Also called when the page
 * comes back from the back/forward cache. Never submits anything.
 */
/** Shared by reset and dispose: drop the token, cancel every pending timer, free the frame (which also invalidates its callbacks). */
function stopAll(why) {
  clearToken();
  trace(why);
  for (const t of [timer, scriptRetryTimer, removeTimer]) clearTimeout(t);
  timer = scriptRetryTimer = removeTimer = null;
  cancelRender();
  removeWidget(); // also invalidates every callback of the widget
  gaveUp = null;
  errors = 0;
  boxSeen = clicked = sawError = false;
  releaseWaiters("");
}

export function resetTurnstile() {
  disposed = false; // reusable: a failed order may legitimately be retried, and a page restored from the back/forward cache starts over
  stopAll("reset");
}

/**
 * TERMINAL: the server accepted the order and the page is leaving. Same cleanup as a reset, but nothing starts again by itself: a
 * late script onload, a pending script retry or a late widget callback does nothing. Only a page restored from the back/forward
 * cache calls resetTurnstile() and starts over.
 */
export function disposeTurnstile() {
  disposed = true;
  stopAll("dispose");
  releaseScript();
}
