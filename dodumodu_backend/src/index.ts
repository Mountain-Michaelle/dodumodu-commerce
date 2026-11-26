// Cloudflare Workers composition root — this file is `main` in wrangler.toml
// and the only thing the production bundle is built from.
//
// All routing (storefront, admin namespace, media, health) lives in src/app.ts;
// this file only registers the Neon driver and exports the shared app.
//
// Nothing local lives here on purpose: src/node.ts and src/dbDrivers/pg.ts are
// never imported from this file, which is what keeps `pg` and the local shims
// out of the Worker bundle. src/isolation.test.ts enforces that.
import { registerDbDriver } from "./db";
import { neonDriver } from "./dbDrivers/neon";
import { app } from "./app";
import type { Env } from "./env";

registerDbDriver(neonDriver);

const fetchHandler = app.fetch.bind(app);

export default {
  fetch: fetchHandler,
  scheduled(
    _controller: unknown,
    env: Env,
    context: { waitUntil(promise: Promise<unknown>): void },
  ) {
    if (env.ENVIRONMENT !== "production" || !env.RECONCILE_CRON_SECRET) {
      console.warn(JSON.stringify({ event: "payment_jobs_cron_skipped", reason: "production_environment_or_cron_secret_missing" }));
      return;
    }
    const request = new Request("https://internal/process-payment-jobs", {
      method: "POST",
      headers: { "x-cron-secret": env.RECONCILE_CRON_SECRET },
    });
    const job = Promise.resolve(fetchHandler(request, env)).then((response: Response) => {
      if (!response.ok) {
        console.error(JSON.stringify({ event: "payment_jobs_cron_failed", status: response.status }));
      }
    }).catch((error: unknown) => {
      console.error(JSON.stringify({
        event: "payment_jobs_cron_failed",
        error: error instanceof Error ? error.name : "unknown",
      }));
    });
    context.waitUntil(job);
  },
};
