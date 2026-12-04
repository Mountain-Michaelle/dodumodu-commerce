# Storefront console errors and the reported reload: what is proven, what is not

Evidence base: the console text Mike pasted on 2026-11-21, the storefront source, and the real-Chromium spec
`dodumodu_backend/src/storefront-ui/storefront.browser.spec.mjs` (`npm run test:storefront:browser`).
The Cloudflare challenge itself could not be reached from the build sandbox, so everything about its internals is inferred from the
console text, not observed.

## Classification

| Console text | Owner | Evidence | Action |
|---|---|---|---|
| `Connecting to 'data:,' violates … connect-src 'self' <URL> ×9` and `Fetch API cannot load data:,` | Cloudflare's challenge frame (its own page and policy) | The lines are prefixed with the challenge frame's URL (`…/turnstile/f/…/normal?lang=auto`). The policy quoted lists nine origins and two different orders; this storefront's `connect-src` is `'self'` plus at most one media origin (asserted in the spec). It is not our policy. | None. Our policy cannot affect a frame we do not own; do not widen `connect-src`. |
| `No available adapters.` | Cloudflare challenge frame script | Same frame prefix. The storefront has no code with this message. | None. |
| `Blocked script execution in 'about:blank' because the document's frame is sandboxed and 'allow-scripts' is not set` | A sandboxed child frame created inside Cloudflare's challenge | The storefront creates no iframes and sets no `sandbox` (grep of `shared/scripts`, template, source page; the spec confirms the only frame is the Turnstile one and its sandbox attribute is Cloudflare's). The log line carries no frame URL, so the exact owner is not proven. | None. Frame owner must be confirmed on the device with `storefront-diagnose.js` (iframe-added records). Do not add sandbox permissions. |
| `The Content-Security-Policy directive 'form-action' contains 'child-src' as a source expression` | Not this page's policy | Our `form-action` is `'self'` and the page has no `child-src` (asserted in the spec). The message is attributed to `api.js`, Cloudflare's script. | None. |
| `OTS parsing error: Size of decompressed WOFF 2.0 is less than compressed size` | Not the storefront | The page has no `@font-face`, requests no font file (`document.fonts.size === 0`, zero font requests, asserted in the spec). A font is loaded by a frame or an extension. The font URL is not in the pasted text. | None until the URL is known. Use `storefront-diagnose.js` (resource records) or DevTools Network, filter "font". Do not replace storefront fonts: there are none. |
| Kaspersky script blocked by `script-src` | Browser extension / antivirus injecting a script | Not in the log pasted on 2026-11-21. In general: an injected foreign script is blocked by our `script-src` (asserted in the spec). That is the policy working. | Do not whitelist. A clean-profile vs protected-profile comparison needs your devices; see below. |

## Verified in a real browser (Chromium, mobile 360x640 @2x touch, 4x and 6x CPU slowdown; desktop 1280x800)

- The generated production CSP: no `unsafe-inline`/`unsafe-eval` in `script-src`, no `unsafe-inline` in `style-src`, no antivirus origin, `frame-src` Turnstile only, `frame-ancestors` in the header.
- Enforcement is real here: an injected inline script, a foreign script and a `style` attribute are all blocked.
- Zero CSP violations and zero console errors or warnings from the storefront across load, scrolling, typing, a Turnstile solve and a placed order.
- Dynamic styles written through the CSSOM (`style.display`, `--stick-h`) apply under the hash-only `style-src`.
- Images decode; no font requests.
- Sticky bar on a mobile viewport: pins, height equals `--stick-h`, one `#benefits` read per animation frame during a fast flick, unpins on return, re-pins after a `pageshow`.
- Turnstile: a genuine cross-origin iframe is allowed by `frame-src`, is removed after the token, the order carries the token, one challenge frame per visit.
- Order button: an unexpected exception restores the button and keeps the details; the next tap sends one order.

## The reload

Not reproduced. In the browser spec the main frame navigates exactly once (the initial load) through a full mobile session at 6x CPU slowdown; no renderer crash event; a deliberately injected `location.reload()` is detected, so the check can fail.
Static audit: the storefront never calls `location.reload`, has no meta refresh, no service worker, no `postMessage`; its only navigation is to `/thank-you.html` after an order (`admin.js` reloads are not in the customer bundle).
What the pasted log shows: repeated challenge-frame runs and errors on a phone that then reloaded. A reload after a hang on Android Chrome is typically the browser restoring a tab whose renderer was killed or discarded under memory pressure. That is a hypothesis, not a finding: it is what `document.wasDiscarded`, `navType` and the heap readings below would confirm or refute.

## What I could not do

- Compare a clean profile, a Kaspersky profile and a real Android browser. Needs your devices.
- Observe real Cloudflare Turnstile (unreachable from the sandbox).
- Check headers on the live Worker response (unreachable from the sandbox).

## To settle the open items on the phone (Chrome → `chrome://inspect` from a PC, or desktop Chrome)

1. Open the live product page, paste `docs/storefront-diagnose.js` into the console, then use the page until it hangs/reloads.
2. After the reload paste it again and run `dmDiag.print()`. Read:
   - `document-start` repeated, `navType: "reload"` with `wasDiscarded: true` = the browser discarded the tab (memory), not a page-initiated reload.
   - `pagehide`/`beforeunload` right before it, and the `long-task` and `heartbeat` (`heapMB`, `iframes`) just before.
   - `csp-violation` records: `ourPolicy: true` is this page's policy; `false` is somebody else's.
   - `iframe-added` (`sandbox`, `parent`) and `resource` records for the font URL and challenge frames.
3. Repeat in a Guest/Incognito window with extensions off. If the problem disappears, an extension is involved.

## Order submit (current behaviour, Nov 26 2026): one request; Place order may hold up to 10 s for the human check

- Place order validates (form, payment method, COD eligibility), takes the tab's idempotency key, then: with a fresh token it sends at once; with none it shows "Securing order..." (loading) and holds for the check for at most 10 s (`waitForToken(10000)`), released early by a token, a permanent failure or disposal. If none arrived it shows "Submitting order..." and sends WITHOUT one. Never an error banner or a retry button for the check. ONE request, with the fresh token if there is one.
- The customer goes to the thank-you page as soon as the server accepts the order. Beyond the bounded hold above nothing waits for the optional check; there is no verification message, no quiet pre-record, no second send to attach a late token. A token arriving after acceptance is ignored (the page is leaving; `leaving` blocks any further submit).
- Server classification is unchanged and internal only: token verified by Siteverify -> `verified`; no token -> `missing`; bad/expired token -> `failed`/`unverified`; check off -> `off`. An order is never marked verified just because it was accepted.
- Failures (apiClient keeps the server's status, code, message, fields, Retry-After and contactUrl on the error):
  - network drop, 503, or a plain 429: retried up to 3 times with the SAME payload and key; a server `Retry-After` is respected, and one longer than 10 s is not waited out (the customer sees the Retry banner). Final message says only what is known: "We could not reach the server." / "Our service is busy right now."
  - an intentional refusal (`ORDER_NOT_ACCEPTED`, HTTP 429/403): never retried. Shows the server's own sentence as a warning, plus "Please wait about N minutes." if it gave a wait, plus a real link when `contactUrl` is https. The raw code is never shown.
  - validation or any other answer (400 ...): final; message (or "check the highlighted field"), field errors, details kept, spent token dropped, never a thank-you.
  - Manual Retry re-sends the SAME order (same key) with a fresh token if there is one.
- Duplicates: one key per tab (sessionStorage), the in-flight guard (`busy`/`leaving`), AND the server treats an identical order arriving within 120 s as the same order. After 120 s a repeat is a genuine new order.
- Every order stores the exact IP; the admin order modal shows it under "IP address".
- The server stays fail-open for scripted callers; enforcing tokens is a separate decision.

## Human check: the "stuck, blank box" loop, and the typing hang (fixed)

**Cause of the loop (found by reading the code, reproduced in the browser harness).** The check treated any solve older than 20 s as "stalled" and rebuilt it on the next Place order tap. A tap box that had been on screen for 20 s (customer ignoring it) counted as stalled, so the tap destroyed the box the customer could have used. The rebuilt widget was invisible, and the reserved box space stayed behind: blank, with nothing to tap, and every further tap repeated it.

**Now:**
- While Cloudflare shows the tap box, nothing resets, rebuilds, times out or "stall-restarts" it; Place order scrolls it into view and says "Please tap the box above to finish the human verification." The wait continues (up to 3 minutes) and completes from that same box.
- A failed round (error, Cloudflare timeout, no answer) rebuilds from a clean container and draws the widget always-visible, so the space is never blank. A retry tap leaves a solve that was started in the last 8 s alone.
- Every message is the same orange-red banner (`.notice` / `.form-status`, `say()` in `notice.js`); "Draft restored" is gone.

**Typing hang on low-end Android.** Cloudflare's widget is a cross-origin frame that solves a challenge on the main thread (low-RAM Android has no separate process for it) and can take keyboard focus. It used to be drawn in the first 1.2 s pause while the customer was still filling the form. Now:
- the small script is fetched in the first pause (as before);
- the heavy widget is drawn only when every required field is valid and the customer is out of the text fields (or still for 2.5 s), or when Place order is tapped (the order is already stored, see above).
- Not measured on a real phone from here: record a session with `docs/storefront-diagnose.js` (long tasks, heap, lifecycle) and compare.

## Human check: lifecycle (Nov 24 2026, replaces the earlier scheduling/staging/restart notes)

1. Page load, scroll, view: nothing. No request, timer, observer or listener but four passive form listeners.
2. The FIRST selection in the form (focusing or changing any field), OR the form arriving already filled (saved draft, browser restore, autofill: no event fires, so `syncTurnstile` looks at the values once after the draft is restored and on `pageshow`): `api.js?render=explicit&onload=__turnstileLoaded` is appended at once (no delay, normal priority) - exactly once. Focus, typing and other fields load nothing. If nothing started it (no phone change), Place order starts it. `turnstile.ready()` is not used.
3. When the script reports loaded, at the first pause in typing AND an idle slot (`requestIdleCallback`, 500 ms timeout; a 500 ms timer where it does not exist; no idle wait while a Place order is holding) the widget is rendered with `execution:"execute"` (frame loads, challenge does not run) if the form is incomplete, or running if it is already valid. At the next pause with a valid form it is executed once on the same widget. This staging is an UNMEASURED bet (rendering an iframe is not free on a low-memory phone); the trace separates the stages.
4. Token: stored in the form; the widget is removed right after Cloudflare's callback returns (after 1.5 s if a box was shown). A fresh token (under 4.5 min) is reused and sent with the order; an expired/spent one never is. A new cycle starts only at the next interaction when a new token is needed. A customer holding a fresh token never gets another widget, so never a challenge.
5. Errors go through ONE table, `classifyTurnstileError()`: config 110100/110110/110200/400020/400021/400070 (never retried), clock 200100 (never retried), transient 110600/110620/200500/300xxx/600xxx and unknown codes (Cloudflare's `retry:"auto"` retries; we never reset/rebuild a progressing challenge). Bounds: 6 errors per cycle, 4 widgets per visit, 6 script requests per visit. After a bounded failure the customer's next interaction may start one fresh cycle. The customer is told nothing: the order does not depend on it. When Cloudflare needs a tap its own box is shown normally and never reset.
6. No watchdog resets anything: a slow challenge is left alone and the trace timestamps (execute, no token) show it. Every callback carries its widget's generation and is ignored once that widget was removed or replaced, so a late token/error/expiry cannot touch a newer widget. `disposeTurnstile()` (order accepted, page leaving) cancels the scheduler, script-retry and removal timers, frees the frame and makes a late api.js `onload` do nothing; `resetTurnstile()` (a failed order that may retry, or a page restored from bfcache) re-enables a fresh cycle. Focus: handed back once, never against a tap, Tab or a different field the customer chose.
7. Removed: AUTO_RESTARTS, MAX_WAITING_RETRIES, WAKE_GAP_MS, MAX_WAKE_DRAWS, STALL_MS, the stall watchdog, BOX_PATIENCE_MS, FRESH_SOLVE_MS, RESTART_AFTER_ERROR_MS, `retry:"never"`, custom resets, the 120 s verification wait. Kept as bounds: MAX_AUTO_ERRORS, MAX_DRAWS, MAX_SCRIPT_TRIES.
8. `<link rel="preconnect" href="https://challenges.cloudflare.com">` is added by the Worker only to pages whose bot check is on (and removed when it is off); the CSP already allowed the origin and is not broadened. It warms DNS+TLS; it does not make the check instant.

**Measure on the phone:** there is no on-page trail any more (the `#tsdebug` switch and `window.__tsLog` were removed so a visitor cannot read how the bot check behaves). The same events (ms since load for `interaction`, `script-request`, `script-loaded`/`script-failed`, `render`, `execute`, `token`, `error <code>`, `retry`, `stalled`, `final-failure`, `submit-start`, `accepted`; codes and counters only, never names, addresses, phones, tokens or payloads) are kept in a private list and the last 8 are attached to an error report (`trail`) when the page's own script fails. Read them in the Worker logs: search `client_error`. See `docs/storefront-runtime.md`.

**Not verified here:** real Cloudflare behaviour and real low-RAM Android devices. All checks use a fake Turnstile (jsdom and Chromium, including 6x CPU slowdown, which is not a memory test).

## Customer messages: one system (Nov 24 2026)

`say(el, text, tone, link)` in `shared/scripts/notice.js` is the only way storefront scripts show a message; the look is the `[data-tone]` rules in `shared/styles/form.css`.

| tone | meaning | look |
|---|---|---|
| `success` | completed | green tint, deep green text, check marker |
| `warning` | customer should pay attention / act | amber tint, deep amber text, "!" marker |
| `error` | failed, or the information is invalid | red tint, deep red text, cross marker |
| `info` | neutral guidance | blue tint, deep blue text, "i" marker |
| `loading` | in progress | neutral tint and the existing leaf wheel (same icon as the order button); the words say what is happening |

- Aliases: `ok` = success, `alert` = error, `wait` = loading. A missing/unknown tone is `error`.
- Text is set with `textContent`; a `link` ({href, label}) becomes a real anchor only for an https URL. Empty text removes both text and tone, and a message exists only while `data-tone` is set, so nothing empty is visible or takes space.
- Contrast of the five text colours on their tint over the page background is 6.5:1 or better (AA needs 4.5:1); the marker means colour is never the only signal. The wheel stops under `prefers-reduced-motion`.
- Screen readers: the element supplies `role="status"` and `aria-atomic`; only `error` sets `aria-live="assertive"`, everything else is polite.
- The retry banner and late-delivery warning share the warning look and keep their own layout; field errors use the error text colour and stay compact next to the field.

## What the evidence tab records about the human check

The storefront sends `checkSignal` with the order: a note on what really happened with the check. The server stores it as a
risk flag (allowlist; unknown values are ignored and never reject an order; only when the product has the check on, only for a new order).

| signal | flag | meaning |
|---|---|---|
| auto | check_auto | a token was issued and no box was ever shown |
| clicked | check_clicked | the box was shown and the customer completed it |
| refused | check_refused | the box was shown, untouched, and the 10 s countdown ended |
| stalled | check_stalled | the customer interacted but no token arrived in time |
| failed_click | check_failed_click | the customer interacted and Cloudflare then reported a failure (no reload, no retry) |
| none | check_none | no box and no token within the 10 s wait: stays unverified |
| slow | check_slow | the script was still downloading when the 10 s wait ended (slow network) |
| script | check_script | Cloudflare's script could not load |
| error | check_error | Cloudflare reported an error and nothing else explains it |

When the wait is over with no token, the widget, its timers and its listeners are removed before the request goes out (`abandonCheck`). The
words "Securing your details..." appear only if the token is not instant (after 600 ms); a token that is already there goes straight to the order.

Timing: Place order waits up to 10 s for the check. If the box appears (before or during that wait) a fresh 10 s window starts with a
one-second countdown ("Please tick the box above within Ns"). Then the order is sent regardless. A failed click shows
"Stay calm, submitting your order..." and sends at once. Nothing here blocks the order.

Trust: these are client-reported notes. The admin shows "Auto verified" / "Verified by click" only when `bot_check` is `verified`
(Cloudflare confirmed the token server-side). "Clicked" is inferred (focus moving into Cloudflare's frame, or the interaction ending):
Cloudflare does not expose clicks.
