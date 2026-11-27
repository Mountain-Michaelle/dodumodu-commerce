# Payment provider architecture

This folder defines the provider-neutral contract, registry and currently installed Paystack adapter.

- `types.ts` defines normalized initialization, verification and webhook contracts.
- `paystack.ts` implements transaction initialization, server-side verification, timestamped signing-secret webhook verification and event normalization.
- `registry.ts` resolves configured providers and refuses any provider without a registered adapter.

## Current implementation

- Paystack is the default provider for new online checkout attempts.
- Paystack is the only adapter currently installed; additional gateways must be registered and tested before enablement.
- Payment attempts pin the provider, unique reference, idempotency key, amount and currency.
- One active attempt per order is enforced by the partial unique index; sequential retry attempts are allowed after a terminal failure.
- Orders and payment attempts are persisted before provider initialization. Ambiguous initialization results are verified against the same reference and are not blindly re-initialized.
- Paystack callbacks and webhooks resolve the order through the exact attempt reference, not through browser-provided status.
- Refund and dispute events are recorded for operator review and never treated as payment success.
- A PostgreSQL function, `apply_payment_result`, atomically updates the attempt, legacy order-status projection, status history, duplicate-success audit and notification outbox. This is designed for the production Neon HTTP driver.
- The protected `POST /process-payment-jobs` endpoint drains bounded webhook-inbox retries, reconciles pending attempts and delivers the notification outbox. A Cloudflare Cron Trigger runs it every five minutes through the Worker `scheduled` handler, which supplies `RECONCILE_CRON_SECRET` internally.

## Required migrations

Apply the migrations in order using the repository migration runner:

1. `0040_payment_gateway_foundation.sql`
2. `0041_payment_job_leases.sql`
3. `0042_atomic_payment_result.sql`
4. `0043_reserve_payment_attempt.sql` — order-locked attempt reservation and immutable payment-attempt snapshots.

Test the migration chain against a non-production database before production. The database function in 0042 is required by all provider-confirmed payment transitions.

## Required server-only configuration

- `PAYMENT_DEFAULT_PROVIDER=paystack`
- `PAYMENT_ENABLED_PROVIDERS=paystack`
- `PAYSTACK_SECRET_KEY` (secret)
- `PAYSTACK_WEBHOOK_SECRET` (secret beginning `whsec_`)
- `PAYSTACK_EXPECTED_DOMAIN=test` for sandbox
- `PAYSTACK_CALLBACK_URL` pointing to the API's `/paystack/callback`
- `RECONCILE_CRON_SECRET` (secret used by the payment-job endpoint)
- Existing `DATABASE_URL` and required Worker configuration

Configure the Paystack dashboard webhook to `/paystack-webhook`. Set `RECONCILE_CRON_SECRET` as a Worker secret. The Cloudflare Cron Trigger runs the bounded job every five minutes; the protected endpoint remains available for controlled manual invocation.

Never put provider secrets in `wrangler.toml`, the storefront, or committed environment files. Use sandbox credentials for integration tests. Live enablement requires the merchant account to meet Paystack's eligibility and verification requirements.

## Not yet accepted as production-ready

The implementation still requires a successful full CI run, migration and database-test verification on disposable PostgreSQL, Worker dry-run, and a Paystack sandbox end-to-end transaction. Additional gateways must implement initialization, verification, signature validation and event normalization, with contract tests, before they can be enabled.
