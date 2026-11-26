# Payment Gateway Migration — Implementation Map

## Baseline and runtime constraints

- Cloudflare Worker + Hono in `dodumodu_backend/src/app.ts`.
- Neon HTTP is the production Drizzle driver; local/test uses Node/PostgreSQL.
- Storefront order collection/validation/orchestration lives in `dodumodu_site/shared/scripts`.
- Existing order pricing, package snapshots, COD eligibility, idempotency, Turnstile and admin order actions remain authoritative.
- New payment-critical multi-table changes use PostgreSQL function `apply_payment_result`, not an assumed interactive Neon transaction.

## Implemented architecture

- Typed provider contract in `src/payments/types.ts`, Paystack adapter in `src/payments/paystack.ts`, registry in `src/payments/registry.ts`.
- Paystack is the default new-checkout provider. OPay new checkout is disabled; historical OPay webhook/status verification remains.
- `payment_attempts` pins provider, payment reference, idempotency key, amount and currency. One active attempt per order is enforced by a partial unique index; sequential retry attempts are allowed after terminal failure. A database trigger makes these snapshots immutable, and order-locked reservation serializes retries against late payment results.
- Orders are persisted before external provider initialization. Unknown initialization outcomes are verified against the same reference before any retry.
- Webhook inbox, leases, audit and outbox are database-backed. `POST /process-payment-jobs` is the protected bounded worker entry point; a five-minute Cloudflare Cron Trigger invokes it through the Worker `scheduled` handler.
- Atomic payment result processing updates attempt status, compatibility order status, order history, duplicate-success audit and notification outbox.
- Storefront thank-you state is read from the backend; retry requires matching order reference + customer email.
- Admin order details expose safe attempt metadata without checkout URLs, access codes or credentials.

## Changed files and migrations

Backend:
- `src/services/orderService.ts`, `src/services/paymentService.ts`
- `src/routes/payments.ts`, `src/routes/orders.ts`, `src/routes/admin/ordersV2.ts`, `src/app.ts`
- `src/data/ordersRepo.ts`, `src/schema.ts`
- `src/payments/types.ts`, `src/payments/registry.ts`, `src/payments/paystack.ts` and Paystack tests
- `src/payments/paymentResult.db.spec.ts` — PostgreSQL tests for atomic result handling and retry reservation
- `src/validation/orderSchema.ts` and payment schema tests
- `build/product.template.html`
- `migrations/0040_payment_gateway_foundation.sql`
- `migrations/0041_payment_job_leases.sql`
- `migrations/0042_atomic_payment_result.sql`
- `migrations/0043_reserve_payment_attempt.sql`

Storefront:
- `shared/scripts/validate.js`
- `products/glow-serum/index.html`
- `thank-you.html`
- `test/form-ux.check.mjs`
- `shared/scripts/admin/views/orders.js`

CI/docs:
- `.github/workflows/payment-migration-checks.yml`
- `docs/payments/IMPLEMENTATION_MAP.md`
- `docs/payments/IMPLEMENTATION_HANDOFF.md`
- `src/payments/README.md`

## Remaining verification and limits

- Monnify and Flutterwave adapters are not installed. The registry rejects unsupported providers.
- OPay's existing client contains region-specific contract caveats; historical verification must be tested against real stored fixtures.
- Run the PostgreSQL payment-result and retry-reservation tests; additional database outage and inbox/outbox lease-expiry tests remain.
- Refund/dispute events are audited for operator review; automated refund accounting/reversal/chargeback workflows are not implemented.
- Run migrations 0040–0043, full typecheck/tests, storefront build, Worker dry-run and Paystack sandbox flow before production.
- No local test runner or sandbox transaction was available in this implementation session.
