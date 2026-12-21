// Support email / phone as plain fields over the page's footer links (shared/scripts/admin/footerContacts.js).
import assert from "node:assert/strict";
import { splitFooterLinks, joinFooterLinks, contactProblem } from "../shared/scripts/admin/footerContacts.js";

const saved = [
  { label: "Home", href: "/" },
  { label: "Order", href: "#order" },
  { label: "Customer Support", href: "tel:+2348000000000" },
];
const split = splitFooterLinks(saved);
assert.equal(split.email, "support@dodumo.com", "a saved Home link is what visitors see as the support email");
assert.equal(split.phone, "+2348000000000");
assert.deepEqual(split.others, [{ label: "Order", href: "#order" }], "the generic list holds only the other links");

// Unchanged fields put everything back where it was, with the Home link now the real email link.
assert.deepEqual(joinFooterLinks({ ...split, email: split.email, phone: split.phone }), [
  { label: "Email us", href: "mailto:support@dodumo.com" },
  { label: "Order", href: "#order" },
  { label: "Customer Support", href: "tel:+2348000000000" },
]);

// Editing both, keeping labels and positions.
assert.deepEqual(joinFooterLinks({ ...split, email: "help@dodumo.com", phone: "+2348012345678" }).map((l) => l.href),
  ["mailto:help@dodumo.com", "#order", "tel:+2348012345678"]);

// Blank hides the link; the rest stay.
assert.deepEqual(joinFooterLinks({ ...split, email: "", phone: "" }), [{ label: "Order", href: "#order" }]);

// An existing mailto link is the email; a page with neither gets them added (email first, phone last).
const withMail = splitFooterLinks([{ label: "Write to us", href: "mailto:a@b.co" }, { label: "FAQ", href: "#faq" }]);
assert.equal(withMail.email, "a@b.co"); assert.equal(withMail.emailLabel, "Write to us"); assert.equal(withMail.phone, "");
assert.deepEqual(joinFooterLinks({ ...withMail, email: "a@b.co", phone: "+234801" }).map((l) => l.href), ["mailto:a@b.co", "#faq", "tel:+234801"]);
const none = splitFooterLinks([{ label: "FAQ", href: "#faq" }]);
assert.equal(none.email, "");
assert.deepEqual(joinFooterLinks({ ...none, email: "x@y.co", phone: "+234802" }).map((l) => l.href), ["mailto:x@y.co", "#faq", "tel:+234802"]);
assert.deepEqual(splitFooterLinks(undefined).others, []);

// Same slot: email stays ahead of phone.
const same = splitFooterLinks([{ label: "E", href: "mailto:e@e.co" }, { label: "P", href: "tel:+1" }]);
assert.deepEqual(joinFooterLinks({ ...same, email: "e@e.co", phone: "+1" }).map((l) => l.href), ["mailto:e@e.co", "tel:+1"]);

// Validation.
assert.equal(contactProblem({ email: "support@dodumo.com", phone: "+234 801 234 5678" }), "");
assert.equal(contactProblem({ email: "", phone: "" }), "");
assert.match(contactProblem({ email: "not an email", phone: "" }), /email/);
assert.match(contactProblem({ email: "a@b.co?subject=x", phone: "" }), /email/, "no query tricks in the address");
assert.match(contactProblem({ email: "", phone: "call me" }), /phone/);
console.log("PASS footer contacts");
