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

test("event handlers, id and unknown attributes never survive; style and class only in their cleaned, namespaced form", () => {
  const out = clean('<p onclick="x()" style="color:red" class="a" id="b" data-x="1" onmouseover=alert(1)>hi</p>');
  assert.equal(out, '<p class="u-a" style="color:red">hi</p>');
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
  assert.equal(clean('<p>a</p><div data-blog-video="evil:abc">text</div>'), "<p>a</p>");
  assert.equal(clean('<p>a</p><div data-blog-video="youtube:short">text</div>'), "<p>a</p>");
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

// ---- design layer ----
import { cleanStyleAttribute, cleanStyleSheet, cleanWidth } from "./blogCss";

test("pasted HTML source (escaped text) becomes real markup; real code samples and mixed content are left alone", () => {
  const pasted = sanitizeBlogHtml("<br><p>&lt;article&gt; &lt;h2&gt;Title&lt;/h2&gt;<br>&lt;p&gt;Hi &amp;amp; bye&lt;/p&gt; &lt;/article&gt;</p>").html;
  assert.match(pasted, /<h2>Title<\/h2>/);
  assert.doesNotMatch(pasted, /&lt;h2/);
  const code = sanitizeBlogHtml("<p>Use</p><pre><code>&lt;div&gt;&lt;p&gt;x&lt;/p&gt;&lt;/div&gt;</code></pre>").html;
  assert.match(code, /&lt;div&gt;/);
});

test("styles are rebuilt from an allow-list: layout kept, url()/position/negative margins/widths over 100% refused", () => {
  const s = cleanStyleAttribute("display:flex; color:#333; position:fixed; background:url(//evil/x.png); margin:-20px; width:150%; width:40%; behavior:x; padding:12px 16px");
  assert.equal(s, "display:flex;color:#333;width:40%;padding:12px 16px");
  assert.equal(cleanStyleAttribute("background-image:linear-gradient(135deg,#fde,#fed)"), "background-image:linear-gradient(135deg,#fde,#fed)");
  assert.equal(cleanStyleAttribute("width:expression(alert(1))"), null);
  assert.equal(cleanWidth("120%"), null);
  assert.equal(cleanWidth("320px"), "320px");
});

test("a <style> block is scoped under the article, classes are namespaced, unsafe rules and selectors are dropped, and re-sanitizing is stable", () => {
  const first = sanitizeBlogHtml('<style>body{color:#222} .card{padding:10px} #x{color:red} @import url(//evil.css); .card>p{margin:0}</style><div class="card"><p>x</p></div>').html;
  assert.match(first, /^<style>\.prose\{color:#222\}\n\.prose \.u-card\{padding:10px\}\n\.prose \.u-card > p\{margin:0\}<\/style>/);
  assert.doesNotMatch(first, /#x|import|evil/);
  assert.match(first, /<div class="u-card"><p>x<\/p><\/div>/);
  assert.equal(sanitizeBlogHtml(first).html, first);
  assert.equal(cleanStyleSheet("@media (max-width:600px){.a{color:red}}"), "@media (max-width:600px){.prose .u-a{color:red}}");
});

test("size and alignment hints survive on figures, images and video markers; junk values do not", () => {
  const h = sanitizeBlogHtml('<figure data-w="40%" data-wm="100%" data-al="left" onclick="x"><img src="/media/a.jpg" alt="a" data-w="999%"></figure><div data-blog-video="youtube:abcdefghijk" data-w="60%" data-al="center"></div>').html;
  assert.equal(h, '<figure data-w="40%" data-wm="100%" data-al="left"><img src="/media/a.jpg" alt="a"></figure><div data-blog-video="youtube:abcdefghijk" data-w="60%" data-al="center"></div>');
});

test("nothing script-like survives the design layer", () => {
  const h = sanitizeBlogHtml('<div style="x:y" class="a b" id="i" onmouseover="e()"><span style="color:red;background:url(javascript:1)">t</span><script>1</script></div>').html;
  assert.doesNotMatch(h, /onmouseover|javascript|<script|id=/);
});

test("a snapshot saved while pasted HTML was escaped text is repaired by sanitizing it again (what /ci/blog does)", () => {
  const old = "<br><p>&lt;article&gt;  &lt;p&gt;Walk into a skincare store.&lt;/p&gt;<br>  &lt;h2&gt;Understanding skin&lt;/h2&gt;<br>  &lt;p&gt;Skin types.&lt;/p&gt;&lt;/article&gt;</p>";
  const fixed = sanitizeBlogHtml(old).html;
  assert.match(fixed, /<h2>Understanding skin<\/h2>/);
  assert.doesNotMatch(fixed, /&lt;|&gt;/);
  assert.equal(sanitizeBlogHtml(fixed).html, fixed);
});

test("fuller HTML a writer would expect is accepted: mark, kbd, details/summary, del/ins, abbr; styles and classes on them are cleaned", () => {
  const h = clean('<details><summary>More</summary><p>Use <kbd>Ctrl</kbd> <mark style="background:#ff0">now</mark> <del>old</del><ins>new</ins> <abbr title="Sun protection factor" onclick="x">SPF</abbr></p></details><address>Lagos</address>');
  assert.match(h, /<details><summary>More<\/summary><p>Use <kbd>Ctrl<\/kbd> <mark style="background:#ff0">now<\/mark>/);
  assert.match(h, /<del>old<\/del><ins>new<\/ins> <abbr title="Sun protection factor">SPF<\/abbr>/);
  assert.doesNotMatch(h, /onclick/);
  assert.match(h, /<address>Lagos<\/address>/);
});

test("a side-by-side row keeps its pictures and videos together; other divs do not get the flag", () => {
  const h = clean('<div data-row="1"><figure><img src="/media/a.jpg" alt="a"></figure><div data-blog-video="youtube:abcdefghijk"></div><figure><img src="/media/b.jpg" alt="b"></figure></div><div data-row="yes" onclick="x"><p>t</p></div>');
  assert.match(h, /^<div data-row="1"><figure><img src="\/media\/a\.jpg" alt="a"><\/figure><div data-blog-video="youtube:abcdefghijk"><\/div><figure><img src="\/media\/b\.jpg" alt="b"><\/figure><\/div><div><p>t<\/p><\/div>$/);
});

test("what the editor's text tools write survives the server: double strike, wavy underline, colours, sizes, alignment, sup/sub, hr", () => {
  const h = clean('<p style="text-align: center;"><span style="text-decoration:line-through double">a</span> <span style="text-decoration:underline wavy">b</span> <span style="color: rgb(180, 68, 58);">c</span> <span style="background-color: rgb(255, 243, 196);">d</span> <span style="font-size:1.25rem">e</span> <span style="text-transform:uppercase">f</span> x<sup>2</sup> x<sub>2</sub></p><hr>');
  for (const part of ["text-decoration:line-through double", "text-decoration:underline wavy", "color:rgb(180, 68, 58)", "background-color:rgb(255, 243, 196)", "font-size:1.25rem", "text-transform:uppercase", "text-align:center", "<sup>2</sup>", "<sub>2</sub>", "<hr>"]) {
    assert.ok(h.replace(/:\s+/g, ":").includes(part), `${part} kept in ${h}`);
  }
});
