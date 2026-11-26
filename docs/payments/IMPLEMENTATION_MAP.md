# Payment Gateway Migration — Implementation Map

## Repository baseline

Audited from the connected GitHub repository at base commit `8e25cef909e057f736da3fa69e5dea33e7dbba32`.

Runtime and boundaries:
- Cloudflare Worker + Hono in `dodumodu_backend/src/app.ts`.
- Neon HTTP is the production Drizzle driver; Node/PostgreSQL is the local/test driver.
- The storefront submits orders through `dodumodu_site/shared/scripts/apiClient.js`; form collection/validation is in `validate.js` and orchestration in `orchestrate.js`.
- Existing order pricing, package snapshots, COD rules, idempotency and order-status transitions are established behaviour and must remain authoritative.

## Confirmed current behaviour and risks

1. `orderService.createOrder()` calls `paymentService.createCheckout()` before inserting the order. This creates an orphan-provider-session window and conflicts with durable payment-attempt ownership.
2. An idempotent replay of an `awaiting_payment` order calls checkout initialization again. There is no persisted provider attempt/session to reuse.
3. `paymentService.ts` is directly coupled to `opayClient`; reconciliation is sequential and OPay-only.
4. `opayClient.ts` explicitly documents that its checkout/webhook request mapping must be checked against current OPay merchant-region documentation. Preserve it for historical attempts; do not represent it as a verified new-checkout integration.
5. `payments.ts` returns HTTP 200 for invalid OPay signatures and missing orders. That policy is unsuitable for the new authenticated durable-inbox path.
6. `ordersRepo.findByReference()` applies `lower(reference)`, bypassing the ordinary unique reference index. New payment references should use canonical exact-match lookup.
7. `orderSchema.ts`, the storefront form/template, and the order row do not currently carry customer email. Paystack initialization requires a real customer email; no placeholder or fabricated address is acceptable.
8. Existing `orders.status` mixes payment and fulfilment concepts. It must remain compatible during rollout; payment-attempt status becomes the authoritative payment ledger without silently rewriting existing admin semantics.
9. Production uses Neon HTTP. New payment operations must use single-statement writes/constraints or database functions; application-level multi-query transactions cannot be assumed.

## Files to change

### Backend
- `src/env.ts`: optional payment-provider configuration and server-only Paystack credentials.
- `src/validation/orderSchema.ts`: validated customer email, required for `pay_now` only.
- `src/schema.ts`: additive customer-email field and payment lifecycle tables.
- `migrations/0040_payment_gateway_foundation.sql`: additive, reversible-by-forward-migration schema.
- `src/payments/types.ts`, `src/payments/paystack.ts`, `src/payments/registry.ts`: typed provider contract, Paystack adapter and registry.
- `src/data/paymentAttemptsRepo.ts`: indexed attempt/inbox/outbox persistence.
- `src/services/paymentService.ts`: provider-neutral initialization, verification, event acceptance and reconciliation while retaining OPay legacy verification.
- `src/routes/payments.ts`: provider-specific callback endpoints, durable acceptance and status verification.
- `src/services/orderService.ts`: persist order + attempt before external initialization; idempotent replay reuses an existing attempt.
- Relevant order/payment tests and test fixtures.

### Storefront and admin
- `dodumodu_backend/build/product.template.html` and generated `dodumodu_site/products/*/index.html`: collect a real email for online checkout.
- `dodumodu_site/shared/scripts/validate.js` and `orchestrate.js`: conditionally validate and submit email without changing idempotency, pricing, COD or Turnstile.
- `dodumodu_site/thank-you.html`: render payment state only from backend-confirmed status.
- Admin manual-order form and order detail projection: preserve COD defaults and expose only non-secret payment metadata where authorized.

## Delivery phases

1. **Foundation and contracts:** provider types, Paystack API client, signing-secret verification, environment configuration, tests.
2. **Persistence:** payment attempts, durable webhook inbox, audit/outbox schema and repositories; indexes and uniqueness.
3. **Order orchestration:** email collection, persist-before-initialize, safe replay/recovery and OPay legacy compatibility.
4. **Webhook and verification:** raw-body signature validation, durable deduplication, shared provider verification and guarded transitions.
5. **Reconciliation and operations:** bounded batches, leases/retry schedule, durable outbox processing, mismatch/duplicate-charge audit.
6. **Storefront/admin:** payment status display and authorized payment metadata without trusting browser success.
7. **Verification:** typecheck, unit tests, migration/schema parity, Worker bundle, CI logs and sandbox-only integration instructions.

## Safety gates

- Never mark an order paid from redirect/query parameters or client state.
- Never create a second active payment attempt merely because a browser retried.
- A provider timeout is an unknown outcome, not proof of failure.
- Preserve all historical OPay attempts and callback verification during migration.
- A duplicate successful attempt must be audited as a possible duplicate charge; fulfilment is applied once.
- Never acknowledge a valid webhook before its durable inbox insert succeeds.
- No production secrets, customer data, or real payment credentials belong in Git.
- Do not enable Paystack as the production default until the migration is applied, Paystack test credentials and signing secret are configured, and the required CI/sandbox checks pass.
