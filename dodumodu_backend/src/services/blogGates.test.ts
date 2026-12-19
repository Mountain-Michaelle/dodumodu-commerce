import { test } from "node:test";
import assert from "node:assert/strict";
import { seoChecks, riskyClaim, type SeoInput } from "./blogSeo";
import { applyGates, GATES, OVERRIDE_MIN_CHARS } from "./blogGates";

// distinct sentences, so the text reads like prose and never trips the repetition rule
const SENT = ["Apply it to clean, dry skin before anything heavier.", "Two or three drops are enough for the whole face.", "Wait a minute so it can settle before the next step.", "Sunscreen goes on last, every single morning.", "Store the bottle somewhere cool and out of direct light.", "If the skin stings, use it every second day first.", "Pat it in gently instead of rubbing hard.", "Patch test on the jaw line when you start a new product.", "Results build over weeks, not hours, so be patient.", "Keep the rest of the routine simple while you adjust.", "A moisturiser afterwards helps skin that feels tight.", "Evening routines can stay gentle and focused on rest."];
const para = (n: number) => `<p>${Array.from({ length: n * 6 }, (_, k) => `${SENT[k % SENT.length]} Day ${k + 1} note.`).join(" ")}</p>`;
const good = (over: Partial<SeoInput> = {}): SeoInput => ({
  title: "How to use vitamin C serum in your morning routine", seoTitle: "", excerpt: "A plain guide to using vitamin C serum, step by step, with sunscreen after.",
  seoDescription: "Learn how to use vitamin C serum: when to apply it, how much to use, what to layer it with and how to build it into a simple morning routine.",
  slug: "how-to-use-vitamin-c-serum",
  bodyHtml: `<p>How to use vitamin C serum is the question most readers start with, so here is the short answer first.</p><h2>When to apply</h2>${para(6)}<h2>What to layer</h2>${para(6)}<p>See <a href="/blog/sunscreen-basics/">sunscreen basics</a> and our <a href="/glow-serum/">serum</a>.</p>`,
  focusQuery: "how to use vitamin c serum", relatedTerms: [], searchIntent: "informational", coverAlt: "A dropper bottle of serum", hasCover: true,
  canonicalUrl: "", indexable: true, ctaProductSlug: "glow-serum", relatedProducts: [],
  others: [{ id: 99, title: "Sunscreen basics", seoTitle: "Sunscreen basics for dark skin", seoDescription: "x", focusQuery: "sunscreen for dark skin" }], selfId: 1, ...over,
});
const blocked = (i: SeoInput, overrides = {}) => applyGates(seoChecks(i), overrides).blocking;

test("a well-written article passes every gate", () => {
  assert.deepEqual(blocked(good()), []);
});

test("each writing rule blocks the thing it protects", () => {
  assert.ok(blocked(good({ focusQuery: "" })).includes("query"));
  assert.ok(blocked(good({ searchIntent: "" })).includes("intent"));
  assert.ok(blocked(good({ title: "Serum tips" })).includes("title"), "short title");
  assert.ok(blocked(good({ seoDescription: "Too short to sell the click." })).includes("desc"));
  assert.ok(blocked(good({ title: "Ten great things about brightening serums you can start today", seoTitle: "" })).includes("title"), "long title");
  assert.ok(blocked(good({ title: "Morning skin routine guide for beginners", seoTitle: "" })).includes("title-q"), "topic missing from the title");
  assert.ok(blocked(good({ bodyHtml: `<p>Welcome to our blog. We are glad you are here today.</p><h2>A</h2>${para(6)}<h2>B</h2>${para(6)}<a href="/glow-serum/">s</a><a href="/blog/x/">x</a>` })).includes("intro"));
  assert.ok(blocked(good({ others: [{ id: 99, title: "Other", seoTitle: "o", seoDescription: "x", focusQuery: "How to use vitamin C serum" }] })).includes("dup-query"));
});

test("depth, headings, links and pictures are enforced", () => {
  assert.ok(blocked(good({ bodyHtml: `<p>How to use vitamin c serum: apply it. <a href="/blog/a/">a</a> <a href="/glow-serum/">b</a></p>` })).includes("depth"));
  assert.ok(blocked(good({ bodyHtml: `<p>How to use vitamin C serum, start here.</p>${para(12)}<a href="/blog/a/">a</a><a href="/glow-serum/">b</a>` })).includes("headings"));
  assert.ok(blocked(good({ bodyHtml: good().bodyHtml.replace(/<a [^>]*>[^<]*<\/a>/g, "link"), ctaProductSlug: "", relatedProducts: [] })).includes("links2"));
  assert.ok(blocked(good({ bodyHtml: good().bodyHtml.replace('href="/blog/sunscreen-basics/"', 'href="/glow-serum/"') })).includes("links-article"));
  assert.ok(blocked(good({ bodyHtml: good().bodyHtml + '<img src="/media/a.jpg" width="10" height="10">' })).includes("alt-body"));
  assert.ok(!blocked(good({ bodyHtml: good().bodyHtml + '<img src="/media/a.jpg" alt="A serum bottle" width="10" height="10">' })).includes("alt-body"));
});

test("the first article has no other article to link to, so that rule waits", () => {
  const first = good({ others: [], bodyHtml: good().bodyHtml.replace('<a href="/blog/sunscreen-basics/">sunscreen basics</a>', "sunscreen basics") });
  assert.ok(!blocked(first).includes("links-article"));
});

test("keyword stuffing and health promises block", () => {
  const stuffed = good({ bodyHtml: good().bodyHtml + `<p>${"how to use vitamin c serum ".repeat(30)}</p>` });
  assert.ok(blocked(stuffed).includes("stuff"));
  for (const phrase of ["guaranteed results in a week", "it cures dark spots", "is 100% safe", "has no side effects", "NAFDAC approved"]) {
    assert.ok(blocked(good({ bodyHtml: good().bodyHtml + `<p>This ${phrase} for everyone.</p>` })).includes("claims"), phrase);
  }
  assert.equal(riskyClaim("It may help brighten skin; many customers notice a difference."), null);
  assert.equal(riskyClaim("A secure, accurate and pleasant routine"), null, "whole words only");
});

test("a written reason of enough length lets a rule through; a short one does not; the override is listed", () => {
  const i = good({ focusQuery: "" });
  assert.deepEqual(blocked(i, { query: "too short" }), ["query"]);
  const reason = "Brand announcement, there is no search question behind it.";
  assert.ok(reason.length >= OVERRIDE_MIN_CHARS);
  const out = applyGates(seoChecks(i), { query: reason });
  assert.deepEqual(out.blocking, []);
  assert.deepEqual(out.overridden, [{ check: "query", reason }]);
});

test("problems are keyed by the form field and explain why the rule exists", () => {
  const out = applyGates(seoChecks(good({ focusQuery: "", searchIntent: "" })));
  assert.ok(out.problems.focusQuery[0].includes("One article answers one question"));
  assert.ok(out.problems.searchIntent.length === 1);
});

test("every gate names a check that exists", () => {
  const ids = new Set(seoChecks(good({ searchIntent: "commercial", ctaProductSlug: "" })).map((c) => c.id));
  for (const g of GATES) if (!["dup-query", "stuff", "alt-body", "claims", "cta"].includes(g.check)) assert.ok(ids.has(g.check), g.check);
});
