import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { isIdle, markWork, markRebuildSettled, inHeartbeatWindow, resetMarkThrottle, WORK_KEY, SETTLED_PREFIX } from "./idleGate";

function kv(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial)); const puts: Array<[string, string, unknown]> = [];
  return { m, puts, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string, o?: unknown) => { m.set(k, v); puts.push([k, v, o]); } };
}
const at = (h: number, min: number) => Date.UTC(2026, 11, 21, h, min);
const env = (store: unknown) => ({ RATE_LIMIT_KV: store, CF_VERSION_METADATA: { id: "v1", tag: "", timestamp: "" } }) as never;
beforeEach(() => resetMarkThrottle());

test("idle only when no work marker, this version settled, and not a heartbeat run", async () => {
  const settled = { [SETTLED_PREFIX + "v1"]: "1" };
  assert.equal(await isIdle(env(kv(settled)), at(10, 20)), true);
  assert.equal(await isIdle(env(kv({ ...settled, [WORK_KEY]: "1" })), at(10, 20)), false, "recent customer activity");
  assert.equal(await isIdle(env(kv({})), at(10, 20)), false, "rebuild not settled");
  assert.equal(await isIdle(env(kv({ [SETTLED_PREFIX + "v0"]: "1" })), at(10, 20)), false, "a NEW version is never settled");
});
test("a heartbeat run is never skipped, every six hours", async () => {
  const s = kv({ [SETTLED_PREFIX + "v1"]: "1" });
  for (const h of [0, 6, 12, 18]) { assert.equal(inHeartbeatWindow(at(h, 5)), true); assert.equal(await isIdle(env(s), at(h, 5)), false); }
  assert.equal(inHeartbeatWindow(at(6, 15)), false);
  assert.equal(await isIdle(env(s), at(7, 0)), true);
});
test("fails open: an unreadable KV or missing version means run", async () => {
  assert.equal(await isIdle(env({ get: async () => { throw new Error("down"); } }), at(10, 20)), false);
  assert.equal(await isIdle({ RATE_LIMIT_KV: kv({}) } as never, at(10, 20)), false);
});
test("markWork writes one expiring marker, throttled, and never throws", async () => {
  const s = kv(); const e = env(s);
  await markWork(e, 1_000_000); await markWork(e, 1_000_500); await markWork(e, 1_000_000 + 6 * 60 * 1000);
  assert.equal(s.puts.length, 2, "a burst is one write");
  assert.deepEqual(s.puts[0][2], { expirationTtl: 6 * 3600 });
  resetMarkThrottle();
  await markWork(env({ put: async () => { throw new Error("full"); } }), 5);
  await markRebuildSettled(env({ put: async () => { throw new Error("full"); } }), "v1");
});
