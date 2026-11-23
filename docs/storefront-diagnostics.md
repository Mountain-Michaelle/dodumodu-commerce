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

## Order submit: record quietly, then verify (current behaviour)

- Token already there (normal): one order is sent with it, verified, then the thank-you page.
- Token not there yet: the order is stored at once, without a token, under the tab's idempotency key, while the human check is started urgently. The customer only sees "Please wait: completing the human verification. If a box appears below, tap it." and is never told the order is stored.
- When the token arrives, the SAME order is sent again with it; the server upgrades it to verified; thank-you page.
- If the check does not finish in 45 s: "The human verification did not finish… tap Place order to try again". The order is already stored (flagged unverified); details stay in the form; a retry reuses the key and upgrades it.
- Duplicates: one key per tab (sessionStorage), AND the server treats an identical order (same address, product, package, quantity, payment method, phone, name) arriving within 120 s as the same order, even from a new tab or after a reload. After 120 s a repeat is a genuine new order. No recorded address means no merging. Limit: two identical requests landing in the same instant with different keys can still race.
- Every order stores the exact IP; the admin order modal shows it under "IP address".
- Turnstile restarts itself at most once after expiry (`AUTO_RESTARTS = 1`).
- Config error (bad site key): the order goes without a token, flagged unverified.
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

## Human check: scheduling, lifecycle and what the customer sees (Nov 2026)

**Scheduling (one rule, `later`/`tick` in `turnstile.js`).** Cloudflare's small script is injected in the first idle moment after the
first form interaction (low priority, no extra waiting). Drawing the widget, the heavy part, waits until the form is complete and the
customer is not mid-keystroke (1.2 s pause inside a text field, immediately once they leave it). An incomplete form parks the step with
no timer; the next field event looks again. Place order runs everything at once. No per-keystroke timers, no polling.

**Lifecycle.** The widget is always `interaction-only`. Errors, timeouts and stalled solves restart it quietly and a bounded number of
times; no box pops up and no "failed" wording appears while something is loading or verified. A box is forced visible only on the
customer's own retry (tapping Place order again after a whole round did not finish). After a token, a tap box stays 1.5 s (so the
check mark is seen), then the frame is removed. A wait is 120 s (180 s with a tap box up), not a 45 s failure; after 15 s the message
says it is slow, after the cap it says "has not finished yet", keeps the working solve alive, and a token that arrives later
completes the same order (same idempotency key) automatically, unless the customer edited the form meanwhile.

**Server.** The order is stored and answered first; Siteverify, review labels, risk flags and abuse counters run in the background
(`waitUntil`). `bot_check` is written with a guard (`setBotCheckIf`) so a late result never overwrites a more authoritative state.

**Not verified here:** real Cloudflare behaviour and real low-RAM Android devices. All checks use a fake Turnstile in real Chromium
(including 6x CPU slowdown, which is not a memory test). Measure on the actual phone.

## Staged start of the human check (Nov 23, after Android testing)

Reported: on a low-end Android the check only seemed to start at Place order, was very slow, failed, and needed 3 tries.
Cause: the whole challenge (load Cloudflare's frame, fetch its page, solve) started only once the form was complete, i.e. just before the tap;
and after one automatic retry the check went quiet, so each further error cost the customer a manual try.

Cloudflare's own guidance (developers.cloudflare.com/turnstile/get-started/client-side-rendering): load the script as early as possible so
verification finishes before the visitor acts; `execution: "execute"` renders the widget WITHOUT running the challenge, `turnstile.execute()`
runs it later; error codes `110600`/`110620` (timeouts), `200500` (frame did not load), `300*`/`600*` are retryable.

What happens now:
1. First interaction with the form: the small script is requested at the first idle moment (unchanged).
2. After the first pause in typing (never between keystrokes) the widget is only LOADED (`execution: "execute"`): Cloudflare's frame and challenge page
   download and parse while the customer keeps filling in the form. The challenge is NOT running, so no solve CPU work competes with typing.
3. When the form is complete and quiet the challenge starts on the SAME widget (`turnstile.execute`). Place order starts it at once if it has not started.
4. A customer who is waiting (Place order pressed) gets up to 6 automatic restarts with growing pauses on timeout/frame errors; with nobody waiting there is
   still only one quiet retry (no battery burn). Every third restart rebuilds the frame from a clean container.
5. The message when it takes long no longer blames the connection ("Still verifying. This can take a little longer on some phones...").

Measure on the phone: open the product page with `#tsdebug` at the end of the URL (e.g. `/serum-two#tsdebug`). A small grey log under the Place order
button lists milliseconds since page load for `script-request`, `script-loaded`, `render (staged|running)`, `execute`, `token`, `error <code>`, `reset`,
`timeout`. Send a screenshot after a slow attempt: it separates "network/page load" (script-request -> render) from "solve" (execute -> token), which is
the one thing the sandbox cannot show. `window.__tsLog` holds the same data without the overlay.

Unverified: that Cloudflare's widget fetches its heavy resources at render time rather than at execute (the docs say only "renders the widget without
running the challenge"). If the log shows most time between `execute` and `token`, staging cannot help further and the next lever is to complete
the order without waiting (the server already stores it as unverified and flags it) - a policy decision for the owner.
