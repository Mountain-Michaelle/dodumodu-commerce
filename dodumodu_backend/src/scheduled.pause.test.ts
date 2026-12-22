// The Worker's scheduled run: a pause ends it after one KV read, with NO database or payment work; a broken switch still runs the jobs.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "./index";
import { PAUSE_KEY } from "./services/backgroundJobsService";

function run(kv: { get: (k: string) => Promise<string | null> }) {
  const waits: Array<Promise<unknown>> = [];
  const env = { RATE_LIMIT_KV: kv, ENVIRONMENT: "production", RECONCILE_CRON_SECRET: "" , DATABASE_URL: "postgresql://u:p@127.0.0.1:1/none" } as never;
  worker.scheduled({}, env, { waitUntil: (p) => { waits.push(p); } });
  return Promise.all(waits);
}

test("paused: the run logs a skip and does nothing else", async () => {
  const logs: string[] = [];
  const info = console.info; const warn = console.warn;
  console.info = (m: string) => { logs.push(String(m)); };
  console.warn = (m: string) => { logs.push("WARN " + String(m)); };
  try {
    await run({ get: async (k) => (k === PAUSE_KEY ? JSON.stringify({ until: null, pausedBy: "a", pausedAt: "2026-12-21T00:00:00Z" }) : null) });
  } finally { console.info = info; console.warn = warn; }
  assert.deepEqual(logs, [JSON.stringify({ event: "background_jobs_paused_skip" })], "no payment-jobs warning: that job never started");
});

test("a switch that cannot be read runs the jobs (the payment job logs that it is not configured here)", async () => {
  const logs: string[] = [];
  const warn = console.warn; const info = console.info; const err = console.error;
  console.warn = (m: string) => { logs.push(String(m)); };
  console.info = () => {}; console.error = () => {};
  try { await run({ get: async () => { throw new Error("kv down"); } }); } finally { console.warn = warn; console.info = info; console.error = err; }
  assert.ok(logs.some((l) => l.includes("payment_jobs_cron_skipped")), logs.join("|"));
});

test("idle: a settled version with no customer activity ends the run before any payment or database work", async () => {
  const logs: string[] = [];
  const info = console.info; const warn = console.warn;
  console.info = (m: string) => { logs.push(String(m)); }; console.warn = (m: string) => { logs.push("WARN " + String(m)); };
  const waits: Array<Promise<unknown>> = [];
  // 10:20 UTC is outside every heartbeat window; this test only holds if it is not, so pin the clock.
  const realNow = Date.now; Date.now = () => Date.UTC(2026, 11, 21, 10, 20);
  try {
    const env = { RATE_LIMIT_KV: { get: async (k: string) => (k === "ops:rebuild-settled:v1" ? "1" : null) }, CF_VERSION_METADATA: { id: "v1" }, ENVIRONMENT: "production", RECONCILE_CRON_SECRET: "x", DATABASE_URL: "postgresql://u:p@127.0.0.1:1/none" } as never;
    worker.scheduled({}, env, { waitUntil: (p) => { waits.push(p); } });
    await Promise.all(waits);
  } finally { console.info = info; console.warn = warn; Date.now = realNow; }
  assert.deepEqual(logs, [JSON.stringify({ event: "background_jobs_idle_skip" })]);
});
