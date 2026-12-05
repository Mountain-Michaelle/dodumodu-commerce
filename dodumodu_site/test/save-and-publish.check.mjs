// The page-content editor used to offer only "Save draft" while telling the admin nothing reaches customers until they publish.
// "Save & publish" now saves the draft and then opens the publish flow. Drives the real editor in jsdom with a stubbed API.
//   node test/save-and-publish.check.mjs
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><body></body>", { url: "https://admin.example.test/" });
for (const k of ["document", "window", "Node", "HTMLElement", "FormData", "Event", "MouseEvent", "KeyboardEvent", "HTMLInputElement"]) {
  try { Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true }); } catch { /* read-only global */ }
}
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  const path = String(url).replace(/^.*\/(?=products)/, "");
  calls.push(`${init.method || "GET"} ${path}`);
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  if ((init.method || "GET") === "GET") return json({ page: { summaryHtml: "", benefits: [], howToUse: [], faq: [], sectionTitles: {}, trustBadges: [], ratingValue: "4.8", ratingCount: 10, heroAlt: "", deliveryBadge: "", storefront: {} } });
  return json({ ok: true });
};
const { openPageContentEditor } = await import("../shared/scripts/admin/views/pageContent.js");

let failures = 0;
const ok = (label, cond, detail = "") => { if (!cond) failures++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}${cond ? "" : "  " + detail}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const labels = () => [...document.querySelectorAll(".save-bar button")].map((b) => b.textContent);
const product = { id: 1, name: "Radiance Glow Serum" };

// 1. Without a publish handler: only Save draft (nothing changes for any caller that does not opt in).
openPageContentEditor(product); await sleep(250);
ok("without onPublish: only Cancel + Save draft", JSON.stringify(labels()) === JSON.stringify(["Cancel", "Save draft"]), labels().join("|"));
document.body.innerHTML = ""; calls.length = 0;

// 2. With it: Save draft AND Save & publish.
let published = null;
openPageContentEditor(product, { onPublish: (p) => { published = p; } }); await sleep(250);
ok("with onPublish: Cancel, Save draft, Save & publish", JSON.stringify(labels()) === JSON.stringify(["Cancel", "Save draft", "Save & publish"]), labels().join("|"));
ok("the editor's note tells the admin how to publish", /Save & publish/.test(document.body.textContent));

// 3. Save draft saves only: no publish step.
const click = (text) => [...document.querySelectorAll(".save-bar button")].find((b) => b.textContent === text).click();
click("Save draft"); await sleep(250);
ok("Save draft: the draft is saved", calls.some((c) => /^PUT .*products\/1\/page/.test(c)), calls.join(","));
ok("Save draft: publish is NOT started", published === null);
document.body.innerHTML = ""; calls.length = 0; published = null;

// 4. Save & publish: draft saved first, then the publish flow opens for that product.
openPageContentEditor(product, { onPublish: (p) => { published = p; } }); await sleep(250);
click("Save & publish"); await sleep(300);
ok("Save & publish: the draft is saved", calls.some((c) => /^PUT .*products\/1\/page/.test(c)), calls.join(","));
ok("Save & publish: then the publish flow opens for the same product", published && published.id === 1);
ok("the editor closes after saving", !document.querySelector(".overlay"));

// 5. A failed save never opens publish.
document.body.innerHTML = ""; published = null;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => (init.method === "PUT" ? new Response(JSON.stringify({ error: { message: "boom" } }), { status: 500, headers: { "content-type": "application/json" } }) : realFetch(url, init));
openPageContentEditor(product, { onPublish: (p) => { published = p; } }); await sleep(250);
click("Save & publish"); await sleep(300);
ok("a failed save does not open publish (the old live page is never replaced by a half-saved draft)", published === null);
ok("and the editor stays open so nothing typed is lost", Boolean(document.querySelector(".overlay")));

console.log(failures === 0 ? "\nSAVE & PUBLISH CHECKS PASSED" : `\n${failures} SAVE & PUBLISH CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
