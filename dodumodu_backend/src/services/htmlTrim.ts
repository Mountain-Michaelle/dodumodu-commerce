// Safe trims of a FINISHED page: things the visitor cannot see, taken out of the HTML that every first load has to download before it paints.
//
//   1. HTML comments (never inside <script>, <style>, <pre> or <textarea>; IE conditional comments are kept)
//   2. icon-sprite <symbol>s that nothing uses: not referenced by any <use href="#id">, not named in any inline script, not named in the
//      site script text (passed in for pages that load it as a file), and not used by the CSS
//   3. the favicon, moved from a data: URI inside every page to one hashed, immutable file (a favicon is never on the critical path)
//
// Deliberately NOT done, because each can change what the visitor sees: removing whitespace between tags (can merge adjacent inline items),
// removing CSS rules (state rules for errors and dialogs look unused until they are used), removing attributes or wrapper elements.
//
// Auto fallback: after trimming, the page is checked against the original. Everything that is not a comment, a removed symbol or the favicon
// link must be byte-identical, and every <use href="#..."> must still find its symbol. If any check fails the ORIGINAL page is returned.

import { createHash } from "node:crypto";

export type TrimMode = "off" | "ab" | "on";

/** off: untouched. ab: plus a trimmed copy of each page at /<slug>/lean/ for testing. on: every page trimmed. */
export function parseTrimMode(raw: string | undefined, whenUnset: TrimMode = "off"): TrimMode {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "") return whenUnset;
  if (v === "off" || v === "ab" || v === "on") return v;
  throw new Error(`HTML_TRIM must be off, ab or on (got "${v.slice(0, 20)}")`);
}

export type TrimResult = {
  html: string;
  files: Record<string, string>;      // extra files the trimmed page needs (the favicon), path -> text
  savedBytes: number;                 // raw bytes removed from the page
  removed: { comments: number; symbols: string[]; favicon: boolean };
  fellBack: string | null;            // why the original was returned, or null
};

const RAW_BLOCKS = /(<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<pre\b[\s\S]*?<\/pre>|<textarea\b[\s\S]*?<\/textarea>)/gi;
const FAVICON = /<link\b[^>]*\brel="icon"[^>]*\bhref="data:image\/svg\+xml,([^"]*)"[^>]*>/gi;

/** Apply `fn` to the parts of the page that are not script/style/pre/textarea. */
const outsideRaw = (html: string, fn: (s: string) => string): string => html.split(RAW_BLOCKS).map((p, i) => (i % 2 ? p : fn(p))).join("");

const stripTrimmable = (html: string): string =>
  outsideRaw(html, (s) => s.replace(/<!--(?!\[if)[\s\S]*?-->/g, "").replace(/<symbol\b[\s\S]*?<\/symbol>/g, "")).replace(/<link\b[^>]*\brel="icon"[^>]*>/gi, "");

/**
 * @param extraText  text of the site script when the page loads it as a file (so an icon named only there is kept)
 * @param faviconPath where the favicon file will be served from, e.g. "/fav.<hash>.svg"; the file's name is built from its content
 */
export function trimPage(html: string, opts: { extraText?: string; faviconPath?: (hash: string) => string } = {}): TrimResult {
  const none = (why: string | null): TrimResult => ({ html, files: {}, savedBytes: 0, removed: { comments: 0, symbols: [], favicon: false }, fellBack: why });
  try {
    const scripts = (html.match(/<script\b[\s\S]*?<\/script>/gi) ?? []).join("\n");
    const styles = (html.match(/<style\b[\s\S]*?<\/style>/gi) ?? []).join("\n");
    const markup = outsideRaw(html, (s) => s);
    const referenced = (id: string): boolean =>
      markup.includes(`#${id}`) || scripts.includes(id) || styles.includes(`#${id}`) || (opts.extraText ?? "").includes(id);

    const removedSymbols: string[] = [];
    let comments = 0;
    let out = outsideRaw(html, (s) => s.replace(/<!--(?!\[if)[\s\S]*?-->/g, () => { comments += 1; return ""; }));
    out = outsideRaw(out, (s) => s.replace(/<symbol\b[^>]*\bid="([^"]+)"[\s\S]*?<\/symbol>/g, (whole, id: string) => {
      if (referenced(id)) return whole;
      removedSymbols.push(id);
      return "";
    }));

    const files: Record<string, string> = {};
    let favicon = false;
    if (opts.faviconPath) {
      out = out.replace(FAVICON, (tag, enc: string) => {
        let svg: string;
        try { svg = decodeURIComponent(enc); } catch { return tag; }
        if (!/^\s*<svg[\s>]/.test(svg) || /<script/i.test(svg)) return tag;
        const path = opts.faviconPath!(createHash("sha256").update(svg).digest("hex").slice(0, 8));
        files[path.replace(/^\//, "")] = svg;
        favicon = true;
        return tag.replace(/\bhref="[^"]*"/, `href="${path}"`);
      });
    }

    // ---- the checks that make a trim safe to ship ----
    if (stripTrimmable(out) !== stripTrimmable(html)) return none("something other than comments, unused symbols and the favicon changed");
    const hasId = (page: string, id: string): boolean => new RegExp(`\\bid="${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(page);
    for (const m of out.matchAll(/<use\b[^>]*\bhref="#([^"]+)"/g)) {
      if (hasId(html, m[1]) && !hasId(out, m[1])) return none(`a <use> points at #${m[1]}, which this trim removed`);
    }
    if (favicon && !/img-src(?:&#39;|[^;])*?(?:&#39;|')self(?:&#39;|')/.test(out) && /Content-Security-Policy/i.test(out)) return none("the page's img-src does not allow the favicon from this site");
    if (out.length > html.length) return none("the trimmed page is larger");

    return { html: out, files, savedBytes: html.length - out.length, removed: { comments, symbols: removedSymbols, favicon }, fellBack: null };
  } catch (err) {
    return none(`trim failed: ${String((err as Error)?.message ?? err).slice(0, 80)}`);
  }
}
