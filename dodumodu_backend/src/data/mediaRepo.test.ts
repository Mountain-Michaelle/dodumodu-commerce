// The media library asks "who uses these images" for the page it is showing, and the delete guard asks it
// for the one image being deleted. Both used to download the reference to EVERY image and pick theirs out
// in Node. These pin that they ask only for what they need, in one parameter, and that the shared fragment
// (which keeps the library column and the delete refusal telling one story) is still the one used.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { Db } from "../db";
import { mediaRepo } from "./mediaRepo";

type Captured = { from?: SQL; where?: SQL; ran: number };

/** select().from().$dynamic() then optionally .where(), awaited. Rows are supplied by the test. */
function stubDb(captured: Captured, rows: unknown[] = []): Db {
  const chain: Record<string, unknown> = {};
  chain.from = (source: SQL) => { captured.from = source; return chain; };
  chain.$dynamic = () => chain;
  chain.where = (condition: SQL) => { captured.where = condition; return chain; };
  chain.then = (resolve: (value: unknown[]) => unknown) => { captured.ran += 1; return Promise.resolve(rows).then(resolve); };
  return { select: () => chain } as unknown as Db;
}

const compile = (fragment: SQL) => new PgDialect().sqlToQuery(fragment);

test("referencesByKey with keys asks for those keys only, as one array parameter", async () => {
  const captured: Captured = { ran: 0 };
  const keys = Array.from({ length: 96 }, (_, i) => `k-${i}`);
  await mediaRepo.referencesByKey(stubDb(captured), keys);
  assert.ok(captured.where, "a WHERE was added");
  const query = compile(captured.where);
  assert.match(query.sql, /refs\.key = ANY\(\$1\)/);
  assert.equal(query.params.length, 1, "one parameter however many keys");
  assert.deepEqual(query.params[0], keys);
});

test("referencesByKey with an empty list does not query at all", async () => {
  const captured: Captured = { ran: 0 };
  const result = await mediaRepo.referencesByKey(stubDb(captured), []);
  assert.equal(result.size, 0);
  assert.equal(captured.ran, 0, "nothing to look up, no round trip");
});

test("referencesByKey without keys still returns the whole inventory (the same shared fragment)", async () => {
  const captured: Captured = { ran: 0 };
  const rows = [
    { key: "a.jpg", source: "product image", ownerId: 1, ownerKind: "product" },
    { key: "a.jpg", source: "published snapshot", ownerId: 1, ownerKind: "product" },
    { key: "b.jpg", source: "category image", ownerId: 7, ownerKind: "category" },
  ];
  const result = await mediaRepo.referencesByKey(stubDb(captured, rows));
  assert.equal(captured.where, undefined, "no filter without keys");
  assert.equal(result.get("a.jpg")?.length, 2, "references are grouped by key");
  assert.equal(result.get("b.jpg")?.[0].ownerKind, "category");
  // it is built from the one REFERENCES union that the delete guard also reads
  assert.match(compile(captured.from!).sql, /from product_images i[\s\S]*union all[\s\S]*from testimonials t[\s\S]*from categories c[\s\S]*product_publishes/);
});

test("referencesForKey (the delete refusal's explanation) looks up just its own key", async () => {
  const captured: Captured = { ran: 0 };
  const refs = await mediaRepo.referencesForKey(
    stubDb(captured, [{ key: "x.jpg", source: "testimonial", ownerId: 3, ownerKind: "product" }]),
    "x.jpg",
  );
  assert.equal(refs.length, 1);
  assert.deepEqual(compile(captured.where!).params, [["x.jpg"]]);
  assert.deepEqual(await mediaRepo.referencesForKey(stubDb({ ran: 0 }, []), "unused.jpg"), []);
});
