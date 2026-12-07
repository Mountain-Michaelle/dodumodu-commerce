import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inlineAppScript, assertInlineScriptsAllowed, pageCsp, inlineScriptSources, BOOTSTRAP } from "./inlineScriptPage";

const CFG = "window.API_BASE=''";
const sha = (s: string) => `'sha256-${createHash("sha256").update(s).digest("base64")}'`;
const csp = `default-src 'none'; script-src 'self' ${sha(CFG)} https://challenges.cloudflare.com; style-src 'sha256-bbb'; base-uri 'none'`;
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const JSP = "/site.0123abcd.min.js";
const page = (over: { meta?: string; tag?: string } = {}) =>
  `<!doctype html><html lang="en"><head><meta name="robots" content="index, follow"><meta http-equiv="Content-Security-Policy" content="${over.meta ?? esc(csp)}"><link rel="canonical" href="https://shop.example/glow/"></head>` +
  `<body><script>${CFG}</script><script type="application/ld+json">{"a":1}</script>${over.tag ?? `<script src="${JSP}" defer></script>`}</body></html>`;
const JS = "(function(){document.title='x'})();";

test("the script moves inside the page, its exact hash joins the policy, and no external site script remains", async () => {
  const out = await inlineAppScript(page(), { jsPath: JSP, js: JS });
  assert.ok(out.includes(`<script id="app-src" type="text/plain">${JS}</script><script>${BOOTSTRAP}</script>`), "the bundle is inert text, run by the bootstrap after the first frame");
  assert.ok(!out.includes(`src="${JSP}"`));
  const allowed = pageCsp(out).match(/script-src([^;]*)/)![1];
  assert.ok(allowed.includes(sha(JS)), "the hash of the text the bootstrap will run is in script-src");
  assert.ok(allowed.includes(sha(BOOTSTRAP)), "and so is the bootstrap's");
  assert.ok(pageCsp(out).includes(sha(CFG)), "the hashes that were already there stay");
  assert.ok(pageCsp(out).includes("https://challenges.cloudflare.com") && pageCsp(out).includes("'self'"), "nothing else in the policy changed");
  assert.match(out, /<html data-pv="i" lang="en">/);
  assert.match(out, /name="robots" content="index, follow"/, "the main page stays indexable");
  await assertInlineScriptsAllowed(out);
});

test("the A/B copy is noindex; the canonical still names the main page", async () => {
  const out = await inlineAppScript(page(), { jsPath: JSP, js: JS, variant: true });
  assert.match(out, /name="robots" content="noindex, follow"/);
  assert.match(out, /rel="canonical" href="https:\/\/shop\.example\/glow\/"/);
});

test("a bundle containing </script is escaped, and the hash is of the escaped text the browser actually reads", async () => {
  const js = `var s="</script><b>";var t="</SCRIPT";`;
  const out = await inlineAppScript(page(), { jsPath: JSP, js });
  assert.equal([...out.matchAll(/<\/script>/gi)].length, 4, "only the four real closing tags: config, JSON-LD, the bundle's text, the bootstrap");
  const body = out.match(/<script id="app-src" type="text\/plain">([\s\S]*?)<\/script>/)![1];
  assert.equal(body, `var s="<\\/script><b>";var t="<\\/SCRIPT";`);
  assert.ok(pageCsp(out).includes(sha(body)));
  assert.equal(eval(`(function(){${body};return s+t})()`), `</script><b></SCRIPT`, "to JavaScript it is the same string");
});

test("it refuses what it cannot place exactly: no tag, two tags, no policy, no script-src, '<!--'", async () => {
  await assert.rejects(inlineAppScript(page({ tag: "" }), { jsPath: JSP, js: JS }), /exactly one/);
  await assert.rejects(inlineAppScript(page({ tag: `<script src="${JSP}" defer></script><script src="${JSP}" defer></script>` }), { jsPath: JSP, js: JS }), /exactly one/);
  await assert.rejects(inlineAppScript(page().replace(/<meta http-equiv[^>]*>/, ""), { jsPath: JSP, js: JS }), /no Content-Security-Policy/);
  await assert.rejects(inlineAppScript(page({ meta: esc("default-src 'none'") }), { jsPath: JSP, js: JS }), /no script-src/);
  await assert.rejects(inlineAppScript(page(), { jsPath: JSP, js: "a<!--b" }), /<!--/);
});

test("the checker catches the silent failure: an inline script the policy does not list", async () => {
  const out = await inlineAppScript(page(), { jsPath: JSP, js: JS });
  const tampered = out.replace(`type="text/plain">${JS}</script>`, `type="text/plain">${JS} </script>`); // one byte changed after the hash was taken
  await assert.rejects(assertInlineScriptsAllowed(tampered), /not allowed by the page CSP/);
  const noBoot = out.replace(BOOTSTRAP, BOOTSTRAP + " "); // the bootstrap changed after ITS hash was taken
  await assert.rejects(assertInlineScriptsAllowed(noBoot), /not allowed by the page CSP/);
  assert.equal((await inlineScriptSources(out)).length, 2, "the config script and the bootstrap; JSON-LD and the inert bundle text are data");
});

test("a page whose policy lists the config script but not an extra inline script is refused", async () => {
  await assert.rejects(assertInlineScriptsAllowed(page().replace("</body>", "<script>evil()</script></body>")), /1 inline script/);
});
