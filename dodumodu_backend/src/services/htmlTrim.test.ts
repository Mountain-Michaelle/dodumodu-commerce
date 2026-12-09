import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTrimMode, trimPage } from "./htmlTrim";

const SVG = "%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%3E%3Cpath%20d%3D%22M0%200h1%22%2F%3E%3C%2Fsvg%3E";
const page = (extra = "", script = "") => `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="img-src &#39;self&#39; data:;"><link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${SVG}"><style>.a{fill:url(#icon-style)}</style></head><body><!-- build note -->
<svg style="display:none"><symbol id="icon-check"><path d="M0"/></symbol><symbol id="icon-clock"><path d="M1"/></symbol><symbol id="icon-style"><path d="M2"/></symbol><symbol id="icon-js"><path d="M3"/></symbol></svg>
<svg><use href="#icon-check"/></svg><pre><!-- keep --></pre>${extra}<script>var x="icon-js"${script}</script></body></html>`;
const fav = (h: string) => `/fav.${h}.svg`;

test("modes", () => {
  assert.equal(parseTrimMode(undefined), "off");
  assert.equal(parseTrimMode("", "ab"), "ab");
  assert.equal(parseTrimMode("ON"), "on");
  assert.throws(() => parseTrimMode("yes"));
});

test("removes comments, unused symbols and the data favicon; keeps what is referenced", () => {
  const r = trimPage(page(), { faviconPath: fav });
  assert.equal(r.fellBack, null);
  assert.deepEqual(r.removed.symbols, ["icon-clock"]);
  assert.ok(!r.html.includes("build note"));
  assert.ok(r.html.includes("<pre><!-- keep --></pre>"));
  for (const id of ["icon-check", "icon-style", "icon-js"]) assert.ok(r.html.includes(`id="${id}"`), id);
  assert.match(r.html, /href="\/fav\.[a-f0-9]{8}\.svg"/);
  assert.equal(Object.keys(r.files).length, 1);
  assert.ok(Object.values(r.files)[0].startsWith("<svg"));
  assert.ok(r.savedBytes > 0);
});

test("a symbol named only in the site script text is kept", () => {
  const r = trimPage(page(), { extraText: "x('icon-clock')", faviconPath: fav });
  assert.ok(r.html.includes('id="icon-clock"'));
});

test("falls back to the original when the CSP would block the favicon file", () => {
  const html = page().replace("&#39;self&#39; ", "");
  const r = trimPage(html, { faviconPath: fav });
  assert.equal(r.html, html);
  assert.match(r.fellBack ?? "", /img-src/);
});

test("nothing to trim leaves the page unchanged", () => {
  const html = "<html><body><p>hi</p></body></html>";
  const r = trimPage(html);
  assert.equal(r.html, html);
  assert.equal(r.savedBytes, 0);
});
