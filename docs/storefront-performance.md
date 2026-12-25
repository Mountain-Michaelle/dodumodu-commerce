# Storefront performance: how it is measured, what was measured, what is not known

## Tools (in `dodumodu_backend/scripts/`)
- `perf-measure.mjs` loads one published product page in real Chromium, cold cache, network and CPU throttled over the DevTools protocol (4G mid phone: 1.6 Mbps, 150 ms, CPU 4x; slow 3G low-end phone: 400 kbps, 400 ms, CPU 6x), gzip like production. Reports FCP, LCP, form-ready time, load, bytes, script time (medians).
- `perf-failures.mjs` runs 12 failure scenarios on the same throttles (script dropped or stalled, every image dropped, page-data 500 or hanging, order request reset, server 503, triple tap, server unreachable at tap then back, 20x CPU with a 32 MB JS heap cap). Faults are injected at the server so the throttle applies. A run passes only if the assertion holds and the page threw no uncaught error.
- Both need `npm run build` in `dodumodu_site`. `perf-lib.mjs` is the shared page assembly. Test photos are synthetic (noise-textured), so absolute byte counts differ from real product photos; compare before/after only.

## Findings (2026-12-03)
| Case | LCP 4G | LCP slow 3G | Bytes |
|---|---|---|---|
| Before (gallery quality 75, widths 320/640/960) | 1560 ms | 5840 ms | 285 KB |
| Quality 68 (measured bound; 70 is shipped) | 1408 ms (-9.7%) | 5296 ms (-9.3%) | 264 KB |
| Hero file 768 px instead of 960 at q68 (NOT shipped) | 1076 ms (-31%) | 4396 ms (-25%) | 248 KB |

- The first product photo is built with the **gallery** widths and **gallery** quality, not the hero ones. A 360 px phone at 2x needs ~720 px and so downloads the 960 file. A ~768 candidate is the biggest remaining lever, but derivatives only exist for the widths that were uploaded, so changing the list 404s every existing image until it is re-uploaded. Do it only with a re-upload step.
- Quality 75 to 70 (`DEFAULT_QUALITY.gallery`, `DEFAULT_IMAGE_QUALITY.gallery`) applies to images uploaded from now on. Existing derivatives do not change.
- Startup script work is ~31 ms at 4x CPU and ~69 ms at 6x, under 3% of time-to-ready. Deferring init stages would add risk for no measurable gain, so it was not done.
- Form-ready time is bound by HTML + script download, not by script execution.

## Smart Placement
`[placement] mode = "smart"` is unchanged. Whether it helps or hurts page serving cannot be measured from this sandbox (no Cloudflare access, and the harness serves locally). On a custom domain, compare the `cf-placement` response header and TTFB of a baked page with placement on and off before changing it. Order endpoints talk to Neon and benefit from it.

## Frankfurt move (2026-12-04)
Measured (hosting-benchmark run, 16 combinations, 0% errors): a Worker beside its database costs about 7-9 ms per query; across the Atlantic about 90 ms. Production was in Neon us-east-2 (Ohio), about 9,240 km from Lagos; Frankfurt is about 4,850 km, London about 5,010 km (great-circle).
- Database: Neon project `dodumo-london` (lively-glitter-14248504, aws-eu-west-2, Postgres 18) since 2026-12-23, when the Frankfurt project `Dodumo` (holy-salad-41912446) hit its free quota. The earlier Frankfurt move used `.github/workflows/move-db-to-frankfurt.yml` (rehearsal first, then cutover with a typed confirmation).
- Worker: `[placement] region = "aws:eu-west-2"` (London, beside the database; Cloudflare accepts any AWS region code; explicit; never combined with Smart Placement). Needs wrangler 4 (3.x rejects `region`), hence the wrangler and `@cloudflare/workers-types` upgrade.
- Order of operations matters: database cutover first, THEN deploy the placement. A Frankfurt Worker on the Ohio database is slower than before.
- Known trade-off: the whole Worker is pinned, so page views also route through Frankfurt. Splitting them needs a custom domain (static pages at the edge, database routes pinned).
- Not measured: Lagos-to-Frankfurt vs Lagos-to-London from a Nigerian network. Frankfurt was chosen on distance; routing can differ.
- Ohio stays as a frozen read-only backup after cutover. Delete it only after you are satisfied (Neon keeps deleted projects recoverable for 7 days).

## Automatic rebuild on every new codebase build ("system:internal")

A new Worker deploy ships new storefront code, but the pages baked into the Worker are still the old ones. The existing
`*/5` cron now also runs `internalRebuildTick` (`dodumodu_backend/src/services/internalRebuildService.ts`):

- It reads the free `version_metadata` binding (`CF_VERSION_METADATA`) and compares the version id with
  `storefront_internal_rebuilds` (Postgres, migration 0047). No KV writes, so the free KV quota is not touched.
- New, untagged version: ONE build is queued through `publishService.startBuild` with `triggeredBy = "system:internal"`.
  The workflow renders every published page in one run, so one build covers all products.
- Progress and errors use the existing `site_builds` / `deploy_events`, so they show on each product's admin build status.
- The pipeline deploys with `--tag "$BUILD_ID"`; a `build_*` tagged version is recorded as `baked` and never rebuilt (no loop).
- A failed build is retried up to 3 times, 10 minutes apart, then stays failed in admin.
- Run `npm run db:migrate` (0047) before deploying; until then the tick logs an error and does nothing.

## Static assets: page views cost no Worker request

Product pages, the home page, `/thank-you`, the JS bundle, `robots.txt` and `sitemap.xml` are written by `scripts/build-site.mjs` into
`dodumodu_backend/public-assets/` and served by Workers Static Assets (`[assets]` in `wrangler.toml`) BEFORE the Worker starts. A visit or
a reload therefore costs no Worker request, no CPU and no database or KV read, and is answered from the visitor's nearest location. The
Worker still runs for everything with no file: `/health`, `/create-order`, payments, `/order-timing`, the admin, `/media`, `/ci`.

- The Worker keeps its own copy of every page as a fallback; if a file is ever missing the Worker serves the page as before.
- The Turnstile key and order address the Worker used to write into each page are baked in at build time, read from the Worker itself
  (`GET /ci/runtime-config`). `verify-deploy.mjs` re-reads them after the deploy and fails the run if a live page disagrees.
  Changing `TURNSTILE_SITE_KEY` or `ORDER_PUBLIC_API` in the dashboard now needs a rebuild (publish, or re-run the deploy) to reach pages.
- A build that cannot bake the pages or read those settings emits no page, `robots.txt` or `sitemap.xml`, so it can never hide the
  Worker's pages behind an empty one. The first deploy that adds `/ci/runtime-config` is such a build: run the deploy a second time.
- `/thank-you` is the canonical address (no redirect); `/thank-you.html` redirects to it and the Worker still answers it as a fallback.
- Media (`/media/*`) is not an asset: if images are served by the Worker, serve them from a public R2 domain to take them off the quota too.

### Uploaded images as static assets

The build also copies the uploaded photos the pages use (`/media/<IMAGE_KEY_PREFIX>/...`, on this site's own host) from the live Worker into
`public-assets/media/...`, at the same addresses, with an immutable cache rule (an upload's name never changes). A photo view then costs no
Worker request and no R2 read, on `workers.dev` or on a custom domain. An image that cannot be fetched is left to the Worker. Images on
another host (an R2 public domain) are not touched. After you buy a domain nothing changes here: set `SITE_URL`, `ALLOWED_ORIGINS` and
`API_BASE`, add the hostname to the Turnstile widget, update the Paystack webhook address, and re-run the deploy.

## The bot check is its own file

The Turnstile logic (about 2.8 KB gzipped) is not in the main script. It is built as `check.<hash>.min.js` and fetched once, at the first
selection in the order form (or when the form arrives filled in). Page load, reload and scrolling never request it. The main script
(`site.<hash>.min.js`) shrank from about 15.2 KB to 13.5 KB gzipped. Both files are static assets with immutable caching; the main
script carries the check file's hashed name, so they always travel together. If the file cannot be fetched, the order still goes out
without a token (checkSignal reports `script`), and the next selection retries (3 tries per visit).

## Inline script rollout (INLINE_JS)

**What it is.** The product page normally loads its script as a file, fetched after the page arrives: one extra network round trip before
the form is usable. With the script inside the page there is no second request. Measured on the real build output (headless Chromium,
4x CPU slowdown, cold cache, 15 runs each, inline won every paired run): page ready 590 -> 415 ms on slow 4G and 1449 -> 1058 ms on a
400 ms / 400 kbps connection (about -27%), form ready about -26%, first paint unchanged. The cost: the script is no longer cached on
its own, so a repeat visit downloads it again (about 13 KB gzipped), and the page document is that much larger.

**Switch.** Repository variable `INLINE_JS` (Settings > Secrets and variables > Actions > Variables), read at build time:

| value | what ships |
|---|---|
| unset / `off` | exactly today: every page loads its script as a file |
| `ab` | the main pages stay as they are (the control). Each product also gets an inline copy at `/<slug>/fast/` (noindex, canonical = the main page, not in the sitemap) |
| `on` | every product page and the home page carry the script inline; no `/fast/` copy |

Anything else fails the build. Roll back by setting the variable to `off` (or deleting it) and running the deploy again.

**Stage 1: `ab`.** Point part of the ad traffic (for example half the ad sets) at `https://<site>/<slug>/fast/` and the rest at `/<slug>/`.
Nothing runs per request, so this costs no Worker quota. Every deploy in this mode also prints a table (file vs inline, slow 4G and 3G)
in the run's summary: that measures the mechanism on the live host. Real customers are judged from the order beacon below.

**What real orders say.** Every order's speed report now also carries the page kind (`page_variant`: `i` inline, `e` file), the time the form
was ready (`page_ready_ms`), DOMContentLoaded (`page_dcl_ms`), the page document's bytes (`page_bytes`, 0 = from the browser cache) and
whether that browser had opened a product page before (`repeat_visit`). No identifier, no extra request. Apply migration
`0051_order_timings_page_load.sql` (`npm run db:migrate`) BEFORE deploying this build.

```sql
-- speed by page kind, only first-time visitors, last 14 days
SELECT page_variant, count(*) AS orders,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY page_ready_ms) AS median_form_ready_ms,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY page_dcl_ms)   AS median_dcl_ms
FROM order_timings
WHERE page_variant IS NOT NULL AND repeat_visit IS NOT TRUE AND created_at > now() - interval '14 days'
GROUP BY page_variant;

-- how much of the ordering traffic is a repeat visit (the case inlining makes slightly worse)
SELECT repeat_visit, count(*) FROM order_timings WHERE page_variant IS NOT NULL GROUP BY repeat_visit;

-- orders per page kind (does the faster page also convert at least as well?)
SELECT page_variant, count(*) FROM order_timings WHERE page_variant IS NOT NULL GROUP BY page_variant;
```

**Decision rule (write it down before looking).** Move to `on` when, after at least ~100 orders per kind: (1) the inline median form-ready is
lower for first-time visitors, (2) the repeat-visit share is not the majority, (3) the inline page did not convert worse, and (4) the deploy
summary table still shows the inline page ahead on the live host. Otherwise set `off`. The beacon only covers visitors who ordered; the
share of repeat visits among everyone who merely looked is not measured, so the ad platform's own "new vs returning" figure is the
cross-check for condition (2).

**CSP.** An inline script runs only if the page's own policy lists its SHA-256, and a script that is not listed fails silently (the form
looks fine and never works). So: `inlineAppScript` writes the hash of the exact text it ships, then re-reads the finished page and refuses
to return it unless every executable inline script is allowed; the build tests do the same on real output; a real-browser test proves the
inline page runs under the enforced policy with no violation and that a script changed after hashing IS blocked; and the deploy verifier
re-reads the live page and checks the same thing (plus: no main script file, exactly one inline app script, `/fast/` is noindex).

**Why the bundle is inert text plus a bootstrap.** A script written straight into the page runs at parse time, before the first paint
(measured live: first paint +20% on slow 4G, +37% on 3G; PageSpeed largest paint 1.2 -> 1.4 s). So the bundle is carried as
`<script id="app-src" type="text/plain">` and a small bootstrap runs it after the first frame (rAF, then a timer; 1 s fallback for a
tab that is not painted). Locally under real throttling that took first paint back to equal (-2% / -1%) and kept form ready -27..-33%.
Lighthouse (PageSpeed's engine) still shows first/largest paint about 20% higher for the inline page, because its model charges the
page document's extra bytes (the bundle) before the first paint; real browsers stream the page and do not. Compare with the
`lighthouse-ab` workflow (Actions tab > Run workflow): it runs Lighthouse on the live file page and the `/fast/` copy and writes the table
into the run summary. After `INLINE_JS=on` there is no `/fast/`; use its `only` mode on `/<slug>/`.

**Known trade-offs.** In `ab`, the footer and home links on a `/fast/` page lead to the main page (`/<slug>/`), so a visitor who clicks them
continues on the control page. The Worker's own fallback copy of each page always loads the script as a file; it only answers when the
static page is missing.

## Largest paint: the hero is fetched alone

The first photo is preloaded at high priority, but the later carousel photos and the review photos used to be fetched at the same moment
(`loading="lazy"` still loads anything within about 1250-2500 px, and a horizontal track and a short mobile page put them all in range).
On a slow connection they shared the bandwidth with the hero. They are now printed **held** (`data-src` / `data-srcset`) and
`releaseHeldImages()` (render.js) gives them their real `src` once the hero has loaded, or on the first touch/scroll/key, or after 4 s.
Same bytes, same sizes, only later. Measured in throttled Chromium (150 ms RTT, 1.6 Mbps, 4x CPU, 7 photos + 5 review photos): largest paint
852 -> 648 ms (median of 7). `content-visibility:auto` was rejected: it was removed earlier because sections blanked on low-memory Android.
Trade-off: with JavaScript off the later photos do not load (the first photo and all text still do).

## AVIF photos (`IMAGE_AVIF`: off, ab, on)

**What it does.** At build time every photo that ships as a static file (`/media/uploads/...`) is also encoded as AVIF (`<name>.avif` next to
the WebP), but only where the AVIF is at least 10% smaller. The finished page is then rewritten so each such photo is
`<picture><source type="image/avif" srcset=...><img ...unchanged...></picture>`, and the hero preload points at the AVIF with
`type="image/avif"`. A browser without AVIF ignores the `<source>` and loads exactly the WebP it loaded before. A photo with no smaller
AVIF (small or already flat images) stays WebP. Nothing is served by the Worker; the files are static assets with the same immutable cache.

**The switch** (repository variable `IMAGE_AVIF`, read by `deploy-storefront.yml`; TEMPORARY: while `AVIF_WHEN_UNSET` in `scripts/build-site.mjs` is `ab`, an unset variable behaves as `ab`; set it to `off` there, or set `IMAGE_AVIF=off`, to revert):

| value | what ships |
|---|---|
| `off` (or unset) | WebP only, byte-identical to before. No AVIF is even encoded. |
| `ab` | The main pages stay WebP. Each page also exists as `/<slug>/avif/`, a noindex copy with the AVIF photos. It follows the control's `INLINE_JS` setting, so the two differ only in the photos. It is not in the sitemap. |
| `on` | Every page, and `/`, uses AVIF. No `/avif/` copy. |

Tuning (repository variables, build time only): `IMAGE_AVIF_QUALITY` (default 62), `IMAGE_AVIF_MIN_SAVING` percent (default 10),
`IMAGE_AVIF_EFFORT` (default 4). A nonsense value fails the build instead of guessing.

**Safety.** (1) A page only names an AVIF file that is really shipped: the build asserts it, and `verify-deploy` fetches up to four of them
live and requires `image/avif`. (2) Missing `sharp` or one image that will not encode just means no twin for it. (3) Pages the Worker
renders at request time (a product published after the last build) have no twins and stay WebP. (4) The held-photo release (data-srcset on
the `<source>`) keeps later photos from loading with the hero. (5) Browsers without AVIF skip the hero preload (it is typed) and find the
hero `<img>` at parse time instead.

**Measured before building it** (equal quality; AVIF reproduces the served pixels at least as faithfully as a WebP q75 re-encode):
your 8 real photos 355 KB -> 267 KB (-25%); hero 38.5 KB -> 28.9 KB, about 49 ms on slow 4G and about 196 ms on 3G; one small photo came out
larger as AVIF (+51%) and is kept as WebP by the 10% rule. In throttled Chromium with stand-in photos AVIF was never slower on largest paint
(2-17% faster); decode cost on this machine was 1-4 ms for a 720 px image. Not measured: decode time on a real low-end Android phone.

**How to test it** (after setting `IMAGE_AVIF=ab` and running the storefront build from the admin page):
open `https://<site>/<slug>/avif/` next to `/<slug>/` on a real phone, and run the `lighthouse-ab` workflow with `slug=<slug>`,
`path=/<slug>/avif/`, `pair=true` (first column = control, second = the AVIF copy). The decision rule: switch to `on` only if the AVIF page
is not slower on a cheap phone and shows a smaller largest paint in Lighthouse. If it is slower anywhere that matters, leave it `off`.

**What the upload does not need to change.** The admin still renders and uploads WebP derivatives (browsers cannot encode AVIF with
`canvas.toBlob`); AVIF is made from those at build. The one limit: the AVIF is encoded from an already-compressed WebP. If you later keep
an original (or a lossless master) per upload, encoding AVIF from that would be a little sharper at the same size.

**The first-screen photo stays WebP (`IMAGE_AVIF_HERO`, default off).** On a real phone the AVIF page showed an empty box before the hero appeared, where
the WebP page showed it at once, even though Lighthouse rated them the same. The likely cause (not proven on that phone) is decode time: a phone
decodes AVIF slower than WebP, and for the one photo the visitor is waiting for that is visible. So the build now keeps the first-screen photo and
its preload WebP, and uses AVIF for every photo further down (held photos are decoded off-screen, so a slower decode costs nothing visible) - that
is about three quarters of the bytes. Set the repository variable `IMAGE_AVIF_HERO=on` to put AVIF on the hero too (about 8 KB more saved, with the
decode risk above). Test any change to this on a real cheap phone.

## HTML trim (`HTML_TRIM`: off, ab, on)

Removes only what a visitor cannot see from every page: HTML comments, icon-sprite symbols nothing uses (checked against the markup, inline scripts, the site script and the CSS). (The favicon is no longer inline: it is the file family under `/favicon.*`, see `dodumodu_site/brand/README.md`.) Whitespace, CSS rules and elements are never touched. Expected gain is small (about 0.3 KB gzipped, a few ms); the switch exists so it is measured, not assumed.

- `off`: untouched. `ab`: also a noindex copy at `/<slug>/lean/` to compare. `on`: every page trimmed.
- Unset behaves as `ab` for now (`TRIM_WHEN_UNSET` in `scripts/build-site.mjs`; set `HTML_TRIM=off` or change that word to revert).
- Automatic fallback: after trimming, the page is compared with the original (everything except comments, removed symbols and the favicon link must be byte-identical; every `<use>` must still find its symbol; the page's `img-src` must allow the favicon file). Any failed check ships the original page and the build log says `FELL BACK on: ...`; `build-meta.json` lists `trimFellBack`.
- verify-deploy checks the `/lean/` copy (build id, noindex) and that each favicon file is served as an SVG.
