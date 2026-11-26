# Payment provider foundation

This folder contains the provider boundary and the first supported adapter.

- `types.ts` defines normalized provider contracts.
- `paystack.ts` implements Paystack transaction initialization, verification, and webhook authentication/parsing.
- `registry.ts` resolves the configured provider and refuses providers without an installed adapter.

## Current rollout state

This is the foundation phase, not a production payment cutover. The existing order service still calls the legacy OPay client until the next orchestration phase is completed. Do not set Paystack as the production default yet.

Paystack webhook signing uses the current `Paystack-Signature` header and the whole `whsec_` secret. The timestamp is limited to a five-minute window and every v1 signature is compared in constant time. The deprecated `X-Paystack-Signature` is accepted only when `PAYSTACK_ALLOW_LEGACY_SIGNATURE=true`.

The additive migration creates durable payment attempt, webhook inbox, audit and outbox storage. Apply it through the existing migration runner after reviewing the migration against a non-production database.

## Required server-only configuration

- `PAYMENT_DEFAULT_PROVIDER`
- `PAYMENT_ENABLED_PROVIDERS`
- `PAYSTACK_SECRET_KEY` (secret)
- `PAYSTACK_WEBHOOK_SECRET` (secret beginning `whsec_`)
- `PAYSTACK_EXPECTED_DOMAIN` (`test` or `live`)
- Optional `PAYSTACK_CALLBACK_URL`
- Optional `PAYSTACK_ALLOW_LEGACY_SIGNATURE=true` only during a controlled transition

Never put Paystack secret material in `wrangler.toml`, the storefront, or committed environment files. Use sandbox credentials for tests. Live enablement requires the merchant account to meet Paystack's eligibility and verification requirements.
