import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeCopyHtml, looksLikeHtml } from "./copyHtml";

test('the copy sanitiser keeps formatting and drops pictures, tables, scripts and links that leave the page', () => {
  const html = sanitizeCopyHtml('<h2 style="text-align:center">Big</h2><p style="color:#b00020;font-size:20px"><b>Bold</b> <u>under</u> <mark>hi</mark></p><ul><li>One</li></ul><img src="/media/a.jpg" alt="x"><a href="https://evil.test">out</a> <a href="#order-form">order</a> <script>alert(1)</script><table><tr><td>t</td></tr></table>')
  assert.match(html, /<h2 style="text-align: ?center/)
  assert.match(html, /<p style="[^"]*color/)
  for (const keep of ['<strong>Bold</strong>', '<u>under</u>', '<mark>hi</mark>', '<li>One</li>', '<a href="#order-form">order</a>']) assert.ok(html.includes(keep), keep)
  for (const gone of ['<img', 'evil.test', 'script', 'alert', '<table', '<td']) assert.ok(!html.includes(gone), gone)
  assert.ok(html.includes('out')) // the words of a removed link stay
})


test("plain text is not mistaken for markup", () => {
  assert.equal(looksLikeHtml("3 < 5 and 7 > 2"), false);
  assert.equal(looksLikeHtml("a <b>b</b>"), true);
});
