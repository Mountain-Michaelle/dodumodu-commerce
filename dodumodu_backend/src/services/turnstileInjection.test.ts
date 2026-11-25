import { test } from "node:test";
import assert from "node:assert/strict";
import { injectTurnstile, stripTurnstile } from "./turnstileInjection";

const csp = "default-src &#39;none&#39;; script-src &#39;self&#39; &#39;sha256-x&#39;; img-src &#39;self&#39;; connect-src &#39;self&#39;; base-uri &#39;none&#39;; frame-ancestors &#39;none&#39;";
const page = `<head><meta http-equiv="Content-Security-Policy" content="${csp}"><div class="cf-turnstile" id="cf-turnstile" data-sitekey="" data-callback="onTurnstileToken"></div>`;

test("a page built without a site key gets the widget and a CSP that lets it load", () => {
  const { html, injected } = injectTurnstile(page, "0x4AAAAAAAabcdef");
  assert.ok(injected);
  assert.ok(html.includes('data-sitekey="0x4AAAAAAAabcdef"'));
  assert.match(html, /script-src https:\/\/challenges\.cloudflare\.com &#39;self&#39;/);
  assert.match(html, /frame-src https:\/\/challenges\.cloudflare\.com; base-uri/);
  // Regression: the page's CSP is HTML-escaped (&#39; contains a ';'). An edit to connect-src that split on ';' cut the quote
  // in half and left the page unable to POST /create-order. connect-src must come out byte-for-byte unchanged.
  assert.ok(html.includes("connect-src &#39;self&#39;; frame-src"));
});

test("a page that already has a key, or no key configured, or a malformed key, is left exactly as it is", () => {
  const keyed = page.replace('data-sitekey=""', 'data-sitekey="0xREAL1234"');
  assert.equal(injectTurnstile(keyed, "0x4AAAAAAAabcdef").html, keyed);
  assert.equal(injectTurnstile(page, undefined).html, page);
  assert.equal(injectTurnstile(page, "").injected, false);
  assert.equal(injectTurnstile(page, '"><script>x</script>').injected, false);
});

test("a product with the bot check off has any baked-in site key removed, so the page asks for no challenge", async () => {
    const baked = '<div id="cf-turnstile" data-sitekey="0x4AAAAAAAbaked"></div>';
  const out = stripTurnstile(baked);
  assert.equal(out.stripped, true);
  assert.equal(out.html, '<div id="cf-turnstile" data-sitekey=""></div>');
  // Nothing baked: nothing to strip, and the page is returned untouched.
  const bare = stripTurnstile('<div id="cf-turnstile" data-sitekey=""></div>');
  assert.equal(bare.stripped, false);
});

const HINT = '<link rel="preconnect" href="https://challenges.cloudflare.com">';
const CF = "https://challenges.cloudflare.com";
const hints = (h: string) => h.split(HINT).length - 1;
const pageWith = (csp: string, key = "") => `<head><meta http-equiv="Content-Security-Policy" content="${csp}"><div id="cf-turnstile" data-sitekey="${key}"></div>`;
const base = "default-src &#39;none&#39;; script-src &#39;self&#39;; img-src &#39;self&#39;; connect-src &#39;self&#39;";
const cspOf = (h: string) => h.match(/content="([^"]*)"/)![1];
const plain = (h: string) => cspOf(h).replace(/&#39;/g, "'");

test("neither directive has the origin: both get it, only those two directives change, and the hint is added once", () => {
  const out = injectTurnstile(pageWith(base + "; base-uri &#39;none&#39;"), "0x4AAAAAAAabcdef").html;
  const csp = cspOf(out);
  assert.match(csp, new RegExp(`script-src ${CF} &#39;self&#39;`));
  assert.match(csp, new RegExp(`frame-src ${CF}; base-uri`));
  assert.ok(csp.includes("connect-src &#39;self&#39;") && csp.includes("img-src &#39;self&#39;"), "connect-src and img-src untouched");
  assert.equal((csp.match(/challenges\.cloudflare\.com/g) || []).length, 2, "the origin appears in exactly two directives");
  assert.equal(hints(out), 1);
  assert.ok(out.indexOf(HINT) < out.indexOf("<meta"), "in the head");
  assert.doesNotMatch(out, /preconnect[^>]*crossorigin/);
});

test("only script-src has the origin: frame-src is added, script-src is not duplicated", () => {
  const out = injectTurnstile(pageWith(base.replace("script-src &#39;self&#39;", `script-src &#39;self&#39; ${CF}`)), "0x4AAAAAAAabcdef").html;
  const csp = plain(out);
  assert.equal((csp.match(new RegExp(`script-src[^;]*${CF}`, "g")) || []).length, 1);
  assert.match(csp, new RegExp(`frame-src ${CF}`));
  assert.equal(hints(out), 1);
});

test("only frame-src has the origin: script-src is added, frame-src is not duplicated", () => {
  const out = injectTurnstile(pageWith(base + `; frame-src ${CF}`), "0x4AAAAAAAabcdef").html;
  const csp = plain(out);
  assert.match(csp, new RegExp(`script-src ${CF} 'self'`));
  assert.equal((csp.match(new RegExp(`frame-src[^;]*${CF}`, "g")) || []).length, 1);
  assert.equal(csp.split(CF).length - 1, 2);
  assert.equal(hints(out), 1);
});

test("both directives already allow it: the CSP is not changed at all", () => {
  const csp = base.replace("script-src &#39;self&#39;", `script-src &#39;self&#39; ${CF}`) + `; frame-src ${CF}`;
  const out = injectTurnstile(pageWith(csp), "0x4AAAAAAAabcdef").html;
  assert.equal(cspOf(out), csp);
  assert.equal(hints(out), 1);
});

test("a baked site key: the page and CSP are kept; the hint is added only when BOTH directives allow the origin", () => {
  const both = base.replace("script-src &#39;self&#39;", `script-src &#39;self&#39; ${CF}`) + `; frame-src ${CF}`;
  const ok = injectTurnstile(pageWith(both, "0xREAL1234"), "0x4AAAAAAAabcdef");
  assert.equal(ok.injected, false);
  assert.ok(ok.html.includes('data-sitekey="0xREAL1234"') && cspOf(ok.html) === both);
  assert.equal(hints(ok.html), 1);
  // The origin in only ONE directive (a global includes() would wrongly accept this): no hint, CSP left alone.
  const scriptOnly = base.replace("script-src &#39;self&#39;", `script-src &#39;self&#39; ${CF}`);
  const half = injectTurnstile(pageWith(scriptOnly, "0xREAL1234"), "0x4AAAAAAAabcdef").html;
  assert.equal(hints(half), 0);
  assert.equal(cspOf(half), scriptOnly);
  // The origin mentioned in some OTHER directive (img-src) does not count either.
  const wrong = base.replace("img-src &#39;self&#39;", `img-src &#39;self&#39; ${CF}`);
  assert.equal(hints(injectTurnstile(pageWith(wrong, "0xREAL1234"), "0x4AAAAAAAabcdef").html), 0);
});

test("an empty or missing site key: nothing is injected and no hint is left or added", () => {
  for (const key of [undefined, "", "   ", '"><script>x</script>']) {
    const out = injectTurnstile(pageWith(base), key);
    assert.equal(out.injected, false);
    assert.equal(hints(out.html), 0);
    assert.equal(out.html, pageWith(base));
  }
  // A stale hint on a page whose widget is empty is removed.
  assert.equal(hints(injectTurnstile(HINT + pageWith(base), undefined).html), 0);
});

test("bot check disabled for the product: the key and its hint both go, whichever way the page got them", () => {
  const injected = injectTurnstile(pageWith(base), "0x4AAAAAAAabcdef").html;
  assert.equal(hints(injected), 1);
  const off = stripTurnstile(injected);
  assert.equal(off.stripped, true);
  assert.equal(hints(off.html), 0);
  assert.ok(off.html.includes('id="cf-turnstile" data-sitekey=""'));
  // A product with the check off must not get the hint back through the injection path (the caller does not inject).
  assert.equal(hints(stripTurnstile(pageWith(base)).html), 0);
});

test("the hint is never duplicated, however many times the page passes through", () => {
  const once = injectTurnstile(pageWith(base), "0x4AAAAAAAabcdef").html;
  assert.equal(hints(injectTurnstile(once, "0x4AAAAAAAabcdef").html), 1);
  assert.equal(hints(injectTurnstile(injectTurnstile(once, "0x4AAAAAAAabcdef").html, "0x4AAAAAAAabcdef").html), 1);
});
