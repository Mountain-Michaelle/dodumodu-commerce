# Background jobs: pause / resume

The Worker has one cron trigger (`*/5 * * * *`). Each run does two things: **payment reconciliation** (settles pending payments the provider has
already confirmed) and the **rebuild of every published page after a new deploy**.

## The switch
Console -> Settings -> **Background jobs** (administrators only). Choose how long (24 hours, 3 days, 7 days, or until you turn it back on) and press
**Pause background jobs**; **Resume now** undoes it. A timed pause lifts itself.

- Stored in KV (`ops:background-jobs-paused`), so it takes effect on the next run, needs no deploy and survives every deploy.
- A paused run costs one Worker invocation and one KV read. It does NOT touch the database, so the database can go to sleep.
- **Fails open:** if the switch cannot be read, the jobs run. A broken switch never blocks payment reconciliation.
- While paused, orders and payments still work and Paystack / OPay webhooks are still received. Only the safety-net re-check of stuck payments and the
  post-deploy rebuild wait. Resume before deploying a new version.

## Removing the invocations entirely
A paused run is still one invocation (288 a day). To remove even that, delete the cron trigger in the dashboard (Worker -> Settings -> Triggers),
but the next `wrangler deploy` puts it back from `wrangler.toml`.

## Cutting quota use (idle skip)

The run is now every **15 minutes** and, when nothing needs doing, it ends after two KV reads **without touching the database**, so Neon can
auto-suspend between customers (Neon meters compute hours; a database queried every few minutes never sleeps).

A run is skipped only when ALL of these hold (`src/services/idleGate.ts`):

- no customer started or finished a payment in the last 6 hours (an order, cart checkout, Paystack callback/webhook leaves the `ops:work-seen` marker);
- this Worker version's page rebuild is already settled (`ops:rebuild-settled:<version id>`; a new deploy has a new id, so it runs once);
- it is not a **heartbeat** run: every 6 hours (UTC hours 0, 6, 12, 18) a full run happens regardless, so a missed marker delays reconciliation by at most 6 hours.

Any failure reading KV means "run". Other savings in the same change: the admin abuse badge polls every 5 minutes (and once when the tab is
shown again) instead of every minute; the build-status poll slows from 3 s to 10 s after the first minute; Workers Logs sampling is 0.25
(errors stay searchable).

Not code (Cloudflare dashboard): a WAF custom rule blocking probe paths (`/.env`, `/wp-*`, `/.git`, `*.php`) stops them invoking the Worker.
