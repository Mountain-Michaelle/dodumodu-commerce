// Puts the storefront's script INSIDE a product page, so the browser needs no second request to start it.
//
// Why: the script is deferred and fetched only after the page arrives, so it costs one extra network round trip before the form is
// usable (measured in headless Chromium, 4x CPU slowdown: page ready 666 -> 452 ms on slow 4G and 1549 -> 1011 ms on a 400 ms / 400 kbps
// connection). The price is that the script is no longer cached on its own: every page view downloads it again (about 13 KB gzipped).
//
// CSP is where this breaks silently, so it is checked here, not assumed: the page's policy is a <meta> with a list of allowed inline
// scripts by SHA-256, and a script the policy does not list simply does not run (the form would look fine and never work). This
// module (1) adds the hash of the exact text it writes, (2) re-reads the FINISHED page and refuses to return it unless every executable
// inline script in it is covered, and (3) refuses anything it cannot place exactly (no guessing, no partial rewrite).
//
// Pure (no file system); uses Web Crypto, which the build (Node) and the Worker both have.
import { sha256b64 } from "../middleware/securityHeaders";

const ATTR_UNESCAPE: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&#x27;": "'" };
const ATTR_ESCAPE: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const unescapeAttr = (s: string) => s.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (m) => ATTR_UNESCAPE[m]);
const escapeAttr = (s: string) => s.replace(/[&<>"']/g, (c) => ATTR_ESCAPE[c]);

const CSP_META = /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/;
const INLINE_SCRIPT = /<script(?![^>]*\bsrc\s*=)([^>]*)>([\s\S]*?)<\/script>/gi;
const isDataBlock = (attrs: string) => /\btype\s*=\s*["']?application\/(?:ld\+)?json/i.test(attrs);

/** The page's policy, decoded from its <meta>; "" when it has none. */
export function pageCsp(html: string): string {
  const m = html.match(CSP_META);
  return m ? unescapeAttr(m[1]) : "";
}

/** Every executable inline script in `html` as its CSP hash source, in document order. */
export async function inlineScriptSources(html: string): Promise<string[]> {
  const out: string[] = [];
  for (const m of html.matchAll(INLINE_SCRIPT)) {
    if (isDataBlock(m[1])) continue;
    const h = await sha256b64(m[2]); // already the quoted CSP source: 'sha256-...'
    if (!out.includes(h)) out.push(h);
  }
  return out;
}

/** Throws unless the page has a policy and that policy's script-src allows every executable inline script in the page. */
export async function assertInlineScriptsAllowed(html: string, label = "page"): Promise<void> {
  const csp = pageCsp(html);
  if (!csp) throw new Error(`${label}: no Content-Security-Policy <meta> to check the inline scripts against`);
  const allowed = csp.match(/(?:^|;\s*)script-src([^;]*)/)?.[1] ?? "";
  const missing = (await inlineScriptSources(html)).filter((h) => !allowed.includes(h));
  if (missing.length) throw new Error(`${label}: ${missing.length} inline script(s) are not allowed by the page CSP (${missing.join(" ")})`);
}

export type InlineOptions = {
  jsPath: string;       // "/site.<hash>.min.js": the tag being replaced
  js: string;           // its exact contents
  /** The A/B copy: tells search engines to skip it (its address is for ad traffic only; the canonical already names the main page). */
  variant?: boolean;
};

/** The same page with its script inline. Throws rather than return a page whose policy does not cover every inline script. */
export async function inlineAppScript(html: string, opts: InlineOptions): Promise<string> {
  const tag = `<script src="${opts.jsPath}" defer></script>`;
  const at = html.indexOf(tag);
  if (at < 0 || html.indexOf(tag, at + 1) >= 0) throw new Error(`inline script: expected exactly one ${tag} in the page`);
  if (/<!--/.test(opts.js)) throw new Error("inline script: the bundle contains '<!--', which an inline <script> cannot carry safely");
  // `</script` inside the bundle would end the element early. Written as `<\/script` it is the same text to JavaScript (a string or regex).
  const body = opts.js.replace(/<\/(script)/gi, "<\\/$1");
  const hash = await sha256b64(body);

  const meta = html.match(CSP_META);
  if (!meta) throw new Error("inline script: the page has no Content-Security-Policy <meta>; refusing to inline without a policy to extend");
  const csp = unescapeAttr(meta[1]);
  if (!/(?:^|;\s*)script-src\s/.test(csp)) throw new Error("inline script: the page policy has no script-src");
  const newCsp = csp.replace(/((?:^|;\s*)script-src\s)/, `$1${hash} `);

  let out = html.slice(0, at) + `<script>${body}</script>` + html.slice(at + tag.length);
  out = out.replace(CSP_META, () => `<meta http-equiv="Content-Security-Policy" content="${escapeAttr(newCsp)}">`);
  if (!/<html\b[^>]*>/.test(out)) throw new Error("inline script: no <html> tag");
  out = out.replace(/<html\b/, '<html data-pv="i"'); // the page reports which kind it was (see sendOrderTiming)
  if (opts.variant) {
    const robots = /<meta name="robots" content="[^"]*">/;
    if (!robots.test(out)) throw new Error("inline script: the page has no robots <meta> to mark the A/B copy noindex");
    out = out.replace(robots, '<meta name="robots" content="noindex, follow">');
  }
  await assertInlineScriptsAllowed(out, "inlined page");
  return out;
}
