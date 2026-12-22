import { noticeInBackground } from "./adminNotices";
import type { Db } from "../db";
import type { Env } from "../env";
import { internalRebuildsRepo } from "../data/internalRebuildsRepo";
import { publishesRepo } from "../data/publishesRepo";
import { siteBuildsRepo } from "../data/siteBuildsRepo";
import { missingDeployConfig } from "../external/githubDeployTrigger";
import { publishService } from "./publishService";

/** Marks every build this service starts, so the admin panel shows it was not a person (or a publish) that asked. */
export const INTERNAL_TRIGGER = "system:internal";
/** Versions the pipeline deployed itself carry the build id as their tag (deploy-storefront.yml: --tag "$BUILD_ID"). */
export const PIPELINE_TAG_PREFIX = "build_";
export const MAX_ATTEMPTS = 3;
export const RETRY_GAP_MS = 10 * 60 * 1000;

export type TickResult =
  | { action: "skipped"; reason: string }
  | { action: "baked" | "none" | "waiting" | "done" | "gave_up" | "lost_race"; versionId: string }
  | { action: "started" | "retrying"; versionId: string; buildId: string; dispatch: string };

/**
 * Runs from the existing 15-minute cron. A new Worker code version ships new storefront code but the pages baked into it are
 * the OLD ones, so this asks for ONE rebuild of every published page (the workflow renders them all in a single run) through
 * the same startBuild a publish uses. Progress and errors therefore land in site_builds / deploy_events and on every product's
 * admin build status exactly as for any other build - the only difference is triggeredBy = "system:internal".
 *
 * Loop-proof: the pipeline's own deploy is tagged with its build id, and such a version is recorded as `baked`, never rebuilt.
 * Retries are bounded (MAX_ATTEMPTS, RETRY_GAP_MS apart); after that the failed build stays visible in admin for a person.
 * No KV: state is one Postgres row per version.
 */
export async function internalRebuildTick(db: Db, env: Env, now = Date.now()): Promise<TickResult> {
  const version = env.CF_VERSION_METADATA;
  if (!version?.id) return { action: "skipped", reason: "no_version_metadata" };
  if (env.ENVIRONMENT !== "production") return { action: "skipped", reason: "not_production" };
  const missing = missingDeployConfig(env);
  if (missing.length > 0) return { action: "skipped", reason: `not_configured:${missing.join(",")}` };

  const versionId = version.id;
  const tag = version.tag ?? "";
  const fromPipeline = tag.startsWith(PIPELINE_TAG_PREFIX);
  const fresh = await internalRebuildsRepo.insertIfNew(db, {
    versionId, versionTag: tag, status: fromPipeline ? "baked" : "pending",
    note: fromPipeline ? "Deployed by the build pipeline: its pages are already current." : undefined,
  });
  const row = fresh ?? await internalRebuildsRepo.get(db, versionId);
  if (!row) return { action: "skipped", reason: "state_unreadable" };

  if (row.status === "baked") return { action: "baked", versionId };
  if (row.status === "done" || row.status === "failed") return { action: row.status === "done" ? "done" : "gave_up", versionId };

  if (row.status === "running") {
    const build = row.buildId ? await siteBuildsRepo.getByBuildId(db, row.buildId) : null;
    if (build && build.status === "verified") {
      await internalRebuildsRepo.setStatus(db, versionId, "done", "Every published page was rebuilt and verified live.");
      return { action: "done", versionId };
    }
    if (build && build.status !== "failed") {
      // In flight. A run that went silent is failed here, so a stuck build cannot hold the retry back for ever.
      await siteBuildsRepo.failStalled(db).catch(() => undefined);
      return { action: "waiting", versionId };
    }
    const since = row.lastAttemptAt ? now - new Date(row.lastAttemptAt).getTime() : Infinity;
    if (row.attempts >= MAX_ATTEMPTS) {
      await internalRebuildsRepo.setStatus(db, versionId, "failed",
        `Gave up after ${row.attempts} attempts. The last build's error is on the admin product page build status; fix it, then Retry there.`);
      noticeInBackground(null, env, {
        key: `rebuild-gave-up:${versionId}`, subject: "Automatic page rebuild gave up",
        heading: "Automatic page rebuild gave up",
        intro: `After a new code version went live, rebuilding every page failed ${row.attempts} times. Pages still show the previous version's baked code.`,
        action: "Open a product in the admin console, read the build error, fix it, then press Retry there.",
        facts: [["Worker version", versionId.slice(0, 8)], ["Attempts", String(row.attempts)]],
      });
      return { action: "gave_up", versionId };
    }
    if (since < RETRY_GAP_MS) return { action: "waiting", versionId };
    // Failed (or its row is gone) and the gap has passed: queue it again.
    return startRebuild(db, env, versionId, ["running"], "retrying", now);
  }

  // pending
  const since = row.lastAttemptAt ? now - new Date(row.lastAttemptAt).getTime() : Infinity;
  if (since < RETRY_GAP_MS) return { action: "waiting", versionId };
  return startRebuild(db, env, versionId, ["pending"], "started", now);
}

async function startRebuild(
  db: Db, env: Env, versionId: string, from: Array<"pending" | "running">, action: "started" | "retrying", now: number,
): Promise<TickResult> {
  const claimed = await internalRebuildsRepo.claim(db, versionId, from, new Date(now));
  if (!claimed) return { action: "lost_race", versionId };

  const snapshots = await publishesRepo.latestPerProduct(db);
  if (snapshots.length === 0) {
    await internalRebuildsRepo.setStatus(db, versionId, "done", "No published pages: nothing to rebuild.");
    return { action: "none", versionId };
  }
  // The workflow renders EVERY product's latest snapshot, so one build covers all of them. The first snapshot only
  // gives the build row its trigger publish (what startBuild needs); the run itself reports the full intended set.
  const trigger = snapshots[0];
  const run = await publishService.startBuild(db, env, trigger, INTERNAL_TRIGGER, { reuseRunning: false });
  await internalRebuildsRepo.setBuild(db, versionId, run.buildId);
  await siteBuildsRepo.addEvent(db, {
    buildId: run.buildId, step: "internal", label: "Automatic rebuild (internally triggered)", status: "ok",
    message: `A new codebase build (Worker version ${versionId.slice(0, 8)}) went live, so every published page is being rebuilt. `
      + `Attempt ${claimed.attempts} of ${MAX_ATTEMPTS}.`,
  });
  console.log(JSON.stringify({
    event: "internal_rebuild", action, versionId, buildId: run.buildId, attempt: claimed.attempts,
    pages: snapshots.length, dispatch: run.deployment.status, error: run.deployment.error,
  }));
  return { action, versionId, buildId: run.buildId, dispatch: run.deployment.status };
}
