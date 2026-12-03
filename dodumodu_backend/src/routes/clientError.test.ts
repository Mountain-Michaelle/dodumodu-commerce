import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { clientErrorRoute } from "./clientError";

const app = new Hono();
app.route("/", clientErrorRoute);
const env = { SITE_URL: "https://shop.example.com", ALLOWED_ORIGINS: "https://shop.example.com" };

/** Captures what the Worker would write to its logs (the only place a report may go). */
async function capture<T>(fn: () => Promise<T>): Promise<{ result: T; lines: string[] }> {
  const lines: string[] = [];
  const saved = { warn: console.warn, error: console.error, log: console.log };
  console.warn = console.error = console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try { return { result: await fn(), lines }; } finally { Object.assign(console, saved); }
}
const post = async (body: unknown, headers: Record<string, string> = {}) =>
  app.request("/client-error", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "text/plain", ...headers } }, env);
let n = 0;
const visitor = () => ({ "cf-connecting-ip": `203.0.113.${(n++ % 250) + 1}`, "user-agent": `test-agent-${n}` }); // each test is its own visitor
const good = { kind: "error", message: "x is not a function", file: "site.abc.min.js", line: 12, col: 3, path: "/glow-serum/", build: "b1", ref: "pub_a", trail: "10 first-selection" };

test("a valid report is logged (scrubbed) and answered with an empty 204", async () => {
  const { result, lines } = await capture(() => post({ ...good, message: "failed for ada@example.com token abcdefabcdefabcdefabcdefabcdefabcdefabcdef" }, visitor()));
  assert.equal(result.status, 204);
  assert.equal(await result.text(), "", "no body: nothing to learn from the answer");
  const log = lines.join("\n");
  assert.match(log, /client_error/);
  assert.ok(!/ada@example\.com/.test(log), "emails are scrubbed from the log");
  assert.ok(!/abcdefabcdefabcdef/.test(log), "long tokens are scrubbed from the log");
  assert.ok(!/203\.0\.113/.test(log), "no IP address is logged");
});

test("every refusal looks the same as success (204) and logs nothing", async () => {
  const cases: Array<[string, () => Promise<Response>]> = [
    ["not JSON", () => post("not json", visitor())],
    ["unknown key (strict schema)", () => post({ ...good, formValues: { phone: "0801" } }, visitor())],
    ["bad kind", () => post({ ...good, kind: "other" }, visitor())],
    ["message too long", () => post({ ...good, message: "x".repeat(201) }, visitor())],
    ["body over 2 KB", () => post({ ...good, trail: "t".repeat(3000) }, visitor())],
    ["a foreign Origin", () => post(good, { ...visitor(), origin: "https://evil.example" })],
  ];
  for (const [name, run] of cases) {
    const { result, lines } = await capture(run);
    assert.equal(result.status, 204, name);
    assert.equal(await result.text(), "", name);
    assert.equal(lines.filter((l) => /client_error/.test(l)).length, 0, `${name}: nothing logged`);
  }
});

test("an allowed Origin (the site itself) is accepted", async () => {
  const { result, lines } = await capture(() => post(good, { ...visitor(), origin: "https://shop.example.com" }));
  assert.equal(result.status, 204);
  assert.equal(lines.filter((l) => /client_error/.test(l)).length, 1);
});

test("one visitor cannot flood the logs: only the first 6 a minute are kept", async () => {
  const same = visitor();
  const { lines } = await capture(async () => { for (let i = 0; i < 20; i++) await post({ ...good, message: `m${i}` }, same); });
  assert.equal(lines.filter((l) => /client_error/.test(l)).length, 6);
});

test("GET is not a way in", async () => {
  assert.notEqual((await app.request("/client-error", { method: "GET" }, env)).status, 204);
});
