import { test } from "node:test";
import assert from "node:assert/strict";
import type { Db } from "../db";
import { ordersRepo, filtersFromQuery, quickDateRange } from "./ordersRepo";

/* findByReference is what stops a paid order from being left unpaid. The payment
   webhook looks the order up by the reference the provider echoed back, and if
   that lookup misses, handleWebhook returns `order_not_found` and the order sits
   in awaiting_payment forever. There is no database in this test suite, so what
   is pinned here is the condition we build — that it folds case on BOTH sides,
   rather than comparing with eq(), which is case-sensitive in Postgres.

   This proves the expression, not Postgres's execution of it. ordersRepo's
   callers are covered by paymentService.test.ts; the SQL is verified against the
   local database by hand, not asserted here. */

type Captured = { where: unknown };

/** Minimal stand-in for the drizzle chain: select().from().where().limit(). */
function stubDb(row: unknown, captured: Captured): Db {
  const chain = {
    from: () => chain,
    where: (condition: unknown) => { captured.where = condition; return chain; },
    limit: async () => (row === undefined ? [] : [row]),
  };
  return { select: () => chain } as unknown as Db;
}

/**
 * Renders a drizzle `SQL` condition back into readable text. `SQL` has no
 * toString(), so it is reassembled from `queryChunks`: string chunks carry their
 * text in `.value`, an interpolated column carries `.name`, and an interpolated
 * value arrives as a bare string. Columns are bracketed so they cannot be
 * confused with a literal.
 */
function renderSql(where: unknown): string {
  const chunks = (where as { queryChunks?: unknown[] }).queryChunks ?? [];
  return chunks.map((chunk) => {
    if (Array.isArray((chunk as { queryChunks?: unknown[] }).queryChunks)) return renderSql(chunk);
    // inArray(...) interpolates its values as an array of parameters ({ value }); show them as (a,b).
    if (Array.isArray(chunk)) return `(${chunk.map((p) => String((p as { value?: unknown }).value ?? p)).join(",")})`;
    const value = (chunk as { value?: unknown }).value;
    if (Array.isArray(value)) return value.join("");
    if (typeof chunk === "string") return chunk;
    const name = (chunk as { name?: unknown }).name;
    if (typeof name === "string") return `[${name}]`;
    return "?";
  }).join("");
}

test("findByReference folds case on both sides, so a provider echo matches in any case", async () => {
  const captured: Captured = { where: undefined };
  const db = stubDb({ id: 1, reference: "ord-abc-12345678" }, captured);

  await ordersRepo.findByReference(db, "ord-abc-12345678");

  // The stored column AND the argument are both wrapped. Folding only the
  // column would still miss every pre-lowercase order; folding only the argument
  // would too. eq() here would render as `[reference] = ord-abc-12345678` and
  // compare case-sensitively in Postgres.
  assert.equal(renderSql(captured.where), "lower([reference]) = lower(ord-abc-12345678)");
});

test("findByReference does not leak the reference into raw SQL", async () => {
  const captured: Captured = { where: undefined };
  // A hostile reference must arrive as a bound value, not spliced into the text.
  await ordersRepo.findByReference(
    stubDb(null, captured), "'); drop table orders; --",
  );
  const rendered = renderSql(captured.where);
  assert.equal(rendered, "lower([reference]) = lower('); drop table orders; --)");
  assert.equal(rendered.includes("drop table"), true, "sanity: the value is present as one chunk");
});

test("findByReference returns the row it found, and null when there is none", async () => {
  const found = await ordersRepo.findByReference(
    stubDb({ id: 7, reference: "ord-abc-12345678" }, { where: undefined }), "ord-abc-12345678",
  );
  assert.equal(found?.id, 7);

  const missing = await ordersRepo.findByReference(stubDb(undefined, { where: undefined }), "ord-nope");
  assert.equal(missing, null);
});

test("filtersFromQuery maps availableAction to the filter shape", () => {
  assert.equal(filtersFromQuery({ availableAction: "today" }).availableAction, "today");
  assert.equal(filtersFromQuery({ availableAction: "yesterday" }).availableAction, "yesterday");
  assert.equal(filtersFromQuery({}).availableAction, null);
});

test("quickDateRange resolves half-open Lagos-calendar ranges", () => {
  // Wednesday 2026-01-14 10:00 UTC. Lagos is +1, so the Lagos day is the same
  // date and every boundary is 23:00Z of the previous calendar day. These exact
  // instants are what a UTC boundary would have gotten wrong for the morning.
  const now = new Date("2026-01-14T10:00:00.000Z");
  const iso = (r: { from: Date; to: Date }) => [r.from.toISOString(), r.to.toISOString()];

  assert.deepEqual(iso(quickDateRange("today", now)),
    ["2026-01-13T23:00:00.000Z", "2026-01-14T23:00:00.000Z"]);
  assert.deepEqual(iso(quickDateRange("yesterday", now)),
    ["2026-01-12T23:00:00.000Z", "2026-01-13T23:00:00.000Z"]);
  // Monday-based week: Wednesday is 2 days after Monday.
  assert.deepEqual(iso(quickDateRange("this-week", now)),
    ["2026-01-11T23:00:00.000Z", "2026-01-18T23:00:00.000Z"]);
  assert.deepEqual(iso(quickDateRange("last-week", now)),
    ["2026-01-04T23:00:00.000Z", "2026-01-11T23:00:00.000Z"]);
  assert.deepEqual(iso(quickDateRange("this-month", now)),
    ["2025-12-31T23:00:00.000Z", "2026-01-31T23:00:00.000Z"]);
  assert.deepEqual(iso(quickDateRange("last-month", now)),
    ["2025-11-30T23:00:00.000Z", "2025-12-31T23:00:00.000Z"]);
});

/* The orders search. Every branch is a substring match (a fragment from anywhere in a reference, a phone
   number or a name finds the order), the term is escaped, and status is resolved to enum values. The
   plan - one trigram index per field, answered as a bitmap union - is verified against the database by
   hand (migration 0030); what is pinned here is the condition the repo builds. */

/** Stand-in for matchingIds' chain: select().from().innerJoin().leftJoin().where().orderBy().limit(). */
function stubListDb(captured: Captured): Db {
  const chain: Record<string, unknown> = {};
  for (const step of ["from", "innerJoin", "leftJoin", "orderBy"]) chain[step] = () => chain;
  chain.where = (condition: unknown) => { captured.where = condition; return chain; };
  chain.limit = async () => [];
  return { select: () => chain } as unknown as Db;
}

async function searchSql(term: string): Promise<string> {
  const captured: Captured = { where: undefined };
  await ordersRepo.matchingIds(stubListDb(captured), term, filtersFromQuery({}), 20);
  return renderSql(captured.where);
}

test("order search matches the term anywhere in the reference, phone and name", async () => {
  const sqlText = await searchSql("okafor");
  assert.match(sqlText, /lower\(\[reference\]\) like %okafor%/);
  assert.match(sqlText, /\[phone\] like %okafor%/);
  assert.match(sqlText, /lower\(\[customer_name\]\) like %okafor%/);
  // not wrapped twice (the routes used to pre-wrap the term and the repo wrapped it again)
  assert.ok(!sqlText.includes("%%"), sqlText);
});

test("order search escapes LIKE wildcards, so 100% means those characters", async () => {
  assert.match(await searchSql("100%"), /like %100\\%%/);
});

test("order search resolves status words to enum values, with - or _ standing for a space", async () => {
  assert.match(await searchSql("deliv"), /delivered/);
  assert.match(await searchSql("not-pick"), /not_picking/);
  assert.match(await searchSql("not pick"), /not_picking/);
  assert.ok(!(await searchSql("okafor")).includes("not_picking"), "a name search does not drag in statuses");
});

test("a search made only of separators is not a status search", async () => {
  for (const term of ["_", "__", "-", "--"]) {
    assert.ok(!(await searchSql(term)).includes("awaiting_payment"), `"${term}" matched every status that has a space`);
  }
});
