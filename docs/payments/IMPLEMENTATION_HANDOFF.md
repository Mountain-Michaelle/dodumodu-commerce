# Paystack migration — implementation handoff

Branch: `feat/payment-gateway-abstraction-paystack`

This is an implementation handoff for programmer verification and code correction. It is **not yet a production-readiness claim**: the repository was edited through GitHub, but no local Node runtime, test database, Worker runtime, or Paystack sandbox transaction was available in this session.

## Implemented in this pass

- Customer email is validated for `pay_now`, persisted on the order and included in the customer’s own order-creation response so the thank-you page can securely request a retry. COD remains email-optional.
- New online checkout defaults to Paystack. New OPay initialization is disabled; historical OPay webhook and status verification remain.
- Order persistence precedes provider initialization. A payment attempt is inserted first with provider, unique reference, idempotency key, amount and currency snapshots.
- A single active attempt per order is enforced by the database partial unique index. Sequential retry attempts are created only after a prior attempt is terminally failed/cancelled, with a fresh cryptographic reference and idempotency key. An order-locked reservation function serializes retries against late payment results, and a DB trigger makes provider/reference/amount/currency snapshots immutable.
- Ambiguous provider initialization outcomes are verified against the same reference. They are not blindly re-initialized, avoiding accidental duplicate sessions/charges.
- Added an email-verified, rate-limited `POST /paystack/retry` endpoint. The thank-you page displays backend-confirmed pending/success/failed state and offers a retry only after a terminal failed attempt.
- Paystack webhook and callback processing resolve orders through the exact immutable payment-attempt reference. Redirect query values are never trusted as proof of payment.
- Paystack signature verification uses the timestamped `Paystack-Signature` signing-secret mechanism, a five-minute replay window, constant-time comparison, raw-body verification and a 256 KB webhook body limit. Legacy signature acceptance remains opt-in.
- Authenticated webhook events are stored in a deduplicated inbox before acknowledgement. Missing-order events are retried rather than discarded.
- Added bounded, leased webhook-inbox processing, provider verification reconciliation and notification outbox delivery behind `POST /process-payment-jobs`.
- Payment notifications are queued in the outbox rather than sent inline from payment webhooks.
- Added refund/dispute audit handling and duplicate/late successful-payment audit handling.
- Added PostgreSQL function `apply_payment_result` in migration 0042. It atomically updates payment-attempt state, the compatibility order-status projection, order history, duplicate-success audit and outbox. This avoids assuming interactive transactions in Neon HTTP.
- Admin order details now expose non-secret payment-attempt metadata to authorized administrators.
- Added Paystack adapter tests for initialization, verification, signatures, wrong environment, sanitized errors, and refund/dispute event normalization. Updated order/schema/storefront regression tests and CI to build generated modules, run storefront tests, run full backend typecheck/tests and perform a Worker dry-run.

## Migrations

Apply in order with the repository migration runner:

1. `dodumodu_backend/migrations/0040_payment_gateway_foundation.sql` — customer email, payment attempts, webhook inbox, audit and outbox tables/indexes.
2. `dodumodu_backend/migrations/0041_payment_job_leases.sql` — recoverable inbox/outbox lease columns and indexes.
3. `dodumodu_backend/migrations/0042_atomic_payment_result.sql` — atomic PostgreSQL payment-result function.
4. `dodumodu_backend/migrations/0043_reserve_payment_attempt.sql` — order-locked attempt reservation and immutable snapshot trigger.

Migrations 0042 and 0043 are required before deploying code that calls the atomic payment-result and attempt-reservation functions.

## Required deployment configuration

Set server-side Worker vars/secrets only:

- `PAYMENT_DEFAULT_PROVIDER=paystack`
- `PAYMENT_ENABLED_PROVIDERS=paystack`
- `PAYSTACK_SECRET_KEY` — Paystack test secret for sandbox
- `PAYSTACK_WEBHOOK_SECRET` — Paystack signing secret
- `PAYSTACK_EXPECTED_DOMAIN=test`
- `PAYSTACK_CALLBACK_URL` — API `/paystack/callback`
- `RECONCILE_CRON_SECRET` — strong random secret

Configure the Paystack dashboard webhook to `/paystack-webhook`. Set `RECONCILE_CRON_SECRET` as a Worker secret. The Cloudflare Cron Trigger invokes `/process-payment-jobs` internally every five minutes. Each bounded run processes up to 20 OPay inbox rows, 20 rows per enabled registered provider, 25 stale orders and 20 outbox rows.

Do not use live credentials or real customer charges for testing.

## Required verification before production

Run from `dodumodu_backend`:

```powershell
npm ci
npm run typecheck
npm test
npm run test:ui
npm run test:storefront:browser
npm run test:db
npx wrangler deploy --dry-run
```

The updated GitHub workflow performs storefront install/build, generated backend module build, storefront tests, full backend typecheck/unit tests, applies migrations to disposable PostgreSQL, runs the DB-backed suite, and performs UI/browser tests plus Worker dry-run. Inspect the latest run on this branch; do not infer success from a queued or cancelled run.

Still required:
- Apply migrations 0040–0043 to a disposable PostgreSQL database and verify schema parity.
- Run `src/payments/paymentResult.db.spec.ts`, which covers concurrent confirmation, late/duplicate success, sequential retries, active-attempt uniqueness, retry-versus-late-success serialization, immutable snapshots and stale failure events.
- Add further failure-injection coverage for database outages and inbox/outbox lease expiry.
- Verify OPay legacy webhook/status behavior against existing outstanding transaction fixtures.
- Test Paystack refund/dispute events and operator workflow with realistic signed fixtures.
- Complete a Paystack sandbox checkout, callback, webhook and reconciliation cycle.
- Confirm the actual deployed callback URL, webhook URL, CORS/origin configuration, Cron Trigger and secrets.

## Known architectural boundary

Paystack is the only new-checkout adapter currently installed. OPay remains a legacy verification path, not a newly supported checkout adapter. Monnify and Flutterwave are represented in the provider ID type but do not have adapters yet; registry resolution intentionally rejects them. Do not claim that adding those providers is configuration-only until their adapters and contract tests exist.

## Verification status

- Source changes: committed directly to the existing branch.
- Local project typecheck/tests/database migrations/Worker runtime: not run here.
- GitHub Actions: inspect the latest run; earlier runs exposed and prompted fixes to TypeScript, generated-module setup and storefront form-contract tests.
- Paystack sandbox transaction: not run.
- Production readiness: not established.
