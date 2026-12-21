// The Media page: tick images, protect them or leave them open, and see the padlock on protected ones. Drives the real view in a DOM.
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";

const dom = new JSDOM("<!doctype html><html><body><main id=content></main></body></html>", { url: "http://localhost/admin/", pretendToBeVisual: true });
for (const k of ["window", "document"]) globalThis[k] = dom.window[k === "window" ? "window" : "document"];
for (const k of ["HTMLElement", "Node", "Event", "CustomEvent", "FormData", "File", "URLSearchParams"]) globalThis[k] = dom.window[k] || globalThis[k];
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.getComputedStyle = dom.window.getComputedStyle;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);

const rows = [
  { id: 1, r2Key: "uploads/a.webp", contentType: "image/webp", byteSize: 1000, width: 10, height: 10, isProtected: true, inUse: false, usedBy: [], createdAt: "2026-12-01T00:00:00Z" },
  { id: 2, r2Key: "uploads/b.webp", contentType: "image/webp", byteSize: 1000, width: 10, height: 10, isProtected: false, inUse: false, usedBy: [], createdAt: "2026-12-01T00:00:00Z" },
  { id: 3, r2Key: "uploads/c.webp", contentType: "image/webp", byteSize: 1000, width: 10, height: 10, isProtected: false, inUse: false, usedBy: [], createdAt: "2026-12-01T00:00:00Z" },
];
const sent = [];
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace(/^.*\/admin/, "");
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
  if (init.method === "PUT") {
    const form = init.formData || init.body;
    sent.push([path, form && typeof form.get === "function" ? form.get("protected") : null]);
    return json({ stored: true });
  }
  if (path.startsWith("/media")) return json({ media: rows, page: { page: 1, pageSize: 50, total: 3, totalPages: 1 } });
  return json({});
};

const { mediaView } = await import("../shared/scripts/admin/views/media.js");
const shell = { content: document.getElementById("content") };
mediaView({ shell, identity: { permissions: ["media:write"] } }).start();
const settle = () => new Promise((r) => setTimeout(r, 80));
await settle();

const badges = () => [...document.querySelectorAll(".lock-badge")];
assert.equal(badges().length, 1, "only the protected image carries the padlock");
assert.ok(badges()[0].querySelector("svg.lock-icon"), "the badge is an SVG padlock");
assert.equal(badges()[0].querySelector("svg").getAttribute("aria-hidden"), "true");
const chips = [...document.querySelectorAll(".protect-chip")].map((c) => c.textContent);
assert.deepEqual(chips, ["Protected", "Open", "Open"], "words say the same thing the badge does");

const boxes = () => [...document.querySelectorAll("input[data-select-id]")];
assert.equal(boxes().length, 3, "every row can be ticked");
assert.match(document.querySelector(".select-bar").textContent, /Tick images/);
assert.ok(![...document.querySelectorAll(".select-bar button")].some((b) => /Protect selected/.test(b.textContent)), "no bulk buttons until something is ticked");

boxes()[1].checked = true; boxes()[1].dispatchEvent(new dom.window.Event("change"));
boxes()[2].checked = true; boxes()[2].dispatchEvent(new dom.window.Event("change"));
const bar = () => document.querySelector(".select-bar");
assert.match(bar().textContent, /2 selected/);
const labels = () => [...bar().querySelectorAll("button")].map((b) => b.textContent);
assert.ok(labels().includes("Protect selected") && labels().includes("Leave selected open") && labels().includes("Clear"), labels().join("|"));

[...bar().querySelectorAll("button")].find((b) => b.textContent === "Clear").click();
assert.match(bar().textContent, /Tick images/, "Clear empties the selection");
assert.ok(boxes().every((b) => !b.checked), "and unticks the boxes");

// Select this page, then leave open: the server is asked once per image, protected=false, and never sent a watermark.
[...bar().querySelectorAll("button")].find((b) => b.textContent === "Select this page").click();
assert.match(bar().textContent, /3 selected/);
[...bar().querySelectorAll("button")].find((b) => b.textContent === "Leave selected open").click();
await settle();
[...document.querySelectorAll("dialog button, [role=dialog] button, .modal button")].find((b) => b.textContent === "Leave open")?.click();
await settle();
assert.deepEqual(sent.map((s) => s[0]), ["/media/1/protection", "/media/2/protection", "/media/3/protection"]);
assert.ok(sent.every((s) => s[1] === "false"), "leaving open sends protected=false");

// Without media:write there is nothing to tick and no bar.
document.getElementById("content").replaceChildren();
mediaView({ shell, identity: { permissions: ["media:read"] } }).start();
await settle();
assert.equal(document.querySelectorAll("input[data-select-id]").length, 0, "a read-only admin gets no checkboxes");
assert.equal(document.querySelector(".select-bar"), null);
console.log("PASS media protection UI");
process.exit(0);
