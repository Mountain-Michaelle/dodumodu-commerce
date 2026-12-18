// Tidies article HTML for reading: 2-space indent, one block tag per line. Pure text in, text out (no DOM), so it is cheap and testable.
// It only ever changes whitespace next to block tags. Text, inline tags, <pre>, <textarea>, <script> and <style> are kept exactly as written,
// and if anything looks unusual (unclosed or mismatched tags) or the result does not match the input once whitespace is ignored,
// the original text is returned untouched. Content appearance never changes.

const BLOCK = new Set("address article aside blockquote body caption col colgroup dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr li main menu nav ol p pre section summary table tbody td tfoot th thead tr ul style script".split(" "));
const VOID = new Set("area base br col embed hr img input link meta param source track wbr".split(" "));
const RAW = new Set(["pre", "textarea", "script", "style"]);
const TOKEN = /<!--[\s\S]*?-->|<\/?[a-zA-Z][^>]*>|[^<]+|</g;

function parse(html) {
  const root = { children: [] };
  const stack = [root];
  let m;
  TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(html))) {
    const t = m[0];
    const top = stack[stack.length - 1];
    if (t.startsWith("<!--")) { top.children.push({ kind: "comment", text: t }); continue; }
    if (t[0] !== "<" || t === "<" || !/^<\/?[a-zA-Z]/.test(t)) { top.children.push({ kind: "text", text: t }); continue; }
    const closing = t[1] === "/";
    const name = (t.match(/^<\/?([a-zA-Z][a-zA-Z0-9:-]*)/) || [])[1].toLowerCase();
    if (closing) {
      if (stack.length < 2 || top.name !== name) return null; // mismatched: leave the text alone
      top.close = t;
      stack.pop();
      continue;
    }
    const node = { kind: "el", name, open: t, children: [], block: BLOCK.has(name) };
    top.children.push(node);
    if (VOID.has(name) || /\/>$/.test(t)) { node.void = true; continue; }
    if (RAW.has(name)) { // keep everything up to the matching close tag exactly as it is
      const re = new RegExp("</" + name + "\\s*>", "ig");
      re.lastIndex = TOKEN.lastIndex;
      const end = re.exec(html);
      if (!end) return null;
      node.raw = html.slice(TOKEN.lastIndex, end.index);
      node.close = end[0];
      TOKEN.lastIndex = end.index + end[0].length;
      continue;
    }
    stack.push(node);
  }
  return stack.length === 1 ? root : null;
}

// An element lays out on several lines only when it holds block content somewhere inside.
function hasBlock(n) {
  if (n.kind === "comment") return false;
  if (n.kind !== "el") return false;
  if (n.block) return true;
  return n.children.some(hasBlock);
}
const flat = (n) => (n.kind === "el" ? n.open + (n.raw !== undefined ? n.raw : n.children.map(flat).join("")) + (n.void ? "" : n.close || "") : n.text);

// CSS inside <style>: one declaration per line, 2-space indent. Whitespace only; strings and comments are copied as written, and a block
// whose braces do not balance is left exactly as it was.
function cssLines(css, pad) {
  const out = [];
  let depth = 0;
  let cur = "";
  let quote = "";
  let paren = 0;
  const ind = () => pad + "  ".repeat(depth + 1);
  const flushPiece = (suffix) => {
    const text = cur.trim();
    cur = "";
    if (text) out.push(ind() + (/["']/.test(text) ? text : text.replace(/\s*\n\s*/g, " ")) + suffix);
    return text;
  };
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (quote) { cur += c; if (c === "\\") cur += css[++i] || ""; else if (c === quote) quote = ""; continue; }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    if (c === "/" && css[i + 1] === "*") { const end = css.indexOf("*/", i + 2); if (end < 0) return null; cur += css.slice(i, end + 2); i = end + 1; continue; }
    if (c === "(") paren++; else if (c === ")") paren--;
    if (paren > 0) { cur += c; continue; }
    if (c === "{") { flushPiece(" {"); depth++; }
    else if (c === "}") { flushPiece(";".slice(1)); if (depth === 0) return null; depth--; out.push(ind() + "}"); }
    else if (c === ";") flushPiece(";");
    else cur += c;
  }
  if (depth !== 0 || quote || cur.trim()) return null;
  return out;
}

function lines(nodes, depth, out) {
  const pad = "  ".repeat(depth);
  let run = []; // consecutive inline pieces share one line
  const flush = () => {
    if (!run.length) return;
    const text = run.map(flat).join("").trim();
    if (text) out.push(pad + text);
    run = [];
  };
  for (const n of nodes) {
    if (n.kind === "el" && hasBlock(n)) {
      flush();
      const css = n.name === "style" && n.raw !== undefined && n.raw.trim() ? cssLines(n.raw, pad) : null;
      if (css) { out.push(pad + n.open); for (const l of css) out.push(l); out.push(pad + n.close); }
      else if (n.raw !== undefined || n.void || !n.children.some(hasBlock)) { // a leaf block: <p>..</p>, <hr>, <pre>..</pre>
        out.push(pad + flat(n));
      } else {
        out.push(pad + n.open);
        lines(n.children, depth + 1, out);
        out.push(pad + n.close);
      }
    } else if (n.kind === "comment") { flush(); out.push(pad + n.text); }
    else run.push(n);
  }
  flush();
}

/** Returns the tidied HTML, or the input unchanged when it cannot be tidied safely. */
export function formatHtml(html) {
  if (typeof html !== "string" || !html.trim()) return html;
  try {
    const tree = parse(html);
    if (!tree) return html;
    const out = [];
    lines(tree.children, 0, out);
    const result = out.join("\n");
    // Proof nothing but whitespace moved: both sides are equal once whitespace is removed.
    if (result.replace(/\s+/g, "") !== html.replace(/\s+/g, "")) return html;
    return result;
  } catch (_) {
    return html;
  }
}
