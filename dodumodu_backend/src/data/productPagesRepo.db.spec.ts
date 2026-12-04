// Real Postgres: saving a PARTIAL storefront patch onto an existing product_pages row.
// jsonb_set creates only the last key of a path, so nested patches onto the default {} used to be dropped silently.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { createDb, registerDbDriver } from "../db";
import { pgDriver, closePools } from "../dbDrivers/pg";
import { productPages, products } from "../schema";
import { productPagesRepo } from "./productPagesRepo";
import { mergeStorefront, normalizeStorefront } from "../../../dodumodu_site/shared/scripts/storefrontSections.js";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for the product page repository integration test");
registerDbDriver(pgDriver);
const db = createDb(databaseUrl);

const productIds: number[] = [];

// A product whose page row already exists with the migration default, exactly what 0046 leaves behind.
async function productWithDefaultPage() {
  const [product] = await db.insert(products).values({ slug: "pp-" + randomUUID(), name: "Page fixture", description: "x", price: 1000 }).returning();
  productIds.push(product.id);
  await db.insert(productPages).values({ productId: product.id });
  return product.id;
}
const stored = async (productId: number) => (await productPagesRepo.forProduct(db, productId))!.storefront as Record<string, unknown>;

before(async () => { await db.execute(sql`select 1`); });
after(async () => {
  for (const id of productIds) await db.delete(products).where(eq(products.id, id));
  await closePools();
});

test("a nested patch onto the default {} row is stored, not dropped", async () => {
  const id = await productWithDefaultPage();
  assert.deepEqual(await stored(id), {});
  await productPagesRepo.save(db, id, { storefront: { sections: { gallery: { enabled: false } }, nav: { orderText: "Buy now" } } });
  assert.deepEqual(await stored(id), { sections: { gallery: { enabled: false } }, nav: { orderText: "Buy now" } });
});

test("a later patch to another section keeps the first one (admins saving different sections do not overwrite each other)", async () => {
  const id = await productWithDefaultPage();
  await productPagesRepo.save(db, id, { storefront: { sections: { gallery: { enabled: false } } } });
  await productPagesRepo.save(db, id, { storefront: { sections: { faq: { order: 5 } }, middleCta: { alignment: "left" } } });
  await productPagesRepo.save(db, id, { storefront: { sections: { gallery: { order: 15 } } } });
  assert.deepEqual(await stored(id), {
    sections: { gallery: { enabled: false, order: 15 }, faq: { order: 5 } },
    middleCta: { alignment: "left" },
  });
});

test("an array leaf (footer links) replaces the whole list", async () => {
  const id = await productWithDefaultPage();
  await productPagesRepo.save(db, id, { storefront: { footer: { links: [{ label: "a", href: "/" }, { label: "b", href: "/b" }] } } });
  await productPagesRepo.save(db, id, { storefront: { footer: { links: [{ label: "c", href: "/c" }] } } });
  assert.deepEqual(await stored(id), { footer: { links: [{ label: "c", href: "/c" }] } });
});

test("a corrupt non-object parent is repaired instead of blocking the save", async () => {
  const id = await productWithDefaultPage();
  await db.update(productPages).set({ storefront: { sections: "oops" } }).where(eq(productPages.productId, id));
  await productPagesRepo.save(db, id, { storefront: { sections: { faq: { enabled: false } } } });
  assert.deepEqual(await stored(id), { sections: { faq: { enabled: false } } });
});

test("the stored result renders the same as the shared JS merge, and flat section titles still merge", async () => {
  const id = await productWithDefaultPage();
  const patch = { sections: { benefits: { enabled: false }, faq: { order: 5 } }, order: { labels: { submit: "Buy" } }, summary: { showRating: false } };
  await productPagesRepo.save(db, id, { storefront: patch, sectionTitles: { faq: "Questions" } });
  assert.deepEqual(normalizeStorefront(await stored(id)), mergeStorefront({}, patch));
  const page = (await productPagesRepo.forProduct(db, id))!;
  assert.equal((page.sectionTitles as Record<string, string>).faq, "Questions");
  assert.ok((page.sectionTitles as Record<string, string>).benefits, "other titles survive");
});

test("saving a page with no storefront field leaves the stored storefront alone", async () => {
  const id = await productWithDefaultPage();
  await productPagesRepo.save(db, id, { storefront: { nav: { homeText: "Start" } } });
  await productPagesRepo.save(db, id, { heroAlt: "alt" });
  assert.deepEqual(await stored(id), { nav: { homeText: "Start" } });
});
