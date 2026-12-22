import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizePackages } from "./productService";
import { packageOptionSchema } from "../validation/adminSchema";
import { ValidationError } from "../shared/httpError";

/* What an admin may save as a package's discount tiers. This is the one place that decides it: the admin editor checks the
   same rules for the person typing, but the server never relies on that. */

const pkg = (over: Record<string, unknown> = {}) => ({ id: "p1", label: "Trio", quantity: 3, price: 3000000, discountTiers: [{ minQuantity: 1, discountBps: 0 }], ...over });
const refused = (p: Record<string, unknown>, pattern: RegExp) =>
  assert.throws(() => normalizePackages([pkg(p)] as never), (e: unknown) => e instanceof ValidationError && pattern.test(e.message), JSON.stringify(p.discountTiers));

test("tiers: a package's tiers are stored sorted by quantity, and decimals are exact basis points", () => {
  const [saved] = normalizePackages([pkg({ discountTiers: [{ minQuantity: 5, discountBps: 2580 }, { minQuantity: 1, discountBps: 2750 }, { minQuantity: 3, discountBps: 2709 }] })] as never);
  assert.deepEqual(saved.discountTiers, [{ minQuantity: 1, discountBps: 2750 }, { minQuantity: 3, discountBps: 2709 }, { minQuantity: 5, discountBps: 2580 }]);
});

test("tiers: a duplicate quantity inside ONE package is refused, naming the package and the quantity", () => {
  refused({ discountTiers: [{ minQuantity: 2, discountBps: 1000 }, { minQuantity: 2, discountBps: 1500 }] }, /"Trio": quantity 2 appears twice/);
  refused({ discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 1, discountBps: 0 }] }, /quantity 1 appears twice/);
});

test("tiers: the same quantity in DIFFERENT packages is fine (packages never share tiers)", () => {
  const saved = normalizePackages([
    pkg({ id: "a", label: "A", discountTiers: [{ minQuantity: 2, discountBps: 1000 }] }),
    pkg({ id: "b", label: "B", discountTiers: [{ minQuantity: 2, discountBps: 4000 }] }),
  ] as never);
  assert.equal(saved[0].discountTiers[0].discountBps, 1000);
  assert.equal(saved[1].discountTiers[0].discountBps, 4000);
  assert.notEqual(saved[0].discountTiers, saved[1].discountTiers, "no shared array");
});

test("tiers: percentage range and precision: 0 to 90.00 in basis points, never a fraction of a basis point", () => {
  for (const bps of [0, 1, 2709, 2750, 2580, 9000]) assert.doesNotThrow(() => normalizePackages([pkg({ discountTiers: [{ minQuantity: 1, discountBps: bps }] })] as never), String(bps));
  refused({ discountTiers: [{ minQuantity: 1, discountBps: 9001 }] }, /between 0% and 90%/);
  refused({ discountTiers: [{ minQuantity: 1, discountBps: -1 }] }, /between 0% and 90%/);
  refused({ discountTiers: [{ minQuantity: 1, discountBps: 2750.5 }] }, /at most two decimals/);
  refused({ discountTiers: [{ minQuantity: 1, discountBps: Number.NaN }] }, /at most two decimals/);
});

test("tiers: quantity must be a whole number from 1 to 1000", () => {
  for (const q of [0, -1, 1.5, 1001]) refused({ discountTiers: [{ minQuantity: q, discountBps: 100 }] }, /quantity|outside/i);
  assert.doesNotThrow(() => normalizePackages([pkg({ discountTiers: [{ minQuantity: 1000, discountBps: 100 }] })] as never));
});

test("tiers: empty or missing values are refused, never read as zero", () => {
  refused({ discountTiers: [{ minQuantity: null, discountBps: 100 }] }, /whole quantity/);
  refused({ discountTiers: [{ minQuantity: 1 }] }, /at most two decimals/);
  refused({ discountTiers: [{ minQuantity: 1, discountBps: "" }] }, /at most two decimals/);
  refused({ discountTiers: [{ minQuantity: "2", discountBps: 100 }] }, /whole quantity/);
  refused({ discountTiers: "10%" }, /must be a list/);
});

test("tiers: at most 20 per package", () => {
  const many = Array.from({ length: 21 }, (_, i) => ({ minQuantity: i + 1, discountBps: 100 }));
  refused({ discountTiers: many }, /at most 20/);
  assert.doesNotThrow(() => normalizePackages([pkg({ discountTiers: many.slice(0, 20) })] as never));
});

test("tiers: no tiers means no discount (an empty list is allowed)", () => {
  assert.deepEqual(normalizePackages([pkg({ discountTiers: [] })] as never)[0].discountTiers, []);
});

test("tiers: a client from before tiers sending one whole percent gets a single quantity-1 tier", () => {
  const [saved] = normalizePackages([{ id: "p", label: "Old", quantity: 1, price: 100, discountPercent: 20 }] as never);
  assert.deepEqual(saved.discountTiers, [{ minQuantity: 1, discountBps: 2000 }]);
  assert.equal("discountPercent" in saved, false, "the single percent is never stored");
});

test("tiers: re-adding an identical package collapses; the same name with different tiers is refused", () => {
  const same = normalizePackages([pkg(), pkg()] as never);
  assert.equal(same.length, 1);
  assert.throws(() => normalizePackages([pkg(), pkg({ id: "p2", discountTiers: [{ minQuantity: 1, discountBps: 100 }] })] as never), /different details/);
});

test("schema: the admin route's package schema is strict about tier values (a blank is an error, not 0)", () => {
  const ok = packageOptionSchema.safeParse({ id: "a", label: "A", quantity: 1, price: 100, discountTiers: [{ minQuantity: 1, discountBps: 2750 }] });
  assert.equal(ok.success, true);
  for (const bad of [
    [{ minQuantity: 1, discountBps: "" }], [{ minQuantity: "", discountBps: 100 }], [{ minQuantity: 1 }], [{ discountBps: 100 }],
    [{ minQuantity: 1, discountBps: 27.5 }], [{ minQuantity: 0, discountBps: 100 }], [{ minQuantity: 1, discountBps: 9001 }], [{ minQuantity: 1, discountBps: null }],
  ]) {
    assert.equal(packageOptionSchema.safeParse({ id: "a", label: "A", quantity: 1, price: 100, discountTiers: bad }).success, false, JSON.stringify(bad));
  }
  assert.equal(packageOptionSchema.safeParse({ id: "a", label: "A", quantity: 1, price: 100, discountTiers: Array.from({ length: 21 }, (_, i) => ({ minQuantity: i + 1, discountBps: 0 })) }).success, false);
});

test("badge: a highlight is kept trimmed, absent when blank (older shape untouched), capped at 24 characters", () => {
  const [a] = normalizePackages([pkg({ badge: "  Best   for faces " })] as never);
  assert.equal(a.badge, "Best for faces");
  const [b] = normalizePackages([pkg({ badge: "   " })] as never);
  assert.equal("badge" in b, false);
  const [c] = normalizePackages([pkg()] as never);
  assert.equal("badge" in c, false);
  assert.equal(packageOptionSchema.safeParse({ ...pkg(), badge: "x".repeat(25) }).success, false);
  assert.equal(packageOptionSchema.safeParse({ ...pkg(), badge: "x".repeat(24) }).success, true);
});

test("badge: the same package twice with different badges is a conflict, with equal badges it collapses", () => {
  assert.equal(normalizePackages([pkg({ badge: "Hot" }), pkg({ badge: "Hot" })] as never).length, 1);
  assert.throws(() => normalizePackages([pkg({ badge: "Hot" }), pkg()] as never), ValidationError);
});
