// Safe trims of a FINISHED page: things the visitor cannot see, taken out of the HTML that every first load has to download before it paints.
//
//   1. HTML comments (never inside <script>, <style>, <pre> or <textarea>; IE conditional comments are kept)
//   2. icon-sprite <symbol>s that nothing uses: not referenced by any <use href="#id">, not named in any inline script, not named in the
//      site script text (passed in for pages that load it as a file), and not used by the CSS
//
// Deliberately NOT done, because each can change what the visitor sees: removing whitespace between tags (can merge adjacent inline items),
// removing CSS rules (state rules for errors and dialogs look unused until they are used), removing attributes or wrapper elements.
//
// Auto fallback: after trimming, the page is checked against the original. Everything that is not a comment, a removed symbol
// must be byte-identical, and every <use href="#..."> must still find its symbol. If any check fails the ORIGINAL page is returned.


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
  savedBytes: number;                 // raw bytes removed from the page
  removed: { comments: number; symbols: string[] };
  fellBack: string | null;            // why the original was returned, or null
};

const RAW_BLOCKS = /(<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<pre\b[\s\S]*?<\/pre>|<textarea\b[\s\S]*?<\/textarea>)/gi;

/** Apply `fn` to the parts of the page that are not script/style/pre/textarea. */
const outsideRaw = (html: string, fn: (s: string) => string): string => html.split(RAW_BLOCKS).map((p, i) => (i % 2 ? p : fn(p))).join("");

const stripTrimmable = (html: string): string =>
  outsideRaw(html, (s) => s.replace(/<!--(?!\[if)[\s\S]*?-->/g, "").replace(/<symbol\b[\s\S]*?<\/symbol>/g, ""));

/**
 * @param extraText  text of the site script when the page loads it as a file (so an icon named only there is kept)
 */
export function trimPage(html: string, opts: { extraText?: string } = {}): TrimResult {
  const none = (why: string | null): TrimResult => ({ html, savedBytes: 0, removed: { comments: 0, symbols: [] }, fellBack: why });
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

    // ---- the checks that make a trim safe to ship ----
    if (stripTrimmable(out) !== stripTrimmable(html)) return none("something other than comments and unused symbols changed");
    const hasId = (page: string, id: string): boolean => new RegExp(`\\bid="${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`).test(page);
    for (const m of out.matchAll(/<use\b[^>]*\bhref="#([^"]+)"/g)) {
      if (hasId(html, m[1]) && !hasId(out, m[1])) return none(`a <use> points at #${m[1]}, which this trim removed`);
    }
    if (out.length > html.length) return none("the trimmed page is larger");

    return { html: out, savedBytes: html.length - out.length, removed: { comments, symbols: removedSymbols }, fellBack: null };
  } catch (err) {
    return none(`trim failed: ${String((err as Error)?.message ?? err).slice(0, 80)}`);
  }
}
