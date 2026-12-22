// Users screen: an account an admin created but nobody redeemed shows as Invited / Invite expired, and its detail offers Refresh and Delete.
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";

const dom = new JSDOM("<!doctype html><html><body><main id=content></main></body></html>", { url: "http://localhost/admin/", pretendToBeVisual: true });
for (const k of ["window", "document"]) globalThis[k] = dom.window[k === "window" ? "window" : "document"];
for (const k of ["HTMLElement", "Node", "Event", "CustomEvent", "FormData", "File", "URLSearchParams"]) globalThis[k] = dom.window[k] || globalThis[k];
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
globalThis.getComputedStyle = dom.window.getComputedStyle;
globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0);

const base = { username: "x", firstName: "", lastName: "", role: "mono", isStaff: true, isSuperuser: false, lastLogin: null, dateJoined: "2026-11-09T00:00:00Z", permsVersion: 1, permCount: 0 };
const users = [
  { ...base, id: "u1", email: "live@example.com", isActive: true, enrolled: true, pending: false, expired: false, enrollUntil: null, lastLogin: "2026-12-20T00:00:00Z" },
  { ...base, id: "u2", email: "lapsed@example.com", isActive: false, enrolled: false, pending: true, expired: true, enrollUntil: "2026-11-12T06:56:03Z" },
  { ...base, id: "u3", email: "waiting@example.com", isActive: true, enrolled: false, pending: true, expired: false, enrollUntil: "2026-12-25T06:56:03Z" },
];
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace(/^.*\/admin-v2/, "");
  calls.push([init.method || "GET", path]);
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
  const m = /^\/users\/(u\d)$/.exec(path);
  if ((init.method || "GET") === "GET" && m) return json({ user: users.find((u) => u.id === m[1]), grants: [], history: [] });
  if ((init.method || "GET") === "GET" && path.startsWith("/users")) return json({ users, total: 3 });
  return json({ ok: true });
};

const { usersView } = await import("../shared/scripts/admin/views/users.js");
const shell = { toolbar: document.createElement("div"), content: document.getElementById("content") };
usersView({ shell, identity: { role: "admin" } }).start();
const settle = () => new Promise((r) => setTimeout(r, 400));
await settle();

const badges = [...document.querySelectorAll("tbody .badge")].map((b) => b.textContent);
assert.ok(badges.includes("Active") && badges.includes("Invite expired") && badges.includes("Invited"), badges.join("|"));
assert.ok(!badges.includes("Inactive"), "a never-signed-in account is not called plain Inactive");

const rowFor = (email) => [...document.querySelectorAll("tbody tr")].find((r) => r.textContent.includes(email));
rowFor("lapsed@example.com").click();
await settle();
const buttons = () => [...document.querySelectorAll("body > *:not(main) button")].map((b) => b.textContent);
assert.ok(buttons().includes("Refresh invitation"), buttons().join("|"));
assert.ok(buttons().includes("Delete user"));
assert.ok(document.body.textContent.includes("Invite expired: has not signed in"));
assert.ok(document.body.textContent.includes("(passed)"));
assert.ok(document.body.textContent.includes("Sign-up open until"));
console.log("PASS  users screen: pending accounts are labelled and can be refreshed or deleted");

// a live user gets neither button
for (const btn of [...document.querySelectorAll("button")].filter((x) => x.textContent === "Delete user")) {
  let root = btn; while (root.parentElement && root.parentElement !== document.body) root = root.parentElement; root.remove();
}
await settle();
rowFor("live@example.com")?.click();
await settle();
assert.ok(!buttons().includes("Delete user") && !buttons().includes("Refresh invitation"), "only never-signed-in accounts can be deleted or refreshed");
console.log("PASS  users screen: a user who has signed in cannot be deleted from here");
