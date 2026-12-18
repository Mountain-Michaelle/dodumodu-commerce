// Formatted copy for the product page: the summary under the product, and the descriptions of the middle and final call-to-action.
//
// The admin may paste or type HTML with real formatting (bold, italic, underline, colour, size, alignment, lists, headings, highlight).
// It goes through the blog sanitizer first (allow-listed tags, attributes and CSS, re-serialised, bounded), and then is narrowed again to
// what suits a sales page: no pictures, videos, tables or <style> blocks, and links only to this page (#anchor) or to customer care
// (tel:, mailto:), because this page is a lead funnel and nothing on it may lead away from it.
import { sanitizeBlogHtml } from "../services/blogSanitizer";

const TAGS = new Set("p br strong b em i u s del ins mark small sub sup span a ul ol li h2 h3 h4 blockquote div code".split(" "));
const DROP_WITH_CONTENT = /<(style|figure|script|iframe|object|embed|svg|table|video)\b[^>]*>[\s\S]*?<\/\1>/gi;
const SAFE_HREF = /^(#[\w-]*|tel:[+\d\s().-]{3,30}|mailto:[^\s"<>]{3,120})$/i;

/** True when the text carries markup (an opening tag), so plain-text copy keeps its old paragraph handling. */
export function looksLikeHtml(value: string): boolean {
  return /<\/?[a-z][a-z0-9]*(\s[^>]*)?>/i.test(value);
}

export function sanitizeCopyHtml(value: string, max = 4000): string {
  const raw = String(value ?? "").replace(/\r\n?/g, "\n");
  const clean = sanitizeBlogHtml(raw.slice(0, 60_000)).html.replace(DROP_WITH_CONTENT, "");
  const out = clean.replace(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/gi, (_all, slash: string, name: string, attrs: string) => {
    const tag = name.toLowerCase();
    if (!TAGS.has(tag)) return "";
    if (slash) return `</${tag}>`;
    let kept = "";
    for (const m of attrs.matchAll(/([a-z][a-z-]*)="([^"]*)"/gi)) {
      const key = m[1].toLowerCase();
      if (key === "style" && m[2].trim()) kept += ` style="${m[2]}"`;
      else if (key === "href" && tag === "a") {
        const href = m[2].replace(/&amp;/g, "&").trim();
        if (SAFE_HREF.test(href)) kept += ` href="${m[2]}"`;
      }
    }
    if (tag === "a" && !kept.includes("href=")) return ""; // a link that is not allowed becomes plain text
    return `<${tag}${kept}>`;
  });
  // A dropped opening <a> leaves its closing tag without a partner; rebuilding through a tag counter removes strays.
  const stack: string[] = [];
  const balanced = out.replace(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>/gi, (all, slash: string, name: string) => {
    const tag = name.toLowerCase();
    if (tag === "br") return all;
    if (!slash) { stack.push(tag); return all; }
    const at = stack.lastIndexOf(tag);
    if (at < 0) return "";
    stack.length = at;
    return all;
  });
  const closing = stack.reverse().map((t) => `</${t}>`).join("");
  return (balanced + closing).trim().slice(0, max);
}
