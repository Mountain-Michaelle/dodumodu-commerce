# Hosting & Neon benchmark (Worker placement x Neon region)

Question: which Neon region and which Cloudflare placement is fastest and most reliable for customers in Nigeria (Lagos)?
Nothing here touches production. It creates three throwaway Neon projects and 12 throwaway Workers, all with synthetic `bench_*` data.

## What is measured
- `/ping` Worker only (no database) · `/read` one lookup · `/write` order-shaped write (lookup + idempotent insert) · `/dbloop` 20 sequential `SELECT 1` inside the Worker = pure Worker→Neon round trip · `/pool` fresh WebSocket connect vs query time, via the direct and the `-pooler` URL.
- Client side: p50/p95/p99 total time, cold TCP/TLS connect, concurrency 10 and 25 with requests/second, error %. Variants are interleaved randomly every round; all samples feed the percentiles; errors are counted, never dropped.
- `cf-placement` header and `colo` are recorded per variant, so you can SEE where each Worker really ran (placement is a hint, not a guarantee).

## Run it
1. `NEON_API_KEY=... [INCLUDE_OHIO=1] node setup-neon.mjs` (Ohio = a control for where production is today).
2. `cd worker && npm i`, then `cd .. && node make-configs.mjs` and run the printed commands from inside `worker/` (needs `jq`, a Cloudflare login).
3. On a Lagos network (a laptop or phone on MTN, Airtel, Glo or fibre): `node bench-client.mjs --domain <account>.workers.dev --network "MTN 4G Lagos" --rounds 5 --out results/mtn`. Repeat on each network and at different hours (morning, evening peak). The client warns if its IP is not in Nigeria.
4. `node setup-neon.mjs --teardown`, then delete the 12 `dodumodu-bench-*` Workers.
- `node selftest.mjs` checks the measuring code against a fake server (no cloud needed).

## Decision rules (set before looking at numbers)
- Winner = lowest p95 of `/read` and `/write` from Nigerian networks, among variants with error rate under 0.5% and a p99 under 2x the p95.
- A placement only beats `default` if its p95 advantage holds on at least 2 of 3 Nigerian networks and in both time windows.
- Smart Placement is only a candidate if `cf-placement` shows it actually moved the Worker (`remote-*`); an unchanged `local-*` means it measured and stayed.
- Smart and explicit placement are never combined (generator refuses it). Cloudflare's docs list `mode`, `region`, `host`, `hostname` as mutually exclusive. The docs confirm `aws:eu-central-1`; they do not list `aws:eu-west-2`, so the first deploy tells you whether it is accepted.

## Known limits of this kit
- Not run from Nigeria and not run against Neon by its author: the authoring sandbox cannot reach Neon or Cloudflare. Only `selftest.mjs` was run.
- Real Lagos routing to Cloudflare edges changes by ISP and by day; a single run proves little.
- `host`/`hostname` placement hints (probing Neon's HTTP proxy) are a fifth option worth testing if explicit regions disagree with measured results.

## Run it in CI instead (`.github/workflows/hosting-benchmark.yml`)
Actions -> hosting-benchmark -> Run workflow. Manual only. It does steps 1-4 above on your real Cloudflare account and the real Neon regions with throwaway projects, then writes a ranked report to the job summary and keeps `results/*.json` as an artifact. Teardown runs even if the run fails.
- Needs a new secret `NEON_API_KEY`; reuses `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`. `DB_URL` is not used (identical empty databases give the fair comparison, and production is never touched).
- Default runner = GitHub-hosted, US. For Nigerian numbers set the `runner` input to a self-hosted runner label located in Lagos (or run `bench-client.mjs` from a Lagos device). The report says which case it was.
- `probe_prod` adds GET-only timings of the live site (baked page and `/page-data/<slug>`); off by default because those GETs can show in visitor analytics.
