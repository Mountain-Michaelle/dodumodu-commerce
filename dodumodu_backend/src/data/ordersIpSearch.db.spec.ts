// Real Postgres: the admin orders search finds every order placed from one IP address (spam observation).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { inArray } from "drizzle-orm";
import { createDb, registerDbDriver } from "../db";
import { pgDriver, closePools } from "../dbDrivers/pg";
import { products, orders } from "../schema";
import { ordersRepo, filtersFromQuery } from "./ordersRepo";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for the IP search integration test");
registerDbDriver(pgDriver);
const db = createDb(databaseUrl);

const orderIds: number[] = [];
let productId = 0;
const run = Math.floor(Math.random() * 200) + 20; // keeps these addresses off any real row in a shared test DB
const A = `10.${run}.7.21`, A2 = `10.${run}.7.210`, B = `10.${run}.9.5`, V6 = `2001:db8:${run.toString(16)}::1`;

async function place(ip: string | null) {
  const t = randomUUID().replaceAll("-", "");
  const [o] = await db.insert(orders).values({
    productId, idempotencyKey: "ip-" + t, customerName: "Ip Person", customerEmail: "i@example.invalid", phone: "0802" + t.slice(0, 7).replace(/\D/g, "3").padEnd(7, "3"),
    whatsapp: "08012345678", address: "1 Test Road", state: "Lagos", deliveryFeeType: "free", deliveryDate: "tomorrow", paymentMethod: "cod",
    unitPrice: 1000, subtotal: 1000, amount: 1000, currency: "NGN", reference: "ddmd-" + t.slice(0, 15), status: "confirmed_cod", createdFromIp: ip,
  }).returning();
  orderIds.push(o.id);
  return o.id;
}
const find = async (search: string) => (await ordersRepo.listForAdmin(db, {
  search, filters: filtersFromQuery({}), sort: { field: "createdAt", direction: "desc" }, limit: 1000, offset: 0,
})).rows.map((r) => r.id).sort((x, y) => x - y);

after(async () => {
  if (orderIds.length) await db.delete(orders).where(inArray(orders.id, orderIds));
  if (productId) await db.delete(products).where(inArray(products.id, [productId]));
  await closePools();
});

test("searching an IP address returns every order from it", async () => {
  const [p] = await db.insert(products).values({ slug: "ip-" + randomUUID(), name: "Ip fixture", description: "x", price: 1000 }).returning();
  productId = p.id;
  const a1 = await place(A), a2 = await place(A), a3 = await place(A2), b = await place(B), v6 = await place(V6), none = await place(null);
  assert.deepEqual(await find(A), [a1, a2], "a complete IPv4 is an exact match (not 10.x.7.210)");
  assert.deepEqual(await find(`10.${run}.7.`), [a1, a2, a3].sort((x, y) => x - y), "a partial address pulls up the range");
  assert.deepEqual(await find(B), [b]);
  assert.deepEqual(await find(V6), [v6], "IPv6");
  assert.ok(!(await find(`10.${run}.`)).includes(none), "an order with no recorded IP never matches");
  assert.deepEqual(await find(`10.${run}.250.250`), [], "an unused address finds nothing");
  assert.deepEqual(await find("10.%.7.21"), [], "LIKE wildcards in the term are literal, not patterns");
});
