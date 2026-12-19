import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { productPageHandler, richCopyHandler } from "./productPage";
import { lazyName } from "../../build/rich-copy.mjs";

const products: Record<string, { html: string; etag: string; publishRef: string; source: "baked"; botCheckEnabled: boolean }> = {
  "glow-serum": { html: "<html>serum</html>", etag: '"e1"', publishRef: "pub_00000000000000000001", source: "baked", botCheckEnabled: true },
};
const app = new Hono();
const handler = productPageHandler(async (_env, slug) => products[slug] ?? null);
app.get("/:slug", handler);
app.get("/:slug/", handler);

test("a product page is served with AND without the trailing slash", async () => {
  for (const path of ["/glow-serum", "/glow-serum/"]) {
    const res = await app.request(path);
    assert.equal(res.status, 200, path);
    assert.equal(await res.text(), "<html>serum</html>");
  }
});

test("an unknown slug is a 404 either way, and a matching ETag is a 304", async () => {
  assert.equal((await app.request("/nope/")).status, 404);
  assert.equal((await app.request("/nope")).status, 404);
  assert.equal((await app.request("/glow-serum/", { headers: { "If-None-Match": '"e1"' } })).status, 304);
});

test("a failing page lookup is a 404 (logged), never a 500 on a customer page", async () => {
  const broken = new Hono();
  broken.get("/:slug/", productPageHandler(async () => { throw new Error("db down"); }));
  const original = console.error;
  console.error = () => {};
  try { assert.equal((await broken.request("/glow-serum/")).status, 404); } finally { console.error = original; }
});

test("ORDER_PUBLIC_API: unset leaves page and ETag untouched; set adds the address and changes the ETag so a cached copy is revalidated", async () => {
  const withHead = { "glow-serum": { html: "<html><head></head><body>serum</body></html>", etag: '"e1"', publishRef: "pub_00000000000000000001", source: "baked" as const, botCheckEnabled: true } };
  const a = new Hono<{ Bindings: { ORDER_PUBLIC_API?: string } }>();
  const h = productPageHandler(async (_e, slug) => (withHead as never)[slug] ?? null);
  a.get("/:slug/", h as never);
  const plain = await a.request("/glow-serum/", {}, {});
  assert.equal(plain.headers.get("etag"), '"e1"');
  assert.equal(await plain.text(), withHead["glow-serum"].html);
  const set = await a.request("/glow-serum/", {}, { ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" });
  const body = await set.text();
  assert.match(body, /<head><meta name="rt" content="\/rfdgttddj_fggfghhjh">/);
  const tag = set.headers.get("etag")!;
  assert.notEqual(tag, '"e1"');
  assert.equal((await a.request("/glow-serum/", { headers: { "If-None-Match": '"e1"' } }, { ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" })).status, 200, "the old copy is not revalidated as current");
  assert.equal((await a.request("/glow-serum/", { headers: { "If-None-Match": tag } }, { ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" })).status, 304);
});

test("a page view reads no database: the bot-check switch is the baked one, and an off switch strips the widget", async () => {
  // The env has NO DATABASE_URL: any attempt to look the switch up would throw (and the old code did exactly that lookup).
  const widget = '<html><head></head><body><div id="cf-turnstile" data-sitekey="0xABCDEF123"></div></body></html>';
  const make = (botCheckEnabled: boolean) => {
    const a = new Hono();
    a.get("/:slug/", productPageHandler(async () => ({ html: widget, etag: '"w1"', publishRef: "pub_00000000000000000001", source: "baked" as const, botCheckEnabled })) as never);
    return a;
  };
  const on = await (await make(true).request("/glow-serum/", {}, {})).text();
  const off = await (await make(false).request("/glow-serum/", {}, {})).text();
  assert.match(on, /data-sitekey="0xABCDEF123"/);
  assert.match(off, /data-sitekey=""/);
});

test("STOREFRONT_DB_FALLBACK=off: an unbaked page and the sitemap never reach the database", async () => {
  const { livePage, liveSlugs, dbFallbackAllowed } = await import("../services/livePage");
  // A URL nothing listens on: if either call tried the database it would fail or hang, not return quickly.
  const env = { DATABASE_URL: "postgres://nobody:nothing@127.0.0.1:1/none", STOREFRONT_DB_FALLBACK: "off" } as never;
  assert.equal(dbFallbackAllowed(env), false);
  assert.equal(await livePage(env, "not-baked-anywhere"), null);
  // Exactly the pages the build baked, nothing from the database. What is baked depends on the build (a publish build bakes real pages,
  // a plain build bakes none), so the expectation is read from the same generated file instead of assuming it is empty.
  const { PRODUCTS } = await import("../generated/site");
  assert.deepEqual((await liveSlugs(env)).sort(), Object.keys(JSON.parse(PRODUCTS ?? "{}") as object).sort());
  assert.equal(dbFallbackAllowed({} as never), true, "unset keeps the safety net for a build that baked nothing");
});

test("the lazy styling file is served only under the name of its own text, cached for good; anything else is a 404", async () => {
  const css = "body .cpabc{text-align:center}";
  const pages: Record<string, unknown> = { "glow-serum": { html: "x", etag: '"e"', publishRef: "p", source: "baked", botCheckEnabled: true, lazyCss: css }, plain: { html: "x", etag: '"e"', publishRef: "p", source: "baked", botCheckEnabled: true } };
  const a = new Hono();
  a.get("/rc/:slug/:file", richCopyHandler(async (_e, slug) => (pages[slug] as never) ?? null));
  const ok = await a.request(`/rc/glow-serum/${lazyName(css)}.css`);
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), css);
  assert.match(ok.headers.get("content-type") ?? "", /^text\/css/);
  assert.match(ok.headers.get("cache-control") ?? "", /immutable/);
  assert.equal((await a.request("/rc/glow-serum/stale.css")).status, 404);
  assert.equal((await a.request(`/rc/plain/${lazyName(css)}.css`)).status, 404);
  assert.equal((await a.request(`/rc/nope/${lazyName(css)}.css`)).status, 404);
});
