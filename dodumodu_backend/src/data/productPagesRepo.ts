import { eq, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db";
import { productPages } from "../schema";
import { mergeStorefront } from "../../../dodumodu_site/shared/scripts/storefrontSections.js";

// One content row per product. There is no list view: a page asks for its own
// content by product id, and a product that has never had its copy edited has
// no row at all - the column defaults are then what ships.
export const productPagesRepo = {
  async forProduct(db: Db, productId: number) {
    const [row] = await db.select().from(productPages)
      .where(eq(productPages.productId, productId))
      .limit(1);
    return row ?? null;
  },

  // JSONB patches are applied as nested jsonb_set expressions inside the UPDATE,
  // so two admins saving different sections cannot overwrite each other's
  // unsubmitted fields.
  async save(db: Db, productId: number, input: Partial<typeof productPages.$inferInsert>) {
    const scalarInput = { ...input };
    delete scalarInput.storefront;
    delete scalarInput.sectionTitles;
    const [row] = await db.insert(productPages)
      .values({
        ...scalarInput,
        productId,
        ...(input.storefront === undefined ? {} : { storefront: mergeStorefront({}, input.storefront) }),
        ...(input.sectionTitles === undefined ? {} : { sectionTitles: input.sectionTitles }),
      })
      .onConflictDoUpdate({
        target: productPages.productId,
        set: {
          ...scalarInput,
          ...(input.storefront === undefined ? {} : {
            storefront: jsonbMerge(sql`${productPages.storefront}`, input.storefront),
          }),
          ...(input.sectionTitles === undefined ? {} : {
            sectionTitles: jsonbMerge(sql`${productPages.sectionTitles}`, input.sectionTitles),
          }),
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  },
};

type PatchLeaf = { path: string[]; value: unknown };
const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function patchLeaves(value: unknown, path: string[] = []): PatchLeaf[] {
  if (isObject(value)) {
    return Object.entries(value).flatMap(([key, child]) => patchLeaves(child, [...path, key]));
  }
  return path.length ? [{ path, value }] : [];
}

function jsonbMerge(column: SQL, patch: unknown): SQL {
  return patchLeaves(patch).reduce<SQL>((expression, { path, value }) => {
    const pathSql = sql.join(path.map((part) => sql`${part}`), sql`, `);
    return sql`jsonb_set(${expression}, ARRAY[${pathSql}]::text[], ${JSON.stringify(value)}::jsonb, true)`;
  }, column);
}
