import { test } from "node:test";
import assert from "node:assert/strict";
import * as jobs from "./backgroundJobsService";

function fakeKv(opts: { failRead?: boolean } = {}) {
  const store = new Map<string, string>();
  const puts: Array<{ key: string; ttl?: number }> = [];
  return {
    store, puts,
    kv: {
      get: async (k: string) => { if (opts.failRead) throw new Error("kv down"); return store.get(k) ?? null; },
      put: async (k: string, v: string, o?: { expirationTtl?: number }) => { store.set(k, v); puts.push({ key: k, ttl: o?.expirationTtl }); },
      delete: async (k: string) => { store.delete(k); },
    },
  };
}
const NOW = Date.parse("2026-12-21T10:00:00Z");

test("by default the jobs run", async () => {
  const k = fakeKv();
  assert.equal(await jobs.isPaused({ RATE_LIMIT_KV: k.kv as never }, NOW), false);
  assert.deepEqual(await jobs.readState({ RATE_LIMIT_KV: k.kv as never }, NOW), { paused: false, until: null, pausedBy: "", pausedAt: null });
});

test("pausing for N hours records who, until when, and gives KV its own expiry as a backstop", async () => {
  const k = fakeKv(); const env = { RATE_LIMIT_KV: k.kv as never };
  const state = await jobs.pause(env, { hours: 72, by: "mike@dodumo.com" }, NOW);
  assert.equal(state.until, "2026-12-24T10:00:00.000Z");
  assert.equal(k.puts[0].ttl, 72 * 3600);
  assert.equal(await jobs.isPaused(env, NOW + 71 * 3_600_000), true);
  assert.equal(await jobs.isPaused(env, NOW + 73 * 3_600_000), false, "lifts itself after the end time, even before KV expires the key");
  assert.equal((await jobs.readState(env, NOW)).pausedBy, "mike@dodumo.com");
});

test("pausing until resumed has no end and no KV expiry; resume deletes it", async () => {
  const k = fakeKv(); const env = { RATE_LIMIT_KV: k.kv as never };
  await jobs.pause(env, { hours: null, by: "a" }, NOW);
  assert.equal(k.puts[0].ttl, undefined);
  assert.equal(await jobs.isPaused(env, NOW + 400 * 86_400_000), true);
  assert.equal((await jobs.resume(env)).paused, false);
  assert.equal(await jobs.isPaused(env, NOW), false);
});

test("the switch fails open: unreadable KV or a garbled value means the jobs RUN", async () => {
  assert.equal(await jobs.isPaused({ RATE_LIMIT_KV: fakeKv({ failRead: true }).kv as never }, NOW), false);
  const k = fakeKv(); k.store.set(jobs.PAUSE_KEY, "not json");
  assert.equal(await jobs.isPaused({ RATE_LIMIT_KV: k.kv as never }, NOW), false);
});

test("a nonsense length is refused, not stored", async () => {
  const env = { RATE_LIMIT_KV: fakeKv().kv as never };
  for (const hours of [0, -5, Number.NaN, jobs.MAX_PAUSE_HOURS + 1]) await assert.rejects(() => jobs.pause(env, { hours, by: "a" }, NOW), RangeError);
});
