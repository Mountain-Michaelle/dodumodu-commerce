// The code view's formatter: indents and splits block tags, never touches pre/textarea/inline text, falls back safely.
import assert from "node:assert/strict";
import { formatHtml } from "../shared/scripts/admin/codeview/format.js";

const ws = (s) => s.replace(/\s+/g, "");
const cases = [
  ['<div><p>Hi <b>there</b>  friend</p><ul><li>One</li><li>Two <a href="/x">link</a></li></ul></div>',
   '<div>\n  <p>Hi <b>there</b>  friend</p>\n  <ul>\n    <li>One</li>\n    <li>Two <a href="/x">link</a></li>\n  </ul>\n</div>'],
  ['<section><h2>T</h2><pre>  a\n   b</pre><p>x</p></section>', '<section>\n  <h2>T</h2>\n  <pre>  a\n   b</pre>\n  <p>x</p>\n</section>'],
  ['<div data-row="1"><figure><img src="/a.jpg" alt=""></figure><figure><img src="/b.jpg" alt=""></figure></div>', '<div data-row="1">\n  <figure><img src="/a.jpg" alt=""></figure>\n  <figure><img src="/b.jpg" alt=""></figure>\n</div>'],
  ['<style>.a{color:red}</style><p>x</p>', '<style>\n  .a {\n    color:red\n  }\n</style>\n<p>x</p>'],
  ['<div><style>.a{color:red;margin:0}@media (max-width:600px){.a{color:blue}}</style><p>x</p></div>', '<div>\n  <style>\n    .a {\n      color:red;\n      margin:0\n    }\n    @media (max-width:600px) {\n      .a {\n        color:blue\n      }\n    }\n  </style>\n  <p>x</p>\n</div>'],
  ['<style>.a{content:"}{"}</style>', '<style>\n  .a {\n    content:"}{"\n  }\n</style>'],
  ['<p>plain text only</p>', '<p>plain text only</p>'],
  ['<table><tbody><tr><td>1</td><td>2</td></tr></tbody></table>', '<table>\n  <tbody>\n    <tr>\n      <td>1</td>\n      <td>2</td>\n    </tr>\n  </tbody>\n</table>'],
];
for (const [input, want] of cases) assert.equal(formatHtml(input), want, input);
// idempotent
for (const [, want] of cases) assert.equal(formatHtml(want), want);
// unusual input is returned untouched, and whitespace is the only thing that ever changes
for (const bad of ["<style>.a{color:red</style>", "<div><p>unclosed</div>", "<div></span></div>", "<p>a</p><div>", "", "text only"]) assert.equal(formatHtml(bad), bad);
const big = "<div>" + "<p>Line <em>x</em></p><ul><li>a</li></ul>".repeat(20000) + "</div>";
const t = Date.now(); const out = formatHtml(big); const ms = Date.now() - t;
assert.equal(ws(out), ws(big)); assert.ok(ms < 1500, `20k blocks formatted in ${ms}ms`);
console.log(`code-format ok (${ms}ms for ${Math.round(big.length / 1000)}KB)`);
