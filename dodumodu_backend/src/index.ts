// Cloudflare Workers composition root — this file is `main` in wrangler.toml
// and the only thing the production bundle is built from.
//
// All routing (storefront, admin namespace, media, health) lives in src/app.ts;
// this file only registers the Neon driver and exports the shared app.
//
// Nothing local lives here on purpose: src/node.ts and src/dbDrivers/pg.ts are
// never imported from this file, which is what keeps `pg` and the local shims
// out of the Worker bundle. src/isolation.test.ts enforces that.
import { createDb, registerDbDriver } from "./db";
import { neonDriver } from "./dbDrivers/neon";
import { app } from "./app";
import { internalRebuildTick } from "./services/internalRebuildService";
import { isPaused } from "./services/backgroundJobsService";
import { isIdle, markRebuildSettled } from "./services/idleGate";
import type { Env } from "./env";

registerDbDriver(neonDriver);

const fetchHandler = app.fetch.bind(app);

function paymentJobs(env: Env): Promise<unknown> {
  if (env.ENVIRONMENT !== "production" || !env.RECONCILE_CRON_SECRET) {
    console.warn(JSON.stringify({ event: "payment_jobs_cron_skipped", reason: "production_environment_or_cron_secret_missing" }));
    return Promise.resolve();
  }
  const request = new Request("https://internal/process-payment-jobs", {
    method: "POST",
    headers: { "x-cron-secret": env.RECONCILE_CRON_SECRET },
  });
  return Promise.resolve(fetchHandler(request, env)).then((response: Response) => {
    if (!response.ok) {
      console.error(JSON.stringify({ event: "payment_jobs_cron_failed", status: response.status }));
    }
  }).catch((error: unknown) => {
    console.error(JSON.stringify({
      event: "payment_jobs_cron_failed",
      error: error instanceof Error ? error.name : "unknown",
    }));
  });
}

// New codebase build -> rebuild every published page, marked "system:internal" (services/internalRebuildService.ts).
function internalRebuild(env: Env): Promise<unknown> {
  return internalRebuildTick(createDb(env.DATABASE_URL), env).then(async (result) => {
    // Once this version's rebuild is dealt with, later runs can skip the database (services/idleGate.ts).
    const settled = ["baked", "done", "gave_up", "none"].includes(result.action);
    if (settled && "versionId" in result) await markRebuildSettled(env, result.versionId);
  }).catch((error: unknown) => {
    console.error(JSON.stringify({
      event: "internal_rebuild_failed",
      error: error instanceof Error ? error.message : "unknown",
    }));
  });
}

export default {
  fetch: fetchHandler,
  scheduled(
    _controller: unknown,
    env: Env,
    context: { waitUntil(promise: Promise<unknown>): void },
  ) {
    // Two independent jobs share the 5-minute cron; one failing or being skipped never affects the other.
    // The operator can pause BOTH from the console (Settings -> Background jobs): the run then ends after one KV read, without touching the
    // database. A switch that cannot be read means "run" (isPaused fails open).
    context.waitUntil((async () => {
      if (await isPaused(env)) {
        console.info(JSON.stringify({ event: "background_jobs_paused_skip" }));
        return;
      }
      // Nothing to do (no recent customer activity, this version's pages already handled): end without waking the database.
      if (await isIdle(env)) {
        console.info(JSON.stringify({ event: "background_jobs_idle_skip" }));
        return;
      }
      await Promise.all([paymentJobs(env), internalRebuild(env)]);
    })());
  },
};
