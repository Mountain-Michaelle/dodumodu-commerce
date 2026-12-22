// Settings -> Background jobs: shows the state in words, pauses for a chosen time or until resumed, and resumes.
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";

const dom = new JSDOM("<!doctype html><html><body><main id=content></main></body></html>", { url: "http://localhost/admin/", pretendToBeVisual: true });
globalThis.window = dom.window; globalThis.document = dom.window.document;
for (const k of ["HTMLElement", "Node", "Event"]) globalThis[k] = dom.window[k];
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });

let state = { paused: false, until: null, pausedBy: "", pausedAt: null };
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const json = (o) => new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } });
  if (init.method === "PUT") {
    const body = JSON.parse(init.body); calls.push(body);
    state = body.paused ? { paused: true, until: body.hours ? "2099-01-01T00:00:00Z" : null, pausedBy: "mike@dodumo.com", pausedAt: "2026-12-21T00:00:00Z" } : { paused: false, until: null, pausedBy: "", pausedAt: null };
    return json({ backgroundJobs: state });
  }
  return json({ backgroundJobs: state });
};

const { backgroundJobsView } = await import("../shared/scripts/admin/views/settings.js");
backgroundJobsView({ shell: { content: document.getElementById("content") } }).start();
const settle = () => new Promise((r) => setTimeout(r, 60));
await settle();
const text = () => document.getElementById("content").textContent;
const button = (label) => [...document.querySelectorAll("button")].find((b) => b.textContent === label);

assert.match(text(), /Running/); assert.match(text(), /Runs every 15 minutes/);
assert.match(text(), /new orders and payments still work/i, "the consequence is stated before the button");
const select = document.querySelector("select[name=hours]");
assert.deepEqual([...select.options].map((o) => o.value), ["24", "72", "168", ""]);
assert.equal(select.value, "72", "3 days is the default");

button("Pause background jobs").click(); await settle();
assert.deepEqual(calls[0], { paused: true, hours: 72 });
assert.match(text(), /Paused/); assert.match(text(), /Resumes by itself/); assert.match(text(), /mike@dodumo.com/);
assert.ok(button("Resume now") && !button("Pause background jobs"));

button("Resume now").click(); await settle();
assert.deepEqual(calls[1], { paused: false });
assert.match(text(), /Running/);

document.querySelector("select[name=hours]").value = "";
button("Pause background jobs").click(); await settle();
assert.deepEqual(calls[2], { paused: true, hours: null });
assert.match(text(), /Stays paused until you turn it back on/);
console.log("PASS background jobs UI");
process.exit(0);
