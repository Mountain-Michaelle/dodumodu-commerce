import type { DiscountTierRow } from "../data/discountTiersRepo";

export type PriceBreakdown = {
  unitPrice: number;
  quantity: number;
  subtotal: number;
  discountPercent: number;
  discountAmount: number;
  amount: number;
};

type Tier = Pick<DiscountTierRow, "minQuantity" | "discountPercent" | "active">;

/**
 * Package discounts are PER PACKAGE and PER QUANTITY: each package owns a list of tiers, "from `minQuantity` of this
 * package, `discountBps` off". Percentages are held in BASIS POINTS (100 = 1%, so 27.5% is 2750 and 27.09% is 2709), which
 * keeps every figure an integer: no floating-point percentage ever meets a price.
 */
export type PackageDiscountTier = { minQuantity: number; discountBps: number };
export const MAX_PACKAGE_DISCOUNT_BPS = 9000; // 90.00%: a slipped digit must not be able to make a package free
export const MAX_PACKAGE_TIER_QUANTITY = 1000;
export const MAX_PACKAGE_TIERS = 20;

/** The package chosen: its price (kobo) for ONE package and its own discount tiers. How many is the order's quantity. */
export type PackageSpec = { price: number; discountTiers?: unknown; discountPercent?: unknown };

export type PackageBreakdown = {
  count: number; // how many of the package: this is what the discount tier is chosen by
  subtotal: number;
  discountBps: number; // the applied discount, in basis points (100 = 1%)
  discountAmount: number;
  amount: number;
};

export const discountService = {
  /**
   * Among ACTIVE tiers whose minQuantity <= quantity, use the one with the
   * highest minQuantity. This naturally makes a tier cover a range (e.g. a
   * minQuantity=3 tier covers both 3 and 4 units) because the next tier only
   * takes over once quantity reaches its own minQuantity.
   */
  resolveDiscountPercent(quantity: number, tiers: Tier[]): number {
    const applicable = tiers
      .filter((t) => t.active && t.minQuantity <= quantity)
      .sort((a, b) => b.minQuantity - a.minQuantity);
    return applicable[0]?.discountPercent ?? 0;
  },

  /**
   * §8.8 — this exact formula and rounding is mirrored in pricing.js on the
   * frontend. If the two ever disagree for the same inputs, that's a bug to
   * fix in the formula, not a discrepancy to reconcile around.
   */
  computePriceBreakdown(unitPrice: number, quantity: number, tiers: Tier[]): PriceBreakdown {
    const subtotal = unitPrice * quantity;
    const discountPercent = this.resolveDiscountPercent(quantity, tiers);
    const discountAmount = Math.round((subtotal * discountPercent) / 100);
    const amount = subtotal - discountAmount;
    return { unitPrice, quantity, subtotal, discountPercent, discountAmount, amount };
  },

  /**
   * The valid tiers of a stored package, sorted by quantity. The admin save rejects bad tiers, but stored data is read
   * defensively and IDENTICALLY by the storefront (pricing.js packageTiers): an entry that is not a whole quantity of
   * 1..1000 with whole basis points of 0..9000 is ignored, and two entries for one quantity resolve to the SMALLER
   * discount, so a data slip can never over-discount. A package saved before tiers existed carries one whole
   * `discountPercent`, read as a single quantity-1 tier.
   */
  packageTiers(pkg: { discountTiers?: unknown; discountPercent?: unknown }): PackageDiscountTier[] {
    const raw: unknown[] = Array.isArray(pkg.discountTiers) ? pkg.discountTiers : [];
    const byQuantity = new Map<number, number>();
    const consider = (q: unknown, bps: unknown) => {
      if (typeof q !== "number" || typeof bps !== "number" || !Number.isInteger(q) || !Number.isInteger(bps)) return;
      if (q < 1 || q > MAX_PACKAGE_TIER_QUANTITY || bps < 0 || bps > MAX_PACKAGE_DISCOUNT_BPS) return;
      const known = byQuantity.get(q);
      byQuantity.set(q, known === undefined ? bps : Math.min(known, bps));
    };
    for (const t of raw) consider((t as { minQuantity?: unknown })?.minQuantity, (t as { discountBps?: unknown })?.discountBps);
    if (!Array.isArray(pkg.discountTiers) && typeof pkg.discountPercent === "number" && Number.isInteger(pkg.discountPercent)) {
      consider(1, pkg.discountPercent * 100);
    }
    return [...byQuantity].map(([minQuantity, discountBps]) => ({ minQuantity, discountBps })).sort((x, y) => x.minQuantity - y.minQuantity);
  },

  /** The discount for `count` of a package: the HIGHEST threshold not above `count`; 0 below the lowest threshold. */
  resolvePackageBps(tiers: PackageDiscountTier[], count: number): number {
    let bps = 0;
    let at = 0;
    for (const t of tiers) if (t.minQuantity <= count && t.minQuantity >= at) { bps = t.discountBps; at = t.minQuantity; }
    return bps;
  },

  /**
   * The discount in kobo: subtotal x bps / 10,000, rounded HALF UP to a whole kobo, in integer arithmetic. The same
   * rule, in the same order, as pricing.js, so the storefront preview and the server agree to the kobo. Safe while
   * subtotal x bps < 2^53 (a 2e9-kobo package x 20 x 9000 is 3.6e14).
   */
  discountAmountFor(subtotal: number, bps: number): number {
    return Math.floor((subtotal * bps + 5000) / 10000);
  },

  /**
   * A package, bought `count` times. subtotal = price x count; the discount is THAT PACKAGE'S tier for `count`, taken
   * off the whole subtotal, so the total is the sum for the whole quantity. Another package has its own tiers, and no
   * tier table is involved. Mirrored by computePackageBreakdown in pricing.js.
   */
  computePackageBreakdown(pkg: PackageSpec, count: number): PackageBreakdown {
    const subtotal = pkg.price * count;
    const discountBps = this.resolvePackageBps(this.packageTiers(pkg), count);
    const discountAmount = this.discountAmountFor(subtotal, discountBps);
    return { count, subtotal, discountBps, discountAmount, amount: subtotal - discountAmount };
  },
};
