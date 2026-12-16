// The ONLY door rich HTML goes through on its way into the blog.
//
// The admin editor is a browser contenteditable: what it produces is whatever the browser, a paste from Word, a browser extension or
// a hand-crafted request put there. None of it is trusted. This module re-builds the article from scratch out of an allow-list:
// every tag, attribute and URL that is not named below is gone, and what is kept is re-serialized (text and attribute values are
// escaped again), so the result cannot carry markup the input did not already contain as plain, permitted structure.
//
// Rules in one place:
//   * tags     only the ones in ALLOWED (below). A tag outside the list is dropped but its text stays; the CONTENT of dangerous
//              containers (script, style, iframe, object, svg, ...) is dropped with it.
//   * attrs    a per-tag allow-list. No id, no on* handlers, no data-* (except the video marker and the size/alignment hints, which are parsed
//              here and re-written, never copied). "style" and "class" are kept only after src/services/blogCss.ts has re-built them from an
//              allow-list of properties; classes are namespaced ("u-") so they cannot collide with the site's own.
//   * design   <style> blocks are not dropped: their rules are re-built by blogCss.ts, scoped under the article and prefixed, and kept
//              as one <style> element at the top of the body (the build moves them into a linked stylesheet: the pages allow no inline CSS).
//   * pasted   a writer who pastes HTML SOURCE into the rich editor gets escaped text (&lt;div&gt;...). When the whole body is that, it is
//              turned back into markup (recoverEscapedMarkup) so the article shows as designed, not as code.
//   * links    http(s), mailto, tel, a path starting with a single "/" or a "#fragment". Everything else (javascript:, data:, vbscript:,
//              protocol-relative //host, entity-obfuscated forms) fails the positive check and loses its href.
//   * images   only our own media (/media/...) or an https origin the caller lists; alt text is mandatory, an image without it is removed
//              (and reported) so every photo in an article is described for screen readers and search engines.
//   * video    a marker <div data-blog-video="youtube:ID"> with a validated provider + id. Nothing from a third party is embedded: the
//              page shows our own thumbnail linking out (see build/blog/sections.mjs), so there is no iframe, script or tracker.
//   * headings h1 becomes h2 (the title is the page's h1); h5/h6 become h4.
//   * limits   input size, nesting depth and element count are bounded, so a hostile document cannot make this (or the build) slow.
//
// The same function runs on every save AND again when a post is published, so the snapshot the build renders was sanitized twice.

import { cleanStyleAttribute, cleanStyleSheet, cleanWidth, cleanAlign, CLASS_PREFIX } from "./blogCss";

export const MAX_BODY_CHARS = 200_000;
const MAX_DEPTH = 24;
const MAX_ELEMENTS = 6_000;

export const VIDEO_PROVIDERS = ["youtube", "vimeo"] as const;
export type VideoProvider = (typeof VIDEO_PROVIDERS)[number];
const VIDEO_ID: Record<VideoProvider, RegExp> = {
  youtube: /^[A-Za-z0-9_-]{11}$/,
  vimeo: /^[0-9]{5,12}$/,
};

/** The address a reader leaves for, from an approved provider and a validated id. Never built from raw input. */
export function videoWatchUrl(provider: VideoProvider, videoId: string): string {
  return provider === "youtube" ? `https://www.youtube.com/watch?v=${videoId}` : `https://vimeo.com/${videoId}`;
}

/** "https://youtu.be/ID", "https://www.youtube.com/watch?v=ID", "https://vimeo.com/ID" (or "youtube:ID") -> { provider, videoId }, else null. */
export function parseVideoUrl(raw: string): { provider: VideoProvider; videoId: string } | null {
  const input = raw.trim();
  const short = input.match(/^(youtube|vimeo):([A-Za-z0-9_-]+)$/);
  if (short) {
    const provider = short[1] as VideoProvider;
    return VIDEO_ID[provider].test(short[2]) ? { provider, videoId: short[2] } : null;
  }
  let url: URL;
  try { url = new URL(input); } catch { return null; }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  let id: string | null = null;
  let provider: VideoProvider | null = null;
  if (host === "youtu.be") { provider = "youtube"; id = url.pathname.slice(1).split("/")[0]; }
  else if (host === "youtube.com" || host === "m.youtube.com") {
    provider = "youtube";
    if (url.pathname === "/watch") id = url.searchParams.get("v");
    else { const m = url.pathname.match(/^\/(?:embed|shorts|live)\/([^/]+)/); id = m ? m[1] : null; }
  } else if (host === "vimeo.com" || host === "player.vimeo.com") {
    provider = "vimeo";
    const m = url.pathname.match(/\/(\d{5,12})(?:\/|$)/);
    id = m ? m[1] : null;
  }
  if (!provider || !id || !VIDEO_ID[provider].test(id)) return null;
  return { provider, videoId: id };
}

type AttrRule = (value: string, ctx: Ctx) => string | null;
type Ctx = { mediaOrigins: string[]; warnings: Set<string>; counts: { images: number; links: number; videos: number } };

const ALLOWED: Record<string, Record<string, AttrRule>> = {
  p: {}, h2: {}, h3: {}, h4: {}, strong: {}, em: {}, ul: {}, ol: {}, li: {}, blockquote: {}, br: {}, hr: {}, code: {}, pre: {},
  sup: {}, sub: {}, figcaption: {}, table: {}, thead: {}, tbody: {}, tr: {}, th: {}, td: {}, div: { "data-row": (v) => (v.trim() === "1" ? "1" : null) },
  section: {}, article: {}, aside: {}, header: {}, footer: {}, span: {}, small: {}, dl: {}, dt: {}, dd: {},
  mark: {}, u: {}, s: {}, del: {}, ins: {}, kbd: {}, cite: {}, q: {}, abbr: { title: (v) => clean(v, 200) }, time: {}, details: {}, summary: {}, address: {},
  figure: { "data-w": (v) => cleanWidth(v), "data-wm": (v) => cleanWidth(v), "data-al": (v) => cleanAlign(v) },
  a: { href: (v) => safeHref(v) },
  img: {
    src: (v, ctx) => safeImageSrc(v, ctx.mediaOrigins),
    alt: (v) => clean(v, 300),
    width: (v) => dimension(v),
    height: (v) => dimension(v),
    "data-w": (v) => cleanWidth(v),
    "data-wm": (v) => cleanWidth(v),
    "data-al": (v) => cleanAlign(v),
  },
};
const CONTAINERS = ["div", "section", "article", "aside", "header", "footer", "dl"];
const RENAME: Record<string, string> = { b: "strong", i: "em", h1: "h2", h5: "h4", h6: "h4", strike: "s", main: "div", nav: "div" };
const VOID = new Set(["br", "hr", "img"]);
// Elements whose CONTENT is code or data, not prose: dropped completely, text included.
const DROP_CONTENT = new Set([
  "script", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "template", "noscript", "head", "title",
  "form", "select", "textarea", "button", "audio", "video", "canvas", "map", "xmp", "plaintext", "noembed", "noframes", "link", "meta",
  "base", "input", "dialog", "portal", "slot",
]);

const clean = (v: string, max: number): string | null => {
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};
const dimension = (v: string): string | null => (/^\d{1,5}$/.test(v.trim()) && Number(v) > 0 ? String(Number(v)) : null);

/** Decodes the entities that can hide a scheme (&#106;avascript:, &colon;, &Tab;, &NewLine;) so the check below sees what a browser would. */
function decodeEntities(input: string): string {
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", colon: ":", tab: "\t", newline: "\n", sol: "/", lpar: "(", rpar: ")" };
  return input.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,9});?/gi, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1].toLowerCase() === "x" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    const hit = named[body.toLowerCase()];
    return hit === undefined ? m : hit;
  });
}

const escText = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => escText(s).replace(/"/g, "&quot;");

/** A link target that is positively one of the allowed forms; everything else is null (the link keeps its text, loses its target). */
export function safeHref(raw: string): string | null {
  const v = decodeEntities(raw).replace(/[\u0000-\u0020\u007f-\u009f\u200b-\u200f\u2028\u2029\ufeff]+/g, "").slice(0, 2000);
  if (!v) return null;
  if (v.startsWith("#")) return /^#[A-Za-z0-9_.:-]*$/.test(v) ? v : null;
  if (v.startsWith("/")) return v.startsWith("//") || v.startsWith("/\\") ? null : (/^[\x21-\x7e]+$/.test(v) ? v : null);
  if (/^https?:\/\//i.test(v)) {
    try { const u = new URL(v); return u.hostname && (u.protocol === "https:" || u.protocol === "http:") ? u.toString() : null; } catch { return null; }
  }
  if (/^mailto:[^\s<>"']+$/i.test(v) || /^tel:[+0-9().-]{3,30}$/i.test(v)) return v;
  return null;
}

/** Our own media (/media/<key>) or an https address on an origin the caller lists. No data:, no other host. */
export function safeImageSrc(raw: string, mediaOrigins: string[]): string | null {
  const v = decodeEntities(raw).replace(/[\u0000- \u007f-\u009f]+/g, "").slice(0, 1000);
  if (v.startsWith("/media/")) return !v.includes("..") && !v.includes("\\") && /^[\x21-\x7e]+$/.test(v) && !/[<>"'`]/.test(v) ? v : null;
  if (/^https:\/\//i.test(v)) {
    try {
      const u = new URL(v);
      if (!mediaOrigins.includes(u.origin) || /[<>"'`]/.test(v)) return null;
      return u.toString();
    } catch { return null; }
  }
  return null;
}

const cleanClass = (v: string): string | null => {
  const names = v.split(/\s+/).filter((c) => /^[A-Za-z][\w-]{0,40}$/.test(c)).slice(0, 8).map((c) => (c.startsWith(CLASS_PREFIX) ? c : `${CLASS_PREFIX}${c}`));
  return names.length ? names.join(" ") : null;
};

/**
 * Pasting HTML SOURCE into a rich editor stores it as visible text (&lt;section&gt;...). If the body is that and nothing else, the writer
 * meant the markup: unwrap the editor's own line wrappers and decode the angle brackets. Mixed content (real headings/lists next to escaped
 * tags) and code samples (<pre>/<code>) are left alone.
 */
export function recoverEscapedMarkup(src: string): string {
  const escaped = (src.match(/&lt;\/?(?:p|div|h[1-6]|ul|ol|li|section|article|aside|header|footer|img|figure|table|style|span|a|blockquote|strong|em|br)\b/gi) || []).length;
  if (escaped < 2) return src;
  if (/<(?:h[1-6]|ul|ol|li|section|article|aside|table|figure|img|style|a|strong|em|pre|code|blockquote)\b/i.test(src)) return src;
  const unwrapped = src.replace(/<\/?(?:p|div|br|span)\b[^>]*>/gi, "\n");
  return unwrapped.replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&");
}

// --- tokenizer -------------------------------------------------------------------------------------------------------------------
type Token =
  | { t: "text"; v: string }
  | { t: "open"; name: string; attrs: Record<string, string>; selfClose: boolean }
  | { t: "close"; name: string };

function tokenize(html: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = html.length;
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt === -1) { out.push({ t: "text", v: html.slice(i) }); break; }
    if (lt > i) out.push({ t: "text", v: html.slice(i, lt) });
    if (html.startsWith("<!--", lt)) { const end = html.indexOf("-->", lt + 4); i = end === -1 ? n : end + 3; continue; }
    if (html.startsWith("<![CDATA[", lt)) { const end = html.indexOf("]]>", lt); i = end === -1 ? n : end + 3; continue; }
    const next = html[lt + 1];
    if (next === "!" || next === "?") { const end = html.indexOf(">", lt); i = end === -1 ? n : end + 1; continue; }
    if (next === "/") {
      const m = /^<\/([A-Za-z][A-Za-z0-9:-]*)[^>]*>?/.exec(html.slice(lt, lt + 300));
      if (m) { out.push({ t: "close", name: m[1].toLowerCase() }); i = lt + m[0].length; continue; }
    } else if (next !== undefined && /[A-Za-z]/.test(next)) {
      const parsed = readTag(html, lt);
      if (parsed) { out.push(parsed.token); i = parsed.end; continue; }
    }
    out.push({ t: "text", v: "<" }); // a lone "<" is just text
    i = lt + 1;
  }
  return out;
}

function readTag(html: string, start: number): { token: Token; end: number } | null {
  const n = html.length;
  let i = start + 1;
  const nameMatch = /^[A-Za-z][A-Za-z0-9:-]*/.exec(html.slice(i, i + 60));
  if (!nameMatch) return null;
  const name = nameMatch[0].toLowerCase();
  i += nameMatch[0].length;
  const attrs: Record<string, string> = {};
  let selfClose = false;
  let guard = 0;
  while (i < n && guard++ < 200) {
    while (i < n && /\s/.test(html[i])) i++;
    if (i >= n) return null;
    if (html[i] === ">") { i++; return { token: { t: "open", name, attrs, selfClose }, end: i }; }
    if (html[i] === "/") { selfClose = html[i + 1] === ">"; i++; continue; }
    const am = /^[^\s"'<>\/=]+/.exec(html.slice(i, i + 80));
    if (!am) { i++; continue; }
    const attr = am[0].toLowerCase();
    i += am[0].length;
    while (i < n && /\s/.test(html[i])) i++;
    let value = "";
    if (html[i] === "=") {
      i++;
      while (i < n && /\s/.test(html[i])) i++;
      const q = html[i];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, i + 1);
        if (close === -1) return null;
        value = html.slice(i + 1, close);
        i = close + 1;
      } else {
        const um = /^[^\s>]*/.exec(html.slice(i, i + 2000))!;
        value = um[0];
        i += um[0].length;
      }
    }
    if (!(attr in attrs)) attrs[attr] = value; // the first one wins, as in a browser
  }
  return null;
}

// --- sanitizer -------------------------------------------------------------------------------------------------------------------
export type SanitizeOptions = {
  /** https origins (besides our own /media/) an <img> may load from, e.g. the R2 delivery host. */
  mediaOrigins?: string[];
};
export type SanitizeResult = {
  html: string;
  /** Things that were removed or changed that the editor should hear about (never an error: the save still succeeds). */
  warnings: string[];
  images: number;
  links: number;
  videos: number;
};

export function sanitizeBlogHtml(input: string, options: SanitizeOptions = {}): SanitizeResult {
  const ctx: Ctx = { mediaOrigins: options.mediaOrigins ?? [], warnings: new Set(), counts: { images: 0, links: 0, videos: 0 } };
  let source = recoverEscapedMarkup(String(input ?? ""));
  if (source.length > MAX_BODY_CHARS) {
    source = source.slice(0, MAX_BODY_CHARS);
    ctx.warnings.add(`The article was longer than ${MAX_BODY_CHARS.toLocaleString("en")} characters; the end was cut off.`);
  }
  const tokens = tokenize(source);
  const out: string[] = [];
  const stack: string[] = []; // names of OPEN output elements
  let dropDepth = 0;
  let dropName = "";
  let elements = 0;
  let styleText: string | null = null; // while inside a <style> block: its raw text
  const styles: string[] = [];

  let rows: number[] = []; // stack depths (after opening) of the open side-by-side rows
  const closeTo = (name: string) => {
    const at = stack.lastIndexOf(name);
    if (at === -1) return;
    while (stack.length > at) out.push(`</${stack.pop()}>`);
    rows = rows.filter((d) => d <= stack.length);
  };
  const needsBlock = (tag: string) => ["p", "h2", "h3", "h4", "ul", "ol", "blockquote", "pre", "figure", "table", "hr", "details", "address", ...CONTAINERS].includes(tag);

  for (const tok of tokens) {
    if (styleText !== null) {
      if (tok.t === "text") styleText += tok.v;
      else if (tok.t === "close" && tok.name === "style") { styles.push(styleText); styleText = null; }
      else if (tok.t === "open") styleText += "<";
      continue;
    }
    if (dropDepth > 0) {
      if (tok.t === "open" && tok.name === dropName && !tok.selfClose) dropDepth++;
      else if (tok.t === "close" && tok.name === dropName) dropDepth--;
      continue;
    }
    if (tok.t === "text") {
      const text = decodeEntities(tok.v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
      if (text.trim() === "" && (stack.length === 0 || ["ul", "ol", "table", "thead", "tbody", "tr"].includes(stack[stack.length - 1]))) continue;
      if (stack.length === 0 && text.trim()) { out.push("<p>"); stack.push("p"); }
      out.push(escText(text));
      continue;
    }
    if (tok.t === "close") {
      const mapped = tok.name in RENAME ? RENAME[tok.name] : tok.name;
      if (mapped && ALLOWED[mapped] && !VOID.has(mapped)) closeTo(mapped);
      continue;
    }
    // open tag
    let name = tok.name;
    if (name === "style" && !tok.selfClose) { styleText = ""; continue; }
    if (DROP_CONTENT.has(name)) {
      ctx.warnings.add(`Removed a <${name}> element: that kind of content is not allowed in an article.`);
      if (!tok.selfClose && !VOID.has(name)) { dropDepth = 1; dropName = name; }
      continue;
    }
    if (name in RENAME) name = RENAME[name];
    if (!name || !ALLOWED[name]) continue; // unknown tag: its text stays, the tag goes
    if (++elements > MAX_ELEMENTS) { ctx.warnings.add("The article has too many elements; the rest was cut off."); break; }

    if (name === "div" && tok.attrs["data-blog-video"] !== undefined) {
      // A video marker: validated provider + id, rewritten from scratch. Its own content is ignored.
      const video = parseVideoUrl(tok.attrs["data-blog-video"]);
      if (video) {
        const floor = rows.length ? rows[rows.length - 1] : 0; // inside a row the video stays in it
        while (stack.length > floor) out.push(`</${stack.pop()}>`);
        let extra = "";
        for (const k of ["data-w", "data-wm", "data-al"] as const) { const v = tok.attrs[k] !== undefined ? (k === "data-al" ? cleanAlign(tok.attrs[k]) : cleanWidth(tok.attrs[k])) : null; if (v) extra += ` ${k}="${escAttr(v)}"`; }
        out.push(`<div data-blog-video="${video.provider}:${video.videoId}"${extra}></div>`);
        ctx.counts.videos += 1;
      } else ctx.warnings.add("A video link was not from an approved provider (YouTube or Vimeo) and was removed.");
      if (!tok.selfClose) { dropDepth = 1; dropName = "div"; }
      continue;
    }

    if (name === "img") {
      const rules = ALLOWED.img;
      const src = tok.attrs.src !== undefined ? rules.src(tok.attrs.src, ctx) : null;
      const alt = tok.attrs.alt !== undefined ? rules.alt(tok.attrs.alt, ctx) : null;
      if (!src) { ctx.warnings.add("An image was removed: it must come from the media library."); continue; }
      if (!alt) { ctx.warnings.add("An image was removed because it has no alt text. Describe the picture for readers who cannot see it."); continue; }
      const w = tok.attrs.width !== undefined ? rules.width(tok.attrs.width, ctx) : null;
      const h = tok.attrs.height !== undefined ? rules.height(tok.attrs.height, ctx) : null;
      if (stack.length === 0) { out.push("<p>"); stack.push("p"); }
      let extra = "";
      for (const k of ["data-w", "data-wm", "data-al"] as const) { const v = tok.attrs[k] !== undefined ? rules[k](tok.attrs[k], ctx) : null; if (v) extra += ` ${k}="${escAttr(v)}"`; }
      const istyle = tok.attrs.style ?? tok.attrs["data-st"];
      const sv = istyle !== undefined ? cleanStyleAttribute(decodeEntities(istyle), ctx.warnings) : null;
      const ic = tok.attrs.class !== undefined ? cleanClass(tok.attrs.class) : null;
      out.push(`<img src="${escAttr(src)}" alt="${escAttr(alt)}"${w && h ? ` width="${w}" height="${h}"` : ""}${extra}${ic ? ` class="${escAttr(ic)}"` : ""}${sv ? ` style="${escAttr(sv)}"` : ""}>`);
      ctx.counts.images += 1;
      continue;
    }

    if (name === "li" && !stack.includes("ul") && !stack.includes("ol")) continue;
    if ((name === "tr" || name === "td" || name === "th" || name === "thead" || name === "tbody") && !stack.includes("table")) continue;
    if (name === "figcaption" && !stack.includes("figure")) continue;
    if (stack.length >= MAX_DEPTH) { ctx.warnings.add("The article is nested too deeply; part of it was flattened."); continue; }

    // Structure repair, small and conservative: a block cannot sit inside a paragraph or a heading; a li closes the previous li.
    if (needsBlock(name)) { while (stack.length && ["p", "h2", "h3", "h4", "strong", "em", "a", "code", "sup", "sub", "span", "small"].includes(stack[stack.length - 1])) out.push(`</${stack.pop()}>`); }
    if (name === "li") closeTo("li");
    if (name === "tr") closeTo("tr");
    if (name === "td" || name === "th") { closeTo("td"); closeTo("th"); }
    if (name === "p") closeTo("p");
    if (["p", "h2", "h3", "h4"].includes(name) && stack.some((s) => ["h2", "h3", "h4"].includes(s))) closeTo("h2"), closeTo("h3"), closeTo("h4");
    if (stack.length === 0 && ["strong", "em", "a", "code", "sup", "sub", "span", "small"].includes(name)) { out.push("<p>"); stack.push("p"); }
    if (["td", "th"].includes(name) && !stack.includes("tr")) continue;
    if (name === "li" && stack[stack.length - 1] !== "ul" && stack[stack.length - 1] !== "ol") continue;

    const rules = ALLOWED[name];
    let attrs = "";
    for (const [attr, rule] of Object.entries(rules)) {
      if (tok.attrs[attr] === undefined) continue;
      const v = rule(tok.attrs[attr], ctx);
      if (v !== null) attrs += ` ${attr}="${escAttr(v)}"`;
      else if (name === "a" && attr === "href") ctx.warnings.add("A link was not an allowed address (https, mailto, tel or a page on this site) and lost its target.");
    }
    {
      const styleRaw = tok.attrs.style ?? tok.attrs["data-st"];
      const style = styleRaw !== undefined ? cleanStyleAttribute(decodeEntities(styleRaw), ctx.warnings) : null;
      const cls = tok.attrs.class !== undefined ? cleanClass(tok.attrs.class) : null;
      if (cls) attrs += ` class="${escAttr(cls)}"`;
      if (style) attrs += ` style="${escAttr(style)}"`;
    }
    if (name === "a") {
      if (!attrs) { continue; } // a link with no safe target is just its text
      const external = /href="https?:/i.test(attrs);
      attrs += external ? ' rel="noopener noreferrer"' : "";
      ctx.counts.links += 1;
    }
    if (VOID.has(name)) { out.push(`<${name}${attrs}>`); continue; }
    out.push(`<${name}${attrs}>`);
    stack.push(name);
    if (name === "div" && attrs.includes(' data-row="1"')) rows.push(stack.length);
  }
  while (stack.length) out.push(`</${stack.pop()}>`);

  let html = out.join("")
    .replace(/<p>(\s|<br>)*<\/p>/g, "")
    .replace(/<(strong|em|code|sup|sub)>\s*<\/\1>/g, "")
    .replace(/<(h[234])>\s*<\/\1>/g, "")
    .replace(/<figure>\s*<\/figure>/g, "");
  html = html.replace(/\s*(<\/?(?:p|h2|h3|h4|ul|ol|li|blockquote|pre|figure|figcaption|table|thead|tbody|tr|th|td|hr|div|section|article|aside|header|footer|dl|dt|dd)\b[^>]*>)\s*/g, "$1").trim();
  if (styleText !== null) styles.push(styleText);
  const css = styles.length ? cleanStyleSheet(styles.join("\n"), ctx.warnings) : "";
  if (css) html = `<style>${css}</style>${html}`;
  return { html, warnings: [...ctx.warnings], images: ctx.counts.images, links: ctx.counts.links, videos: ctx.counts.videos };
}

/** Plain text of sanitized HTML (word counts, reading time, the SEO checklist). Not a security boundary: it only reads our own output. */
export function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<(?:br|\/p|\/h[2-4]|\/li|\/tr|\/blockquote|\/figcaption|hr)\b[^>]*>/g, " ").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
}
