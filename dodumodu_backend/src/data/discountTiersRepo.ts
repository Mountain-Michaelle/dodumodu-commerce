import { and, asc, eq, isNull, isNotNull, notInArray, or } from "drizzle-orm";
import type { Db } from "../db";
import { discountTiers } from "../schema";

export type DiscountTierRow = typeof discountTiers.$inferSelect;
type TierInput = Pick<DiscountTierRow, "minQuantity" | "discountPercent" | "label" | "active">;

/**
 * Which set of tiers applies to a product: its OWN set when it has one, otherwise the global set.
 * "Its own" replaces the global set whole, it is never merged with it - two overlapping ladders
 * would make the percentage depend on which row happened to be read first.
 */
export function tiersForProduct<T extends Pick<DiscountTierRow, "productId">>(rows: T[], productId: number | null | undefined): T[] {
  if (productId != null) {
    const own = rows.filter((t) => t.productId === productId);
    if (own.length > 0) return own;
  }
  return rows.filter((t) => t.productId === null);
}

export const discountTiersRepo = {
  /**
   * The ACTIVE tiers an order for `productId` is priced with: one query, resolved in memory.
   * Without a product id it is the global set (what the admin "Quantity discounts" page edits).
   */
  async findActive(db: Db, productId?: number | null): Promise<DiscountTierRow[]> {
    const scope = productId == null
      ? isNull(discountTiers.productId)
      : or(eq(discountTiers.productId, productId), isNull(discountTiers.productId));
    const rows = await db.select().from(discountTiers)
      .where(and(eq(discountTiers.active, true), scope))
      .orderBy(asc(discountTiers.minQuantity));
    return tiersForProduct(rows, productId);
  },

  /** Active AND inactive tiers of exactly one scope: a product's own set, or (null) the global set. */
  async listAll(db: Db, productId: number | null = null): Promise<DiscountTierRow[]> {
    return db.select().from(discountTiers)
      .where(productId === null ? isNull(discountTiers.productId) : eq(discountTiers.productId, productId))
      .orderBy(asc(discountTiers.minQuantity));
  },

  /**
   * §5.12 — replace the whole tier set of ONE scope (global when productId is null, otherwise that
   * product's own). Validation (uniqueness, a min_quantity=1 tier present, percent bounds) happens in
   * adminSchema.ts before this is called.
   *
   * NOTE: the Neon HTTP driver (§5.1) doesn't support multi-statement transactions, so this can't be a
   * single atomic swap. It upserts the new rows first (by that scope's partial UNIQUE index) and only
   * then deletes whatever's left over in the same scope — the set is never briefly empty the way a
   * delete-then-insert would leave it, which is the failure mode that actually matters here (an order
   * landing mid-update with zero tiers, silently resolving to 0% instead of the intended discount).
   * Another scope is never touched.
   */
  async replaceAll(db: Db, tiers: TierInput[], productId: number | null = null): Promise<DiscountTierRow[]> {
    const inScope = productId === null ? isNull(discountTiers.productId) : eq(discountTiers.productId, productId);
    if (tiers.length === 0) {
      await db.delete(discountTiers).where(inScope);
      return [];
    }

    const upserted: DiscountTierRow[] = [];
    for (const tier of tiers) {
      const [row] = await db.insert(discountTiers).values({ ...tier, productId })
        .onConflictDoUpdate({
          target: productId === null ? [discountTiers.minQuantity] : [discountTiers.productId, discountTiers.minQuantity],
          targetWhere: productId === null ? isNull(discountTiers.productId) : isNotNull(discountTiers.productId),
          set: {
            discountPercent: tier.discountPercent,
            label: tier.label,
            active: tier.active,
            updatedAt: new Date(),
          },
        })
        .returning();
      upserted.push(row);
    }

    const keepQuantities = tiers.map((t) => t.minQuantity);
    await db.delete(discountTiers).where(and(inScope, notInArray(discountTiers.minQuantity, keepQuantities)));

    return upserted;
  },
};
