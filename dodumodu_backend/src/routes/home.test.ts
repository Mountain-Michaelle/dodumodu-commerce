// The homepage routes: "/" and its hashed script. Both are build-time strings, so these tests need no database, no snapshot
// and no order API; the last test goes through the real app to prove ONLY "/" changed.
import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { etagMatches, homeAssetHandler, homeHandler, HOME_ASSET_CACHE_CONTROL, HOME_CACHE_CONTROL } from "./home";

const PAGE = { html: "<!doctype html><title>home</title><h1>Hi</h1>", etag: '"abc123"', csp: "default-src 'none'; script-src 'self'" };
const ASSET = { body: "(function(){})();", etag: '"def456"' };
const app = new Hono();
app.get("/", homeHandler(PAGE));
app.get("/home.x.min.js", homeAssetHandler(ASSET));

test("the page is served with its ETag, short freshness and its own CSP", async () => {
  const res = await app.request("/");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("etag"), PAGE.etag);
  assert.equal(res.headers.get("cache-control"), HOME_CACHE_CONTROL);
  assert.equal(res.headers.get("content-security-policy"), PAGE.csp);
  assert.match(res.headers.get("content-type") ?? "", /^text\/html/);
  assert.equal(await res.text(), PAGE.html);
});

test("a matching If-None-Match gets a body-less 304 that repeats the validators", async () => {
  for (const header of ['"abc123"', 'W/"abc123"', '"zzz", "abc123"', "*"]) {
    const res = await app.request("/", { headers: { "If-None-Match": header } });
    assert.equal(res.status, 304, header);
    assert.equal(await res.text(), "", header);
    assert.equal(res.headers.get("etag"), PAGE.etag);
    assert.equal(res.headers.get("cache-control"), HOME_CACHE_CONTROL);
    assert.equal(res.headers.get("content-security-policy"), PAGE.csp);
  }
});

test("a different ETag gets the full page", async () => {
  const res = await app.request("/", { headers: { "If-None-Match": '"old"' } });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), PAGE.html);
});

test("HEAD answers with the headers and no body", async () => {
  const res = await app.request("/", { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("etag"), PAGE.etag);
  assert.equal(await res.text(), "");
});

test("etagMatches understands lists, weak validators and *, and never matches nothing", () => {
  assert.equal(etagMatches(undefined, '"a"'), false);
  assert.equal(etagMatches("", '"a"'), false);
  assert.equal(etagMatches('"a"', '"a"'), true);
  assert.equal(etagMatches('W/"a"', '"a"'), true);
  assert.equal(etagMatches('"b" , "a"', '"a"'), true);
  assert.equal(etagMatches("*", '"a"'), true);
  assert.equal(etagMatches('"b"', '"a"'), false);
});

test("the hashed script is cached for a year as immutable, and revalidates by ETag", async () => {
  const res = await app.request("/home.x.min.js");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), HOME_ASSET_CACHE_CONTROL);
  assert.match(HOME_ASSET_CACHE_CONTROL, /max-age=31536000.*immutable/);
  assert.match(res.headers.get("content-type") ?? "", /javascript/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(await res.text(), ASSET.body);
  const again = await app.request("/home.x.min.js", { headers: { "If-None-Match": ASSET.etag } });
  assert.equal(again.status, 304);
  assert.equal(again.headers.get("etag"), ASSET.etag);
});

test("through the real app: / is the homepage; the product page, other slugs, admin and the API are not", async () => {
  const site = await import("../generated/site");
  const { app: realApp } = await import("../app");
  const env = { ENVIRONMENT: "sandbox", STOREFRONT_DB_FALLBACK: "off" } as never;

  const home = await realApp.request("/", {}, env);
  assert.equal(home.status, 200);
  assert.equal(home.headers.get("etag"), site.HOME_ETAG);
  assert.equal(home.headers.get("content-security-policy"), site.HOME_CSP);
  const body = await home.text();
  assert.equal(body, site.HOME_HTML);
  assert.doesNotMatch(body, /order-form|turnstile|create-order|API_BASE|<form/i, "no checkout, order API or bot check on the homepage");

  assert.equal((await realApp.request("/", { headers: { "If-None-Match": site.HOME_ETAG } }, env)).status, 304);
  assert.equal((await realApp.request(site.HOME_JS_PATH, {}, env)).status, 200);

  // Product pages keep serving exactly what was baked for them (none are baked in an application build: the page just must not be the home page).
  const products = JSON.parse(site.PRODUCTS) as Record<string, { html: string }>;
  const slug = Object.keys(products)[0];
  if (slug) {
    const page = await realApp.request(`/${slug}/`, {}, env);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.notEqual(html, site.HOME_HTML);
    assert.match(html, /id="order-form"/, "a product page still carries its checkout");
  }
  const missing = await realApp.request("/definitely-not-a-product/", {}, env);
  assert.equal(missing.status, 404);
  assert.notEqual(await missing.text(), site.HOME_HTML);
  const admin = await realApp.request("/admin", {}, env);
  assert.notEqual(await admin.text(), site.HOME_HTML);
});
