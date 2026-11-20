import { test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { and, eq, inArray } from "drizzle-orm";
import { registerDbDriver } from "../db";
import { pgDriver, closePools } from "../dbDrivers/pg";
import { discountTiers, orders, orderStatusHistory, products } from "../schema";
import { discountTiersRepo } from "../data/discountTiersRepo";
import { ordersRepo } from "../data/ordersRepo";
import { orderService, PackageNotFoundError } from "./orderService";
import { productService } from "./productService";
import type { Env } from "../env";
import type { OrderInput } from "../validation/orderSchema";

/* Real PostgreSQL, not a fake: the guarantees under test (partial unique indexes, one ordering per
   idempotency key, a fixed number of queries per order) only exist in a real database. Runs only against a
   database whose name contains "test" (npm run test:db points DATABASE_URL at one); it is skipped, loudly,
   anywhere else, so it can never write into a development or production database. */
const url = process.env.DATABASE_URL;
const dbName = url ? decodeURIComponent(new URL(url).pathname.replace(/^\//, "")) : "";
const skip = !url ? "DATABASE_URL not set" : !/test/i.test(dbName) ? `refusing to write into "${dbName}" (no "test" in its name)` : false;

const env = { MAX_ORDER_QUANTITY: "20", ASSIGNMENT_MODE_ENABLED: "false" } as unknown as Env;
const PACKAGES = [
  { id: "single", label: "1 bottle", quantity: 1, price: 1500000 },
  { id: "duo", label: "2 bottles", quantity: 2, price: 2700000 },
  { id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000 },
];

function order(productId: number, over: Partial<OrderInput> = {}): OrderInput {
  return {
    productId, idempotencyKey: crypto.randomUUID(), customerName: "Chioma Adeyemi", phone: "08012345678", whatsapp: "08012345678",
    address: "12 Allen Avenue, Ikeja", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod", turnstileToken: "t", ...over,
  } as OrderInput;
}

test("packages and per-product tiers against a real database", { skip }, async (t) => {
  registerDbDriver(pgDriver);
  const db = pgDriver(url!);
  const created: number[] = [];
  t.after(async () => {
    try {
      const rows = created.length ? await db.select({ id: orders.id }).from(orders).where(inArray(orders.productId, created)) : [];
      if (rows.length) await db.delete(orderStatusHistory).where(inArray(orderStatusHistory.orderId, rows.map((r) => r.id)));
      if (created.length) {
        await db.delete(orders).where(inArray(orders.productId, created));
        await db.delete(discountTiers).where(inArray(discountTiers.productId, created));
        await db.delete(products).where(inArray(products.id, created));
      }
    } finally { await closePools(); }
  });

  const stamp = Date.now();
  const make = async (suffix: string, packageOptions: unknown) => {
    const [row] = await db.insert(products).values({
      slug: `pkg-it-${suffix}-${stamp}`, name: `Package fixture ${suffix}`, description: "d", price: 1500000,
      packageOptions: packageOptions as never, active: true,
    }).returning();
    created.push(row.id);
    return row;
  };
  const withPackages = await make("a", PACKAGES);
  const other = await make("b", PACKAGES);
  const plain = await make("c", []);
  // Four separate 1-unit packages: many LINES but few UNITS, so the pay-on-delivery ceiling (4) allows all four.
  const many = await make("d", [1, 2, 3, 4].map((n) => ({ id: `s${n}`, label: `Size ${n}`, quantity: 1, price: 1000000 + n * 100000 })));

  // The global set is whatever the database already holds; remember it so we can prove it is never touched.
  const globalBefore = JSON.stringify(await discountTiersRepo.listAll(db, null));

  await t.test("a product's own tiers replace the global set for it only; others keep the global one", async () => {
    await discountTiersRepo.replaceAll(db, [
      { minQuantity: 1, discountPercent: 0, label: null, active: true },
      { minQuantity: 2, discountPercent: 40, label: "Buy 2, save 40%", active: true },
    ], withPackages.id);
    const mine = await discountTiersRepo.findActive(db, withPackages.id);
    assert.deepEqual(mine.map((x) => x.discountPercent), [0, 40]);
    assert.ok(mine.every((x) => x.productId === withPackages.id));
    const theirs = await discountTiersRepo.findActive(db, other.id);
    assert.ok(theirs.every((x) => x.productId === null), "a product with no tiers of its own gets the global set");
    assert.equal(JSON.stringify(await discountTiersRepo.listAll(db, null)), globalBefore, "global tiers untouched");
  });

  await t.test("saving the same tier set twice is idempotent, and a smaller set removes only its own leftovers", async () => {
    const set = [
      { minQuantity: 1, discountPercent: 0, label: null, active: true },
      { minQuantity: 2, discountPercent: 40, label: "Buy 2, save 40%", active: true },
    ];
    await discountTiersRepo.replaceAll(db, set, withPackages.id);
    await discountTiersRepo.replaceAll(db, set, withPackages.id);
    assert.equal((await discountTiersRepo.listAll(db, withPackages.id)).length, 2);
    await discountTiersRepo.replaceAll(db, [set[0]], withPackages.id);
    assert.equal((await discountTiersRepo.listAll(db, withPackages.id)).length, 1);
    await discountTiersRepo.replaceAll(db, set, withPackages.id);
    assert.equal(JSON.stringify(await discountTiersRepo.listAll(db, null)), globalBefore);
  });

  await t.test("the database refuses a duplicate min_quantity inside one scope but allows the same one across scopes", async () => {
    await assert.rejects(() => db.insert(discountTiers).values({ productId: withPackages.id, minQuantity: 2, discountPercent: 5, active: true }));
    await db.insert(discountTiers).values({ productId: other.id, minQuantity: 2, discountPercent: 5, active: true });
    await assert.rejects(() => db.insert(discountTiers).values({ productId: null, minQuantity: 1, discountPercent: 0, active: true }), "global quantity 1 already exists");
    await discountTiersRepo.replaceAll(db, [], other.id);
    assert.equal((await discountTiersRepo.listAll(db, other.id)).length, 0);
  });

  await t.test("a package order is priced with the product's own tiers and stored with its snapshot", async () => {
    const { order: placed } = await orderService.createOrder(db, env, order(withPackages.id, {
      items: [{ packageId: "single", count: 1 }, { packageId: "duo", count: 1 }],
    }));
    // 3 units -> this product has no tier at 3 so the 40% tier at 2 still applies; 15,000 + 27,000 = 42,000 at 40% off
    assert.equal(placed.quantity, 3);
    assert.equal(placed.subtotal, 4200000);
    assert.equal(placed.discountPercent, 40);
    assert.equal(placed.amount, 2520000);
    const back = await ordersRepo.findById(db, placed.id);
    assert.deepEqual(back?.packageItems, [
      { id: "single", label: "1 bottle", quantity: 1, price: 1500000, count: 1 },
      { id: "duo", label: "2 bottles", quantity: 2, price: 2700000, count: 1 },
    ]);
  });

  await t.test("a later price change never touches an order already placed", async () => {
    const { order: placed } = await orderService.createOrder(db, env, order(other.id, { items: [{ packageId: "single", count: 1 }] }));
    await db.update(products).set({ packageOptions: PACKAGES.map((p) => ({ ...p, price: p.price * 2 })) as never }).where(eq(products.id, other.id));
    const back = await ordersRepo.findById(db, placed.id);
    assert.equal(back?.amount, 1500000);
    assert.equal((back?.packageItems as { price: number }[])[0].price, 1500000);
    await db.update(products).set({ packageOptions: PACKAGES as never }).where(eq(products.id, other.id));
  });

  await t.test("40 simultaneous package orders: every one stored, each priced correctly, none mixed up", async () => {
    const plan = Array.from({ length: 40 }, (_, i) => {
      const items = [
        ...(i % 2 === 0 ? [{ packageId: "single", count: 1 + (i % 2) }] : []),
        ...(i % 3 === 0 ? [{ packageId: "duo", count: 1 }] : []),
        ...(i % 5 === 0 ? [{ packageId: "trio", count: 1 }] : []),
      ];
      return items.length ? items : [{ packageId: "single", count: 1 }];
    });
    const results = await Promise.all(plan.map((items) => orderService.createOrder(db, env, order(other.id, { items, state: "Abuja" }))
      .then((r) => ({ items, order: r.order }), (e) => ({ items, error: e as Error }))));
    for (const r of results) {
      if ("error" in r) {
        // The only acceptable refusal is the pay-on-delivery ceiling; nothing else may fail under load.
        assert.match(String(r.error.constructor.name), /CodNotAvailableError/, r.error.message);
        continue;
      }
      let units = 0; let subtotal = 0;
      for (const i of r.items) { const p = PACKAGES.find((x) => x.id === i.packageId)!; units += p.quantity * i.count; subtotal += p.price * i.count; }
      const pct = units >= 5 ? 25 : units >= 3 ? 20 : units >= 2 ? 10 : 0; // `other` fell back to the global seed tiers
      const tiers = await discountTiersRepo.findActive(db, other.id);
      const expectPct = tiers.filter((x) => x.minQuantity <= units).sort((a, b) => b.minQuantity - a.minQuantity)[0]?.discountPercent ?? 0;
      assert.equal(r.order.quantity, units);
      assert.equal(r.order.subtotal, subtotal);
      assert.equal(r.order.discountPercent, expectPct, `units ${units} (seed says ${pct})`);
      assert.equal(r.order.amount, subtotal - Math.round((subtotal * expectPct) / 100));
    }
    const stored = await db.select({ n: orders.id }).from(orders).where(and(eq(orders.productId, other.id), eq(orders.state, "Abuja")));
    assert.equal(stored.length, results.filter((r) => "order" in r).length, "stored rows match the accepted orders exactly");
  });

  await t.test("10 simultaneous submits of ONE idempotency key create exactly one order", async () => {
    const key = crypto.randomUUID();
    const input = order(withPackages.id, { idempotencyKey: key, items: [{ packageId: "trio", count: 1 }] });
    const results = await Promise.all(Array.from({ length: 10 }, () => orderService.createOrder(db, env, { ...input })));
    assert.equal(new Set(results.map((r) => r.order.id)).size, 1);
    const rows = await db.select().from(orders).where(eq(orders.idempotencyKey, key));
    assert.equal(rows.length, 1);
  });

  await t.test("no N+1: a 1-package order and a 4-package order issue the same number of queries", async () => {
    const count = async (items: { packageId: string; count: number }[]) => {
      let n = 0;
      const original = pg.Pool.prototype.query;
      (pg.Pool.prototype as { query: unknown }).query = function (this: unknown, ...args: unknown[]) { n += 1; return (original as (...a: unknown[]) => unknown).apply(this, args); };
      try { await orderService.createOrder(db, env, order(many.id, { items, state: "Enugu" })); } finally { (pg.Pool.prototype as { query: unknown }).query = original; }
      return n;
    };
    const one = await count([{ packageId: "s1", count: 1 }]);
    const four = await count([1, 2, 3, 4].map((n) => ({ packageId: `s${n}`, count: 1 })));
    assert.equal(four, one, `1 package -> ${one} queries, 4 packages -> ${four}`);
    assert.ok(one <= 12, `an order should cost a small, fixed number of queries (got ${one})`);
  });

  await t.test("a package that is not on the product is refused with no row written", async () => {
    const before = (await db.select().from(orders).where(eq(orders.productId, plain.id))).length;
    await assert.rejects(() => orderService.createOrder(db, env, order(plain.id, { items: [{ packageId: "single", count: 1 }] })), PackageNotFoundError);
    await assert.rejects(() => orderService.createOrder(db, env, order(withPackages.id, { items: [{ packageId: "ghost", count: 1 }] })), PackageNotFoundError);
    assert.equal((await db.select().from(orders).where(eq(orders.productId, plain.id))).length, before);
  });

  await t.test("productService derives the product price from the cheapest package and collapses a repeated add", async () => {
    const [p] = await db.select().from(products).where(eq(products.id, withPackages.id));
    const saved = await productService.update(db, p.id, {
      slug: p.slug, name: p.name, description: p.description, price: 1, categoryId: null, active: false,
      packageOptions: [
        { id: "duo", label: "2 bottles", quantity: 2, price: 2700000 },
        { id: "duo", label: "2 bottles", quantity: 2, price: 2700000 }, // double click
        { id: "single", label: "1 bottle", quantity: 1, price: 1500000 },
      ],
    }, null);
    assert.equal(saved.price, 1500000, "the single price is no longer what the product costs");
    assert.equal((saved.packageOptions as unknown[]).length, 2);
    await assert.rejects(() => productService.update(db, p.id, {
      slug: p.slug, name: p.name, description: p.description, price: 1, categoryId: null, active: false,
      packageOptions: [
        { id: "a", label: "Family pack", quantity: 4, price: 5000000 },
        { id: "b", label: "family  PACK", quantity: 4, price: 5500000 },
      ],
    }, null), /different details/);
  });
});
