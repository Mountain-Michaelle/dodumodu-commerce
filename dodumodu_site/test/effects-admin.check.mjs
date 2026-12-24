// Offer-strip animation panel in the page-content editor, plus the storefront normalizer's `effects` rules.
//   node test/effects-admin.check.mjs
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><body></body>", { url: "https://admin.example.test/" });
for (const k of ["document", "window", "Node", "HTMLElement", "FormData", "Event", "MouseEvent", "KeyboardEvent", "HTMLInputElement"]) {
  try { Object.defineProperty(globalThis, k, { value: dom.window[k], configurable: true, writable: true }); } catch { /* read-only */ }
}
let saved = null;
let stored = {};
globalThis.fetch = async (url, init = {}) => {
  const json = (b) => new Response(JSON.stringify(b), { status: 200, headers: { "content-type": "application/json" } });
  if ((init.method || "GET") === "PUT") { saved = JSON.parse(init.body); return json({ ok: true }); }
  return json({ page: { summaryHtml: "", benefits: [], howToUse: [], faq: [], sectionTitles: {}, trustBadges: [], ratingValue: "4.8", ratingCount: 10, heroAlt: "", deliveryBadge: "", storefront: stored } });
};
const { openPageContentEditor } = await import("../shared/scripts/admin/views/pageContent.js");
const { normalizeEffects } = await import("../shared/scripts/storefrontSections.js");
const { EFFECT_IDS, DEFAULT_EFFECT_ID, EFFECT_LIMITS } = await import("../shared/effects/registry.js");
let failures = 0;
const ok = (label, cond, detail = "") => { if (!cond) failures++; console.log(`${cond ? "PASS" : "FAIL"}  ${label}${cond ? "" : "  " + detail}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// normalizer
const d = normalizeEffects(undefined);
ok("no setting: the default effect is active with default texts", d.active === DEFAULT_EFFECT_ID && d.items[DEFAULT_EFFECT_ID].texts.length === 3);
ok("explicit none stays none", normalizeEffects({ active: "" }).active === "");
ok("unknown id falls back to the default", normalizeEffects({ active: "nope-v9" }).active === DEFAULT_EFFECT_ID);
const long = normalizeEffects({ active: "thunder-v1", items: { "thunder-v1": { texts: Array.from({ length: 15 }, (_, i) => ({ main: "x".repeat(80) + i, sub: "", when: "weird", on: true })) } } });
const t = long.items["thunder-v1"].texts;
ok("texts capped and clipped, bad 'when' becomes any", t.length === EFFECT_LIMITS.texts && t[0].main.length <= EFFECT_LIMITS.main && t[0].when === "any", JSON.stringify(t[0]));
ok("every registered effect has an items entry", EFFECT_IDS.every((id) => d.items[id]));

// panel
const click = (text) => [...document.querySelectorAll(".save-bar button")].find((b) => b.textContent === text).click();
openPageContentEditor({ id: 1, name: "Serum" }); await sleep(250);
const radios = [...document.querySelectorAll(".fx-panel input[type=radio]")];
ok("one radio per effect plus 'No animation'", radios.length === EFFECT_IDS.length + 1, String(radios.length));
ok("effect names show their version", /Thunder strike · v1/.test(document.querySelector(".fx-panel").textContent));
ok("the active effect's messages are editable", document.querySelectorAll(".fx-texts .page-list-row").length === 3);
const thunder = radios[2]; thunder.checked = true; thunder.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
const mains = () => [...document.querySelectorAll(".fx-texts .page-list-fields input[type=text]")];
mains()[0].value = "Only {discount}% off"; mains()[0].dispatchEvent(new dom.window.Event("input", { bubbles: true }));
[...document.querySelectorAll(".fx-texts button")].find((b) => b.textContent === "Add message").click();
click("Save draft"); await sleep(250);
const e = saved && saved.storefront && saved.storefront.effects;
ok("save sends the chosen effect", e && e.active === "thunder-v1", JSON.stringify(e && e.active));
ok("save sends the edited text", e && e.items["thunder-v1"].texts[0].main === "Only {discount}% off");
ok("empty new message is dropped, not sent", e && e.items["thunder-v1"].texts.every((x) => x.main));
document.body.innerHTML = ""; saved = null;

// test mode
document.body.innerHTML = ""; stored = {};
const opened = []; dom.window.open = (u) => opened.push(u);
openPageContentEditor({ id: 1, name: "Serum", slug: "glow-serum" }); await sleep(250);
ok("test buttons are hidden until Test mode is ticked", ![...document.querySelectorAll(".fx-test button")].length);
const tick = document.querySelector(".fx-test input[type=checkbox]"); tick.checked = true; tick.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
const tb = [...document.querySelectorAll(".fx-test button")];
ok("Sunday, Saturday evening and Monday test buttons appear", tb.map((b) => b.textContent).join("|") === "Test Sunday|Test Saturday evening|Test Monday", tb.map((b) => b.textContent).join("|"));
tb[1].click();
const u = opened[0] || "";
ok("it opens the live page with the effect and day", /^\/glow-serum\/\?fxtest=embers-v1&fxday=sat&fxt=/.test(u) && /#order-form$/.test(u), u);
ok("the current (even unsaved) words travel with it", /Free%20delivery/.test(u) || /Free\+delivery/.test(u) || /Free%2520delivery|Free delivery/.test(decodeURIComponent(u)), u);
document.body.innerHTML = "";

// none
stored = { effects: { active: "" } };
openPageContentEditor({ id: 1, name: "Serum" }); await sleep(250);
ok("'No animation' reloads as selected", document.querySelectorAll(".fx-panel input[type=radio]")[0].checked);
click("Save draft"); await sleep(250);
ok("none is saved as an empty active id", saved && saved.storefront.effects.active === "");

console.log(failures === 0 ? "\nEFFECTS ADMIN CHECKS PASSED" : `\n${failures} EFFECTS ADMIN CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
