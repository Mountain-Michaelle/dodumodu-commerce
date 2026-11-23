// evidenceForOrders is built for "a page of fifty", but the monthly KPI report hands it every order in
// its window. These tests pin the two limits that exposed: neither needs a database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import type { Db } from "../db";
import { evidenceForOrders } from "./orderEvidence";

/** Stub: the three raw queries return no rows; the candidates select captures its WHERE for inspection. */
function stubDb(captured: { where?: SQL }): Db {
  return {
    execute: async () => ({ rows: [] }),
    select: () => ({
      from: () => ({
        where: (condition: SQL) => {
          captured.where = condition;
          return Promise.resolve([]);
        },
      }),
    }),
  } as unknown as Db;
}

function targets(count: number) {
  const base = Date.UTC(2026, 0, 1);
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    reference: `DD-${i}`,
    createdAt: new Date(base + i * 1000),
    phoneNorm: `+234800${String(i).padStart(7, "0")}`,
    address: `${i} Allen Avenue`,
    productId: 1,
    quantity: 1,
  }));
}

test("a window of 200,000 orders does not overflow the call stack finding its date range", async () => {
  // Math.min(...times) passes every element as a call argument; V8 throws RangeError ("Maximum call
  // stack size exceeded") past roughly 120,000. A 12-month KPI window is that large.
  const result = await evidenceForOrders(stubDb({}), targets(200_000));
  assert.equal(result.size, 200_000);
});

test("the candidates query sends the phone list as one parameter, however many phones there are", async () => {
  // One bind parameter per phone (inArray) breaks at 65,536: the Postgres protocol counts parameters in
  // 16 bits ("bind message has 4179 parameter formats but 0 parameters"). A single array has no such limit.
  const captured: { where?: SQL } = {};
  await evidenceForOrders(stubDb(captured), targets(100_000));
  assert.ok(captured.where, "the candidates query ran");
  const query = new PgDialect().sqlToQuery(captured.where);
  assert.match(query.sql, /= ANY\(\$\d+\)/);
  assert.ok(query.params.length <= 5, `bind parameters must not scale with the phone list, got ${query.params.length}`);
});
