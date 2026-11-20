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

// ---- packages: bundle price x bundles, tier chosen by TOTAL UNITS ----

test("packages: one bundle of 3 for 40,000 is 3 units, priced as the bundle and not 3 x something", () => {
  const b = discountService.computePackageBreakdown([{ price: 4000000, quantity: 3, count: 1 }], SEED_TIERS);
  assert.deepEqual(b, { units: 3, subtotal: 4000000, discountPercent: 20, discountAmount: 800000, amount: 3200000 });
});

test("packages: the tier comes from units across ALL lines, and its percent applies to the whole subtotal", () => {
  // 2 units in one bundle + 1 unit alone = 3 units -> the 20% tier, over the combined subtotal.
  const b = discountService.computePackageBreakdown([
    { price: 2500000, quantity: 2, count: 1 },
    { price: 1500000, quantity: 1, count: 1 },
  ], SEED_TIERS);
  assert.equal(b.units, 3);
  assert.equal(b.subtotal, 4000000);
  assert.equal(b.discountPercent, 20);
  assert.equal(b.amount, 3200000);
});

test("packages: picking packages separately equals picking them as one - no per-package discount exists", () => {
  const lines = [{ price: 1500000, quantity: 1, count: 2 }, { price: 4000000, quantity: 3, count: 1 }];
  const whole = discountService.computePackageBreakdown(lines, SEED_TIERS);
  const sum = lines.reduce((s, l) => s + l.price * l.count, 0);
  assert.equal(whole.subtotal, sum);
  assert.equal(whole.units, 5);
  assert.equal(whole.discountPercent, 25);
  assert.equal(whole.amount, sum - Math.round((sum * 25) / 100));
});

test("packages: counts multiply both price and units", () => {
  const b = discountService.computePackageBreakdown([{ price: 1000000, quantity: 2, count: 2 }], SEED_TIERS);
  assert.equal(b.units, 4);
  assert.equal(b.subtotal, 2000000);
  assert.equal(b.discountPercent, 20);
});

test("packages: a single unit has no discount, and a legacy one-unit package equals the old formula exactly", () => {
  const p = discountService.computePackageBreakdown([{ price: 1500000, quantity: 1, count: 4 }], SEED_TIERS);
  const old = discountService.computePriceBreakdown(1500000, 4, SEED_TIERS);
  assert.equal(p.amount, old.amount);
  assert.equal(p.discountAmount, old.discountAmount);
  assert.equal(p.discountPercent, old.discountPercent);
});

test("packages: rounding is whole kobo, half up, and amount + discount always equals subtotal", () => {
  for (const price of [1, 3, 7, 333, 12345, 999999, 1500001]) {
    for (let count = 1; count <= 9; count++) {
      const b = discountService.computePackageBreakdown([{ price, quantity: 1, count }], SEED_TIERS);
      assert.ok(Number.isInteger(b.discountAmount) && Number.isInteger(b.amount));
      assert.equal(b.amount + b.discountAmount, b.subtotal);
      assert.ok(b.amount >= 0);
    }
  }
});

test("packages: no tiers at all means no discount, never a crash", () => {
  const b = discountService.computePackageBreakdown([{ price: 100, quantity: 5, count: 1 }], []);
  assert.deepEqual(b, { units: 5, subtotal: 100, discountPercent: 0, discountAmount: 0, amount: 100 });
});

// ---- the storefront and the server must agree on every kobo (§8.8) ----
test("parity: the storefront's package maths (pricing.js) and the server's agree on 5,000 random selections", async () => {
  // The site file is plain ES module code with no browser dependency, so the real file is imported, not a copy.
  const site = await import("../../../dodumodu_site/shared/scripts/pricing.js");
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 5000; i++) {
    const tiers = [{ minQuantity: 1, discountPercent: 0, active: true }];
    for (let t = 0, q = 1; t < rand(5); t++) { q += 1 + rand(4); tiers.push({ minQuantity: q, discountPercent: 1 + rand(60), active: true }); }
    const lines = Array.from({ length: 1 + rand(5) }, () => ({ price: 1 + rand(2_000_000), quantity: 1 + rand(6), count: 1 + rand(4) }));
    const server = discountService.computePackageBreakdown(lines, tiers);
    const client = site.computePackageBreakdown(lines, tiers);
    assert.deepEqual(client, server, JSON.stringify({ lines, tiers }));
  }
});

test("parity: the legacy single-price formula still matches the storefront too", async () => {
  const site = await import("../../../dodumodu_site/shared/scripts/pricing.js");
  for (const [price, qty] of [[1500000, 1], [1500000, 3], [999999, 7], [1, 20], [123456789, 5]]) {
    assert.deepEqual(site.computePriceBreakdown(price, qty, SEED_TIERS), discountService.computePriceBreakdown(price, qty, SEED_TIERS));
  }
});
