// The bot check (Cloudflare Turnstile): optional evidence for the server, never a gate for the customer.
//
// THE ORDER NEVER WAITS FOR THIS MODULE. Place order sends the order at once, with a fresh token if one is already in the
// form and without one otherwise (the server stores a tokenless order as "missing", internally). Nothing here blocks, delays or
// repeats a submission, and a token that arrives after the order was sent is simply never used (see orchestrate.js).
//
// LIFECYCLE (one cycle per order that needs a token):
//  1. NOTHING on page load, reload, scroll, or the form coming into view: no request, no timer, no observer.
//  2. The FIRST real interaction with the order form (focus, typing, a change) loads Cloudflare's api.js, once, as an async
//     script with `render=explicit&onload=__turnstileLoaded` (Cloudflare's documented explicit-loading pattern). It is appended
//     at once, with no idle-callback delay, at the browser's normal script priority. turnstile.ready() is NOT used: it is not
//     for async-loaded scripts and may never call back.
//  3. When the script has loaded, the widget is RENDERED (execution:"execute": the frame loads, the challenge does not run)
//     at the first pause in typing. The challenge is EXECUTED when the whole form is valid, again only at a pause in typing.
//     Staging is a deliberate, unmeasured bet: it moves the network part (frame + challenge page) into the time the customer
//     spends filling the form, so the CPU-heavy solve starts when they finish. Rendering an iframe is not free on a low-memory
//     phone; the trace below (window.__tsLog, open the page with #tsdebug) separates script load, render, execute and token
//     times so the bet can be checked on real devices instead of assumed.
//  4. The token is stored in the form, and the widget (a whole cross-origin iframe) is REMOVED right after the callback returns,
//     so token delivery and cleanup never race. A token stays reusable for TOKEN_FRESH_MS and works once: after the server has
//     seen it, resetTurnstile() drops it. Only a new order needing a token starts a new cycle (the next real interaction).
//
// ONE SCHEDULER. `kick()`/`pump()` is the only place that decides when to render or execute. At most one timer exists, it exists
// only while the customer is mid-keystroke, and nothing polls. Without a complete form the execute step is parked with no timer.
//
// FAILURES. classifyTurnstileError() is the single decision table (below). Cloudflare's own `retry:"auto"` (default interval)
// does the retrying of transient failures; this module never resets or rebuilds a challenge that is progressing or that the
// customer is being asked to complete. A stall watchdog only REPORTS (trace), it never destroys anything. Retries are bounded
// (MAX_AUTO_ERRORS per cycle, MAX_DRAWS widgets per visit, MAX_SCRIPT_TRIES script requests per visit) so a bad network
// cannot keep a weak phone solving forever. Customers are told nothing about any of this: the order does not depend on it.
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
// Report-only: a challenge that has produced neither a token nor an error for this long is traced as stalled. Nothing is reset.
const STALL_REPORT_MS = 30_000;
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
let widgetId = null;
let issuedAt = 0;
let armed = false;
let isReady = null; // () => true once every required field of the form is valid
let draws = 0;
let errors = 0; // errors in this cycle
let gaveUp = null; // null | "config" | "clock" (permanent for this visit) | "exhausted" (a new cycle may start at the next interaction)
let started = true; // the current widget's challenge is running (false only for a staged widget waiting to execute)
let interactive = false; // Cloudflare is showing its box and waiting for the customer: nothing here touches it
let lastActivity = 0; // last keystroke/field change, so heavy work waits for a pause in typing
let lastField = null; // the field the customer was last in
let timer = null; // THE scheduler timer (exists only while the customer is mid-keystroke, or for the next macrotask)
let stallTimer = null;
let removeTimer = null;
let stopFocusGuard = null;
const T0 = typeof performance !== "undefined" ? performance.now() : 0;

const hostEl = () => document.getElementById("cf-turnstile");
const inputEl = () => document.querySelector('input[name="turnstileToken"]');
const turnstileConfigured = () => Boolean(hostEl()?.dataset.sitekey);

/**
 * Timing trail (window.__tsLog), ONLY when the page was opened with #tsdebug: for everyone else this returns at once and keeps
 * nothing. Bounded to 60 rows of [ms since load, event, short detail]. Never given a name, address, phone, token or payload:
 * the only details passed are error codes, counters and states. Open with #tsdebug to see it printed under the form.
 */
export function trace(event, detail) {
  try {
    if (location.hash.indexOf("tsdebug") < 0) return;
    const log = (window.__tsLog ||= []);
    log.push([Math.round(performance.now() - T0), event, detail === undefined ? "" : String(detail).slice(0, 40)]);
    if (log.length > 60) log.shift();
    let pre = document.getElementById("ts-debug");
    if (!pre) { pre = document.createElement("pre"); pre.id = "ts-debug"; pre.style.cssText = "font:11px/1.3 monospace;white-space:pre-wrap;margin:4px 0;color:#555"; hostEl()?.parentNode?.appendChild(pre); }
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
  return Boolean(inputEl()?.value) && Date.now() - issuedAt < TOKEN_FRESH_MS;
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
export const checkConfigured = () => turnstileConfigured();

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
  if (!turnstileConfigured() || scriptState !== "ready" || !window.turnstile) return;
  if (typingNow()) return void kick(Math.max(50, QUIET_MS - (Date.now() - lastActivity)));
  if (widgetId === null) {
    if (tokenIsFresh() || gaveUp === "config" || gaveUp === "clock" || draws >= MAX_DRAWS) return;
    gaveUp = null; // "exhausted" ends here: this interaction starts a new cycle
    errors = 0;
    return void draw();
  }
  if (!started && formValid()) execute();
}

function draw() {
  try { renderWidget(); } catch (e) { giveUp("exhausted", "render-threw"); }
}

function execute() {
  if (started || widgetId === null || !window.turnstile) return;
  started = true;
  trace("execute");
  armStallReport();
  try { window.turnstile.execute(widgetId); } catch { giveUp("exhausted", "execute-threw"); }
}

function armStallReport() {
  clearTimeout(stallTimer);
  stallTimer = setTimeout(() => { if (widgetId !== null && !interactive && !tokenIsFresh()) trace("stalled", `${STALL_REPORT_MS / 1000}s`); }, STALL_REPORT_MS);
}

/** Frees the widget's iframe. The token already in the form stays valid without it. */
function removeWidget() {
  clearTimeout(removeTimer);
  clearTimeout(stallTimer);
  removeTimer = stallTimer = null;
  if (stopFocusGuard) stopFocusGuard();
  const id = widgetId;
  widgetId = null;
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
  const mark = (e) => { if (e.type !== "keydown" ? host.contains(e.target) : e.key === "Tab") gesture = Date.now(); };
  const onFocus = (e) => {
    const t = e.target;
    if (host.contains(t)) {
      if (Date.now() - gesture < 1500) return stop(); // the customer went there on purpose
      if (back && back.isConnected && document.activeElement !== back) { try { back.focus({ preventScroll: true }); } catch { /* gone */ } }
      stop(); // one correction, never a second
    } else {
      back = t && t.matches && t.matches("input,textarea,select") ? t : null; // they chose another field: that is where focus stays
    }
  };
  let guardTimer = null;
  const stop = () => {
    document.removeEventListener("focusin", onFocus, true);
    document.removeEventListener("pointerdown", mark, true);
    document.removeEventListener("touchstart", mark, true);
    document.removeEventListener("keydown", mark, true);
    clearTimeout(guardTimer);
    if (stopFocusGuard === stop) stopFocusGuard = null;
  };
  stopFocusGuard = stop;
  document.addEventListener("focusin", onFocus, true);
  document.addEventListener("pointerdown", mark, true);
  document.addEventListener("touchstart", mark, true);
  document.addEventListener("keydown", mark, true);
  guardTimer = setTimeout(stop, 6000);
  // The frame may already hold focus when render() returns.
  if (back && host.contains(document.activeElement)) { try { back.focus({ preventScroll: true }); } catch { /* gone */ } stop(); }
}

// ---- The widget -----------------------------------------------------------------------------------------------------------

function renderWidget() {
  const host = hostEl();
  if (!host || !window.turnstile || widgetId !== null) return;
  draws += 1;
  const staged = !formValid(); // an incomplete form: load the frame now, run the challenge when the form is complete
  started = !staged;
  trace("render", staged ? "staged" : "running");
  const id = window.turnstile.render(host, {
    sitekey: host.dataset.sitekey,
    execution: staged ? "execute" : "render",
    appearance: "interaction-only", // invisible unless Cloudflare itself needs the customer; its box is then shown normally
    retry: "auto", // Cloudflare's own retry with its default interval; this module never resets a progressing challenge
    "refresh-expired": "manual", // an expired token is replaced at the next order that needs one, never on a timer
    callback(token) {
      if (widgetId !== id && widgetId !== null) return; // a widget that was replaced
      const input = inputEl();
      if (input) input.value = token;
      issuedAt = Date.now();
      errors = 0;
      gaveUp = null;
      const sawBox = interactive;
      interactive = false;
      clearTimeout(stallTimer);
      trace("token");
      if (!sawBox) showBox(false);
      // Out of Cloudflare's callback first, then free the iframe (after the check mark has been seen, if there was a box).
      clearTimeout(removeTimer);
      removeTimer = setTimeout(() => { removeTimer = null; if (tokenIsFresh()) removeWidget(); }, sawBox ? SUCCESS_LINGER_MS : 0);
    },
    "error-callback"(code) {
      const c = classifyTurnstileError(code);
      trace("error", `${code} ${c.kind}`);
      clearToken();
      interactive = false;
      if (!c.retryable) { giveUp(c.kind, String(code)); return true; }
      errors += 1;
      if (errors > MAX_AUTO_ERRORS) { giveUp("exhausted", `after ${errors - 1}`); return true; }
      trace("retry", errors); // Cloudflare's retry:"auto" restarts the same widget; nothing is reset here
      armStallReport();
      return false;
    },
    "unsupported-callback"() { giveUp("config", "unsupported browser"); return true; },
    "timeout-callback"() { trace("timeout"); interactive = false; }, // Cloudflare refreshes an unanswered box itself (refresh-timeout default)
    "expired-callback"() { trace("expired"); clearToken(); },
    "before-interactive-callback"() {
      interactive = true;
      clearTimeout(stallTimer);
      showBox(true);
      trace("interaction-required");
    },
    "after-interactive-callback"() { interactive = false; },
  });
  widgetId = id;
  if (started) armStallReport();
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
    kick();
  };
  const script = document.createElement("script");
  script.src = API_SRC;
  script.async = true;
  script.onerror = () => {
    script.remove?.();
    trace("script-failed", scriptTries);
    scriptState = "failed";
    if (scriptTries <= SCRIPT_RETRIES_AT_ONCE) setTimeout(() => { if (scriptState === "failed") loadScript(); }, 1500 * scriptTries); // dropped mobile data
    else trace("final-failure", "script");
  };
  document.head.appendChild(script);
}

function arm() {
  if (!turnstileConfigured()) return;
  if (scriptState === "idle" || (scriptState === "failed" && scriptTries < MAX_SCRIPT_TRIES && scriptTries > SCRIPT_RETRIES_AT_ONCE)) loadScript();
}

/**
 * Wires the order form. The ONLY triggers are the customer focusing, typing in or changing a field. Four tiny passive
 * listeners, no observers, no scroll or pointer listener, no timer, no request until the first one fires.
 */
export function armTurnstile(formEl, ready) {
  if (armed || !turnstileConfigured()) return;
  armed = true;
  isReady = typeof ready === "function" ? ready : null;
  if (!formEl?.addEventListener) return;
  let first = true;
  const go = (e) => {
    lastActivity = Date.now();
    const t = e && e.target;
    if (t && t.matches && t.matches("input,textarea,select")) lastField = t;
    if (first) { first = false; trace("interaction"); }
    arm();
    if (scriptState === "ready") kick(); // a parked step looks again: the form may now be complete, or a new order needs a token
  };
  for (const ev of ["focusin", "focusout", "input", "change"]) formEl.addEventListener(ev, go, { passive: true });
}

/**
 * The order the server saw (accepted, rejected or answered in any way) has used or may have used the token: drop it, and free
 * the frame. A later order that needs a token starts a new cycle at the customer's next interaction. Also called when the page
 * comes back from the back/forward cache. Never submits anything.
 */
export function resetTurnstile() {
  clearToken();
  trace("reset");
  clearTimeout(timer);
  timer = null;
  if (widgetId !== null) removeWidget();
  gaveUp = null;
  errors = 0;
}
