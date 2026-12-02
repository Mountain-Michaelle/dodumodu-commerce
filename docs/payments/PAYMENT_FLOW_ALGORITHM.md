# Pay Now (Paystack) - algorithm, what is saved, audit trail, and how it is tested

Scope: the code on `feat/payment-gateway-abstraction-paystack` merged with `main`. This describes what the code does and what has
and has not been proven. Paystack itself was never contacted: every run below uses a FAKE Paystack and fake keys.

## 1. The flow in nine steps

0. **No email on the form.** The order form asks for no email. Paystack needs one and keys its customer record by it, so every order
   gets its own address: the base from the Worker variable `PAYSTACK_DEFAULT_EMAIL` becomes `payment+<order reference>@dodumo.com`.
   If the variable is unset or invalid, the built-in base `payment@dodumo.com` is used, so a missing setting never fails a payment.
   A `+tag` already in the variable is replaced. The order's own email is never used. This is a pure string step (no I/O, never
   throws, length-safe), so it adds no latency. The reference is stable, so retries stay one Paystack customer per order. Nothing is
   stored on the order for it. "Try payment again" is proven by the order reference plus the phone number on the order (or the email,
   for older orders). Untested against real Paystack: confirm in test mode that it accepts `+` addresses.
1. **Form (browser).** Pay Now is the default method. It never waits for the Turnstile check (Pay on Delivery keeps its bounded
   10 s + countdown wait). The button is disabled only once the request is on its way; the idempotency key makes a double tap one order.
2. **Guard (`orderGuard`).** Rate limits and abuse checks; looks the idempotency key up once. A replay returns the stored order.
3. **Order insert (`orderService.createOrder`).** The server recomputes the price (never trusts the browser) and inserts the order with
   status `awaiting_payment`. The idempotency UNIQUE constraint is the final authority against a race.
4. **Reserve the attempt.** `reserve_payment_attempt(...)` (one SQL function) creates exactly one `payment_attempts` row holding an
   immutable snapshot: provider, reference (= order reference), amount in kobo, currency. A second call returns the same row.
5. **Claim.** An atomic `UPDATE ... RETURNING` moves the attempt to `initializing` with a short lease. Only the request that wins
   the claim may call Paystack, so two concurrent requests can never open two sessions for one reference.
6. **Initialize.** `POST /transaction/initialize` with the server's amount, the stored reference, the customer email and the callback
   URL. Success: the attempt becomes `pending` with `checkout_url`, and the browser is redirected to `checkout.paystack.com`.
7. **Customer pays on Paystack.** Nothing on our side changes yet. The order is still `awaiting_payment`.
8. **Two independent signals come back, and both feed the same transition:**
   - **Webhook** `POST /paystack-webhook`: HMAC-SHA512 signature and timestamp window are checked on the RAW body; the event is stored in
     `payment_webhook_events` (UNIQUE provider+event id, so a duplicate is acknowledged and not applied twice) and processed.
   - **Callback** `GET /paystack/callback?reference=`: the query string is only a pointer. The server calls Paystack
     `GET /transaction/verify/:reference` itself, then redirects to `thank-you.html`.
9. **Settlement (`applyPaymentResult`).** One atomic database function. The order becomes `paid` ONLY when a server-to-server verify
   says `success` AND reference, amount, currency (and live/test domain) equal the stored snapshot. A mismatch is not paid: it is
   written to the audit trail as `manual_review`. A webhook or a URL alone is never authority.

Recovery paths: the status page polls `GET /payment-status`; a failed attempt offers "Try payment again" (`/paystack/retry`, which
creates a NEW attempt and reference); a scheduled reconciliation job verifies stale `pending`/`unknown` attempts.

## 2. Ambiguity rule (the important safety property)

A provider timeout, 5xx or lost answer is **not** a failure and **not** a success: the attempt is saved as `unknown`. It is
never re-initialized blindly (that could open a second session for a customer who is already paying). Instead, before any new
initialize the server asks Paystack about the same reference:

| Paystack says | Meaning | Action |
|---|---|---|
| `success` | the customer paid | settle as paid (after amount/currency check) |
| `failed` / `abandoned` | session exists, not paid | mark failed; customer may retry with a NEW reference |
| `pending` | session exists, outcome open | leave `unknown`; reconciliation/webhook will settle it |
| **404 "no such transaction"** (new, this change) | the session was never created | safe to initialize the SAME reference again |

Before this change a 404 was treated as a hard error, so an order whose initialize call failed on Paystack's side was stranded
for good (found by the end-to-end test below). Now: `/paystack/retry` and any resume re-initialize the same attempt after the 404;
reconciliation closes such an attempt as `failed` with code `session_never_created`, which opens the customer's retry path.
Nothing is ever marked paid on a 404.

## 3. What is saved, where

| Table | What | Why |
|---|---|---|
| `orders` | status (`awaiting_payment` -> `paid`/`failed`), amount, reference, customer email | the order itself |
| `payment_attempts` | provider, reference, amount kobo, currency, status (`created/initializing/pending/unknown/succeeded/failed/cancelled`), `checkout_url`, `access_code`, lease, `failure_code` | one row per payment try; immutable money snapshot |
| `payment_webhook_events` | raw verified event, processing status, UNIQUE(provider, event id) | idempotent, replayable inbox |
| `payment_audit_events` | one row per decision: event type, outcome (`paid`, `failed`, `manual_review`...), source (`webhook`, `callback`, `payment_reconcile`, `payment_attempt_recovery`) | the audit trail: who/what changed an order's payment state and why |
| `payment_outbox` | `payment_succeeded` etc. | durable notification events, one per payment |
| `order_status_history`, `admin_notifications` | the normal order bookkeeping | unchanged from main |

### Payment trail and admin search

Every step writes a `payment_audit_events` row (best effort: a failed audit write is logged and never blocks a payment): `checkout_created`,
`checkout_init_unknown`, `webhook_received`, `callback_returned` (the browser's query status is recorded only as a claim),
`payment_succeeded`, `payment_failed`, `payment_abandoned_by_customer` (Paystack status `abandoned`), `retry_checkout_created`,
`checkout_resumed`, plus the earlier mismatch/late-payment review events. Each names the attempt and carries source, reference,
Paystack transaction id, access code and before/after order status; a duplicate confirmation is its own line with `applied: false`.
No migration: it reuses the existing table.
The order detail shows attempts (with all ids) and this timeline. The admin orders search also matches an exact payment reference
(including a retry's), Paystack reference, transaction id, access code, attempt idempotency key or webhook event id (6+ characters),
and the list has a "Pay Now state" filter (awaiting / paid / failed / cancelled by customer / needs review); "Payment: Paid up front"
lists all Pay Now orders.

Secrets (`PAYSTACK_SECRET_KEY`, `PAYSTACK_WEBHOOK_SECRET`) live only in Worker env; the end-to-end test asserts they never appear in any
response the browser receives. Provider response bodies are never copied into logs.

## 4. How it was tested (and the limits)

`npm run test:payment:e2e` (`src/payments/paymentFlow.browser.spec.ts`): real Chromium (360x640 touch viewport), the built storefront
page under its production CSP, the **unmodified** Worker app, real Postgres with the full migration chain, real HMAC signatures.
Only Paystack is fake (fake keys, fake API, fake hosted page, fake webhooks). 12 scenarios:

1. happy path (redirect to hosted page, amount in kobo from the SERVER, paid only after verify, one order/attempt/outbox event)
2. webhook never arrives -> callback verify alone settles it
3. forgery: bad signature, stale timestamp, unsigned, forged success query, signed-but-lying webhook -> never paid
4. provider reports a different amount -> not paid, flagged for review
5. duplicate webhook -> applied once
6. decline then retry -> new session/reference on the same order, then paid
7. triple tap -> one order, one Paystack session
8. Paystack 500 -> order saved, status page, "Try payment again" resumes the SAME attempt (regression for the stranded-order bug)
9. never-created session + customer left -> reconciliation closes it as failed, retry works
10. response lost after Paystack created the session -> no second session; later verify settles
11. secrets never reach the browser
12. query-count budget for create-order

**Not proven:** that real Paystack accepts these requests, that its real hosted page/redirect/webhook timing behaves like the fake, and any
real-device or real-network speed. Before launch run one real test-mode payment with real Paystack TEST keys and a public webhook URL.

## 5. Speed

Measured by counting database round trips (each is one Neon HTTP request) for one Pay Now order, local Postgres:

- before: 28 round trips before the response; now: **21** (-7).
- removed only what is provably redundant for an order created by the same request: the attempt lookup (none can exist), the
  re-read of the attempt we just claimed (the `UPDATE ... RETURNING` row is it), the re-read of the order we just inserted (nobody can
  hold its checkout), the final re-reads after the pending write (RETURNING), and the guard's second idempotency lookup. The atomic
  claim, the amount snapshot, and the unique constraints are untouched.
- A SIMULATED 20 ms per round trip puts this at ~205 ms (was ~320 ms). That is a model, not a Neon measurement.

Not done, and why: opening the connection to `checkout.paystack.com` while the order request is in flight would likely save one to three
network round trips on a slow phone, but it costs about 45 bytes of gzipped JS and the JS budget has none to spare; the budget was not
raised. It is a decision for the owner (see the report).

## Speed of the Pay Now answer (what is on the critical path)

The customer's answer waits for: the guard's reads (idempotency, same-order, spam flag, active block, and the product, all in flight
together) -> the spam-hold decision with the discount-tier read -> the order insert -> ONE statement that inserts the payment attempt
already `initializing` (reserve + claim) -> the Paystack call. Everything else runs after the response: the pending write that records
the checkout URL, the `checkout_created` audit row, status history, notifications, abuse counters and risk evaluation. Measured with a
simulated 20 ms per database call (a model, not a Neon measurement): about 243 ms before, about 99 ms after, fake Paystack included.
Each remaining step is a database round trip, so the real time is (about 5 round trips x Neon latency) + Paystack's own time.


## Choosing how to pay (Pay now / Pay on delivery)

Nothing is pre-selected: the customer chooses, and submitting without a choice says "Please choose how you'd like to pay".
Pay on delivery is offered only when BOTH hold: the state is one of the Pay-on-delivery states, and the order has no more than the
admin limit of items (Settings -> "Most items that can pay on delivery"; 5 means 1-5 items pay on delivery, 6 or more pay now; stored as the
first quantity that must pay now, so 6). If either fails, Pay on delivery is greyed out (even if it was selected), Pay now is chosen for
the customer, and a friendly note says why: under the quantity for a big order, under the payment options for a state. If the customer
goes back to a quantity or state that allows both, a Pay now the form picked is withdrawn and they choose again.
The State list shows only the Pay-on-delivery states plus "Other (pay online)", built into the page at publish time (no script).
The server applies the same rule before pricing (`codPolicyService`), so a stale tab or forged request is refused with the same sentence.

## When a Pay now order is saved but has no payment page yet

The thank-you page is for a finished payment or one being verified. If Paystack could not give a checkout page (down, slow, or an
unconfirmed answer), the order is still saved, and the customer STAYS on the order page: a small modal says it did not go through and
offers Try again (focused, so Enter works). Try again re-sends the same order under the SAME idempotency key, so it can only ever resume
that order's checkout, never create a second one. A Pay on delivery order is a success and still goes to the thank-you page.
The modal is the existing retry banner restyled (fixed, centred, dimmed by its own shadow): no new element or script.

## When the customer cancels or Paystack declines

The thank-you page is only for a finished payment (paid, or still being verified). A cancel or decline never ends there.

- After Paystack, the callback verifies. If the result is `failed` (cancelled/abandoned/declined) the thank-you page sends the customer straight back to the order page they came from (`order.page`, same-origin paths only) and the "Try again" modal opens.
- What was typed (name, phone, WhatsApp, address) is kept. It is saved when Place order is tapped and removed only when the payment is confirmed (or when an order is saved with no payment step). Package, quantity, state, date and payment method are NOT restored; the customer chooses them again, so they can change the package or pick another method.
- On return the idempotency key is cleared, so the next Place order is a new order. The old order stays `failed` in the audit trail (`payment_failed:failed`).
- The "same order within the window" shortcut ignores `failed` orders, so an identical order placed again after a cancel is created and paid, not replayed into the failed one.
- A Paystack error at initialize (order saved, no payment page) uses the same modal on the same page.
- A callback that is still `pending` after about 16 seconds stays on the thank-you page as "still verifying".

## Cancelled payments: the same order, duplicates, the limit

- **Same details, same order.** On Place order the browser keeps a signature of the form. Same signature = same idempotency key: after a cancel or decline the server finds the failed order and resumes it with a NEW payment attempt and reference (audit `retry_checkout_created`, source `same_order_replayed`). Any change (address, package, quantity, state, date, method) is a new key and so a new order. The key stays while the customer is away paying and is removed once payment is confirmed on the thank-you page.
- **Duplicates.** A failed (cancelled/declined) order now counts as an earlier order for the duplicate label (`probable_duplicate`). A new label `same_ip_repeat` marks ANY order when another recent open or failed order came from the same address. Both come from the one background query that already ran, so no extra database call. Labels are for a person, never a refusal.
- **The limit.** In the order guard, for Pay now only: if the address OR the phone has `FAILED_PAYMENT_LIMIT` (default 5) failed Pay now orders in 24 hours that REACHED Paystack's page (a checkout link was made, so the customer cancelled or was declined; failures on our side, such as Paystack not set up or down, are never counted), no new checkout is made and Paystack is not called. The answer is 429 `PAYMENT_RATE_LIMITED` with `retryAfterSeconds` (until the oldest of the five is 24 hours old) and `Retry-After`. Pay on delivery is untouched. The configured `ipAllowlist` is exempt. The lookup runs with the other guard reads and fails open.
- **The modal.** Fixed and centred; its backdrop takes every tap and the page does not scroll behind it. A round close button sits halfway between the modal's bottom edge and the bottom of the screen. For the limit it shows `Try again in HH:MM:SS`, counts down every second, and Try again is off until it reaches zero.

## The bot check when an order goes out without a token

Already so, and unchanged: nothing loads until the first form interaction; Pay now NEVER waits for the check; Pay on delivery waits at most 10 s (plus one 10 s box window if Cloudflare asks for a tap), then goes without a token.

Added: when an order goes out without a token (`abandonCheck`) the widget is removed at once and, a moment later (after the request has started, never in front of it), Cloudflare's script tag and its `window.turnstile` global are removed too, so the page is as light as a new one. An abandoned check never loads again by itself, so a failed Pay now order that is retried or edited starts nothing. Choosing Pay on delivery afterwards clears the abandoned state and the next form interaction starts one fresh cycle (script loads are still bounded per visit).
