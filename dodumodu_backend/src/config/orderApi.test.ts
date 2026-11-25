import { test } from "node:test";
import assert from "node:assert/strict";
import { normaliseOrderPath, resolveOrderApi, isOrderPath, checkOrderOrigin, injectOrderApi, orderApiEtagTag } from "./orderApi";

test("the examples from the brief are valid addresses, with or without the leading slash", () => {
  for (const v of ["CRAUHTKUIOJGFRGFDIGF", "rfdgttddj_fggfghhjh", "12343-6654", "/CRAUHTKUIOJGFRGFDIGF"]) {
    assert.equal(normaliseOrderPath(v), `/${v.replace(/^\//, "")}`, v);
  }
});

test("anything that is not one opaque segment, is too short, or collides with a real route is refused", () => {
  for (const v of ["", "short", "a/b/c/d/e/f/g", "has space here", "dots.in.name1", "%2Fencoded-slash", "a".repeat(81), "create-order", "health", "page-data", "published", "admin", "auth", "admin-v2", "sitemap.xml"]) {
    assert.equal(normaliseOrderPath(v), null, JSON.stringify(v));
  }
  assert.equal(normaliseOrderPath("create-order", true), "/create-order", "the old address may be kept alive in the accepted list only");
});

test("unset or empty: legacy behaviour, nothing configured", () => {
  assert.equal(resolveOrderApi({}), null);
  assert.equal(resolveOrderApi({ ORDER_PUBLIC_API: "   " }), null);
  assert.equal(isOrderPath("/create-order", null), true);
  assert.equal(isOrderPath("/anything-else-here", null), false);
});

test("set: the first value is active, the rest are accepted, and /create-order stops unless listed", () => {
  const one = resolveOrderApi({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" });
  assert.deepEqual(one, { active: "/rfdgttddj_fggfghhjh", accepted: ["/rfdgttddj_fggfghhjh"] });
  assert.equal(isOrderPath("/create-order", one), false);
  const rotating = resolveOrderApi({ ORDER_PUBLIC_API: "NEWaddress-123, oldaddress_456 ,create-order" });
  assert.equal(rotating?.active, "/NEWaddress-123");
  assert.deepEqual(rotating?.accepted, ["/NEWaddress-123", "/oldaddress_456", "/create-order"]);
  assert.equal(isOrderPath("/create-order", rotating), true);
});

test("an invalid active value never takes checkout down: it falls back to the legacy address", () => {
  const warn = console.warn; console.warn = () => {};
  try {
    assert.equal(resolveOrderApi({ ORDER_PUBLIC_API: "no" }), null);
    assert.equal(resolveOrderApi({ ORDER_PUBLIC_API: "/admin" }), null);
    assert.equal(resolveOrderApi({ ORDER_PUBLIC_API: "e5he78f823523", ADMIN_BASE_PATH: "/e5he78f823523" }), null, "must not collide with the admin namespace");
  } finally { console.warn = warn; }
});

test("origin gate: the site's own origin, SITE_URL and ALLOWED_ORIGINS pass; missing or foreign origins do not", () => {
  const ctx = { requestOrigin: "https://shop.example.com", siteUrl: "https://www.example.com/", allowedOrigins: "https://x.pages.dev,*.preview.dev" };
  assert.deepEqual(checkOrderOrigin({ origin: "https://shop.example.com" }, ctx), { ok: true });
  assert.deepEqual(checkOrderOrigin({ origin: "https://www.example.com" }, ctx), { ok: true });
  assert.deepEqual(checkOrderOrigin({ origin: "https://x.pages.dev" }, ctx), { ok: true });
  assert.deepEqual(checkOrderOrigin({ origin: "https://abc.preview.dev" }, ctx), { ok: true });
  assert.deepEqual(checkOrderOrigin({}, ctx), { ok: false, reason: "origin_missing" });
  assert.deepEqual(checkOrderOrigin({ origin: "" }, ctx), { ok: false, reason: "origin_missing" });
  assert.deepEqual(checkOrderOrigin({ origin: "https://evil.example.org" }, ctx), { ok: false, reason: "origin_not_allowed" });
  assert.deepEqual(checkOrderOrigin({ origin: "https://shop.example.com.evil.org" }, ctx), { ok: false, reason: "origin_not_allowed" });
  assert.deepEqual(checkOrderOrigin({ origin: "null" }, ctx), { ok: false, reason: "origin_not_allowed" });
});

test("injection: unset leaves the page byte-for-byte alone; set adds exactly one meta, replaced (not duplicated) on rotation", () => {
  const html = "<!doctype html><html><head><title>t</title></head><body></body></html>";
  assert.equal(injectOrderApi(html, null), html);
  const api = resolveOrderApi({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" });
  const once = injectOrderApi(html, api);
  assert.equal((once.match(/name="order-api"/g) ?? []).length, 1);
  assert.match(once, /<head><meta name="order-api" content="\/rfdgttddj_fggfghhjh">/);
  const rotated = injectOrderApi(once, resolveOrderApi({ ORDER_PUBLIC_API: "another_address_9" }));
  assert.equal((rotated.match(/name="order-api"/g) ?? []).length, 1);
  assert.match(rotated, /content="\/another_address_9"/);
});

test("etag fragment: empty when unset, stable for a value, different for another", () => {
  assert.equal(orderApiEtagTag(null), "");
  const a = orderApiEtagTag(resolveOrderApi({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" }));
  assert.match(a, /^-o[0-9a-z]+$/);
  assert.equal(a, orderApiEtagTag(resolveOrderApi({ ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" })));
  assert.notEqual(a, orderApiEtagTag(resolveOrderApi({ ORDER_PUBLIC_API: "another_address_9" })));
});
