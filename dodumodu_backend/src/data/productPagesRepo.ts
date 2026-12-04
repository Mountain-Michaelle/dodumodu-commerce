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

// jsonb_set only creates the LAST key of a path: when a parent object is missing it silently returns the
// value unchanged, so a first partial save on a row still holding the default {} would be dropped without
// any error. Every parent on the way to a leaf is therefore ensured first, shallowest first. The ensure
// steps read the ORIGINAL column (never the growing expression), which keeps the SQL linear in the patch.
function jsonbMerge(column: SQL, patch: unknown): SQL {
  const leaves = patchLeaves(patch);
  const parents = new Map<string, string[]>();
  for (const { path } of leaves) {
    for (let depth = 1; depth < path.length; depth++) parents.set(JSON.stringify(path.slice(0, depth)), path.slice(0, depth));
  }
  const pathOf = (path: string[]) => sql`ARRAY[${sql.join(path.map((part) => sql`${part}`), sql`, `)}]::text[]`;
  const ensured = [...parents.values()].sort((a, b) => a.length - b.length).reduce<SQL>((expression, path) => (
    sql`jsonb_set(${expression}, ${pathOf(path)}, CASE WHEN jsonb_typeof(${column} #> ${pathOf(path)}) = 'object' THEN ${column} #> ${pathOf(path)} ELSE '{}'::jsonb END, true)`
  ), column);
  return leaves.reduce<SQL>((expression, { path, value }) => (
    sql`jsonb_set(${expression}, ${pathOf(path)}, ${JSON.stringify(value)}::jsonb, true)`
  ), ensured);
}
