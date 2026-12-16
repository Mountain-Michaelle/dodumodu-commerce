// The only door CSS goes through on its way into a blog article (inline style="" attributes and pasted <style> blocks).
//
// A writer who pastes a designed block (cards, columns, a coloured note, a grid) expects it to look designed. A browser would also let
// that CSS reach out of the article: cover the page with position:fixed, load a tracker with url(), push the page wider than the phone,
// or hide the buy button. So nothing is passed through: every declaration is re-built from an allow-list of properties whose values are
// checked against a strict grammar, and anything else is dropped.
//
// Layout safety is added on top, not left to the writer: widths can never exceed 100% (the build adds max-width:100% to every box),
// negative margins and fixed heights are refused, rows wrap, multi-column grids collapse to one column on phones, floats stop floating on
// phones. "Never scroll sideways" is a rule of the system.

const NUM = String.raw`-?\d{1,4}(?:\.\d{1,3})?`;
const LEN = String.raw`(?:0|${NUM}(?:px|em|rem|%|vw|vh|ch)?)`;
const POS_LEN = String.raw`(?:0|\d{1,4}(?:\.\d{1,3})?(?:px|em|rem|%|ch)?)`; // never negative
const COLOR = String.raw`(?:#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,30}|(?:rgb|rgba|hsl|hsla)\(\s*[\d.%,\s/-]{3,60}\))`;
const FUNCS = new Set(["rgb", "rgba", "hsl", "hsla", "linear-gradient", "radial-gradient", "repeat", "minmax", "calc", "clamp", "min", "max"]);

const re = (s: string) => new RegExp(`^${s}$`, "i");
const list = (item: string, max = 4) => re(String.raw`${item}(?:\s+${item}){0,${max - 1}}`);
const kw = (...words: string[]) => re(`(?:${words.join("|")})`);

type Check = (value: string) => boolean;
const pattern = (r: RegExp): Check => (v) => r.test(v);

const BORDER_STYLE = "none|solid|dashed|dotted|double";
const border = pattern(re(String.raw`(?:${POS_LEN}\s+)?(?:(?:${BORDER_STYLE})\s*)?(?:${COLOR})?`));
const sides4 = pattern(list(LEN));
const sides4Pos = pattern(list(POS_LEN));
const gradient = (v: string) => /^(?:linear|radial)-gradient\([#a-zA-Z0-9\s%.,()\/-]{3,300}\)$/i.test(v) && !/url\s*\(/i.test(v);

// property -> value check. An absent property is not allowed.
const PROPS: Record<string, Check> = {
  color: pattern(re(COLOR)),
  background: (v) => pattern(re(COLOR))(v) || gradient(v),
  "background-color": pattern(re(COLOR)),
  "background-image": gradient,
  border, "border-top": border, "border-right": border, "border-bottom": border, "border-left": border,
  "border-color": pattern(list(COLOR)), "border-width": sides4Pos, "border-style": pattern(kw(...BORDER_STYLE.split("|"))),
  "border-radius": sides4Pos,
  margin: (v) => sides4(v) && !/-\d/.test(v), "margin-top": pattern(re(String.raw`${POS_LEN}|auto`)), "margin-bottom": pattern(re(String.raw`${POS_LEN}|auto`)),
  "margin-left": pattern(re(String.raw`${POS_LEN}|auto`)), "margin-right": pattern(re(String.raw`${POS_LEN}|auto`)),
  padding: sides4Pos, "padding-top": pattern(re(POS_LEN)), "padding-bottom": pattern(re(POS_LEN)), "padding-left": pattern(re(POS_LEN)), "padding-right": pattern(re(POS_LEN)),
  width: (v) => v === "auto" || (pattern(re(POS_LEN))(v) && !(v.endsWith("%") && parseFloat(v) > 100) && !/vw$/i.test(v)),
  "max-width": (v) => v === "none" || (pattern(re(POS_LEN))(v) && !(v.endsWith("%") && parseFloat(v) > 100)),
  "min-height": pattern(re(POS_LEN)), "aspect-ratio": pattern(re(String.raw`\d{1,3}(?:\s*\/\s*\d{1,3})?`)),
  "font-size": pattern(re(POS_LEN)), "font-weight": pattern(kw("normal", "bold", "bolder", "lighter", "[1-9]00")), "font-style": pattern(kw("normal", "italic")),
  "font-family": (v) => /^[A-Za-z0-9\s,'"-]{1,120}$/.test(v), "line-height": pattern(re(String.raw`(?:normal|\d{1,2}(?:\.\d{1,3})?(?:px|em|rem|%)?)`)),
  "letter-spacing": pattern(re(LEN)), "text-align": pattern(kw("left", "right", "center", "justify", "start", "end")),
  "text-transform": pattern(kw("none", "uppercase", "lowercase", "capitalize")), "text-decoration": pattern(re(String.raw`(?:none|underline|line-through)(?:\s+${COLOR})?`)),
  "white-space": pattern(kw("normal", "nowrap", "pre-wrap")), "vertical-align": pattern(kw("baseline", "top", "middle", "bottom")),
  display: pattern(kw("block", "inline", "inline-block", "flex", "inline-flex", "grid")),
  float: pattern(kw("left", "right", "none")), clear: pattern(kw("left", "right", "both", "none")),
  flex: pattern(re(String.raw`(?:\d{1,3}(?:\.\d{1,3})?(?:\s+\d{1,3}(?:\.\d{1,3})?)?(?:\s+(?:auto|${POS_LEN}))?|auto|none|initial)`)),
  "flex-direction": pattern(kw("row", "column", "row-reverse", "column-reverse")), "flex-wrap": pattern(kw("wrap", "nowrap", "wrap-reverse")),
  "flex-grow": pattern(re(String.raw`\d{1,3}`)), "flex-shrink": pattern(re(String.raw`\d{1,3}`)), "flex-basis": pattern(re(String.raw`(?:auto|${POS_LEN})`)),
  "justify-content": pattern(kw("flex-start", "flex-end", "center", "space-between", "space-around", "space-evenly", "start", "end")),
  "align-items": pattern(kw("flex-start", "flex-end", "center", "stretch", "baseline", "start", "end")), "align-self": pattern(kw("auto", "flex-start", "flex-end", "center", "stretch", "baseline")),
  gap: sides4Pos, "row-gap": pattern(re(POS_LEN)), "column-gap": pattern(re(POS_LEN)),
  "grid-template-columns": pattern(re(String.raw`[\sA-Za-z0-9%.,()\/-]{1,120}`)),
  "box-shadow": pattern(re(String.raw`(?:inset\s+)?(?:${LEN}\s+){2,3}(?:${LEN}\s+)?${COLOR}`)),
  opacity: pattern(re(String.raw`(?:0|1|0?\.\d{1,3})`)), overflow: pattern(kw("hidden", "auto", "visible")),
  "list-style-type": pattern(kw("disc", "circle", "square", "decimal", "none")), "object-fit": pattern(kw("cover", "contain", "fill")),
  "text-indent": pattern(re(POS_LEN)),
};

/** One value: bans everything outside a small alphabet and any function that is not on the list (url(), expression(), var(), attr() ...). */
function safeValue(prop: string, raw: string): string | null {
  const value = raw.replace(/!important/gi, "").replace(/\s+/g, " ").trim();
  if (!value || value.length > 300) return null;
  if (/[\;{}<>@\u0000-\u001f]|\/\*|\*\//.test(value)) return null;
  if (/(?:url|expression|var|attr|image-set|element|env|-moz-|-webkit-)/i.test(value)) return null;
  for (const m of value.matchAll(/([a-z-]+)\s*\(/gi)) if (!FUNCS.has(m[1].toLowerCase())) return null;
  const check = PROPS[prop];
  return check && check(value) ? value : null;
}

/** "color:red; width: 50%" -> [["color","red"],["width","50%"]] with only allowed, validated declarations. */
export function cleanDeclarations(text: string, warnings?: Set<string>): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const seen = new Set<string>();
  for (const part of text.replace(/\/\*[\s\S]*?\*\//g, "").split(";")) {
    const at = part.indexOf(":");
    if (at < 1) continue;
    const prop = part.slice(0, at).trim().toLowerCase();
    const value = safeValue(prop, part.slice(at + 1));
    if (value === null) { if (prop && warnings && prop in PROPS) warnings.add(`A style value for "${prop}" was not allowed and was removed.`); else if (prop && warnings) warnings.add(`The style property "${prop}" is not supported and was removed.`); continue; }
    if (seen.has(prop)) { const i = out.findIndex((d) => d[0] === prop); out[i] = [prop, value]; } else { seen.add(prop); out.push([prop, value]); }
  }
  return out;
}

export const declarationsToString = (d: Array<[string, string]>) => d.map(([p, v]) => `${p}:${v}`).join(";");

/** The inline style attribute value as it is stored (canonical, validated). */
export function cleanStyleAttribute(text: string, warnings?: Set<string>): string | null {
  const d = cleanDeclarations(text, warnings);
  return d.length ? declarationsToString(d) : null;
}

// --- <style> blocks --------------------------------------------------------------------------------------------------------------------
const SELECTOR_TAGS = new Set(["p", "h2", "h3", "h4", "ul", "ol", "li", "a", "img", "figure", "figcaption", "blockquote", "table", "thead", "tbody", "tr", "th", "td", "div", "section", "article", "aside", "header", "footer", "span", "strong", "em", "small", "hr", "code", "pre", "h1", "h5", "h6", "dl", "dt", "dd", "mark", "u", "s", "del", "ins", "kbd", "cite", "q", "abbr", "time", "details", "summary", "address"]);
const TAG_ALIAS: Record<string, string> = { h1: "h2", h5: "h4", h6: "h4", body: "", html: "", ":root": "" };
export const CLASS_PREFIX = "u-";

/** One selector (no commas) -> scoped selector under .prose, or null when it uses anything but tags, classes and a few pseudo-classes. */
function scopeSelector(sel: string): string | null {
  const s = sel.trim().replace(/\s*>\s*/g, " > ").replace(/\s+/g, " ");
  if (!s || s.length > 120) return null;
  const parts = s.split(" ");
  if (parts[0] === ".prose") parts.shift(); // already scoped (a stylesheet read back from storage)
  const out: string[] = [];
  for (const part of parts) {
    if (part === ">") { out.push(">"); continue; }
    const m = /^([a-z][a-z0-9]*|:root)?((?:\.[A-Za-z][\w-]{0,40})*)((?::(?:hover|first-child|last-child|nth-child\(\d{1,2}\)|nth-child\((?:odd|even)\)))*)$/i.exec(part);
    if (!m) return null;
    let tag = m[1]?.toLowerCase() ?? "";
    if (tag in TAG_ALIAS) tag = TAG_ALIAS[tag]; else if (tag && !SELECTOR_TAGS.has(tag)) return null;
    const classes = (m[2] || "").replace(/\.([A-Za-z][\w-]*)/g, (_x, c: string) => `.${c.startsWith(CLASS_PREFIX) ? c : CLASS_PREFIX + c}`);
    if (!tag && !classes && !m[3]) { out.push(""); continue; } // body / html / :root = the article itself
    out.push(`${tag}${classes}${m[3] || ""}`);
  }
  const joined = out.filter((x) => x !== "").join(" ").trim();
  if (/^>/.test(joined) || /> *$/.test(joined)) return null;
  return `.prose${joined ? ` ${joined}` : ""}`;
}

/**
 * The text of one or more <style> blocks -> clean, scoped CSS. Supports rules and one level of @media (min/max-width in px).
 * Everything else (@import, @font-face, @keyframes, selectors on ids or attributes, unknown properties) is skipped.
 */
export function cleanStyleSheet(text: string, warnings?: Set<string>): string {
  const src = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@(?:import|charset|namespace)[^;{}]*;/gi, () => { warnings?.add("An @import was removed: styles cannot load other files."); return ""; }).slice(0, 60_000);
  const out: string[] = [];
  let budget = 400; // rules
  const readRules = (chunk: string, allowMedia: boolean): string[] => {
    const rules: string[] = [];
    let i = 0;
    while (i < chunk.length && budget > 0) {
      const open = chunk.indexOf("{", i);
      if (open === -1) break;
      const head = chunk.slice(i, open).trim();
      let depth = 1;
      let j = open + 1;
      while (j < chunk.length && depth > 0) { if (chunk[j] === "{") depth++; else if (chunk[j] === "}") depth--; j++; }
      const inner = chunk.slice(open + 1, depth === 0 ? j - 1 : j);
      i = j;
      if (head.startsWith("@")) {
        const media = /^@media\s+(?:screen\s+and\s+)?\(\s*(max|min)-width\s*:\s*(\d{2,4})px\s*\)$/i.exec(head);
        if (media && allowMedia) {
          const inside = readRules(inner, false);
          if (inside.length) rules.push(`@media (${media[1].toLowerCase()}-width:${media[2]}px){${inside.join("")}}`);
        } else warnings?.add(`The CSS rule "${head.split(/\s/)[0]}" is not supported and was removed.`);
        continue;
      }
      const selectors = head.split(",").map(scopeSelector);
      if (selectors.some((s) => s === null)) { warnings?.add(`The CSS selector "${head.slice(0, 40)}" is not supported (use tags and classes) and was removed.`); continue; }
      const decls = cleanDeclarations(inner, warnings);
      if (!decls.length) continue;
      budget -= 1;
      rules.push(`${selectors.join(",")}{${declarationsToString(decls)}}`);
    }
    return rules;
  };
  out.push(...readRules(src, true));
  return out.join("\n");
}

// --- size / alignment of images and videos (data-w, data-wm, data-al) --------------------------------------------------------------------
export const ALIGNS = ["left", "center", "right", "full"] as const;
/** "40%" or "320px" (never above 100% or 2000px). */
export function cleanWidth(v: string): string | null {
  const m = /^(\d{1,4}(?:\.\d{1,2})?)(%|px)$/.exec(v.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (n <= 0) return null;
  if (m[2] === "%" ? n > 100 : n > 2000) return null;
  return `${n}${m[2]}`;
}
export const cleanAlign = (v: string): string | null => ((ALIGNS as readonly string[]).includes(v.trim().toLowerCase()) ? v.trim().toLowerCase() : null);
