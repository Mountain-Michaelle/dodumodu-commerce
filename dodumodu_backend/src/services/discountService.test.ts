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

// ---- packages: price x how many, less the PACKAGE'S OWN discount ----

test("packages: the total is the SUM for the whole quantity, with the package's own discount off the whole", () => {
  // 3 packages at 30,000 = 90,000, at this package's 20%
  const b = discountService.computePackageBreakdown({ price: 3000000, discountPercent: 20 }, 3);
  assert.deepEqual(b, { count: 3, subtotal: 9000000, discountPercent: 20, discountAmount: 1800000, amount: 7200000 });
});

test("packages: the same package has the same percent at any quantity (no tier table involved)", () => {
  for (const n of [1, 2, 3, 5, 20]) {
    assert.equal(discountService.computePackageBreakdown({ price: 1000000, discountPercent: 15 }, n).discountPercent, 15);
  }
});

test("packages: another package, another discount: each is priced on its own", () => {
  const price = 3000000;
  const a = discountService.computePackageBreakdown({ price, discountPercent: 0 }, 2);
  const b = discountService.computePackageBreakdown({ price, discountPercent: 10 }, 2);
  const c = discountService.computePackageBreakdown({ price, discountPercent: 25 }, 2);
  assert.deepEqual([a.amount, b.amount, c.amount], [6000000, 5400000, 4500000]);
});

test("packages: no discount costs exactly price x quantity", () => {
  const b = discountService.computePackageBreakdown({ price: 3000000, discountPercent: 0 }, 4);
  assert.deepEqual(b, { count: 4, subtotal: 12000000, discountPercent: 0, discountAmount: 0, amount: 12000000 });
});

test("packages: rounding is whole kobo, and amount + discount always equals the subtotal", () => {
  for (const price of [1, 3, 7, 333, 12345, 999999, 1500001]) {
    for (const pct of [0, 1, 7, 10, 33, 90]) {
      for (let count = 1; count <= 20; count++) {
        const b = discountService.computePackageBreakdown({ price, discountPercent: pct }, count);
        assert.ok(Number.isInteger(b.discountAmount) && Number.isInteger(b.amount));
        assert.equal(b.amount + b.discountAmount, b.subtotal);
        assert.equal(b.subtotal, price * count);
        assert.ok(b.amount >= 0);
      }
    }
  }
});

// ---- the storefront and the server must agree on every kobo (§8.8) ----
test("parity: the storefront's package maths (pricing.js) and the server's agree on 5,000 random orders", async () => {
  // The site file is plain ES module code with no browser dependency, so the real file is imported, not a copy.
  const sitePath = "../../../dodumodu_site/shared/scripts/pricing.js";
  const site = await import(sitePath) as { computePackageBreakdown: (p: unknown, n: number) => unknown; computePriceBreakdown: (...a: unknown[]) => unknown };
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 5000; i++) {
    const pkg = { price: 1 + rand(5_000_000), discountPercent: rand(91) };
    const count = 1 + rand(20);
    assert.deepEqual(site.computePackageBreakdown(pkg, count), discountService.computePackageBreakdown(pkg, count), JSON.stringify({ pkg, count }));
  }
  for (const [price, qty] of [[1500000, 1], [1500000, 3], [999999, 7], [1, 20], [123456789, 5]]) {
    assert.deepEqual(site.computePriceBreakdown(price, qty, SEED_TIERS), discountService.computePriceBreakdown(price, qty, SEED_TIERS));
  }
});
