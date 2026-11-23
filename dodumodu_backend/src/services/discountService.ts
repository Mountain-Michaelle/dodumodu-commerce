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

/** The package chosen: its price (kobo) for ONE package and its own discount percent. How many is the order's quantity. */
export type PackageSpec = { price: number; discountPercent: number };

export type PackageBreakdown = {
  count: number; // how many of the package: this is what the discount tier is chosen by
  subtotal: number;
  discountPercent: number;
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
   * A package, bought `count` times. subtotal = price x count, and the discount is the PACKAGE'S OWN percent (set by the
   * admin when the package was created), taken off the whole subtotal, so the total is the sum for the whole quantity.
   * No tier table is involved: the same percent applies at any quantity, and choosing another package changes it.
   * Same integer kobo arithmetic and rounding as computePriceBreakdown, mirrored by computePackageBreakdown in pricing.js.
   */
  computePackageBreakdown(pkg: PackageSpec, count: number): PackageBreakdown {
    const subtotal = pkg.price * count;
    const discountPercent = pkg.discountPercent;
    const discountAmount = Math.round((subtotal * discountPercent) / 100);
    return { count, subtotal, discountPercent, discountAmount, amount: subtotal - discountAmount };
  },
};
