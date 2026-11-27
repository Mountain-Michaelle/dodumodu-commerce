// Order evidence badges in the admin console.
//
//   npm run build && node test/admin-evidence-ui.check.mjs
//
// The properties worth pinning are the ones that would make an operator MISLEAD a
// customer: a repeat buyer must not look suspicious, an ordinary order must carry
// no badge at all, and a duplicate must never be asserted as certain.
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const siteRoot = fileURLToPath(new URL("..", import.meta.url));
let failures = 0;
function ok(label, condition, detail = "") {
  if (!condition) failures++;
  console.log(`${condition ? "PASS" : "FAIL"}  ${label}${detail && !condition ? `\n        ${detail}` : ""}`);
}

const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://admin.example.com" });
for (const key of ["window", "document", "navigator", "HTMLElement", "Node", "Event", "CustomEvent", "getComputedStyle"]) {
  Object.defineProperty(globalThis, key, { value: dom.window[key], configurable: true, writable: true });
}
Object.defineProperty(globalThis, "CSS", {
  value: dom.window.CSS ?? { escape: (s) => String(s).replace(/["\\]/g, "\\$&") },
  configurable: true, writable: true,
});
globalThis.fetch = async () => new Response("{}", { status: 200, headers: { "content-type": "application/json" } });

const { orderBadges, orderEvidenceSection } = await import(`file://${siteRoot}shared/scripts/admin/views/evidence.js`);

/* ---- badges on a list row ---- */

ok("an ordinary order shows NO badges",
  orderBadges({}).innerHTML.trim() === "", `got: ${orderBadges({}).innerHTML}`);

ok("a first-time customer shows no badges",
  orderBadges({ spamFlagged: false, reordering: false, possibleDuplicate: false }).textContent === "");

ok("a reordering customer is labelled",
  /Reordering customer/.test(orderBadges({ reordering: true }).textContent));

ok("a repeat customer is styled POSITIVE, not as a warning",
  /badge-repeat/.test(orderBadges({ reordering: true }).innerHTML),
  "a returning buyer must not look like a problem");

ok("a possible duplicate says POSSIBLE, never 'Duplicate' alone",
  /Possible duplicate/.test(orderBadges({ possibleDuplicate: true, duplicateOf: { reference: "ord-1" } }).textContent));

ok("a duplicate badge names the matching order",
  /ord-1/.test(orderBadges({ possibleDuplicate: true, duplicateOf: { reference: "ord-1" } }).innerHTML));

ok("a spam flag keeps its existing label",
  /Spam flagged/.test(orderBadges({ spamFlagged: true }).textContent));

ok("badges coexist on one row",
  orderBadges({ spamFlagged: true, reordering: true, possibleDuplicate: true }).querySelectorAll(".badge").length === 3,
  `got ${orderBadges({ spamFlagged: true, reordering: true, possibleDuplicate: true }).querySelectorAll(".badge").length}`);

/* ---- the bot-check status: every checked order says something, none is left blank ---- */
ok("a bot-verified order shows a green \"Human verified\" badge",
  /Human verified/.test(orderBadges({ botCheck: "verified" }).textContent) && /badge-ok/.test(orderBadges({ botCheck: "verified" }).innerHTML));
ok("a pending bot check (missing or unverified) shows \"Bot check pending\", never \"Human verified\"",
  ["missing", "unverified"].every((b) => /Bot check pending/.test(orderBadges({ botCheck: b }).textContent) && !/Human verified/.test(orderBadges({ botCheck: b }).textContent)));
ok("a failed bot check says so, and is not green",
  /Bot check failed/.test(orderBadges({ botCheck: "failed" }).textContent) && !/badge-ok/.test(orderBadges({ botCheck: "failed" }).innerHTML));
ok("a product with the check off (or an old order with none) shows no bot-check badge",
  orderBadges({ botCheck: "off" }).textContent === "" && orderBadges({ botCheck: null }).textContent === "");

/* ---- the check outcome: what really happened, never overstated ---- */
const txt = (o) => orderBadges(o).textContent;
const chip = (o) => orderBadges(o).querySelector(".reason");
ok("reason chips carry their own colour class: refused red, no-challenge purple, auto orange-green, click green, failed orange",
  chip({ botCheck: "missing", riskFlags: ["check_refused"] }).className.includes("reason-refused")
  && chip({ botCheck: "missing", riskFlags: ["check_none"] }).className.includes("reason-none")
  && chip({ botCheck: "verified", riskFlags: ["check_auto"] }).className.includes("reason-auto")
  && chip({ botCheck: "verified", riskFlags: ["check_clicked"] }).className.includes("reason-click")
  && chip({ botCheck: "missing", riskFlags: ["check_failed_click"] }).className.includes("reason-failed"));
ok("a verified order shows BOTH the status and the reason chip", /Human verified/.test(txt({ botCheck: "verified", riskFlags: ["check_auto"] })) && !!chip({ botCheck: "verified", riskFlags: ["check_auto"] }));
ok("verified + check_auto reads \"Auto verified\"", /Auto verified/.test(txt({ botCheck: "verified", riskFlags: ["check_auto"] })));
ok("verified + check_clicked reads \"Verified by click\"", /Verified by click/.test(txt({ botCheck: "verified", riskFlags: ["check_clicked"] })));
ok("an UNCONFIRMED auto/click claim is never shown as verified",
  !/Auto verified|Verified by click/.test(txt({ botCheck: "unverified", riskFlags: ["check_auto"] })) && !/Auto verified|Verified by click/.test(txt({ botCheck: "failed", riskFlags: ["check_clicked"] })));
ok("a refused challenge says \"Challenge refused\"", /Challenge refused/.test(txt({ botCheck: "missing", riskFlags: ["check_refused"] })));
ok("a failed click says \"Failed click\"", /Failed click/.test(txt({ botCheck: "missing", riskFlags: ["check_failed_click"] })));
ok("no challenge within 10 s reads unverified", /Unverified: no challenge/.test(txt({ botCheck: "missing", riskFlags: ["check_none"] })));
ok("script blocked / error / stalled each have their own label",
  /script blocked/i.test(txt({ botCheck: "missing", riskFlags: ["check_script"] })) && /Check error/.test(txt({ botCheck: "missing", riskFlags: ["check_error"] })) && /Check stalled/.test(txt({ botCheck: "missing", riskFlags: ["check_stalled"] })));
ok("a slow script is its own reason, not \"no challenge\"", /script slow/i.test(txt({ botCheck: "missing", riskFlags: ["check_slow"] })));
ok("a claimed token on an order that carried none is called out", /Claimed a token, none received/.test(txt({ botCheck: "missing", riskFlags: ["check_auto"] })));
ok("an order with no check tag shows no outcome badge", !/Auto|click|refused|Check/i.test(txt({ botCheck: "off", riskFlags: [] })));

/* ---- the detail panel ---- */

ok("no evidence means no panel at all",
  orderEvidenceSection({ evidence: { previousOrders: 0, phoneKnown: true } }) === null);

const repeat = orderEvidenceSection({
  evidence: { phoneKnown: true, reordering: true, previousOrders: 4, previousSuccessful: 3,
    lastOrderReference: "ord-99", lastOrderAt: new Date("2026-02-01T10:00:00Z") },
});
const repeatHtml = repeat.outerHTML;
ok("repeat panel shows previous orders", />4</.test(repeatHtml));
ok("repeat panel shows previous SUCCESSFUL orders", /3/.test(repeatHtml));
ok("repeat panel shows the last order", /ord-99/.test(repeatHtml));

const dup = orderEvidenceSection({
  evidence: { phoneKnown: true, previousOrders: 0,
    duplicateOf: { id: 123, reference: "ord-77", createdAt: new Date("2026-02-01T10:00:00Z") } },
});
const dupHtml = dup.outerHTML;
ok("duplicate panel names the related order", /ord-77/.test(dupHtml));
ok("duplicate panel says nothing was changed automatically",
  /Nothing has been changed automatically/.test(dupHtml));
ok("duplicate panel states quantity is part of the match", /product and quantity/.test(dupHtml),
  "an order of a different quantity is a different order, and the panel must say so");
ok("duplicate panel never claims a device fingerprint", !/fingerprint/i.test(dupHtml),
  "no browser or device fingerprint exists in this system");
ok("duplicate panel offers inconclusive wording",
  /accidental double submission/.test(dupHtml));

const abuse = orderEvidenceSection({
  evidence: { phoneKnown: true, previousOrders: 0 },
  abuse: { ipMasked: "203.0.113.x", posts: 30, distinctPhones: 12, failures: 8, successfulProgressions: 4 },
});
const abuseHtml = abuse.outerHTML;
ok("abuse panel masks the address", /203\.0\.113\.x/.test(abuseHtml));
ok("abuse panel shows successful orders as counter-evidence", /Successful orders/.test(abuseHtml));
ok("abuse panel says an address is not an accusation",
  /shared by many customers/.test(abuseHtml));
ok("abuse panel states blocking is off", /switched off/.test(abuseHtml));

const unknown = orderEvidenceSection({
  evidence: { phoneKnown: false, previousOrders: 0, reordering: false },
});
ok("an unrecognised number says no history is claimed",
  /no customer history is claimed/.test(unknown.outerHTML),
  unknown.outerHTML.slice(0, 200));

ok("a missing evidence payload does not throw",
  orderEvidenceSection({ evidence: undefined, abuse: null, spamFlag: null }) === null);

console.log(failures === 0 ? "\nAll evidence-UI checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);