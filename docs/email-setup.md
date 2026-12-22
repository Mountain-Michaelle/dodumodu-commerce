# Email: senders, recipients, subjects

All mail goes through Resend from the verified `dodumo.com` domain. Each kind of mail has its own sender so it can be filtered on its own.

| Kind | Sender variable (`wrangler.toml [vars]`) | Mails | Subject |
|---|---|---|---|
| auth | `AUTH_FROM_EMAIL` = `Dodumo Login <login@dodumo.com>` | sign-in code; unrecognized-device attempt; account recovery; new network; device invited/registered; backup code used; permission changed | `Your Dodumo sign-in code`, `Dodumo: sign-in attempt on an unrecognized device`, `Dodumo: account recovery request`, ... |
| orders | `ORDERS_FROM_EMAIL` = `Dodumo Orders <orders@dodumo.com>` | copy of every verified order; order could not be saved | `New order: <name> · <qty>x product <id> · <state>`, `Action needed, order not saved (<reason>): ...` |
| alerts | `ALERTS_FROM_EMAIL` = `Dodumo Alerts <alerts@dodumo.com>` | order held as possible spam; rotating-phone (RPF) alert | `Held for review, possible spam: <name> · <phone>`, `Security alert: N different phones from one device/address` |

A missing `ORDERS_FROM_EMAIL` / `ALERTS_FROM_EMAIL` falls back to `AUTH_FROM_EMAIL`. Senders do not need to be real mailboxes, but replies to them go nowhere: use a real
address in the body if you want customers to answer.

## Recipients (Worker secrets, never in the repo)

`npx wrangler secret put <NAME>` from `dodumodu_backend`:

- `ORDER_BACKUP_EMAIL` - gets the copy of every order (up to 3, comma separated); also the fallback for "order not saved" when the database cannot be read.
- `SPAM_ORDER_EMAIL` - gets held orders. Unset = nothing is ever held.
- `RPF_ALERT_EMAIL` - gets rotating-phone alerts. Unset = every active admin.
- "Order not saved" alerts go to the active admin's address stored in the database.
- Login mail goes to the admin signing in.

## Resend / DNS checklist

Domain `dodumo.com` Verified in Resend (SPF + DKIM, add DMARC `v=DMARC1; p=none; rua=mailto:...`), records DNS-only in Cloudflare. Resend -> Logs shows sent / bounced / rejected.

## Rate-limit alerts

Every refused request (HTTP 429) emails the admin, from the alerts sender (`services/rateLimitAlerts.ts`): the limit, why, time (Lagos + UTC), IP + country,
browser, request, account/operator, user agent and Cloudflare ray. Covered: public API limit, admin console read and write limits, sign-in lockouts,
too many unfinished payments, orders refused by the abuse rules, too many open carts, admin-orders lockouts.

One notice per source per 15 minutes (the next one reports how many requests were refused meanwhile) and at most 12 mails an hour per Worker instance, so a flood
cannot flood your inbox. Recipients: `RATE_LIMIT_ALERT_EMAIL` secret (optional, comma separated), else every active admin. `RL_ALERT_MODE=off` turns it off.
