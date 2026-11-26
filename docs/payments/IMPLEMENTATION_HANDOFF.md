# Paystack migration — implementation handoff

Branch: `feat/payment-gateway-abstraction-paystack`

This branch contains an incremental implementation, **not a production-ready completed migration**. The GitHub connector was used to edit and commit source files, but no local shell, database, Node test runner, or Cloudflare Worker runtime was available in this session. The next engineer must install dependencies and run the checks below before treating any behavior as verified.

## Changes made in this implementation pass

- Added mocked Paystack HTTP tests for transaction initialization, amount/email/reference payload mapping, verification normalization, wrong-environment rejection, and sanitized HTTP errors in `dodumodu_backend/src/payments/paystack.test.ts`.
- Added order-schema tests for COD compatibility and the Paystack online-checkout email requirement in `dodumodu_backend/src/validation/orderSchema.payment.test.ts`.
- Added optional `customerEmail` to the order request schema; it is required when `paymentMethod === "pay_now"`, but not for COD.
- Added the customer email input to the product template and the committed Glow Serum product page. Storefront validation and payload collection now include it.
- Persisted `customerEmail` on new orders and passed it to the payment service.
- Routed new email-bearing Paystack checkouts through the provider registry while preserving the OPay path for legacy order rows without an email snapshot.
- Added `POST /paystack-webhook`: verifies the raw body signature, rejects invalid signatures, persists a deduplicated webhook inbox row before acknowledging, verifies the transaction directly with Paystack, checks reference/amount/currency/domain, and records an audit event on mismatch.
- Added `GET /paystack/callback`: treats the browser redirect only as a verification prompt and checks the transaction server-to-server before applying the existing guarded order transition.
- Expanded the payment workflow to run the backend test suite, UI tests, storefront browser tests, provider typecheck, and Worker dry-run.

## Critical work still required before production

1. **Payment-attempt lifecycle is not integrated.** The `payment_attempts` table exists but checkout does not yet create/reuse an attempt row. Order creation still calls the provider before inserting the order. This leaves the provider-session/orphan-order race and retry/session duplication described in the migration specification.
2. **Provider pinning is incomplete.** The current compatibility fallback uses the presence of the persisted customer email to distinguish new Paystack orders from older OPay orders. Replace this with an explicit immutable `payment_attempts.provider` lookup before enabling provider changes for existing orders.
3. **Webhook processing is only partially durable.** Ingress is persisted and deduplicated, but retry rows are not yet consumed by a dedicated bounded worker/cron processor. A database failure during the post-insert retry update also needs explicit recovery handling.
4. **Reconciliation is still OPay-specific.** Implement provider-independent attempt reconciliation, bounded concurrency, leases, retry scheduling, and indexed batch reads.
5. **Outbox is not wired.** Payment notifications are not yet emitted through a durable outbox worker; notification delivery and payment acknowledgement need independent retry behavior.
6. **Storefront confirmation is not complete.** Update the thank-you page to fetch backend-confirmed payment status and handle pending/failed/review-required states. Never use redirect query parameters as proof of payment.
7. **Admin payment visibility/actions are not complete.** Add authorized, non-secret attempt/provider metadata to order details and safe operational handling for mismatches and duplicate successful attempts.
8. **OPay compatibility needs explicit attempt-level routing.** Keep historical OPay verification active for all outstanding attempts; do not rely on a global default provider to select the verifier.
9. Add database-backed integration tests for order/attempt creation ordering, duplicate initialization, webhook duplicate/concurrent delivery, wrong amount/currency/reference, late success, multiple successful attempts, DB outage, retry worker recovery, OPay legacy callbacks, and COD regressions.
10. Review the migration/schema parity and rollback-forward strategy. Do not enable Paystack in production until migration 0040 is applied, test credentials/signing secret are configured, all tests pass, and sandbox end-to-end checks are complete.

## Local verification commands

Run from `dodumodu_backend`:

```powershell
npm ci
npm run typecheck
npm test
npm run test:ui
npm run test:storefront:browser
npx wrangler deploy --dry-run
```

The GitHub workflow also runs a narrower provider-module TypeScript check. It is a regression gate, not a substitute for the full local checks above. If generated modules are missing in a clean checkout, run the repository's documented site/admin generation step with the required build environment before typechecking or bundling.

## Required sandbox configuration

Set server-side Worker secrets/vars only (never commit values):

- `PAYMENT_DEFAULT_PROVIDER=paystack`
- `PAYMENT_ENABLED_PROVIDERS=paystack`
- `PAYSTACK_SECRET_KEY` using a Paystack test secret
- `PAYSTACK_WEBHOOK_SECRET` using the Paystack signing secret
- `PAYSTACK_EXPECTED_DOMAIN=test`
- `PAYSTACK_CALLBACK_URL` pointing to the deployed API's `/paystack/callback` route
- Existing `DATABASE_URL` and required Worker configuration

Configure the Paystack dashboard webhook to `/paystack-webhook`. Use test credentials and test transactions only. Do not use live credentials for verification.

## Verification status

- Source changes committed to the existing branch.
- Local dependency installation, TypeScript project check, database tests, storefront build, and Worker dry-run: **not run in this environment**.
- Paystack sandbox transaction: **not run**.
- Production readiness: **not established**.
