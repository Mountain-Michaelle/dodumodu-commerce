# Cart

Customer pages: `/cart/` and `/cart/thank-you/` (static, built by `render-cart.mjs`). Add button + header count are on the homepage (`homeEntry.js` → `cart/ui.js`).

## Client (dodumodu_site/shared/scripts/cart)
- `store.js` – tiny cart store; saves only `{slug, pkg, qty}` (never prices). Limits: 12 lines, qty 10.
- `storage.js` – storage adapter (`localAdapter`). To persist on the server after sign-in, add a server adapter with the same `{load, save, watch}` shape and pass it to `createCart`; nothing else changes.
- `components.js` – reusable pieces (thumb, qtyStepper, priceTag, lineItem, summary...). `viewCart.js` / `viewDone.js` compose them.

## Server
- `POST /api/cart/quote` – names, images, prices, totals (server is the authority).
- `POST /api/cart/checkout` – gated by `CART_CHECKOUT=on` (503 otherwise). Creates one order per line plus ONE Paystack payment for the total, linked by a `ddmc-…` cart reference. Idempotent, per-phone throttle, Turnstile checked like single orders (refused token is stored and flagged, not rejected).
- `GET /api/cart/paystack-callback`, webhook (`ddmc-` branch) and `cartService.reconcile` (in `/process-payment-jobs`) all settle through `cartService.settle`: provider verify, amount/reference check, then each order paid once.
- `GET /api/cart/status/:reference` – used by the thank-you page.
- Migration `0052_cart_checkouts.sql`: table `cart_checkouts`, `orders.cart_checkout_id`.

## Rollout
1. Apply migration 0052. 2. Deploy (cart ships OFF). 3. Set `CART_CHECKOUT=on`. 4. Make one Paystack TEST-mode cart payment end to end.
