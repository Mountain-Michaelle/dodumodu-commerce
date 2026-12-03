# Storefront at run time: no database on a page view, and silent error reports

## A page view never reads the database
- A product page is **baked into the build** (the publish workflow, or any build that has `WORKER_URL` + `DEPLOY_TRIGGER_SECRET`). Serving it is a lookup in memory: the baked map is parsed once per Worker instance, then each view is a string lookup plus the Turnstile key injection.
- Whether the form carries the bot check (`botCheckEnabled`) is decided **at publish** and baked into the page. Changing it in the admin takes effect at the next **Publish** of that product (the admin says so). It is not looked up per view any more. A snapshot older than the field keeps the check ON, as before.
- The free-delivery list a page shows is always the server's current one when the page is rendered from a saved snapshot, and a page with no list makes no delivery claim (never "waybill for every state").
- **The one remaining database path** is the *fallback*: a published product the current build did NOT bake is rendered from its saved snapshot instead of returning 404. A baked page never uses it. To remove it completely set `STOREFRONT_DB_FALLBACK = "off"` (commented example in `wrangler.toml`). Do that once your Cloudflare build has `WORKER_URL` and `DEPLOY_TRIGGER_SECRET`, so every build bakes the published pages itself. The build prints a loud warning when it could not bake.
- Not changed on purpose: pages are not stored in Cloudflare's edge cache. They are already served from memory, so caching would add a stale-page risk (an old build's page surviving a deploy) for no measurable gain. Browsers revalidate with `ETag` (`max-age=60`, `stale-while-revalidate=3600`).

## Silent error reports (`POST /client-error`)
- The page reports an error from **its own scripts** (never an extension's or Cloudflare's) to the server in the background (`sendBeacon`). Nothing is written to the browser console or the page.
- Sent: scrubbed message (links, emails, long numbers removed), our file name and line, page path, build marker, the last 8 check events. Never a form value, token, cookie or order.
- At most 3 per page view; each message once.
- Server: strict schema, 2 KB cap, foreign `Origin` dropped, per-visitor (6/min) and per-instance (120/min) limits, no IP logged, nothing stored in the database. The answer is always an empty `204`, so nothing can be probed. Read them in Workers Logs: search `client_error`.
