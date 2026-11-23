import { test } from "node:test";
import assert from "node:assert/strict";
import { discountService } from "./discountService";

// Mirrors the seed data from migrations/0001_quantity_discounts.sql.
const SEED_TIERS = [
  { minQuantity: 1, discountPercent: 0, active: true },
  { minQuantity: 2, discountPercent: 10, active: true },
  { minQuantity: 3, discountPercent: 20, active: true },
  { minQuantity: 5, discountPercent: 25, active: true },
];

test("quantity 1 resolves to 0%", () => {
  assert.equal(discountService.resolveDiscountPercent(1, SEED_TIERS), 0);
});

test("quantity 2 resolves to 10%", () => {
  assert.equal(discountService.resolveDiscountPercent(2, SEED_TIERS), 10);
});

test("quantity 3 and 4 both resolve to 20% (tier boundary covers the range)", () => {
  assert.equal(discountService.resolveDiscountPercent(3, SEED_TIERS), 20);
  assert.equal(discountService.resolveDiscountPercent(4, SEED_TIERS), 20);
});

test("quantity 5 and 11 both resolve to 25%", () => {
  assert.equal(discountService.resolveDiscountPercent(5, SEED_TIERS), 25);
  assert.equal(discountService.resolveDiscountPercent(11, SEED_TIERS), 25);
});

test("an inactive tier is skipped even if its min_quantity would otherwise apply", () => {
  const tiersWithInactive5 = SEED_TIERS.map((t) => (t.minQuantity === 5 ? { ...t, active: false } : t));
  assert.equal(discountService.resolveDiscountPercent(11, tiersWithInactive5), 20);
});

test("computePriceBreakdown applies the §8.8 rounding rule consistently", () => {
  const result = discountService.computePriceBreakdown(29500_00 / 100, 3, SEED_TIERS); // unit price in kobo-ish demo units
  assert.equal(result.quantity, 3);
  assert.equal(result.discountPercent, 20);
  assert.equal(result.subtotal, result.unitPrice * 3);
  assert.equal(result.discountAmount, Math.round((result.subtotal * 20) / 100));
  assert.equal(result.amount, result.subtotal - result.discountAmount);
});

test("no discount when no tier applies (quantity below every active minQuantity)", () => {
  const tiersStartingAt2 = SEED_TIERS.filter((t) => t.minQuantity !== 1);
  assert.equal(discountService.resolveDiscountPercent(1, tiersStartingAt2), 0);
});

// ---- packages: price x how many, with the tier chosen by how many ----

test("packages: the total is the SUM for the whole quantity, discount taken off the whole", () => {
  // 3 packages at 30,000 = 90,000; the 3-package tier is 20%
  const b = discountService.computePackageBreakdown({ price: 3000000 }, 3, SEED_TIERS);
  assert.deepEqual(b, { count: 3, subtotal: 9000000, discountPercent: 20, discountAmount: 1800000, amount: 7200000 });
});

test("packages: one package has no discount and costs exactly its price", () => {
  const b = discountService.computePackageBreakdown({ price: 3000000 }, 1, SEED_TIERS);
  assert.deepEqual(b, { count: 1, subtotal: 3000000, discountPercent: 0, discountAmount: 0, amount: 3000000 });
});

test("packages: each tier boundary picks the right percent", () => {
  const pct = (n: number) => discountService.computePackageBreakdown({ price: 1000000 }, n, SEED_TIERS).discountPercent;
  assert.deepEqual([1, 2, 3, 4, 5, 20].map(pct), [0, 10, 20, 20, 25, 25]);
});

test("packages: a package costs the same as a unit of the same price, so the old formula agrees", () => {
  for (const n of [1, 2, 3, 4, 5, 9]) {
    const p = discountService.computePackageBreakdown({ price: 1500000 }, n, SEED_TIERS);
    const old = discountService.computePriceBreakdown(1500000, n, SEED_TIERS);
    assert.equal(p.amount, old.amount);
    assert.equal(p.discountAmount, old.discountAmount);
    assert.equal(p.subtotal, old.subtotal);
  }
});

test("packages: rounding is whole kobo, and amount + discount always equals the subtotal", () => {
  for (const price of [1, 3, 7, 333, 12345, 999999, 1500001]) {
    for (let count = 1; count <= 20; count++) {
      const b = discountService.computePackageBreakdown({ price }, count, SEED_TIERS);
      assert.ok(Number.isInteger(b.discountAmount) && Number.isInteger(b.amount));
      assert.equal(b.amount + b.discountAmount, b.subtotal);
      assert.equal(b.subtotal, price * count);
      assert.ok(b.amount >= 0);
    }
  }
});

test("packages: no tiers at all means no discount, never a crash", () => {
  assert.deepEqual(discountService.computePackageBreakdown({ price: 100 }, 5, []),
    { count: 5, subtotal: 500, discountPercent: 0, discountAmount: 0, amount: 500 });
});

// ---- the storefront and the server must agree on every kobo (§8.8) ----
test("parity: the storefront's package maths (pricing.js) and the server's agree on 5,000 random orders", async () => {
  // The site file is plain ES module code with no browser dependency, so the real file is imported, not a copy.
  const sitePath = "../../../dodumodu_site/shared/scripts/pricing.js";
  const site = await import(sitePath) as { computePackageBreakdown: (p: unknown, n: number, t: unknown) => unknown; computePriceBreakdown: (...a: unknown[]) => unknown };
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 5000; i++) {
    const tiers = [{ minQuantity: 1, discountPercent: 0, active: true }];
    for (let t = 0, q = 1; t < rand(5); t++) { q += 1 + rand(4); tiers.push({ minQuantity: q, discountPercent: 1 + rand(60), active: true }); }
    const pkg = { price: 1 + rand(5_000_000) };
    const count = 1 + rand(20);
    assert.deepEqual(site.computePackageBreakdown(pkg, count, tiers), discountService.computePackageBreakdown(pkg, count, tiers), JSON.stringify({ pkg, count, tiers }));
  }
  for (const [price, qty] of [[1500000, 1], [1500000, 3], [999999, 7], [1, 20], [123456789, 5]]) {
    assert.deepEqual(site.computePriceBreakdown(price, qty, SEED_TIERS), discountService.computePriceBreakdown(price, qty, SEED_TIERS));
  }
});
