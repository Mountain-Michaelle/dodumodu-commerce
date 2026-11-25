import { test } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { productPageHandler } from "./productPage";

const products: Record<string, { html: string; etag: string; publishRef: string; source: "baked" }> = {
  "glow-serum": { html: "<html>serum</html>", etag: '"e1"', publishRef: "pub_00000000000000000001", source: "baked" },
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
  const withHead = { "glow-serum": { html: "<html><head></head><body>serum</body></html>", etag: '"e1"', publishRef: "pub_00000000000000000001", source: "baked" as const } };
  const a = new Hono<{ Bindings: { ORDER_PUBLIC_API?: string } }>();
  const h = productPageHandler(async (_e, slug) => (withHead as never)[slug] ?? null);
  a.get("/:slug/", h as never);
  const plain = await a.request("/glow-serum/", {}, {});
  assert.equal(plain.headers.get("etag"), '"e1"');
  assert.equal(await plain.text(), withHead["glow-serum"].html);
  const set = await a.request("/glow-serum/", {}, { ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" });
  const body = await set.text();
  assert.match(body, /<head><meta name="order-api" content="\/rfdgttddj_fggfghhjh">/);
  const tag = set.headers.get("etag")!;
  assert.notEqual(tag, '"e1"');
  assert.equal((await a.request("/glow-serum/", { headers: { "If-None-Match": '"e1"' } }, { ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" })).status, 200, "the old copy is not revalidated as current");
  assert.equal((await a.request("/glow-serum/", { headers: { "If-None-Match": tag } }, { ORDER_PUBLIC_API: "rfdgttddj_fggfghhjh" })).status, 304);
});
