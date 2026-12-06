// Fake Cloudflare KV request monitor: a KV binding that counts every operation, driven through the REAL composed Worker app with
// realistic traffic (admin console + build-status polling, Pay now polling, callbacks, orders, warm-up, timing reports).
// Before the rate limiters moved to instance memory this traffic cost 1 KV read + 1 write per admin / payment-status / callback request
// (1,000 writes a day is the free plan's whole allowance). It must now cost none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { app } from "../app";
import { DEFAULT_ADMIN_BASE_PATH } from "../config/adminBase";

const ops = { get: 0, put: 0, delete: 0, list: 0 };
const kv = { get: async () => { ops.get++; return null; }, put: async () => { ops.put++; }, delete: async () => { ops.delete++; }, list: async () => { ops.list++; return { keys: [] }; } };
const env: any = {
  DATABASE_URL: "fake://kv-monitor", ENVIRONMENT: "sandbox", ADMIN_BASE_PATH: DEFAULT_ADMIN_BASE_PATH, R2_BUCKET_NAME: "b",
  RATE_LIMIT_API_PER_MINUTE: "20", RATE_LIMIT_ADMIN_PER_MINUTE: "600", RATE_LIMIT_ADMIN_WRITES_PER_MINUTE: "60", RATE_LIMIT_KV: kv,
  ANALYTICS_IP_HMAC_SECRET: "", ANALYTICS_IP_HMAC_VERSION: "1", ANALYTICS_WARMUP_ENABLED: "false", SITE_URL: "https://shop.example.com", ALLOWED_ORIGINS: "https://shop.example.com",
};
async function run(label: string, n: number, make: (i: number) => [string, RequestInit]) {
  const before = { ...ops };
  for (let i = 0; i < n; i++) { const [p, init] = make(i); try { await app.request(p, init, env); } catch { /* downstream (no DB here) may fail; the KV ops happen before */ } }
  const d = { get: ops.get - before.get, put: ops.put - before.put };
  assert.equal(d.get + d.put, 0, `${label}: ${d.get} KV reads and ${d.put} KV writes (must be none)`);
}
const ip = (i: number) => ({ "cf-connecting-ip": `203.0.${(i >> 8) & 255}.${i & 255}` });
test("no request path of the Worker touches KV (the quota that ran out)", async () => {
  const quiet = console.error; console.error = () => {}; // the no-database errors downstream are expected here; only KV is measured
  try {
  const base = DEFAULT_ADMIN_BASE_PATH;
  const admin = { "cf-access-authenticated-user-email": "owner@example.com" };
  await run("Admin: open the console + browse (30 requests)", 30, (i) => [`${base}/orders?page=${i}`, { headers: admin }]);
  await run("Admin: build-status panel polled every 3 s for 2 min (40 polls)", 40, () => [`${base}/products/1/status`, { headers: admin }]);
  await run("Admin: 10 saves / publishes (writes)", 10, () => [`${base}/products/1`, { method: "PATCH", headers: { ...admin, "content-type": "application/json" }, body: "{}" }]);
  await run("100 Pay now customers x 8 payment-status polls", 800, (i) => [`/payment-status/ref${i % 100}`, { headers: ip(i % 100) }]);
  await run("100 Paystack callbacks", 100, (i) => [`/paystack/callback?reference=r${i}`, { headers: ip(i) }]);
  await run("1,000 order submissions", 1000, (i) => ["/create-order", { method: "POST", headers: { ...ip(i), "content-type": "application/json" }, body: "{}" }]);
  await run("1,000 warm-up /health requests", 1000, (i) => ["/health", { headers: ip(i) }]);
  await run("200 order-timing reports", 200, (i) => ["/order-timing", { method: "POST", headers: { ...ip(i), "content-type": "text/plain" }, body: "{}" }]);
  } finally { console.error = quiet; }
  assert.deepEqual(ops, { get: 0, put: 0, delete: 0, list: 0 }, "not one KV operation of any kind");
});
