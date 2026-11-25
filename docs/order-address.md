# Order address (ORDER_PUBLIC_API)

The storefront posts orders to `/create-order` by default, which says what it is in the browser's network tab. `ORDER_PUBLIC_API`
replaces that address with an opaque one, and adds an Origin check. Unset, nothing changes.

## Set it
```
ORDER_PUBLIC_API = "rfdgttddj_fggfghhjh"      # wrangler.toml [vars], or a Worker variable / .env locally
```
- One path segment, 8-80 characters from `A-Z a-z 0-9 _ - ~`. A leading `/` is optional. `CRAUHTKUIOJGFRGFDIGF`, `rfdgttddj_fggfghhjh` and
  `12343-6654` are all valid. Reserved routes (`/health`, `/page-data`, ...) and your `ADMIN_BASE_PATH` are refused.
- An invalid value is logged (`order_api_invalid`) and the address stays `/create-order`; a typo cannot take checkout down.

## How it is wired
1. `src/config/orderApi.ts` resolves and validates the value (same idea as `ADMIN_BASE_PATH`, `src/config/adminBase.ts`).
2. The Worker writes the active address into every storefront page it serves (`/` and product pages) as `<meta name="order-api" content="/...">`.
   A meta tag, not a script: the pages' CSP allows inline scripts only by hash. The page ETag changes with the value, so cached copies are revalidated.
3. `apiClient.js` posts to that address, or to `/create-order` if the page has no meta.
4. `routes/orders.ts` serves the configured address(es) only; `/create-order` becomes a generic 404 unless listed. Other POST routes are not shadowed.

## Rotating the address
Pages are cached by browsers and the CDN for up to an hour. Keep the old address accepted while they expire:
```
ORDER_PUBLIC_API = "NEWaddress-123,oldaddress_456,create-order"   # first = active; the rest = accepted, never handed out
```
Drop the old values after about an hour.

## The Origin check
With `ORDER_PUBLIC_API` set, an order request must carry an `Origin` equal to this site, `SITE_URL`, or an `ALLOWED_ORIGINS` entry. A browser
on your storefront always sends it and page script cannot change it. Postman and curl send none by default. A refusal is a generic
`404 {"error":"Not found"}` and the reason is logged as `order_origin_refused` (reason only; no customer data).
Rollout: set `ORDER_ORIGIN_CHECK = "report"` first. Refusals are logged with `enforced:false` and orders still go through. Remove it to enforce.

## What this does NOT do
It cannot make the endpoint impossible to call. Whatever the storefront sends, a determined person can copy from the network tab, including the
address and the `Origin` header. This stops guessed URLs, default Postman/curl, and other websites; it raises the effort for scripts.
It does not hide that the page places orders: the request body still has order fields. What limits abuse after this is the layer behind it:
`orderGuard`, Turnstile, per-phone and per-IP limits, and idempotency.
