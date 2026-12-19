// The search-intent checklist the editor shows beside an article. Advice, never a gate (publishing has its own hard rules in blogService),
// and deliberately NOT a score: a number to push up is an invitation to stuff keywords, and stuffing is exactly what the list warns about.
//
// What it rewards is an article that answers the reader's question: the topic named plainly in the title and opening, headings that
// help someone scan, enough substance for the intent, honest descriptions, described images, links to related things. What it flags is
// the opposite: the same phrase over and over, headings that are all the keyword, a keyword-packed image description.
import { htmlToText } from "./blogSanitizer";

export type SeoInput = {
  title: string;
  seoTitle: string;
  seoDescription: string;
  excerpt: string;
  slug: string;
  bodyHtml: string;
  focusQuery: string;
  relatedTerms: string[];
  searchIntent: string;
  coverAlt: string;
  hasCover: boolean;
  canonicalUrl: string;
  indexable: boolean;
  ctaProductSlug: string;
  relatedProducts: string[];
  /** Other posts' search-facing fields, for "this one is not a copy of that one". */
  others?: Array<{ id: number; title: string; seoTitle: string; seoDescription: string; focusQuery: string }>;
  selfId?: number;
};

export type SeoCheck = {
  id: string;
  group: "Search intent" | "Title and description" | "Structure" | "Keyword use" | "Images and links" | "Uniqueness";
  status: "pass" | "warn" | "fail" | "info";
  label: string;
  detail: string;
};

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s'-]+/g, " ").replace(/\s+/g, " ").trim();
const words = (s: string) => norm(s).split(" ").filter(Boolean);

/** How many times `phrase` occurs in `text` as whole words. */
export function countPhrase(text: string, phrase: string): number {
  const p = norm(phrase);
  if (!p) return 0;
  const hay = ` ${norm(text)} `;
  let from = 0, n = 0;
  for (;;) {
    const at = hay.indexOf(` ${p} `, from);
    if (at === -1) return n;
    n += 1;
    from = at + p.length;
  }
}

const INTENT_HELP: Record<string, string> = {
  informational: "The reader wants to learn something: answer the question early, then explain. Headings should read like the questions people ask.",
  commercial: "The reader is comparing options: be specific and fair, show who each option suits, and link the product you are talking about.",
  transactional: "The reader is ready to buy: say what it is, what it costs or includes, and make the next step (the order button) obvious.",
  navigational: "The reader is looking for a specific page or brand: make it clear, fast, and link straight to it.",
};

/** Promises a skincare article should not make. Plain phrases, matched as whole words; the first one found is reported. */
export const RISKY_CLAIMS: readonly string[] = [
  "cures", "cure for", "guaranteed", "100% safe", "100% natural", "100% effective", "no side effects", "permanent whitening", "permanently whiten",
  "miracle", "instant results", "overnight results", "removes all", "heals eczema", "treats acne scars", "nafdac approved", "fda approved", "doctor approved",
];
export function riskyClaim(text: string): string | null {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9%\s'-]+/g, " ").replace(/\s+/g, " ")} `;
  for (const phrase of RISKY_CLAIMS) if (t.includes(` ${phrase} `)) return phrase;
  return null;
}

export function seoChecks(i: SeoInput): SeoCheck[] {
  const out: SeoCheck[] = [];
  const add = (id: string, group: SeoCheck["group"], status: SeoCheck["status"], label: string, detail: string) => out.push({ id, group, status, label, detail });

  const text = htmlToText(i.bodyHtml);
  const wordCount = text ? text.split(/\s+/).length : 0;
  const h2s = [...i.bodyHtml.matchAll(/<h2>([\s\S]*?)<\/h2>/g)].map((m) => htmlToText(m[1]));
  const h3Count = (i.bodyHtml.match(/<h3>/g) ?? []).length;
  const q = i.focusQuery.trim();
  const shownTitle = (i.seoTitle || i.title).trim();
  const desc = (i.seoDescription || i.excerpt).trim();

  // --- search intent ------------------------------------------------------------------------------------------------------------
  if (!i.searchIntent) add("intent", "Search intent", "warn", "Choose the search intent", "What is the reader trying to do: learn, compare, buy, or find something? It decides what the article should contain.");
  else add("intent", "Search intent", "info", `Intent: ${i.searchIntent}`, INTENT_HELP[i.searchIntent] ?? "");
  if (!q) add("query", "Search intent", "warn", "Name the one question this article answers", "Write the phrase a reader would type (for example “how to use vitamin c serum”). One article, one main question.");
  else if (words(q).length > 8) add("query", "Search intent", "warn", "The focus query is very long", "Pick the plain phrase a reader would type, usually 2 to 6 words.");
  else add("query", "Search intent", "pass", "Focus query set", `“${q}”`);
  if (i.searchIntent === "informational" && wordCount < 500) add("depth", "Search intent", "warn", "Probably too thin to answer the question", `${wordCount} words. Informational articles usually need around 600 or more to cover a question properly. Length is not a ranking trick: add only what helps the reader.`);
  else if (i.searchIntent === "informational") add("depth", "Search intent", "pass", "Enough depth for the question", `${wordCount} words.`);
  else if (wordCount < 250) add("depth", "Search intent", "warn", "Very short", `${wordCount} words. Say enough that the reader does not need to go elsewhere.`);
  else add("depth", "Search intent", "pass", "Length is reasonable", `${wordCount} words.`);
  if (i.searchIntent === "commercial" || i.searchIntent === "transactional") {
    if (i.ctaProductSlug || i.relatedProducts.length || /href="\/[a-z0-9-]+\/"/.test(i.bodyHtml)) add("cta", "Search intent", "pass", "Links to a product", "Readers with buying intent can reach it.");
    else add("cta", "Search intent", "warn", "Add a product link or call to action", "This intent expects a clear next step. Pick a product under “Products and call to action”.");
  }

  // --- title and description -----------------------------------------------------------------------------------------------------
  if (!shownTitle) add("title", "Title and description", "fail", "Add a title", "");
  else if (shownTitle.length < 30) add("title", "Title and description", "warn", "Title is short", `${shownTitle.length} characters. About 40 to 60 usually reads well in search results.`);
  else if (shownTitle.length > 60) add("title", "Title and description", "warn", "Title may be cut off in search results", `${shownTitle.length} characters. Search engines often show about 60.`);
  else add("title", "Title and description", "pass", "Title length is good", `${shownTitle.length} characters.`);
  if (!desc) add("desc", "Title and description", "fail", "Add a description", "It is what appears under the title in search results.");
  else if (desc.length < 110) add("desc", "Title and description", "warn", "Description is short", `${desc.length} characters. Aim for 110 to 160, and promise only what the article delivers.`);
  else if (desc.length > 160) add("desc", "Title and description", "warn", "Description may be cut off", `${desc.length} characters. Search results usually show about 160.`);
  else add("desc", "Title and description", "pass", "Description length is good", `${desc.length} characters.`);
  if (!i.seoDescription.trim() && i.excerpt.trim()) add("desc-source", "Title and description", "info", "The excerpt is used as the description", "Write a separate description if you want different wording in search results.");
  if (q && shownTitle) {
    const inTitle = countPhrase(shownTitle, q);
    if (inTitle === 0) add("title-q", "Title and description", "warn", "The topic is not in the title", "A reader (and a search engine) should see the topic in the title, in natural words.");
    else if (inTitle > 1) add("title-q", "Title and description", "warn", "The focus phrase repeats in the title", "Say it once.");
    else add("title-q", "Title and description", "pass", "The title names the topic", "");
  }
  if (q && desc && countPhrase(desc, q) > 1) add("desc-q", "Title and description", "warn", "The focus phrase repeats in the description", "Write the description for a person, not a robot.");

  // --- structure -----------------------------------------------------------------------------------------------------------------
  if (wordCount >= 400 && h2s.length < 2) add("headings", "Structure", "warn", "Add section headings", "Break a longer article into sections with headings so readers can scan it.");
  else if (h2s.length >= 2) add("headings", "Structure", "pass", `${h2s.length} section headings`, h2s.length >= 3 ? "A contents list is added automatically." : "");
  else add("headings", "Structure", "info", "No section headings yet", "Fine for a short article.");
  if (/<h4>/.test(i.bodyHtml) && !h3Count) add("skip", "Structure", "warn", "A heading level is skipped", "Use heading 3 before heading 4.");
  const firstWords = text.split(/\s+/).slice(0, 100).join(" ");
  if (q) {
    if (countPhrase(firstWords, q) > 0 || (words(q).length > 1 && words(q).every((w) => countPhrase(firstWords, w) > 0))) add("intro", "Structure", "pass", "The opening addresses the topic", "");
    else add("intro", "Structure", "warn", "Get to the topic in the opening", "Say what the article covers in the first couple of sentences. Readers decide quickly.");
  }

  // --- keyword use (anti-stuffing) -------------------------------------------------------------------------------------------------
  if (q && wordCount >= 100) {
    const uses = countPhrase(text, q);
    const density = (uses * words(q).length) / Math.max(1, wordCount);
    if (uses === 0) add("stuff", "Keyword use", "info", "The exact phrase never appears", "That can be fine if the topic is clear, but readers and search engines look for it. Use it once, naturally, near the top.");
    else if ((uses >= 3 && density > 0.025) || uses > Math.max(4, Math.round(wordCount / 150))) add("stuff", "Keyword use", "fail", "Looks like keyword stuffing", `The phrase appears ${uses} times in ${wordCount} words. Repeating it does not help: use it a few times where it reads naturally, and use plain synonyms elsewhere.`);
    else add("stuff", "Keyword use", "pass", "Keyword use looks natural", `${uses} ${uses === 1 ? "use" : "uses"} in ${wordCount} words.`);
    if (h2s.length >= 2) {
      const withQ = h2s.filter((h) => countPhrase(h, q) > 0).length;
      if (withQ / h2s.length > 0.5) add("stuff-h", "Keyword use", "warn", "Too many headings repeat the focus phrase", "Headings should describe each section, not repeat the keyword.");
    }
  }
  const terms = i.relatedTerms.map((t) => t.trim()).filter(Boolean);
  if (terms.length) {
    const present = terms.filter((t) => countPhrase(text, t) > 0);
    const heavy = terms.filter((t) => countPhrase(text, t) > Math.max(5, wordCount / 120));
    if (heavy.length) add("terms", "Keyword use", "warn", "A related term is overused", `“${heavy[0]}” appears very often. Related terms should come up naturally, not in a list.`);
    else add("terms", "Keyword use", present.length ? "pass" : "info", present.length ? `${present.length} of ${terms.length} related terms are used` : "None of the related terms appear yet", "Related words help cover the topic. Use them only where they fit.");
  }
  if (q && i.coverAlt && countPhrase(i.coverAlt, q) > 0 && i.coverAlt.length > 120) add("alt-stuff", "Keyword use", "warn", "The cover description is long and repeats the phrase", "Describe what is in the picture.");

  // --- images and links -----------------------------------------------------------------------------------------------------------
  if (!i.hasCover) add("cover", "Images and links", "warn", "Add a cover image", "It is used on the home page and in social previews.");
  else if (!i.coverAlt.trim()) add("cover", "Images and links", "fail", "The cover image needs a description", "Describe the picture for readers who cannot see it.");
  else if (i.coverAlt.length > 125) add("cover", "Images and links", "warn", "The cover description is long", `${i.coverAlt.length} characters. Under about 125 is easier to listen to.`);
  else add("cover", "Images and links", "pass", "Cover image is described", "");
  const imgs = [...i.bodyHtml.matchAll(/<img\b[^>]*\balt="([^"]*)"/g)].map((m) => m[1]);
  if (imgs.length) add("imgs", "Images and links", imgs.some((a) => a.length > 150) ? "warn" : "pass", `${imgs.length} ${imgs.length === 1 ? "image" : "images"} in the article, all described`, imgs.some((a) => a.length > 150) ? "One description is very long." : "");
  const internal = (i.bodyHtml.match(/href="\/(?!\/)/g) ?? []).length + (i.ctaProductSlug ? 1 : 0) + i.relatedProducts.length;
  if (internal === 0) add("links", "Images and links", "warn", "Link to a related page", "Link to a product or another page of the site where it helps the reader.");
  else add("links", "Images and links", "pass", "Links to other pages of the site", "");
  if (internal < 2) add("links2", "Images and links", "warn", "Link to at least two related pages", `${internal} so far. Links to other articles or products keep readers moving and let search engines follow.`);
  else add("links2", "Images and links", "pass", "Two or more internal links", "");
  if ((i.others ?? []).some((o) => o.id !== i.selfId)) {
    if (/href="\/blog\//.test(i.bodyHtml)) add("links-article", "Images and links", "pass", "Links to another article", "");
    else add("links-article", "Images and links", "warn", "Link to another article", "Mention a related article and link it. Linked articles support each other in search.");
  }
  const bareImgs = [...i.bodyHtml.matchAll(/<img\b([^>]*)>/g)].filter((m) => !/\balt="[^"]+"/.test(m[1])).length;
  if (bareImgs) add("alt-body", "Images and links", "fail", `${bareImgs} ${bareImgs === 1 ? "picture has" : "pictures have"} no description`, "Select the picture and describe what it shows.");
  const claim = riskyClaim(text);
  if (claim) add("claims", "Uniqueness", "fail", `A promise that cannot be backed up: “${claim}”`, "Say what the product is for and how to use it, and describe results honestly (“may help”, “many customers notice”). Absolute health or results claims hurt trust and search ranking for health topics.");
  if (i.slug && (i.slug.split("-").length > 7 || i.slug.length > 60)) add("slug", "Images and links", "warn", "The address is long", "Shorter addresses are easier to read and share.");

  // --- publishing flags ---------------------------------------------------------------------------------------------------------
  if (!i.indexable) add("noindex", "Uniqueness", "info", "Search engines are asked not to list this article", "It will not be in the sitemap.");
  if (i.canonicalUrl.trim()) add("canonical", "Uniqueness", "info", "A canonical address is set", "Search engines will treat that address as the original. Leave it empty unless this article was first published elsewhere.");

  // --- uniqueness ---------------------------------------------------------------------------------------------------------------------
  const others = (i.others ?? []).filter((o) => o.id !== i.selfId);
  const dupTitle = shownTitle && others.find((o) => (o.seoTitle || o.title).trim().toLowerCase() === shownTitle.toLowerCase());
  const dupDesc = desc && others.find((o) => o.seoDescription.trim() && o.seoDescription.trim().toLowerCase() === desc.toLowerCase());
  const dupQuery = q && others.find((o) => o.focusQuery.trim().toLowerCase() === q.toLowerCase());
  if (dupTitle) add("dup-title", "Uniqueness", "fail", "Another article has the same title", `“${dupTitle.title}”. Every page needs its own title.`);
  if (dupDesc) add("dup-desc", "Uniqueness", "fail", "Another article has the same description", `“${dupDesc.title}”.`);
  if (dupQuery) add("dup-query", "Uniqueness", "warn", "Another article targets the same question", `“${dupQuery.title}”. Two articles for one question compete with each other. Merge them, or give this one a different angle.`);
  if (!dupTitle && !dupDesc && !dupQuery && others.length) add("unique", "Uniqueness", "pass", "Title, description and question are unique", "");
  return out;
}
