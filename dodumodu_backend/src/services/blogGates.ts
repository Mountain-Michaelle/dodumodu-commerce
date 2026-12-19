// Writing rules that are ENFORCED when an article is published. The search-intent checklist (blogSeo.ts) is advice; this table says which of
// its checks must be clean before the article can go live. It is a table on purpose: to make a rule stricter or looser, change a row,
// not the code. Gates only run at publish: saving a draft, previewing and unpublishing are never blocked.
//
//   check        the id of the check in blogSeo.ts
//   field        the form field the problem is shown against
//   when         which results block ("fail" = a plain failure, "warn" = the check's warning)
//   why          one line for the writer: what this rule protects
import type { SeoCheck } from "./blogSeo";

export type Gate = { check: string; field: string; when: ReadonlyArray<"warn" | "fail">; why: string };

export const GATES: readonly Gate[] = [
  { check: "intent", field: "searchIntent", when: ["warn"], why: "An article written for no particular reader rarely ranks. Choose what the reader is trying to do." },
  { check: "query", field: "focusQuery", when: ["warn"], why: "One article answers one question. Name it, in the words a reader would type." },
  { check: "dup-query", field: "focusQuery", when: ["warn"], why: "Two articles for one question compete with each other. Merge them or change this one's question." },
  { check: "title", field: "seoTitle", when: ["warn", "fail"], why: "Titles outside 30 to 60 characters are cut off or waste the space search results give you." },
  { check: "title-q", field: "seoTitle", when: ["warn"], why: "The title must say the topic, in natural words." },
  { check: "desc", field: "seoDescription", when: ["warn", "fail"], why: "The description is your advert in the results: 110 to 160 characters." },
  { check: "intro", field: "bodyHtml", when: ["warn"], why: "Say what the article covers in the first couple of sentences." },
  { check: "depth", field: "bodyHtml", when: ["warn"], why: "A thin article cannot answer the question, and thin pages drag a site's quality down." },
  { check: "headings", field: "bodyHtml", when: ["warn"], why: "A long article needs section headings so readers (and search engines) can scan it." },
  { check: "stuff", field: "bodyHtml", when: ["fail"], why: "Repeating the phrase is keyword stuffing, which search engines penalise." },
  { check: "links2", field: "bodyHtml", when: ["warn"], why: "Link to at least two related pages of the site, so readers keep going and search engines can follow." },
  { check: "links-article", field: "bodyHtml", when: ["warn"], why: "Link to another article, so the blog forms a connected cluster instead of loose pages." },
  { check: "cta", field: "ctaProductSlug", when: ["warn"], why: "A reader who is ready to buy needs a clear next step." },
  { check: "alt-body", field: "bodyHtml", when: ["fail"], why: "Every picture needs a description: for readers who cannot see it and for image search." },
  { check: "claims", field: "bodyHtml", when: ["fail"], why: "Absolute health or results promises cost trust, and search engines hold health content to a higher standard." },
];

/** Overrides need a real reason: it is recorded with who published. */
export const OVERRIDE_MIN_CHARS = 20;

export type GateOutcome = {
  /** problems to show, keyed by field (the same shape as every other publish problem) */
  problems: Record<string, string[]>;
  /** ids of the checks that block and were not overridden */
  blocking: string[];
  /** checks that blocked but carry a valid written reason */
  overridden: Array<{ check: string; reason: string }>;
};

/** `overrides` maps a check id to the reason the publisher gave for publishing anyway. */
export function applyGates(checks: readonly SeoCheck[], overrides: Record<string, string> = {}, gates: readonly Gate[] = GATES): GateOutcome {
  const out: GateOutcome = { problems: {}, blocking: [], overridden: [] };
  for (const g of gates) {
    const hit = checks.find((c) => c.id === g.check && (g.when as readonly string[]).includes(c.status));
    if (!hit) continue;
    const reason = String(overrides[g.check] ?? "").trim();
    if (reason.length >= OVERRIDE_MIN_CHARS) { out.overridden.push({ check: g.check, reason }); continue; }
    out.blocking.push(g.check);
    (out.problems[g.field] ??= []).push(`${hit.label}${hit.detail ? `. ${hit.detail}` : ""} (${g.why})`);
  }
  return out;
}

/** Which of the checks are required to publish, for the checklist to label. */
export const gateIds = (gates: readonly Gate[] = GATES): string[] => gates.map((g) => g.check);
