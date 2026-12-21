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

// Every image has a live link (preview and key) that opens its public address in a new tab, past the browser's cached copy.
const links = [...document.querySelectorAll("a.thumb-link, a.cell-link")];
assert.equal(links.length, 6, "a preview link and a key link for each of the 3 images");
assert.ok(links.every((a) => a.target === "_blank" && /noopener/.test(a.rel) && /\/uploads\/[a-z]\.webp\?view=1$/.test(a.getAttribute("href"))), links.map((a) => a.href).join(" "));

const boxes = () => [...document.querySelectorAll("input[data-select-id]")];
assert.equal(boxes().length, 3, "every row can be ticked");
assert.equal(document.querySelector(".select-bar").hidden, true, "the action bar is hidden until something is ticked");
assert.equal(document.querySelectorAll(".select-bar button").length, 0);
assert.ok(document.querySelector("th input[data-select-all]"), "the heading has a select-all checkbox");
assert.ok([...document.querySelectorAll("button")].every((b) => !/\bbtn\b/.test(b.className)), "buttons use the admin's own button classes");

boxes()[1].checked = true; boxes()[1].dispatchEvent(new dom.window.Event("change"));
boxes()[2].checked = true; boxes()[2].dispatchEvent(new dom.window.Event("change"));
const bar = () => document.querySelector(".select-bar");
assert.match(bar().textContent, /2 selected/);
const labels = () => [...bar().querySelectorAll("button")].map((b) => b.textContent);
assert.equal(bar().hidden, false);
assert.deepEqual(labels(), ["Protect", "Leave open", "Clear"]);
assert.ok(boxes()[1].closest("tr").classList.contains("is-selected") && !boxes()[0].closest("tr").classList.contains("is-selected"), "ticked rows are highlighted");
const all = () => document.querySelector("th input[data-select-all]");
assert.equal(all().indeterminate, true, "some of the page ticked shows the mixed state");

[...bar().querySelectorAll("button")].find((b) => b.textContent === "Clear").click();
assert.equal(bar().hidden, true, "Clear empties the selection and hides the bar");
assert.ok(boxes().every((b) => !b.checked), "and unticks the boxes");

// Select this page, then leave open: the server is asked once per image, protected=false, and never sent a watermark.
all().checked = true; all().dispatchEvent(new dom.window.Event("change"));
assert.match(bar().textContent, /3 selected/);
assert.equal(all().indeterminate, false);
[...bar().querySelectorAll("button")].find((b) => b.textContent === "Leave open").click();
await settle();
[...document.querySelectorAll("dialog button, [role=dialog] button, .modal button")].find((b) => b.textContent === "Leave open")?.click();
await settle();
assert.equal(bar().hidden, true, "after the change the selection is empty");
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
