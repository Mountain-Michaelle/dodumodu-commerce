// The bot check (Cloudflare Turnstile), built so it can never get in the customer's way.
//
// WHEN IT LOADS. Only on genuine interaction with the order form: typing in, selecting, or changing a field (and the
// moment Place order is tapped, if it has not started yet). NOT on page load, reload, scrolling, idle, a timer, or the
// form merely coming into view. Nothing here registers a scroll/timer/observer before that first interaction: until then
// this module costs the page nothing and makes no request to Cloudflare. It starts once per verification lifecycle.
//
// IT NEVER COMPETES WITH TYPING. ONE scheduling rule, in one place (`later`/`tick`). Injecting Cloudflare's script is small and
// low priority: it runs in the browser's first idle moment after the first interaction, with no extra waiting. DRAWING THE
// WIDGET (the heavy part: a cross-origin frame that solves a challenge) runs when the form is complete and the customer is not
// mid-keystroke (a 1.2 s pause if they are still in a text field, at once if they have left it). If the form is not complete
// it is parked with NO timer until the next field event. If they press Place order first, everything runs at once (the order is
// already safe: see orchestrate.js). If the frame grabs focus, it is handed straight back to the field they were typing in.
//
// A VISIBLE BOX IS NEVER DESTROYED, AND NOTHING POPS UP BY ITSELF. The widget is always `interaction-only`: invisible unless
// Cloudflare itself needs a tap. An error, a timeout or a stalled solve restarts it quietly (bounded) and never shows a box.
// While the tap box is up nothing here resets, rebuilds or times it out. The only time a box is forced visible is the
// customer's own retry (tapping Place order again after a whole round failed). After a token the box stays for a moment so the
// customer sees the check mark, then the frame is removed.
//
// WHAT THE CUSTOMER SEES. Nothing: the challenge runs invisibly. The container sits directly ABOVE the Place order button and
// grows downward only (scroll anchoring is off). It is never display:none (a hidden iframe can stall the solve).
//
// IT NEVER DECIDES WHETHER AN ORDER IS TAKEN. Place order sends the order with a token if one is already there, and
// without one otherwise (the server records it, internally unconfirmed). The page then keeps the check going and completes
// the SAME order (same idempotency key) when the token arrives. See orchestrate.js.
//
// TOKENS. A token is valid for 5 minutes and works once. A token older than 4.5 minutes is dropped, and so is one the
// server saw (resetTurnstile()).
//
// NOTHING RUNS BY ITSELF (the low-RAM-phone rule). Cloudflare's own `refresh-expired: auto` and `retry: auto` loop for as
// long as the page is open, which on a weak phone is a challenge solving over and over for no reason. They are switched
// off and this module owns the policy:
//  - the widget (a whole cross-origin iframe) is REMOVED as soon as it has delivered a token: the token lives in the form,
//    the iframe's memory and CPU go back to the page, and it is drawn again only when a fresh token is needed;
//  - a fresh token is needed only when the customer interacts with the form (or taps Place order) and the one they have
//    is missing or expired: the interaction wakes the check, nothing else does (no timer, no online/visibility listener);
//  - automatic restarts after an error, a timeout or an expiry are limited to AUTO_RESTARTS (1) in a row; after that the
//    check goes quiet until the next real interaction, which gives it a fresh allowance of 2.
//  - on EVERY device (no special low-end mode) it waits for a pause in typing, and leaves a gap between loading
//    Cloudflare's script and drawing the widget, so the two heavy steps never land together or between keystrokes.
//
// No site key means the challenge is not configured for this build (local development, where the server skips
// verification too): nothing is requested and every helper resolves at once.
const ORIGIN = "https://challenges.cloudflare.com";
const API_SRC = `${ORIGIN}/turnstile/v0/api.js?render=explicit&onload=__turnstileLoaded`;
// How long one Place order waits on a check that is still working. Not a failure clock: a slow phone on a slow link can need
// this long. A tap box that is up is waited on for BOX_PATIENCE_MS instead.
const WAIT_MS = 120_000;
const TOKEN_FRESH_MS = 270_000;
const LOAD_RETRIES = 2;
// How soon a failed solve is started over. Cloudflare's own default is 8s; on a slow link that is most of the wait.
const RESTART_AFTER_ERROR_MS = 1500;
// A solve that has produced neither a token nor an error for this long is treated as stalled and restarted. Long on
// purpose: on a very slow link a working solve can take a while, and restarting it early would throw that progress away.
const STALL_MS = 30_000;

let state = "idle"; // idle -> loading -> ready | failed
let widgetId = null;
let issuedAt = 0;
let loadAttempts = 0;
let armed = false;
let solveAt = 0; // when the current solve began, so a stalled one can be restarted
let waiters = []; // [{ resolve, reject, timer }]
let errors = 0; // transient widget errors in a row since the last token
let interacted = false; // the customer was shown the tap box, so a failure afterwards must be visible to them
let restartTimer = null;
let tapRestart = false; // a whole round of waiting failed: the next tap on Place order starts the solve over
let watchdog = null;
let lastActivity = 0; // last keystroke/field change, so heavy work waits for a pause in typing
let lastField = null; // the field the customer was last in, to give focus back to it
let urgent = false; // an order is waiting on the check: do not wait for a pause in typing (see relax)
let queued = []; // heavy steps waiting for the form to be complete and the customer to pause (see later/tick)
let tickTimer = null;
let tokenListener = null;
let autoLeft = 1; // automatic restarts still allowed before the check goes quiet (see AUTO_RESTARTS)
let dormant = false;
let lastWake = 0;
let wakePending = false;
let draws = 0; // widgets drawn in this visit
let interactive = false; // Cloudflare is showing the tap box and waiting for the customer: never reset or rebuild it
let visibleMode = false; // ONLY the customer's own retry draws the widget always-visible
let isReady = null; // () => true once every required field of the form is valid (set by armTurnstile)
let boxListener = null;
let execMode = false; // the current widget was drawn with execution:"execute" (loaded, waiting to be started)
let started = true; // the current widget's challenge is running (always true unless execMode and not yet started)
const T0 = typeof performance !== "undefined" ? performance.now() : 0;

/** Tiny timing trail (window.__tsLog) so a slow phone can be measured instead of guessed at; open the page with #tsdebug to see it. */
function trace(event, detail) {
  try {
    (window.__tsLog ||= []).push([Math.round(performance.now() - T0), event, detail === undefined ? "" : String(detail)]);
    if (window.__tsLog.length > 60) window.__tsLog.shift();
    if (/tsdebug/.test(location.hash)) {
      let pre = document.getElementById("ts-debug");
      if (!pre) { pre = document.createElement("pre"); pre.id = "ts-debug"; pre.style.cssText = "font:11px/1.3 monospace;white-space:pre-wrap;margin:4px 0;color:#555"; hostEl()?.parentNode?.appendChild(pre); }
      pre.textContent = window.__tsLog.map((r) => r.join(" ")).join("\n");
    }
  } catch { /* diagnostics must never break the check */ }
}

const AUTO_RESTARTS = 1;
const MAX_WAITING_RETRIES = 6; // automatic restarts while a customer is waiting on the check (growing pauses, see scheduleRestart)
const WAKE_GAP_MS = 30_000; // typing wakes a quiet check at most this often
const MAX_WAKE_DRAWS = 4; // widgets drawn in one visit, beyond which only a tap on Place order starts another
// A customer still inside a text field gets this much quiet before the widget is drawn.
const QUIET_MS = 1200;
// After a token, a visible tap box stays this long so the customer sees it succeed.
const SUCCESS_LINGER_MS = 1500;
// A tap on Place order does not rebuild a solve that was (re)started within this long: it is already working for them.
const FRESH_SOLVE_MS = 8000;
// A visible tap box keeps the waiting customer's order going for this long in all before the wait is given up.
const BOX_PATIENCE_MS = 180_000;

/** The customer is acting: refill the automatic-restart allowance. Returns true if the check had gone quiet. */
function refill() {
  const wasDormant = dormant;
  autoLeft = AUTO_RESTARTS;
  dormant = false;
  return wasDormant;
}

/** One automatic restart, if any are left; otherwise the check goes quiet until the customer interacts again. */
function spend() {
  if (autoLeft > 0) { autoLeft -= 1; return true; }
  dormant = true;
  return false;
}

/** The required fields are all valid (a side-effect-free check supplied by the page). With no check supplied: always true. */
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

/**
 * THE one scheduling decision for heavy work (drawing or restarting the widget). Runs `fn` when the form is complete and the
 * customer is not mid-keystroke, in an idle moment; at once when Place order is waiting. Until the form is complete it is parked
 * with no timer at all: the customer's next field event looks again. At most one timer exists at any time.
 */
function later(fn, needsValid = true) {
  if (urgent) return void fn();
  if (!queued.some((e) => e.fn === fn)) queued.push({ fn, needsValid });
  tick();
}

// A step may run when it does not need a complete form, or the form is complete.
const runnable = (e) => !e.needsValid || formValid();

function tick() {
  clearTimeout(tickTimer);
  tickTimer = null;
  if (!queued.length) return;
  if (urgent) return void runQueued();
  if (!queued.some(runnable)) return; // parked: no timer, no polling
  if (typingNow()) { tickTimer = setTimeout(tick, Math.max(50, QUIET_MS - (Date.now() - lastActivity))); return; }
  const act = () => { if (!urgent && typingNow()) return void tick(); runQueued(); };
  if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(act, { timeout: 3000 });
  else tickTimer = setTimeout(act, 0);
}

function runQueued() {
  const go = queued.filter((e) => urgent || runnable(e));
  queued = queued.filter((e) => !go.includes(e));
  for (const e of go) e.fn();
}

function goUrgent() {
  urgent = true;
  clearTimeout(tickTimer);
  tickTimer = null;
  runQueued();
}

/**
 * Urgent means "someone is waiting on the check: do not wait for a pause in typing". It starts when Place order asks for the
 * token (ensureToken) and ends here, at every boundary: a token, a failure, a reset, a waiter timing out, and the end of the
 * submission (endUrgent). It never stays on past the attempt that needed it, and never ends while someone is still parked
 * on the token.
 */
function relax() {
  if (!waiters.length) urgent = false;
}
export const endUrgent = relax;

/** Cloudflare's frame can take keyboard focus when it is drawn. Give it back to the field the customer was typing in,
 *  unless they deliberately tapped the box. Watches only for a few seconds after the widget is drawn. */
function guardFocus(prev) {
  const host = hostEl();
  if (!host || !prev || prev === document.body) return;
  const until = Date.now() + 6000;
  let tapped = 0;
  const onTap = () => { tapped = Date.now(); };
  host.addEventListener("pointerdown", onTap, true);
  host.addEventListener("touchstart", onTap, true);
  const onFocus = () => {
    if (Date.now() > until) return void stop();
    if (Date.now() - tapped < 4000) return; // a real tap on the box
    const a = document.activeElement;
    if (a && (a === host || host.contains(a))) { try { prev.focus({ preventScroll: true }); } catch { /* element gone */ } }
  };
  const stop = () => {
    document.removeEventListener("focusin", onFocus, true);
    host.removeEventListener("pointerdown", onTap, true);
    host.removeEventListener("touchstart", onTap, true);
  };
  document.addEventListener("focusin", onFocus, true);
  setTimeout(stop, 6500);
}

const hostEl = () => document.getElementById("cf-turnstile");
const inputEl = () => document.querySelector('input[name="turnstileToken"]');

function turnstileConfigured() {
  return Boolean(hostEl()?.dataset.sitekey);
}

function settle(error) {
  const list = waiters;
  waiters = [];
  for (const w of list) {
    clearTimeout(w.timer);
    if (error) w.reject(error);
    else w.resolve();
  }
  relax();
}

function tokenIsFresh() {
  const value = inputEl()?.value;
  return Boolean(value) && Date.now() - issuedAt < TOKEN_FRESH_MS;
}

function clearToken() {
  const input = inputEl();
  if (input) input.value = "";
  issuedAt = 0;
}

const showBox = (visible) => { const h = hostEl(); if (h) h.dataset.ready = String(visible); };

/** The tap box is up (true) or no longer waiting for the customer (false). The page is told, so it can say "tap the box". */
function setNeedsTap(on) {
  if (interactive === on) return;
  interactive = on;
  if (boxListener) try { boxListener(on); } catch { /* a listener must never break the check */ }
}

/** Called by the page: `fn(true)` when Cloudflare needs a tap, `fn(false)` when it no longer does. */
export const onNeedsTap = (fn) => { boxListener = fn; };

/** Called by the page whenever a fresh token arrives (also one that arrives after the wait gave up), so a parked order can finish. */
export const onToken = (fn) => { tokenListener = fn; };

/** True when a fresh, unspent token is in the form right now. */
export const hasFreshToken = () => turnstileConfigured() && tokenIsFresh();

/** True while the tap box is up and waiting for the customer. */
export const needsTap = () => interactive;

/**
 * Starts over from a CLEAN container: the old widget is removed, whatever is left of it in the page is cleared, and a new one is
 * drawn interaction-only (or always-visible when the customer themself retried). If the script itself never arrived, it is
 * requested again instead.
 */
function rebuild(visible = false) {
  clearTimeout(restartTimer);
  restartTimer = null;
  clearToken();
  setNeedsTap(false);
  solveAt = Date.now();
  visibleMode = visible; // only the customer's own retry is drawn always-visible
  try { if (widgetId !== null && window.turnstile && typeof window.turnstile.remove === "function") window.turnstile.remove(widgetId); } catch { /* it is going away anyway */ }
  widgetId = null;
  const host = hostEl();
  if (host) while (host.firstChild) host.removeChild(host.firstChild);
  showBox(false);
  if (!window.turnstile) { state = "failed"; return void arm(); }
  draw();
}

/**
 * Starts the solve over. A plain reset() is enough for a stalled or errored solve; if the widget cannot be reset (or has
 * kept failing) it is torn down and drawn again from scratch, and if the script itself never arrived it is requested again.
 */
function restartSolve(hard = false, visible = false) {
  if (interactive) return; // the tap box is up and waiting for the customer: never destroy it
  clearTimeout(restartTimer);
  restartTimer = null;
  clearToken();
  solveAt = Date.now();
  if (state === "failed") return void arm();
  if (widgetId === null) return void ensureWidget(); // the widget was removed after the last token: draw a new one
  if (!window.turnstile) return;
  if (hard) return void rebuild(visible);
  try {
    window.turnstile.reset(widgetId);
    trace("reset");
    if (execMode) { started = false; startSolve(); } // a widget drawn in execute mode does not run by itself after a reset
  } catch {
    rebuild(); // reset() threw (widget half-built)
  }
}

// After an error: start over soon, and back off if Cloudflare keeps failing so a bad network is not hammered.
function scheduleRestart() {
  if (restartTimer) return;
  const delay = errors > 6 ? 8000 : errors > 3 ? 3000 : RESTART_AFTER_ERROR_MS;
  restartTimer = setTimeout(() => { restartTimer = null; restartSolve(errors % 3 === 0); }, delay);
}

// While a customer waits on the check, notice a solve that has gone quiet and start it over.
function startWatchdog() {
  if (watchdog) return;
  watchdog = setInterval(() => {
    if (!waiters.length) { clearInterval(watchdog); watchdog = null; return; }
    // One quiet restart of a solve that has said nothing for STALL_MS; after that the wait simply continues (bounded by the
    // waiter's own limit), because restarting again and again throws away progress and builds yet another frame.
    if (!interactive && !tokenIsFresh() && Date.now() - solveAt > STALL_MS && spend()) restartSolve(false);
  }, 3000);
}

/** Draws the widget if the script is there and no widget exists (it is removed after every token to free its iframe). */
function ensureWidget() {
  if (state !== "ready" || widgetId !== null) return;
  later(draw, false);
}

/** Frees the widget's iframe once its token is safely in the form. The token stays valid without it. */
function removeWidget() {
  if (widgetId === null || !window.turnstile || typeof window.turnstile.remove !== "function") return;
  try { window.turnstile.remove(widgetId); widgetId = null; } catch { /* keep it: a later reset still works */ }
}

/** Starts the challenge of a widget that was only loaded (staged). No-op when it is already running. */
function startSolve() {
  if (started || widgetId === null || !window.turnstile) return;
  started = true;
  solveAt = Date.now();
  trace("execute");
  try { window.turnstile.execute(widgetId); } catch { rebuild(); }
}

/** renderWidget, but a widget that cannot even start fails the check (never throws into the caller). */
function draw() {
  try { renderWidget(); } catch { state = "failed"; settle(new Error("Challenge could not start")); }
}

function renderWidget() {
  const host = hostEl();
  if (!host || !window.turnstile || widgetId !== null) return;
  draws += 1;
  solveAt = Date.now();
  const prevFocus = lastField && document.activeElement === lastField ? lastField : null;
  // STAGED: while the form is still incomplete the widget is only LOADED (Cloudflare's frame and challenge page are fetched in a
  // pause in typing) and the challenge itself is started later, when the form is complete or Place order is pressed. The slow
  // network part is then already done by the time the CPU-heavy solve begins.
  execMode = !urgent && !formValid();
  started = !execMode;
  trace("render", execMode ? "staged" : "running");
  widgetId = window.turnstile.render(host, {
    sitekey: host.dataset.sitekey,
    execution: execMode ? "execute" : "render",
    appearance: visibleMode ? "always" : "interaction-only",
    retry: "never", // this module decides when to try again, and how many times (AUTO_RESTARTS)
    "refresh-expired": "manual", // an expired token is replaced when the customer next interacts, never on a timer
    callback(token) {
      const input = inputEl();
      if (input) input.value = token;
      issuedAt = Date.now();
      trace("token");
      errors = 0;
      const sawBox = interacted;
      interacted = false;
      tapRestart = false;
      visibleMode = false;
      setNeedsTap(false);
      clearTimeout(restartTimer);
      restartTimer = null;
      if (!sawBox) showBox(false); // a tap box stays for a moment so the customer sees it succeed (below)
      settle(null);
      relax();
      if (tokenListener) try { tokenListener(); } catch { /* a listener must never break the check */ }
      // Out of Cloudflare's callback first, then free the iframe (after the check mark has been seen, if there was a box).
      setTimeout(() => { if (tokenIsFresh()) { removeWidget(); showBox(false); } }, sawBox ? SUCCESS_LINGER_MS : 0);
    },
    // A configuration problem (bad/disabled site key, hostname not allowed) can never fix itself: say so at once
    // instead of waiting out the clock.
    "error-callback"(code) {
      if (/^(110[0-9]{3}|4000[0-9]{2})$/.test(String(code))) {
        state = "failed";
        const err = new Error(`Challenge is not set up for this site (${code})`);
        err.code = "turnstile_config";
        settle(err);
        return true;
      }
      // Transient (a dropped connection, a challenge that failed). Restarted quietly, a bounded number of times: no box pops
      // up and no "failed" message is shown for something that is being retried. If a tap box was up it stays as it is.
      errors += 1;
      trace("error", code);
      clearToken();
      if (!interactive) {
        // Someone is waiting on this check (Place order was pressed): keep trying with a growing pause, because the errors a slow
        // phone gets (timeout, frame did not load) are exactly the ones a retry fixes. Nobody waiting: one quiet retry only.
        if (waiters.length || urgent) { if (errors <= MAX_WAITING_RETRIES) scheduleRestart(); }
        else if (spend()) scheduleRestart();
      }
      return false;
    },
    "unsupported-callback"() {
      state = "failed";
      const err = new Error("This browser cannot run the challenge");
      err.code = "turnstile_config";
      settle(err);
      return true;
    },
    // The tap-to-verify box timed out unanswered: start over instead of leaving a dead box behind.
    "timeout-callback"() { trace("timeout"); setNeedsTap(false); interacted = false; showBox(false); if (spend()) rebuild(false); },
    // An expired token is dropped; it is replaced (at most AUTO_RESTARTS times in a row) or left until the customer interacts.
    "expired-callback"() { clearToken(); if (!interactive && spend()) restartSolve(false); },
    // The challenge needs a tap: show the box, and if someone is already waiting, bring it into view.
    "before-interactive-callback"() {
      interacted = true;
      showBox(true);
      setNeedsTap(true);
      // Someone is waiting on the check: make sure the box (right under the button) is on screen. Instant and minimal
      // ("nearest"), never a smooth scroll that makes the page appear to jump.
      if (waiters.length) hostEl()?.scrollIntoView?.({ block: "nearest" });
    },
    // The customer tapped: the verifying that follows is invisible again unless the retry is the customer's own.
    "after-interactive-callback"() { setNeedsTap(false); },
  });
  if (visibleMode) showBox(true);
  if (execMode) later(startSolve); // begins when the form is complete (or at once if Place order is pressed)
  guardFocus(prevFocus);
  // The frame may take focus a moment after render() returns; the guard above is still listening then.
  if (prevFocus && host.contains(document.activeElement)) {
    try { prevFocus.focus({ preventScroll: true }); } catch { /* element gone */ }
  }
}

function loadScript() {
  loadAttempts += 1;
  trace("script-request");
  state = "loading";
  // `onload` fires once api.js has defined window.turnstile, so render straight away. turnstile.ready() must NOT be used
  // here: it never calls back for a script that was added with async/defer, so the widget was never created and the
  // customer waited the full timeout at "Place order" with nothing ever loading.
  window.__turnstileLoaded = () => {
    state = "ready";
    trace("script-loaded");
    // Drawing the widget is the heavy part: the one scheduling rule (later) decides when.
    later(draw, false); // loading the challenge page needs no complete form: only a pause in typing
  };
  const script = document.createElement("script");
  script.src = API_SRC;
  script.async = true;
  script.defer = true;
  script.fetchPriority = "low"; // never compete with the photo or the page script
  script.onerror = () => {
    script.remove?.();
    if (loadAttempts <= LOAD_RETRIES) return void setTimeout(loadScript, 1500 * loadAttempts); // dropped mobile data
    state = "failed";
    settle(new Error("Challenge could not load"));
  };
  // The script is small and low priority: first idle moment, no extra waiting (the widget draw is what waits for a quiet form).
  if (!urgent && typeof window.requestIdleCallback === "function") window.requestIdleCallback(() => document.head.appendChild(script), { timeout: 2000 });
  else document.head.appendChild(script);
}

let wakeListening = false;
function arm() {
  if (!turnstileConfigured()) return;
  if (state === "failed") { state = "idle"; loadAttempts = 0; } // a later interaction gets a fresh try
  if (state !== "idle") return;
  loadScript();
}

/**
 * A real interaction with the form wakes a check that went quiet or whose token has expired. It NEVER touches a solve that
 * is already in flight (typing must not restart a slow solve: each restart builds another Cloudflare iframe, which is what
 * overloads a weak phone), it waits for a pause in typing like every other heavy step, it is spaced out (WAKE_GAP_MS), and
 * it stops for good after MAX_WAKE_DRAWS widgets in one visit (a tap on Place order still works).
 */
function wakeOnInteraction() {
  if (!turnstileConfigured() || state === "idle" || state === "loading" || tokenIsFresh()) return;
  if (widgetId !== null && !dormant) return; // a solve is running (or its box is up): leave it alone
  if (Date.now() - lastWake < WAKE_GAP_MS || draws >= MAX_WAKE_DRAWS || wakePending) return;
  lastWake = Date.now();
  wakePending = true;
  later(() => {
    wakePending = false;
    if (tokenIsFresh() || (widgetId !== null && !dormant)) return;
    refill();
    errors = 0;
    if (state === "failed") return void arm();
    restartSolve(false);
  });
}

export function armTurnstile(formEl, ready) {
  if (armed) return;
  if (!turnstileConfigured()) return; // no challenge in this build, nothing to arm
  armed = true;
  isReady = typeof ready === "function" ? ready : null;
  if (!formEl?.addEventListener) return;
  // The ONLY triggers: the customer focuses, types in, or changes a field of the order form. One tiny passive listener
  // per event, removed on the first hit. No IntersectionObserver, no scroll/pointer/anchor listener, no timer.
  const events = ["focusin", "focusout", "input", "change"];
  const go = (e) => {
    lastActivity = Date.now();
    const t = e && e.target;
    if (t && t.matches && t.matches("input,textarea,select")) lastField = t;
    arm();
    wakeOnInteraction();
    tick(); // a parked step looks again: the form may have just been filled in
  };
  // These stay for the page's life: each call only records "the customer is typing" (one timestamp, one reference), which
  // is what lets the check wait for a pause. arm() does nothing after the first call.
  for (const ev of events) formEl.addEventListener(ev, go, { passive: true });
}

/** True when this build has a bot check at all (a site key is configured). */
export const checkConfigured = () => turnstileConfigured();

/**
 * Resolves when a fresh, unspent token is in the form; rejects if there is none after WAIT_MS or the challenge cannot
 * load. Normally the token has been there for a while and this returns at once.
 */
export function ensureToken(ms = WAIT_MS) {
  if (!turnstileConfigured()) return Promise.resolve();
  if (tokenIsFresh()) return Promise.resolve();

  // A token that is present but old would be refused by the server: re-solve it instead of sending it.
  if (inputEl()?.value) {
    clearToken();
    if (widgetId !== null) try { window.turnstile.reset(widgetId); } catch { /* still loading */ }
  }
  refill(); // the customer tapped: this is an interaction, so the check may try again
  arm();
  goUrgent(); // the customer is waiting on this: no more waiting for a pause in typing
  if (state === "failed") return Promise.reject(new Error("Challenge could not load"));
  if (widgetId === null) ensureWidget(); // the widget was removed after the last token (state is loading: onload draws it)
  // The customer needs a token NOW. A solve that errored, or has been quiet for a while, will not get there by itself in
  // time: start it over at this moment (the tap on Place order) instead of letting them repeat the same wait.
  // NEVER while the tap box is up (the customer is looking at it): that box is the thing that will produce the token.
  if (interactive) {
    hostEl()?.scrollIntoView?.({ block: "nearest" });
  } else if (widgetId !== null) {
    const age = Date.now() - solveAt;
    if ((tapRestart && age > FRESH_SOLVE_MS) || errors > 0 || age > STALL_MS) {
      const hard = tapRestart || errors > 2;
      const mine = tapRestart; // the customer is trying again themself: this one may show Cloudflare's own box
      tapRestart = false;
      restartSolve(hard, mine);
    }
  }

  return new Promise((resolve, reject) => {
    const waiter = { resolve, reject };
    const started = Date.now();
    const expire = () => {
      // The tap box is up and the customer is there: keep waiting for their tap instead of giving up on a working box.
      if (interactive && Date.now() - started < BOX_PATIENCE_MS) { waiter.timer = setTimeout(expire, 10_000); return; }
      waiters = waiters.filter((w) => w !== waiter);
      reject(new Error("Challenge timed out"));
      relax();
    };
    waiter.timer = setTimeout(expire, ms);
    waiters.push(waiter);
    startWatchdog();
  });
}

/**
 * A whole round of waiting ended without a token. Start the solve over now, from scratch, so a fresh attempt is already
 * running (and may even have finished) while the customer reads "tap once more"; and start over again at that tap if there
 * is still no token, because that tap is the customer explicitly trying again.
 */
export function checkFailed() {
  tapRestart = true;
  interactive = false; // a failed round: whatever box there was is not working
  // A solve that is still alive keeps running (its token would complete the parked order by itself). Only one that has errored or
  // vanished is started over, quietly, from a clean container. The customer's next tap on Place order starts over once more.
  if (widgetId === null || state === "failed" || errors > 0) restartSolve(true, false);
}

/**
 * Waits up to `ms` for the human check to finish and returns { token } (a fresh, unspent one). An order is never sent
 * without it, so this is what Place order waits on. If the check could not finish (timeout, blocked script, errors that
 * restarts did not clear) the token is "" and `config` says whether the site key itself is the problem (nobody can ever
 * pass) rather than this attempt simply not finishing (try again).
 */
export const verifiedToken = (ms) => ensureToken(ms).then(() => ({ token: inputEl()?.value || "" }), (e) => ({ token: "", config: e?.code === "turnstile_config" }));

/**
 * Drops a token that has been (or may have been) spent and starts solving a new one in the background, so the next
 * click already has one. Called after any answered order attempt, and when a page comes back from the back/forward cache.
 *
 * Turnstile tokens are single-use. A token the server has seen must never be sent again: it can only fail, and the
 * customer would be told the bot check failed for an order that was fine.
 */
export function resetTurnstile() {
  clearToken();
  // A spent token is replaced when the customer next interacts or taps Place order, not by solving in the background for
  // a customer who may already be gone. (A widget still on screen is reset so it is ready to be used.)
  if (widgetId !== null && window.turnstile) {
    try { window.turnstile.reset(widgetId); } catch { /* the widget is still loading: nothing to reset */ }
  }
  if (!interactive) showBox(false);
  // Anyone parked on the old token can never be satisfied by it.
  settle(new Error("Challenge was reset"));
}
