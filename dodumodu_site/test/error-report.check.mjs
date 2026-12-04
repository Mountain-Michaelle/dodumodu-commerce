// The silent client error reporter (shared/scripts/errorReport.js): what it sends, what it refuses to send, and that it says nothing
// in the browser. Run against a fake browser; the server half is tested in dodumodu_backend/src/routes/clientError.test.ts.
import assert from "node:assert/strict";

const beacons = [];
const consoleCalls = [];
for (const k of ["log", "warn", "error", "info", "debug"]) console[k] = (...a) => { consoleCalls.push(a); };
const winListeners = {};
globalThis.window = { API_BASE: "", addEventListener(ev, fn) { (winListeners[ev] ||= []).push(fn); } };
globalThis.location = { href: "https://shop.example.com/glow-serum/", origin: "https://shop.example.com", host: "shop.example.com", pathname: "/glow-serum/" };
globalThis.document = { querySelector: (sel) => ({ 'meta[name="storefront-build-id"]': { content: "b123" }, 'meta[name="storefront-publish-id"]': { content: "pub_abc" } })[sel] || null };
globalThis.Blob = class { constructor(parts, opts) { this.text = parts.join(""); this.type = opts.type; } };
Object.defineProperty(globalThis, "navigator", { value: { sendBeacon: (url, blob) => { beacons.push({ url, body: JSON.parse(blob.text), type: blob.type }); return true; } }, configurable: true, writable: true });
globalThis.fetch = () => { throw new Error("fetch must not be needed when sendBeacon works"); };

const { installErrorReporter, reportClientError } = await import("../shared/scripts/errorReport.js");
const fire = (ev, e) => (winListeners[ev] || []).forEach((fn) => fn(e));
installErrorReporter(() => "12 first-selection; 40 token");

// 1. An error from our own script is reported, scrubbed, with where it came from.
fire("error", { filename: "https://shop.example.com/site.abc.min.js?v=1", lineno: 12, colno: 34, error: new Error("boom for ada@example.com at https://x.test/a?token=SECRET phone 08012345678") });
assert.equal(beacons.length, 1);
const r = beacons[0];
assert.equal(r.url, "/client-error");
assert.equal(r.type, "text/plain", "a simple request: no preflight");
assert.equal(r.body.kind, "error");
assert.equal(r.body.file, "site.abc.min.js", "file name only, no query string");
assert.equal(r.body.line, 12);
assert.ok(!/ada@example|SECRET|08012345678|https?:/.test(JSON.stringify(r.body)), "emails, links, tokens and phone numbers are scrubbed before leaving the page");
assert.equal(r.body.path, "/glow-serum/");
assert.equal(r.body.build, "b123");
assert.equal(r.body.trail, "12 first-selection; 40 token");

// 2. Not ours: a cross-origin script's withheld error, an extension, Cloudflare's own script. Nothing is sent.
fire("error", { filename: "", lineno: 0, colno: 0, message: "Script error." });
fire("error", { filename: "chrome-extension://abc/content.js", error: new Error("ext") });
fire("error", { filename: "https://challenges.cloudflare.com/turnstile/v0/api.js", error: new Error("cf") });
fire("unhandledrejection", { reason: new Error("no stack of ours") });
assert.equal(beacons.length, 1, "only this site's own errors are reported");

// 3. A rejection whose stack names our script IS ours.
const rej = new Error("late failure"); rej.stack = "Error: late failure\n    at x (https://shop.example.com/site.abc.min.js:1:2)";
fire("unhandledrejection", { reason: rej });
assert.equal(beacons.length, 2);
assert.equal(beacons[1].body.kind, "promise");

// 4. The same message is sent once; and never more than 3 per page view, however many errors there are.
fire("error", { filename: "https://shop.example.com/site.abc.min.js", error: new Error("boom for ada@example.com at https://x.test/a?token=SECRET phone 08012345678") });
assert.equal(beacons.length, 2, "a repeat of the same error is not sent again");
reportClientError("stage", new Error("third"), { stage: "review", critical: false });
for (let i = 0; i < 20; i++) reportClientError("stage", new Error("flood " + i), { stage: "s" + i });
assert.equal(beacons.length, 3, "capped at 3 per page view");
assert.equal(beacons[2].body.stage, "review");

// 5. Without sendBeacon it falls back to a background fetch, and a failing send never throws.
delete navigator.sendBeacon;
let fetched = null;
globalThis.fetch = (url, init) => { fetched = { url, init }; return Promise.reject(new Error("offline")); };
// (cap already reached on this page view, so use a fresh module instance)
const fresh = await import("../shared/scripts/errorReport.js?fresh");
fresh.reportClientError("error", new Error("needs fetch"));
assert.ok(fetched && fetched.init.keepalive === true && fetched.init.method === "POST");
await new Promise((res) => setTimeout(res, 10)); // the rejected fetch must be swallowed (a throw here would crash the process)

// 6. Nothing, at any point, was written to the console.
assert.equal(consoleCalls.length, 0, "the reporter never writes to the browser console");
process.stdout.write("PASS  error reporter: own errors only, scrubbed, de-duplicated, capped at 3, beacon first, silent in the console\n");
