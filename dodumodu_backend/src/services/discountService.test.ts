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

// ---- packages: each package owns its quantity tiers, in basis points --------------------------------

const TIERS = [{ minQuantity: 1, discountBps: 1000 }, { minQuantity: 3, discountBps: 2750 }, { minQuantity: 5, discountBps: 4000 }];
const pkg = (discountTiers: unknown, price = 3000000) => ({ price, discountTiers });

test("packages: the discount is the HIGHEST threshold not exceeding the quantity, at every quantity", () => {
  const pct = (n: number) => discountService.computePackageBreakdown(pkg(TIERS), n).discountBps;
  assert.deepEqual([1, 2, 3, 4, 5, 6, 20].map(pct), [1000, 1000, 2750, 2750, 4000, 4000, 4000]);
});

test("packages: below the lowest threshold there is no discount (a package may start its tiers at 3)", () => {
  const only3 = [{ minQuantity: 3, discountBps: 500 }];
  assert.deepEqual([1, 2, 3, 9].map((n) => discountService.computePackageBreakdown(pkg(only3), n).discountBps), [0, 0, 500, 500]);
});

test("packages: quantity 1 can carry its own discount (a single item discounted)", () => {
  const b = discountService.computePackageBreakdown(pkg([{ minQuantity: 1, discountBps: 2000 }]), 1);
  assert.deepEqual(b, { count: 1, subtotal: 3000000, discountBps: 2000, discountAmount: 600000, amount: 2400000 });
});

test("packages: decimal percentages with two places: 27.5%, 27.09%, 25.80%", () => {
  const amountFor = (bps: number, price: number, n = 1) => discountService.computePackageBreakdown(pkg([{ minQuantity: 1, discountBps: bps }], price), n);
  // 27.5% of 15,000.00 = 4,125.00
  assert.deepEqual(amountFor(2750, 1500000), { count: 1, subtotal: 1500000, discountBps: 2750, discountAmount: 412500, amount: 1087500 });
  // 27.09% of 15,000.00 = 4,063.50
  assert.equal(amountFor(2709, 1500000).discountAmount, 406350);
  // 25.80% of 3,333.33 (333333 kobo) = 86,000 kobo + ... = 85999.914 -> 86000
  assert.equal(amountFor(2580, 333333).discountAmount, 86000);
  assert.equal(amountFor(2580, 333333, 3).discountAmount, Math.floor((333333 * 3 * 2580 + 5000) / 10000));
});

test("packages: rounding is half-up to a whole kobo, exactly at the half", () => {
  // 50 kobo x 1% = 0.5 kobo -> rounds UP to 1; 49 kobo x 1% = 0.49 -> 0; 150 x 1% = 1.5 -> 2
  assert.equal(discountService.discountAmountFor(50, 100), 1);
  assert.equal(discountService.discountAmountFor(49, 100), 0);
  assert.equal(discountService.discountAmountFor(150, 100), 2);
  assert.equal(discountService.discountAmountFor(0, 9000), 0);
});

test("packages: integer-safe: identical to an arbitrary-precision (BigInt) reference on 50,000 random cases", () => {
  let seed = 99;
  const rand = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 50000; i++) {
    const price = 1 + rand(2_000_000_000); // up to ₦20 million per package
    const count = 1 + rand(20);
    const bps = rand(9001);
    const subtotal = price * count;
    const reference = Number((BigInt(subtotal) * BigInt(bps) + 5000n) / 10000n);
    assert.equal(discountService.discountAmountFor(subtotal, bps), reference, `${subtotal} x ${bps}bps`);
  }
});

test("packages: the total is the SUM for the whole quantity and amount + discount always equals the subtotal", () => {
  for (const price of [1, 7, 333, 99999, 1500001]) for (const bps of [0, 1, 2709, 2750, 9000]) for (let n = 1; n <= 20; n++) {
    const b = discountService.computePackageBreakdown(pkg([{ minQuantity: 1, discountBps: bps }], price), n);
    assert.equal(b.subtotal, price * n);
    assert.equal(b.amount + b.discountAmount, b.subtotal);
    assert.ok(b.amount >= 0 && Number.isInteger(b.amount) && Number.isInteger(b.discountAmount));
  }
});

test("packages: two packages never share tiers: each is priced by its own", () => {
  const a = pkg([{ minQuantity: 1, discountBps: 500 }]);
  const b = pkg([{ minQuantity: 1, discountBps: 2500 }, { minQuantity: 2, discountBps: 3000 }]);
  const c = pkg([]);
  const of = (p: unknown, n: number) => discountService.computePackageBreakdown(p as never, n).discountBps;
  assert.deepEqual([of(a, 1), of(b, 1), of(c, 1), of(a, 2), of(b, 2), of(c, 2)], [500, 2500, 0, 500, 3000, 0]);
  assert.deepEqual(a.discountTiers, [{ minQuantity: 1, discountBps: 500 }], "reading a package never mutates it");
});

test("packages: tier order in storage does not matter, and a duplicate resolves to the SMALLER discount (never over-discounts)", () => {
  const shuffled = [{ minQuantity: 5, discountBps: 4000 }, { minQuantity: 1, discountBps: 1000 }, { minQuantity: 3, discountBps: 2750 }];
  assert.deepEqual([1, 3, 5].map((n) => discountService.computePackageBreakdown(pkg(shuffled), n).discountBps), [1000, 2750, 4000]);
  const dup = [{ minQuantity: 2, discountBps: 3000 }, { minQuantity: 2, discountBps: 1000 }];
  assert.equal(discountService.computePackageBreakdown(pkg(dup), 2).discountBps, 1000);
});

test("packages: garbage tiers in storage are ignored, never trusted", () => {
  const junk = [{ minQuantity: 0, discountBps: 5000 }, { minQuantity: 2, discountBps: 9001 }, { minQuantity: 1.5, discountBps: 100 },
    { minQuantity: 2, discountBps: -1 }, { minQuantity: "2", discountBps: 100 }, null, 7, { minQuantity: 4 }, { minQuantity: 1001, discountBps: 100 }, { minQuantity: 2, discountBps: 250 }];
  const tiers = discountService.packageTiers({ discountTiers: junk });
  assert.deepEqual(tiers, [{ minQuantity: 2, discountBps: 250 }]);
});

test("packages: a package saved with a single whole discountPercent reads as one quantity-1 tier; a tier list wins over it", () => {
  assert.deepEqual(discountService.packageTiers({ discountPercent: 20 }), [{ minQuantity: 1, discountBps: 2000 }]);
  assert.deepEqual(discountService.packageTiers({ discountPercent: 20, discountTiers: [] }), [], "an explicit empty list means none");
  assert.deepEqual(discountService.packageTiers({}), []);
  assert.deepEqual(discountService.packageTiers({ discountPercent: 20.5 }), [], "a fractional legacy value is not trusted");
});

// ---- the storefront and the server must agree on every kobo (§8.8) ----
test("parity: pricing.js and the server agree, and both match the BigInt reference, on 20,000 random orders with decimal tiers", async () => {
  // The site file is plain ES module code with no browser dependency, so the real file is imported, not a copy.
  const sitePath = "../../../dodumodu_site/shared/scripts/pricing.js";
  const site = await import(sitePath) as { computePackageBreakdown: (p: unknown, n: number) => { discountBps: number; discountAmount: number; amount: number; subtotal: number }; computePriceBreakdown: (...a: unknown[]) => unknown };
  let seed = 7;
  const rand = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  for (let i = 0; i < 20000; i++) {
    const tiers = Array.from({ length: rand(6) }, () => ({ minQuantity: 1 + rand(8), discountBps: rand(9001) })); // may repeat quantities
    const p = { price: 1 + rand(2_000_000_000), discountTiers: tiers };
    const count = 1 + rand(20);
    const server = discountService.computePackageBreakdown(p, count);
    const client = site.computePackageBreakdown(p, count);
    assert.deepEqual(client, server, JSON.stringify({ p, count }));
    const bps = BigInt(server.discountBps);
    assert.equal(server.discountAmount, Number((BigInt(p.price * count) * bps + 5000n) / 10000n));
  }
  for (const [price, qty] of [[1500000, 1], [1500000, 3], [999999, 7], [1, 20], [123456789, 5]]) {
    assert.deepEqual(site.computePriceBreakdown(price, qty, SEED_TIERS), discountService.computePriceBreakdown(price, qty, SEED_TIERS));
  }
});
