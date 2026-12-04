import { test } from "node:test";
import assert from "node:assert/strict";
import { internalRebuildTick, INTERNAL_TRIGGER, MAX_ATTEMPTS, RETRY_GAP_MS } from "./internalRebuildService";
import { internalRebuildsRepo } from "../data/internalRebuildsRepo";
import { publishesRepo } from "../data/publishesRepo";
import { siteBuildsRepo } from "../data/siteBuildsRepo";
import type { Env } from "../env";

/* The automatic rebuild is only safe if it (a) fires once per new code version, (b) never fires for a version the pipeline
   deployed itself, (c) is marked system:internal, (d) surfaces a failure on the build the admin already shows, and (e) stops
   retrying. Repos are stubbed with a tiny in-memory store that honours the same atomic-claim contract as the SQL. */

type Row = { versionId: string; versionTag: string; status: string; buildId: string | null; attempts: number; lastAttemptAt: Date | null; note: string | null };
type Build = { buildId: string; status: string; triggeredBy: string; triggerPublishId: number | null; intendedPublications: unknown[]; lastEventAt: Date; currentStep: string | null; verificationError: string | null; failedStep: string | null };

function harness(opts: { github?: "ok" | "reject" } = {}) {
  const rows = new Map<string, Row>();
  const builds: Build[] = [];
  const events: { buildId: string; step: string; status: string; message?: string | null }[] = [];
  const outcomes: Array<{ id: number; error: string | null }> = [];
  const dispatches: unknown[] = [];
  const saved = {
    ins: internalRebuildsRepo.insertIfNew, get: internalRebuildsRepo.get, claim: internalRebuildsRepo.claim,
    setBuild: internalRebuildsRepo.setBuild, setStatus: internalRebuildsRepo.setStatus,
    latest: publishesRepo.latestPerProduct, recordAttempt: publishesRepo.recordDeployAttempt,
    setById: publishesRepo.setBuildOutcomeById, setOutcome: publishesRepo.setBuildOutcome,
    sRecord: siteBuildsRepo.record, sGet: siteBuildsRepo.getByBuildId, sEvent: siteBuildsRepo.addEvent,
    sFailStalled: siteBuildsRepo.failStalled, sMarkFailed: siteBuildsRepo.markFailed,
    fetch: globalThis.fetch,
  };
  internalRebuildsRepo.insertIfNew = async (_d, i) => {
    if (rows.has(i.versionId)) return null as never;
    const r: Row = { versionId: i.versionId, versionTag: i.versionTag, status: i.status, buildId: null, attempts: 0, lastAttemptAt: null, note: i.note ?? null };
    rows.set(i.versionId, r); return r as never;
  };
  internalRebuildsRepo.get = async (_d, id) => (rows.get(id) ?? null) as never;
  internalRebuildsRepo.claim = async (_d, id, from, now) => {
    const r = rows.get(id);
    if (!r || !from.includes(r.status as never)) return null as never;
    r.status = "running"; r.attempts += 1; r.lastAttemptAt = now ?? new Date(); return { ...r } as never;
  };
  internalRebuildsRepo.setBuild = async (_d, id, b) => { rows.get(id)!.buildId = b; };
  internalRebuildsRepo.setStatus = async (_d, id, s, n = null) => { const r = rows.get(id)!; r.status = s; r.note = n; };
  publishesRepo.latestPerProduct = async () => [{ id: 7, productId: 1, publishRef: "pub_aaaaaaaaaaaaaaaaaaaa" }, { id: 9, productId: 2, publishRef: "pub_bbbbbbbbbbbbbbbbbbbb" }] as never;
  publishesRepo.recordDeployAttempt = async () => undefined as never;
  publishesRepo.setBuildOutcomeById = async (_d, id, error) => { outcomes.push({ id, error: error ?? null }); } ;
  publishesRepo.setBuildOutcome = async () => undefined as never;
  siteBuildsRepo.record = async (_d, i) => {
    const b: Build = { buildId: i.buildId, status: i.status ?? "triggered", triggeredBy: i.triggeredBy, triggerPublishId: i.triggerPublishId ?? null, intendedPublications: [], lastEventAt: new Date(), currentStep: null, verificationError: null, failedStep: null };
    builds.push(b); return b as never;
  };
  siteBuildsRepo.getByBuildId = async (_d, id) => (builds.find((b) => b.buildId === id) ?? null) as never;
  siteBuildsRepo.addEvent = async (_d, e) => { events.push(e); return e as never; };
  siteBuildsRepo.failStalled = async () => undefined;
  siteBuildsRepo.markFailed = async (_d, id, error, step) => {
    const b = builds.find((x) => x.buildId === id)!; b.status = "failed"; b.verificationError = error; b.failedStep = step ?? null;
    if (b.triggerPublishId != null) outcomes.push({ id: b.triggerPublishId, error }); return b as never;
  };
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    dispatches.push(JSON.parse(init?.body ?? "{}"));
    return opts.github === "reject" ? new Response("bad credentials", { status: 401 }) : new Response(null, { status: 204 });
  }) as never;
  return {
    rows, builds, events, outcomes, dispatches,
    restore() {
      Object.assign(internalRebuildsRepo, { insertIfNew: saved.ins, get: saved.get, claim: saved.claim, setBuild: saved.setBuild, setStatus: saved.setStatus });
      Object.assign(publishesRepo, { latestPerProduct: saved.latest, recordDeployAttempt: saved.recordAttempt, setBuildOutcomeById: saved.setById, setBuildOutcome: saved.setOutcome });
      Object.assign(siteBuildsRepo, { record: saved.sRecord, getByBuildId: saved.sGet, addEvent: saved.sEvent, failStalled: saved.sFailStalled, markFailed: saved.sMarkFailed });
      globalThis.fetch = saved.fetch;
    },
  };
}

const env = (over: Record<string, unknown> = {}) => ({
  ENVIRONMENT: "production", GITHUB_DEPLOY_TOKEN: "ghp_token_value_123456", DEPLOY_TRIGGER_SECRET: "ci-secret-token-123",
  CF_VERSION_METADATA: { id: "ver-aaaaaaaa-1111", tag: "", timestamp: "2026-12-04T00:00:00Z" }, ...over,
}) as unknown as Env;
const db = {} as never;
const T0 = Date.parse("2026-12-04T12:00:00Z");

test("a new, untagged code version queues ONE build marked system:internal, covering every page", async () => {
  const h = harness();
  try {
    const r = await internalRebuildTick(db, env(), T0);
    assert.equal(r.action, "started");
    assert.equal(h.builds.length, 1);
    assert.equal(h.builds[0].triggeredBy, INTERNAL_TRIGGER);
    assert.equal(h.dispatches.length, 1, "one dispatch, not one per product");
    assert.ok(h.events.some((e) => e.step === "internal" && /new codebase build/.test(e.message ?? "")));
    assert.equal(h.rows.get("ver-aaaaaaaa-1111")!.buildId, h.builds[0].buildId);
    // Same version on the next tick: no second build while the first is in flight.
    const again = await internalRebuildTick(db, env(), T0 + 5 * 60_000);
    assert.equal(again.action, "waiting");
    assert.equal(h.builds.length, 1);
  } finally { h.restore(); }
});

test("a version the pipeline deployed (tag build_*) is never rebuilt - no loop", async () => {
  const h = harness();
  try {
    const e = env({ CF_VERSION_METADATA: { id: "ver-bbbb", tag: "build_1764000000000_ab12cd34", timestamp: "" } });
    assert.equal((await internalRebuildTick(db, e, T0)).action, "baked");
    assert.equal((await internalRebuildTick(db, e, T0 + 60_000)).action, "baked");
    assert.equal(h.builds.length, 0);
    assert.equal(h.dispatches.length, 0);
  } finally { h.restore(); }
});

test("success: a verified build closes the version as done and nothing more is queued", async () => {
  const h = harness();
  try {
    await internalRebuildTick(db, env(), T0);
    h.builds[0].status = "verified";
    assert.equal((await internalRebuildTick(db, env(), T0 + 60_000)).action, "done");
    assert.equal((await internalRebuildTick(db, env(), T0 + 120_000)).action, "done");
    assert.equal(h.builds.length, 1);
  } finally { h.restore(); }
});

test("GitHub rejecting the dispatch is a FAILED internal build with the reason on the product's build status", async () => {
  const h = harness({ github: "reject" });
  try {
    await internalRebuildTick(db, env(), T0);
    assert.equal(h.builds[0].status, "failed");
    assert.equal(h.builds[0].triggeredBy, INTERNAL_TRIGGER);
    assert.match(h.builds[0].verificationError ?? "", /401|credential|GitHub/i);
    assert.ok(h.outcomes.some((o) => o.id === 7 && o.error), "the admin product page sees the error");
  } finally { h.restore(); }
});

test("a failed build is retried after the gap, up to the cap, then left failed for a person", async () => {
  const h = harness();
  try {
    let now = T0;
    await internalRebuildTick(db, env(), now);
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      h.builds[h.builds.length - 1].status = "failed";
      assert.equal((await internalRebuildTick(db, env(), now + 60_000)).action, "waiting", "too soon to retry");
      now += RETRY_GAP_MS + 1;
      assert.equal((await internalRebuildTick(db, env(), now)).action, "retrying");
    }
    assert.equal(h.builds.length, MAX_ATTEMPTS);
    assert.ok(h.builds.every((b) => b.triggeredBy === INTERNAL_TRIGGER));
    h.builds[h.builds.length - 1].status = "failed";
    assert.equal((await internalRebuildTick(db, env(), now + RETRY_GAP_MS + 1)).action, "gave_up");
    assert.equal(h.rows.get("ver-aaaaaaaa-1111")!.status, "failed");
    assert.equal((await internalRebuildTick(db, env(), now + 2 * RETRY_GAP_MS)).action, "gave_up");
    assert.equal(h.builds.length, MAX_ATTEMPTS, "no fourth build");
  } finally { h.restore(); }
});

test("two ticks racing for the same version queue exactly one build", async () => {
  const h = harness();
  try {
    const [a, b] = await Promise.all([internalRebuildTick(db, env(), T0), internalRebuildTick(db, env(), T0)]);
    assert.equal(h.builds.length, 1);
    const actions = [a.action, b.action];
    assert.equal(actions.filter((x) => x === "started").length, 1);
    assert.ok(actions.every((x) => ["started", "lost_race", "waiting"].includes(x)), actions.join());
  } finally { h.restore(); }
});

test("skipped outside production, without version metadata, or without deploy config - and nothing is recorded", async () => {
  const h = harness();
  try {
    assert.deepEqual(await internalRebuildTick(db, env({ ENVIRONMENT: "sandbox" }), T0), { action: "skipped", reason: "not_production" });
    assert.deepEqual(await internalRebuildTick(db, env({ CF_VERSION_METADATA: undefined }), T0), { action: "skipped", reason: "no_version_metadata" });
    const r = await internalRebuildTick(db, env({ GITHUB_DEPLOY_TOKEN: "" }), T0);
    assert.equal(r.action, "skipped");
    assert.equal(h.rows.size, 0, "a version seen while unconfigured is picked up once it is configured");
    assert.equal(h.builds.length, 0);
  } finally { h.restore(); }
});

test("no published pages: nothing to rebuild, version closed without a build", async () => {
  const h = harness();
  try {
    publishesRepo.latestPerProduct = async () => [] as never;
    assert.equal((await internalRebuildTick(db, env(), T0)).action, "none");
    assert.equal(h.builds.length, 0);
    assert.equal(h.rows.get("ver-aaaaaaaa-1111")!.status, "done");
  } finally { h.restore(); }
});
