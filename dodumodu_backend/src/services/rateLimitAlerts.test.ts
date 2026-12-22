import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { reportRateLimited, resetRateLimitAlerts, COOLDOWN_MS, MAX_MAILS_PER_HOUR, type RateLimitEvent } from "./rateLimitAlerts";
import { apiRateLimit, adminWriteRateLimit, adminRateLimit } from "../middleware/rateLimit";

type Mail = { from: string; to: string; subject: string; text: string; html: string };
let mails: Mail[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  mails = []; resetRateLimitAlerts();
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => { mails.push(JSON.parse(String(init?.body))); return new Response("{}", { status: 200 }); }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

const kv = () => { const m = new Map<string, string>(); return { m, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } }; };
const env = (extra: Record<string, unknown> = {}) => ({
  RESEND_API_KEY: "re_test", AUTH_FROM_EMAIL: "Dodumo Login <login@dodumo.com>", ALERTS_FROM_EMAIL: "Dodumo Alerts <alerts@dodumo.com>",
  RATE_LIMIT_ALERT_EMAIL: "boss@example.com", RATE_LIMIT_KV: kv(), DATABASE_URL: "postgresql://u:p@127.0.0.1:1/none",
  RATE_LIMIT_API_PER_MINUTE: "2", RATE_LIMIT_ADMIN_PER_MINUTE: "2", RATE_LIMIT_ADMIN_WRITES_PER_MINUTE: "1", ...extra,
}) as never;
const UA = "Mozilla/5.0 (Linux; Android 13; SM-A135F) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
const ev = (o: Partial<RateLimitEvent> = {}): RateLimitEvent => ({ kind: "api", reason: "More than 2 requests in a minute from one IP address.", ip: "102.89.1.5", userAgent: UA, country: "NG", method: "GET", path: "/page-data/x", ray: "abc123-LOS", ...o });
const T0 = Date.UTC(2026, 11, 21, 14, 5, 9);

test("the email carries reason, time (Lagos and UTC), IP, browser, request and the sender is the alerts address", async () => {
  assert.equal(await reportRateLimited(env(), ev(), T0), "sent");
  assert.equal(mails.length, 1);
  const m = mails[0];
  assert.equal(m.to, "boss@example.com");
  assert.equal(m.from, "Dodumo Alerts <alerts@dodumo.com>");
  assert.match(m.subject, /^Rate limit reached: Public API limit · 102\.89\.1\.5/);
  for (const part of ["More than 2 requests in a minute", "2026-12-21 15:05:09 WAT (Lagos)", "2026-12-21 14:05:09 UTC", "102.89.1.5 (NG)", "Chrome 120", "GET /page-data/x", "SM-A135F", "abc123-LOS"]) {
    assert.ok(m.text.includes(part), `text has ${part}`);
    assert.ok(m.html.includes(part.replace(/&/g, "&amp;")), `html has ${part}`);
  }
});
test("a flood from one source is ONE email now, and the next notice (after the cooldown) reports how many were refused", async () => {
  const e = env();
  const store = (e as unknown as { RATE_LIMIT_KV: { m: Map<string, string> } }).RATE_LIMIT_KV.m;
  assert.equal(await reportRateLimited(e, ev(), T0), "sent");
  for (let i = 1; i <= 50; i++) assert.equal(await reportRateLimited(e, ev(), T0 + i * 1000), "counted");
  assert.equal(mails.length, 1);
  store.clear();                                            // KV expires the marker after the cooldown (the fake does not keep time)
  assert.equal(await reportRateLimited(e, ev(), T0 + COOLDOWN_MS + 1000), "sent");
  assert.equal(mails.length, 2);
  assert.match(mails[1].text, /Refused: 51 requests since the last notice/);
});
test("different sources are separate notices; another instance's KV marker prevents a duplicate", async () => {
  const e = env();
  await reportRateLimited(e, ev(), T0);
  await reportRateLimited(e, ev({ ip: "102.89.9.9" }), T0);
  await reportRateLimited(e, ev({ kind: "admin_write", who: "ops@dodumo.com" }), T0);
  assert.equal(mails.length, 3);
  resetRateLimitAlerts();                                   // a second Worker instance: empty memory, same KV
  assert.equal(await reportRateLimited(e, ev(), T0 + 1000), "counted");
  assert.equal(mails.length, 3);
});
test("a hard ceiling per hour whatever the sources", async () => {
  const e = env();
  for (let i = 0; i < MAX_MAILS_PER_HOUR + 8; i++) await reportRateLimited(e, ev({ ip: `10.0.0.${i}` }), T0 + i);
  assert.equal(mails.length, MAX_MAILS_PER_HOUR);
});
test("off switch, no Resend key and no recipient all send nothing and never throw", async () => {
  assert.equal(await reportRateLimited(env({ RL_ALERT_MODE: "off" }), ev(), T0), "skipped");
  assert.equal(await reportRateLimited(env({ RESEND_API_KEY: "" }), ev(), T0), "skipped");
  assert.equal(await reportRateLimited(env({ RATE_LIMIT_ALERT_EMAIL: "" }), ev(), T0), "skipped");   // no DB here: no admins found
  assert.equal(mails.length, 0);
});
test("a failing provider is reported as failed, not thrown", async () => {
  globalThis.fetch = (async () => new Response("no", { status: 500 })) as typeof fetch;
  assert.equal(await reportRateLimited(env(), ev(), T0), "failed");
});
test("hostile header values are cleaned and escaped in the html", async () => {
  await reportRateLimited(env(), ev({ userAgent: "<script>alert(1)</script>\r\nBcc: x@y.z", path: "/a\nb" }), T0);
  assert.ok(!mails[0].html.includes("<script>"));
  assert.ok(!/\r|\n.*Bcc/.test(mails[0].subject));
});

// ---- end to end through the real middleware: the 429 is unchanged and exactly one email goes out
function app(e: never) {
  const a = new Hono();
  a.use("/api/*", apiRateLimit); a.get("/api/x", (c) => c.text("ok"));
  a.use("/admin/*", adminRateLimit); a.use("/admin/*", adminWriteRateLimit); a.post("/admin/save", (c) => c.text("ok")); a.get("/admin/list", (c) => c.text("ok"));
  const call = async (path: string, method = "GET", h: Record<string, string> = {}) => {
    const waits: Promise<unknown>[] = [];
    const res = await a.fetch(new Request("https://x.test" + path, { method, headers: { "user-agent": UA, "cf-connecting-ip": "102.89.1.5", "cf-ipcountry": "NG", ...h } }), e, { waitUntil: (p: Promise<unknown>) => { waits.push(p); }, passThroughOnException() {} } as never);
    await Promise.all(waits); return res;
  };
  return call;
}
test("public API limit: requests over the limit get 429 as before, and the admin gets one email with the facts", async () => {
  const call = app(env());
  assert.equal((await call("/api/x")).status, 200); assert.equal((await call("/api/x")).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await call("/api/x")).status, 429);
  assert.equal(mails.length, 1);
  assert.match(mails[0].text, /Public API limit/); assert.match(mails[0].text, /102\.89\.1\.5 \(NG\)/); assert.match(mails[0].text, /Chrome 120/); assert.match(mails[0].text, /GET \/api\/x/);
});
test("admin write limit: mails the operator's address, separate from the read limit", async () => {
  const call = app(env());
  const h = { "cf-access-authenticated-user-email": "ops@dodumo.com" };
  assert.equal((await call("/admin/save", "POST", h)).status, 200);
  assert.equal((await call("/admin/save", "POST", h)).status, 429);
  assert.equal(mails.length, 1);
  assert.match(mails[0].subject, /Admin console: too many changes · ops@dodumo\.com/);
  assert.match(mails[0].text, /Who \/ account: ops@dodumo\.com/);
});
