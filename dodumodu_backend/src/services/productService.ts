import { MAX_PACKAGE_DISCOUNT_BPS, MAX_PACKAGE_TIERS, MAX_PACKAGE_TIER_QUANTITY, type PackageDiscountTier } from "./discountService";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db";
import { products as productsTable, categories as categoriesTable } from "../schema";
import { productsRepo } from "../data/productsRepo";
import { productPagesRepo } from "../data/productPagesRepo";
import { publishesRepo } from "../data/publishesRepo";
import { categoriesRepo } from "../data/categoriesRepo";
import { ConflictError, NotFoundError, ValidationError } from "../shared/httpError";
import { updatedAtBucketCondition } from "../shared/versionGuard";

// Product rules: what may be saved, when a category is required, and why a
// product with orders behind it is archived rather than destroyed.
//
// The historical-pricing rule is worth stating once, here, because it is the one
// thing in this file that is not obvious from the code: saving a new price
// changes what the NEXT order pays and nothing else. Every order already placed
// keeps the unit price, discount and amount it was created with, so a price
// change can never retroactively alter what a customer was quoted or what the
// books say was collected. There is no path in this service that writes to
// orders.quantity, orders.unit_price, orders.amount or orders.discount_percent.

const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export type ProductInput = {
  slug: string;
  name: string;
  description: string;
  price: number;
  // A package is a bundle: `quantity` units for ONE bundle `price` (kobo). Ordering a product that
  // has packages never uses `price` above; see normalizePackages.
  packageOptions: { id: string; label: string; quantity: number; price: number; discountTiers?: { minQuantity: number; discountBps: number }[]; discountPercent?: number; badge?: string }[];
  categoryId: number | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  active: boolean;
  botCheckEnabled?: boolean;
};

/**
 * What may be saved as a product's packages, and the single place that decides it.
 *
 * Adding a package twice must be harmless (a double click, a retried request): an identical entry
 * collapses into the first one. What cannot collapse is a CONFLICT - the same id or the same name
 * (ignoring case) carrying different numbers - because choosing silently between two prices is the
 * mistake this exists to prevent; that is refused and named.
 */
export function normalizePackages(options: ProductInput["packageOptions"]): StoredPackage[] {
  const byId = new Map<string, StoredPackage>();
  const byName = new Map<string, StoredPackage>();
  const clean: StoredPackage[] = [];
  for (const raw of options) {
    const label = raw.label.trim().replace(/\s+/g, " ");
    const quantity = raw.quantity;
    const price = raw.price;
    if (!raw.id.trim() || !label) {
      throw new ValidationError("Every package needs a name", { packageOptions: ["Give each package a name"] });
    }
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new ValidationError(`"${label}" needs a quantity of at least 1`, { packageOptions: ["Quantity must be a whole number, 1 or more"] });
    }
    if (!Number.isInteger(price) || price <= 0) {
      throw new ValidationError(`"${label}" needs a price greater than zero`, { packageOptions: ["Price must be a whole number of kobo"] });
    }
    const option: StoredPackage = { id: raw.id.trim(), label, quantity, price, discountTiers: normalizeTiers(label, raw) };
    // Only stored when there is one, so every package saved without a badge keeps exactly the shape it has today.
    const badge = (raw.badge ?? "").replace(/\s+/g, " ").trim();
    if (badge) option.badge = badge;

    const same = (a: StoredPackage, b: StoredPackage) => a.quantity === b.quantity && a.price === b.price
      && JSON.stringify(a.discountTiers) === JSON.stringify(b.discountTiers) && (a.badge ?? "") === (b.badge ?? "") && a.label.toLowerCase() === b.label.toLowerCase();
    const known = byId.get(option.id) ?? byName.get(option.label.toLowerCase());
    if (known) {
      if (same(known, option)) continue;
      throw new ValidationError(`There is already a package called "${known.label}" with different details`, {
        packageOptions: [`"${known.label}" appears twice with different quantity, price or discounts`],
      });
    }
    byId.set(option.id, option);
    byName.set(option.label.toLowerCase(), option);
    clean.push(option);
  }
  return clean;
}

export type StoredPackage = { id: string; label: string; quantity: number; price: number; discountTiers: PackageDiscountTier[]; badge?: string };

/**
 * One package's discount tiers, validated: whole quantities of 1..1000, whole basis points of 0..9000 (so at most two
 * decimals of a percent), no quantity twice, at most 20 tiers. Stored sorted by quantity. A client from before tiers
 * may send one whole `discountPercent`, which becomes a single quantity-1 tier. These tiers belong to THIS package only.
 */
function normalizeTiers(label: string, raw: ProductInput["packageOptions"][number]): PackageDiscountTier[] {
  const fail = (message: string) => new ValidationError(`"${label}": ${message}`, { packageOptions: [`"${label}": ${message}`] });
  let tiers = raw.discountTiers;
  if (tiers === undefined || tiers === null) {
    tiers = typeof raw.discountPercent === "number" && raw.discountPercent > 0 ? [{ minQuantity: 1, discountBps: Math.round(raw.discountPercent * 100) }] : [];
  }
  if (!Array.isArray(tiers)) throw fail("discount tiers must be a list");
  if (tiers.length > MAX_PACKAGE_TIERS) throw fail(`at most ${MAX_PACKAGE_TIERS} discount tiers`);
  const seen = new Set<number>();
  for (const t of tiers) {
    const q = (t as { minQuantity?: unknown })?.minQuantity;
    const bps = (t as { discountBps?: unknown })?.discountBps;
    if (typeof q !== "number" || !Number.isInteger(q)) throw fail("every discount needs a whole quantity");
    if (q < 1 || q > MAX_PACKAGE_TIER_QUANTITY) throw fail(`quantity ${q} is outside 1 to ${MAX_PACKAGE_TIER_QUANTITY}`);
    if (typeof bps !== "number" || !Number.isInteger(bps)) throw fail(`the discount for quantity ${q} must be a percentage with at most two decimals`);
    if (bps < 0 || bps > MAX_PACKAGE_DISCOUNT_BPS) throw fail(`the discount for quantity ${q} must be between 0% and ${MAX_PACKAGE_DISCOUNT_BPS / 100}%`);
    if (seen.has(q)) throw fail(`quantity ${q} appears twice`);
    seen.add(q);
  }
  return [...tiers].map((t) => ({ minQuantity: t.minQuantity, discountBps: t.discountBps })).sort((x, y) => x.minQuantity - y.minQuantity);
}

export const productService = {
  async validate(db: Db, input: ProductInput, excludeId?: number) {
    const slug = input.slug.trim().toLowerCase();
    const name = input.name.trim();

    if (!SLUG_PATTERN.test(slug)) {
      throw new ValidationError(
        "The URL slug may only use lowercase letters, numbers and single dashes",
        { slug: ["e.g. glow-serum"] },
      );
    }
    if (name.length < 1 || name.length > 200) {
      throw new ValidationError("The name must be 1-200 characters", { name: ["Use 1-200 characters"] });
    }
    // With packages, the product's own price is not what anyone pays: it mirrors the cheapest package so
    // listings and search results have a "from" price, and the single price can never disagree with them.
    const packageOptions = normalizePackages(input.packageOptions);
    const price = packageOptions.length > 0 ? Math.min(...packageOptions.map((p) => p.price)) : input.price;
    if (!Number.isInteger(price) || price <= 0) {
      throw new ValidationError("Enter a price greater than zero", { price: ["Must be a whole number of kobo"] });
    }

    if (await productsRepo.slugTaken(db, slug, excludeId)) {
      throw new ConflictError(`The slug "${slug}" is already used by another product`, "reload");
    }

    // The column is nullable so a migration is never half-applied, and the rule
    // is enforced here instead, where it can be explained. An ACTIVE product
    // without a category is a product nothing can find: no category listing, no
    // breadcrumb, and no way to retire it in a group later. A draft may exist
    // without one - that is the point of a draft.
    if (input.active) {
      if (input.categoryId === null) {
        throw new ValidationError("An active product must be in a category", {
          categoryId: ["Choose a category"],
        });
      }
      const category = await categoriesRepo.findById(db, input.categoryId);
      if (!category) {
        throw new ValidationError("That category does not exist", { categoryId: ["Unknown category"] });
      }
    }

    return {
      slug,
      name,
      description: input.description.trim(),
      price,
      packageOptions,
      categoryId: input.categoryId,
      seoTitle: input.seoTitle?.trim() || null,
      seoDescription: input.seoDescription?.trim() || null,
      active: input.active,
      ...(input.botCheckEnabled === undefined ? {} : { botCheckEnabled: input.botCheckEnabled }),
    };
  },

  async create(db: Db, input: ProductInput) {
    const clean = await productService.validate(db, input);
    const [row] = await db.insert(productsTable).values(clean).returning();
    console.log(JSON.stringify({ event: "product_created", id: row.id, slug: row.slug }));
    return row;
  },

  async update(db: Db, id: number, input: ProductInput, expectedUpdatedAt: Date | null) {
    const current = await productsRepo.findById(db, id);
    if (!current) throw new NotFoundError("Product", id);

    const clean = await productService.validate(db, input, id);
    // The version guard lives in the WHERE, not in a check above it: a read then a
    // write is a window, and two admins saving the same product would otherwise
    // end with one edit silently gone. The millisecond bucket rather than `=
    // expected`: a Date parameter is serialised in process-local time while the
    // naive column stores the digits the browser was shown, so equality could
    // never match. See shared/versionGuard.
    const where = expectedUpdatedAt === null
      ? eq(productsTable.id, id)
      : sql`${productsTable.id} = ${id} and ${updatedAtBucketCondition(productsTable.updatedAt, expectedUpdatedAt)}`;

    const [row] = await db.update(productsTable)
      .set({ ...clean, updatedAt: new Date() })
      .where(where)
      .returning();

    if (!row) {
      throw new ConflictError(
        "This product changed while you were looking at it. Reload and try again.",
        "reload",
        await productsRepo.findById(db, id),
      );
    }
    console.log(JSON.stringify({ event: "product_updated", id, slug: row.slug }));
    return row;
  },

  /**
   * Hides a product from the storefront without destroying it.
   *
   * Archive, never delete, when orders exist - and that is the normal case for
   * anything that has ever sold. orders.product_id is a non-null foreign key, so
   * deleting the product would either fail on the constraint or, if a future
   * change made it SET NULL, silently orphan every historical order: a list of
   * sales that no longer says what was bought. Setting active = false keeps the
   * row, keeps the history readable, and takes the product off the storefront in
   * one statement.
   */
  async archive(db: Db, id: number, expectedUpdatedAt: Date | null) {
    const current = await productsRepo.findById(db, id);
    if (!current) throw new NotFoundError("Product", id);

    const where = expectedUpdatedAt === null
      ? eq(productsTable.id, id)
      : sql`${productsTable.id} = ${id} and ${updatedAtBucketCondition(productsTable.updatedAt, expectedUpdatedAt)}`;
    const [row] = await db.update(productsTable)
      .set({ active: false, updatedAt: new Date() })
      .where(where)
      .returning();

    if (!row) {
      throw new ConflictError(
        "This product changed while you were looking at it. Reload and try again.",
        "reload",
        await productsRepo.findById(db, id),
      );
    }
    console.log(JSON.stringify({ event: "product_archived", id, slug: row.slug }));
    return { product: row, orderCount: await productsRepo.orderCount(db, id) };
  },

  /**
   * Everything the product editor needs, in ONE request and a fixed number of
   * queries.
   *
   * This exists because the alternative is the thing the specification calls an
   * N+1: opening a product would fire a request for the product, then one for its
   * category, then one for each image, then one for the page copy, then one for
   * the publish log. Five round trips before the editor appears, and any future
   * field would be a sixth. The reads that CAN be concurrent are concurrent, so
   * this is two round trips (product, then the rest together) rather than five
   * sequential ones.
   *
   * The latest publish comes back without its payload: the editor shows when it
   * was published and by whom, and a snapshot can be hundreds of kilobytes that
   * nobody asked to see on screen.
   */
  async detail(db: Db, id: number) {
    const product = await productsRepo.findById(db, id);
    if (!product) throw new NotFoundError("Product", id);

    const [images, page, latestPublish, orderCount] = await Promise.all([
      productsRepo.imagesForProduct(db, id),
      productPagesRepo.forProduct(db, id),
      publishesRepo.latestForProduct(db, id),
      productsRepo.orderCount(db, id),
    ]);

    const [category] = product.categoryId === null
      ? []
      : await db.select({ id: categoriesTable.id, name: categoriesTable.name, slug: categoriesTable.slug })
        .from(categoriesTable)
        .where(eq(categoriesTable.id, product.categoryId))
        .limit(1);

    return {
      product,
      category: category ?? null,
      images,
      page,
      latestPublish: latestPublish
        ? { id: latestPublish.id, publishedBy: latestPublish.publishedBy, createdAt: latestPublish.createdAt }
        : null,
      orderCount,
    };
  },
};
