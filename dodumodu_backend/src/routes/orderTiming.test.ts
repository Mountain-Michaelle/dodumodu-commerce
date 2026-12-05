import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { orderTimingRoute } from "./orderTiming";

const app = new Hono();
app.route("/", orderTimingRoute);
const env = { SITE_URL: "https://shop.example.com", ALLOWED_ORIGINS: "https://shop.example.com" }; // no DATABASE_URL: a valid report's insert fails and is swallowed
let n = 0;
const visitor = () => ({ "cf-connecting-ip": `198.51.100.${(n++ % 250) + 1}`, "user-agent": `t-${n}` });
const post = (body: unknown, headers: Record<string, string> = {}) =>
  app.request("/order-timing", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "text/plain", ...visitor(), ...headers } }, env);
const good = { ref: "DM-1234", attempts: 1, connect: 0, ttfb: 220, total: 240, server: 40, pay: "cod", net: "3g" };

const quiet = async <T>(fn: () => T | Promise<T>) => { const w = console.warn, e = console.error, l = console.log; console.warn = console.error = console.log = () => {}; try { return await fn(); } finally { Object.assign(console, { warn: w, error: e, log: l }); } };

test("every answer is an empty 204: valid, invalid, oversized, foreign origin, garbage", async () => {
  for (const [name, res] of [
    ["valid", await quiet(() => post(good))],
    ["unknown key (customer data)", await post({ ...good, phone: "08012345678" })],
    ["bad reference", await post({ ...good, ref: "a b;drop" })],
    ["negative number", await post({ ...good, ttfb: -1 })],
    ["not json", await post("nope")],
    ["too big", await post("x".repeat(5000))],
    ["foreign origin", await post(good, { origin: "https://evil.example" })],
  ] as const) {
    assert.equal(res.status, 204, name);
    assert.equal(await res.text(), "", `${name}: nothing to learn from the answer`);
  }
});

test("rate limited per visitor, still 204", async () => {
  const same = { "cf-connecting-ip": "198.51.100.250", "user-agent": "one-visitor" };
  for (let i = 0; i < 8; i++) assert.equal((await quiet(() => app.request("/order-timing", { method: "POST", body: JSON.stringify(good), headers: { "content-type": "text/plain", ...same } }, env))).status, 204);
});
