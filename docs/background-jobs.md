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
