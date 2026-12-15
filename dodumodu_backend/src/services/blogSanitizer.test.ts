import { test } from "node:test";
import assert from "node:assert/strict";
import { sanitizeBlogHtml, parseVideoUrl, safeHref, htmlToText } from "./blogSanitizer";

const clean = (h: string, o = {}) => sanitizeBlogHtml(h, o).html;

test("keeps ordinary article structure and renames b/i/h1", () => {
  assert.equal(clean("<h1>Title</h1><p>Hello <b>bold</b> and <i>it</i></p>"), "<h2>Title</h2><p>Hello <strong>bold</strong> and <em>it</em></p>");
  assert.equal(clean("<ul><li>a</li><li>b</li></ul>"), "<ul><li>a</li><li>b</li></ul>");
  assert.equal(clean("plain text"), "<p>plain text</p>");
});

test("script, style, iframe, svg and their content are removed completely", () => {
  for (const bad of [
    "<script>alert(1)</script>", "<style>p{x:y}</style>", '<iframe src="https://evil"></iframe>', "<svg onload=alert(1)><circle/></svg>",
    "<object data=x></object>", "<math><mi>x</mi></math>", "<template><b>x</b></template>", "<noscript><img src=x></noscript>", "<form><input></form>",
  ]) {
    const out = clean(`<p>ok</p>${bad}<p>after</p>`);
    assert.equal(out, "<p>ok</p><p>after</p>", bad);
  }
});

test("event handlers, style, class, id and unknown attributes never survive", () => {
  const out = clean('<p onclick="x()" style="color:red" class="a" id="b" data-x="1" onmouseover=alert(1)>hi</p>');
  assert.equal(out, "<p>hi</p>");
});

test("javascript:, data:, vbscript: and entity-disguised links lose their target", () => {
  for (const href of [
    "javascript:alert(1)", "JaVaScRiPt:alert(1)", " java\tscript:alert(1)", "&#106;avascript:alert(1)", "javascript&colon;alert(1)",
    "java&Tab;script:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:x", "//evil.example/x", "/\\evil.example", "\u0001javascript:x",
    "&#x6A;&#x61;vascript:alert(1)", "jav&#x09;ascript:alert(1)", "file:///etc/passwd",
  ]) {
    const out = clean(`<p><a href="${href}">link</a></p>`);
    assert.equal(out, "<p>link</p>", href);
  }
  assert.equal(clean('<p><a href="https://example.com/a?b=1&amp;c=2">x</a></p>'), '<p><a href="https://example.com/a?b=1&amp;c=2" rel="noopener noreferrer">x</a></p>');
  assert.equal(clean('<p><a href="/glow-serum/">x</a></p>'), '<p><a href="/glow-serum/">x</a></p>');
  assert.equal(safeHref("mailto:hi@example.com"), "mailto:hi@example.com");
  assert.equal(safeHref("tel:+2348012345678"), "tel:+2348012345678");
});

test("images: only our media, only with alt text", () => {
  assert.equal(clean('<img src="/media/uploads/a.jpg" alt="A jar of serum" width="800" height="600">'), '<p><img src="/media/uploads/a.jpg" alt="A jar of serum" width="800" height="600"></p>');
  assert.equal(clean('<img src="/media/uploads/a.jpg">'), "");
  assert.equal(clean('<img src="/media/uploads/a.jpg" alt="  ">'), "");
  assert.equal(clean('<img src="https://evil.example/a.jpg" alt="x">'), "");
  assert.equal(clean('<img src="data:image/svg+xml,<svg onload=alert(1)>" alt="x">'), "");
  assert.equal(clean('<img src="/media/../secret" alt="x">'), "");
  assert.equal(clean('<img src="javascript:alert(1)" alt="x">'), "");
  assert.equal(clean('<img src="https://cdn.example.com/a.jpg" alt="x">', { mediaOrigins: ["https://cdn.example.com"] }), '<p><img src="https://cdn.example.com/a.jpg" alt="x"></p>');
  assert.equal(clean('<img src=/media/uploads/a.jpg alt="x" onerror=alert(1)>'), '<p><img src="/media/uploads/a.jpg" alt="x"></p>');
});

test("alt and text are escaped again, so quotes and angle brackets cannot reopen markup", () => {
  const out = clean('<img src="/media/uploads/a.jpg" alt=\'x" onerror="alert(1)\'><p>1 < 2 && "q" > 0</p>');
  assert.ok(!/onerror=" ?alert/.test(out.replace(/&quot;/g, "")) || out.includes("&quot;"), out);
  assert.ok(!out.includes('alt="x" onerror'), out);
  assert.match(out, /<p>1 &lt; 2 &amp;&amp; "q" &gt; 0<\/p>/);
});

test("video markers: approved providers and valid ids only", () => {
  assert.equal(clean('<div data-blog-video="youtube:dQw4w9WgXcQ"></div>'), '<div data-blog-video="youtube:dQw4w9WgXcQ"></div>');
  assert.equal(clean('<div data-blog-video="vimeo:123456789"><script>x</script></div>'), '<div data-blog-video="vimeo:123456789"></div>');
  assert.equal(clean('<div data-blog-video="evil:abc">text</div>'), "<p>text</p>");
  assert.equal(clean('<div data-blog-video="youtube:short">text</div>'), "<p>text</p>");
  assert.deepEqual(parseVideoUrl("https://youtu.be/dQw4w9WgXcQ"), { provider: "youtube", videoId: "dQw4w9WgXcQ" });
  assert.deepEqual(parseVideoUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3"), { provider: "youtube", videoId: "dQw4w9WgXcQ" });
  assert.deepEqual(parseVideoUrl("https://vimeo.com/123456789"), { provider: "vimeo", videoId: "123456789" });
  assert.equal(parseVideoUrl("http://youtu.be/dQw4w9WgXcQ"), null);
  assert.equal(parseVideoUrl("https://evil.example/watch?v=dQw4w9WgXcQ"), null);
  assert.equal(parseVideoUrl("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ"), null);
});

test("comments, doctype, CDATA, broken and mismatched markup produce well-formed output", () => {
  assert.equal(clean("<!-- x --><!DOCTYPE html><p>a</p><![CDATA[x]]>"), "<p>a</p>");
  assert.equal(clean("<p>a<b>b</p><p>c"), "<p>a<strong>b</strong></p><p>c</p>");
  assert.equal(clean("<p>unterminated <a href='/x"), "<p>unterminated &lt;a href='/x</p>");
  assert.equal(clean("<li>stray</li>"), "<p>stray</p>");
  assert.equal(clean("<p></p><p> </p><h2></h2>"), "");
});

test("size and depth are bounded", () => {
  const deep = "<blockquote>".repeat(500) + "x" + "</blockquote>".repeat(500);
  const r = sanitizeBlogHtml(deep);
  assert.ok(r.html.length < 20_000);
  const big = sanitizeBlogHtml("<p>a</p>".repeat(100_000));
  assert.ok(big.warnings.length > 0);
  assert.ok(big.html.length <= 200_000 * 1.2);
});

test("idempotent: sanitizing the output again changes nothing", () => {
  const messy = '<h1>T</h1><p onclick=x>a <b>b</b><a href="https://e.com">l</a><img src="/media/uploads/a.jpg" alt="x"></p><script>1</script><ul><li>1<li>2</ul><div data-blog-video="youtube:dQw4w9WgXcQ"></div><table><tr><td>c</table>';
  const once = clean(messy);
  assert.equal(clean(once), once);
});

test("htmlToText reads our own output", () => {
  assert.equal(htmlToText("<h2>A</h2><p>b &amp; c</p><ul><li>d</li></ul>"), "A b & c d");
});
