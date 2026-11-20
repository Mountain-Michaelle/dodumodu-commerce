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

/** One chosen package: its bundle `price` (kobo), the `quantity` of units inside it, and how many bundles. */
export type PackageLine = { price: number; quantity: number; count: number };

export type PackageBreakdown = {
  units: number; // total units across every line: this is what the discount tier is chosen by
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
   * Packages. subtotal = sum of (bundle price x bundles); units = sum of (units per bundle x bundles).
   * The tier is chosen by TOTAL UNITS and its percent is taken off the whole subtotal, so picking
   * several packages is the same sum as picking one big one: there is no per-package discount to
   * disagree with the order-level one. Same integer kobo arithmetic and rounding as
   * computePriceBreakdown, and mirrored line for line by computePackageBreakdown in pricing.js.
   */
  computePackageBreakdown(lines: PackageLine[], tiers: Tier[]): PackageBreakdown {
    let units = 0;
    let subtotal = 0;
    for (const line of lines) {
      units += line.quantity * line.count;
      subtotal += line.price * line.count;
    }
    const discountPercent = this.resolveDiscountPercent(units, tiers);
    const discountAmount = Math.round((subtotal * discountPercent) / 100);
    return { units, subtotal, discountPercent, discountAmount, amount: subtotal - discountAmount };
  },
};
