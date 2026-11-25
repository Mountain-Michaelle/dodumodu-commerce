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
  { id: "single", label: "1 bottle", quantity: 1, price: 1500000, discountPercent: 0 },
  { id: "duo", label: "2 bottles", quantity: 2, price: 2700000, discountPercent: 10 },
  { id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000, discountPercent: 20 },
];

function order(productId: number, over: Partial<OrderInput> = {}): OrderInput {
  return {
    productId, idempotencyKey: crypto.randomUUID(), quantity: 1, customerName: "Chioma Adeyemi", phone: "08012345678", whatsapp: "08012345678",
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

  await t.test("a package order uses the PACKAGE'S discount (ignoring any tier table), as price x quantity, and is stored with its snapshot", async () => {
    // withPackages has a 40% tier of its own at 2+ units from the tests above; a package must never see it.
    const { order: placed } = await orderService.createOrder(db, env, order(withPackages.id, { packageId: "duo", quantity: 2 }));
    assert.equal(placed.subtotal, 5400000, "2 x 27,000");
    assert.equal(placed.discountPercent, 10, "the duo's own 10%, not the tier's 40%");
    assert.equal(placed.amount, 4860000, "the total for the whole quantity, after the discount");
    assert.equal(placed.quantity, 4, "2 bottles per package x 2");
    const back = await ordersRepo.findById(db, placed.id);
    assert.deepEqual(back?.packageItems, [{ id: "duo", label: "2 bottles", quantity: 2, price: 2700000, discountPercent: 10, count: 2 }]);
  });

  await t.test("each package keeps its own discount when the customer switches between them", async () => {
    const percents: number[] = [];
    for (const packageId of ["single", "duo", "trio", "single"]) {
      const { order: placed } = await orderService.createOrder(db, env, order(withPackages.id, { packageId, quantity: 1 }));
      percents.push(placed.discountPercent);
    }
    assert.deepEqual(percents, [0, 10, 20, 0]);
  });

  await t.test("a later price change never touches an order already placed", async () => {
    const { order: placed } = await orderService.createOrder(db, env, order(other.id, { packageId: "single" }));
    await db.update(products).set({ packageOptions: PACKAGES.map((p) => ({ ...p, price: p.price * 2 })) as never }).where(eq(products.id, other.id));
    const back = await ordersRepo.findById(db, placed.id);
    assert.equal(back?.amount, 1500000);
    assert.equal((back?.packageItems as { price: number }[])[0].price, 1500000);
    await db.update(products).set({ packageOptions: PACKAGES as never }).where(eq(products.id, other.id));
  });

  await t.test("40 simultaneous package orders: every one stored, each priced with its own package's discount, none mixed up", async () => {
    // (package, how many): every pair stays within the pay-on-delivery item ceiling (4)
    const mix = [["single", 1], ["single", 2], ["single", 3], ["single", 4], ["duo", 1], ["duo", 2], ["trio", 1]] as const;
    const plan = Array.from({ length: 40 }, (_, i) => mix[i % mix.length]);
    const results = await Promise.all(plan.map(([packageId, quantity]) => orderService.createOrder(db, env, order(other.id, { packageId, quantity, state: "Abuja" }))
      .then((r) => ({ packageId, quantity, order: r.order }))));
    for (const r of results) {
      const p = PACKAGES.find((x) => x.id === r.packageId)!;
      const subtotal = p.price * r.quantity;
      assert.equal(r.order.packageId, p.id);
      assert.equal(r.order.quantity, p.quantity * r.quantity, "items shipped");
      assert.equal(r.order.subtotal, subtotal);
      assert.equal(r.order.discountPercent, p.discountPercent);
      assert.equal(r.order.amount, subtotal - Math.round((subtotal * p.discountPercent) / 100));
    }
    const stored = await db.select({ n: orders.id }).from(orders).where(and(eq(orders.productId, other.id), eq(orders.state, "Abuja")));
    assert.equal(stored.length, 40, "all 40 stored, none lost, none doubled");
  });

  await t.test("10 simultaneous submits of ONE idempotency key create exactly one order", async () => {
    const key = crypto.randomUUID();
    const input = order(withPackages.id, { idempotencyKey: key, packageId: "trio", quantity: 1 });
    const results = await Promise.all(Array.from({ length: 10 }, () => orderService.createOrder(db, env, { ...input })));
    assert.equal(new Set(results.map((r) => r.order.id)).size, 1);
    const rows = await db.select().from(orders).where(eq(orders.idempotencyKey, key));
    assert.equal(rows.length, 1);
  });

  await t.test("no N+1: an order costs the same number of queries whichever package (or none) it is for", async () => {
    const count = async (productId: number, extra: Partial<OrderInput>) => {
      let n = 0;
      const original = pg.Pool.prototype.query;
      (pg.Pool.prototype as { query: unknown }).query = function (this: unknown, ...args: unknown[]) { n += 1; return (original as (...a: unknown[]) => unknown).apply(this, args); };
      try { await orderService.createOrder(db, env, order(productId, { state: "Enugu", ...extra })); } finally { (pg.Pool.prototype as { query: unknown }).query = original; }
      return n;
    };
    const small = await count(withPackages.id, { packageId: "single", quantity: 1 });
    const big = await count(withPackages.id, { packageId: "trio", quantity: 1 });
    const legacy = await count(plain.id, { quantity: 2 });
    assert.equal(big, small, `single -> ${small} queries, trio -> ${big}`);
    assert.ok(small <= legacy, `a package order needs no tier lookup, so it costs no more than a plain one (${small} vs ${legacy})`);
    assert.ok(small <= 14, `an order should cost a small, fixed number of queries (got ${small})`);
  });

  await t.test("a package that is not on the product is refused with no row written", async () => {
    const before = (await db.select().from(orders).where(eq(orders.productId, plain.id))).length;
    await assert.rejects(() => orderService.createOrder(db, env, order(plain.id, { packageId: "single" })), PackageNotFoundError);
    await assert.rejects(() => orderService.createOrder(db, env, order(withPackages.id, { packageId: "ghost" })), PackageNotFoundError);
    assert.equal((await db.select().from(orders).where(eq(orders.productId, plain.id))).length, before);
  });

  await t.test("productService derives the product price from the cheapest package and collapses a repeated add", async () => {
    const [p] = await db.select().from(products).where(eq(products.id, withPackages.id));
    const saved = await productService.update(db, p.id, {
      slug: p.slug, name: p.name, description: p.description, price: 1, categoryId: null, active: false,
      packageOptions: [
        { id: "duo", label: "2 bottles", quantity: 2, price: 2700000, discountPercent: 10 },
        { id: "duo", label: "2 bottles", quantity: 2, price: 2700000, discountPercent: 10 }, // double click
        { id: "single", label: "1 bottle", quantity: 1, price: 1500000, discountPercent: 0 },
      ],
    }, null);
    assert.equal(saved.price, 1500000, "the single price is no longer what the product costs");
    assert.equal((saved.packageOptions as unknown[]).length, 2);
    await assert.rejects(() => productService.update(db, p.id, {
      slug: p.slug, name: p.name, description: p.description, price: 1, categoryId: null, active: false,
      packageOptions: [
        { id: "a", label: "Family pack", quantity: 4, price: 5000000, discountPercent: 10 },
        { id: "b", label: "family  PACK", quantity: 4, price: 5000000, discountPercent: 15 }, // same name, different discount
      ],
    }, null), /different details/);
    assert.equal((saved.packageOptions as { discountPercent: number }[]).find((p) => p.discountPercent === 10)?.discountPercent, 10, "the discount is saved with the package");
    await assert.rejects(() => productService.update(db, p.id, {
      slug: p.slug, name: p.name, description: p.description, price: 1, categoryId: null, active: false,
      packageOptions: [{ id: "x", label: "Too generous", quantity: 1, price: 100000, discountPercent: 95 }],
    }, null), /between 0% and 90%/);
  });
});
