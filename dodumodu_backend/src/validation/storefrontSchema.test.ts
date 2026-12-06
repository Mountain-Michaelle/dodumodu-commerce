import { test } from "node:test";
import assert from "node:assert/strict";
import { productPageUpsertSchema } from "./adminSchema";
import { patchLeaves } from "../data/productPagesRepo";

test("a partial storefront save is accepted and leaves unsent groups absent", () => {
  const parsed = productPageUpsertSchema.parse({ storefront: { middleCta: { alignment: "justify", description: "One\r\nTwo" } } });
  assert.equal(parsed.storefront?.middleCta?.alignment, "justify");
  assert.equal(parsed.storefront?.middleCta?.description, "One\nTwo");
  assert.equal(parsed.storefront?.footer, undefined);
});

test("CTA description font size is a closed set: default, 16 or 20", () => {
  for (const fontSize of ["default", "16", "20"]) {
    assert.equal(productPageUpsertSchema.safeParse({ storefront: { middleCta: { fontSize }, finalCta: { fontSize } } }).success, true, fontSize);
  }
  for (const fontSize of ["18", "20px", "huge", 20]) {
    assert.equal(productPageUpsertSchema.safeParse({ storefront: { middleCta: { fontSize } } }).success, false, String(fontSize));
  }
});

test("section ids, alignment and background are closed sets", () => {
  assert.equal(productPageUpsertSchema.safeParse({ storefront: { sections: { hero: { enabled: false } } } }).success, false);
  assert.equal(productPageUpsertSchema.safeParse({ storefront: { finalCta: { alignment: "middle" } } }).success, false);
  assert.equal(productPageUpsertSchema.safeParse({ storefront: { finalCta: { background: "red" } } }).success, false);
  assert.equal(productPageUpsertSchema.safeParse({ storefront: { sections: { faq: { order: -1 } } } }).success, false);
  assert.equal(productPageUpsertSchema.safeParse({ storefront: { css: "body{}" } }).success, false);
});

test("footer links reject unsafe destinations and are capped at ten", () => {
  for (const href of ["javascript:alert(1)", "data:text/html,x", "http://x.com", "//evil.com"]) {
    assert.equal(productPageUpsertSchema.safeParse({ storefront: { footer: { links: [{ label: "x", href }] } } }).success, false, href);
  }
  assert.equal(productPageUpsertSchema.safeParse({ storefront: { footer: { links: [{ label: "Call", href: "tel:+2348000000000" }] } } }).success, true);
  const many = Array.from({ length: 11 }, () => ({ label: "x", href: "/" }));
  assert.equal(productPageUpsertSchema.safeParse({ storefront: { footer: { links: many } } }).success, false);
});

test("CTA copy is bounded", () => {
  assert.equal(productPageUpsertSchema.safeParse({ storefront: { middleCta: { description: "a".repeat(3001) } } }).success, false);
});

test("a save patches only the submitted keys; arrays replace wholesale", () => {
  assert.deepEqual(patchLeaves({ footer: { links: [{ label: "a", href: "/" }] }, sections: { faq: { enabled: false } } }), [
    { path: ["footer", "links"], value: [{ label: "a", href: "/" }] },
    { path: ["sections", "faq", "enabled"], value: false },
  ]);
  assert.deepEqual(patchLeaves({}), []);
});

test("the bottom order button accepts on/off and short text, and rejects blank, long or unknown settings", () => {
  const ok = (dock: unknown) => productPageUpsertSchema.safeParse({ storefront: { dock } }).success;
  assert.equal(ok({ enabled: false }), true);
  assert.equal(ok({ text: "Buy now, pay on delivery" }), true);
  assert.equal(ok({ enabled: true, text: "Order Now" }), true);
  assert.equal(ok({ text: "   " }), false, "blank text");
  assert.equal(ok({ text: "x".repeat(41) }), false, "over 40 characters");
  assert.equal(ok({ colour: "red" }), false, "no styling keys");
  assert.equal(ok({ enabled: "no" }), false);
});
