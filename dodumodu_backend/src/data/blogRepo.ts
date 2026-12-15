import { and, asc, desc, eq, ilike, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "../db";
import { blogCategories, blogPosts, blogSlugRedirects } from "../schema";
import { updatedAtBucketCondition } from "../shared/versionGuard";

// Blog persistence. Plain reads and writes: the rules (sanitizing, what a publish requires, redirects) live in blogService.
// The storefront NEVER reads these tables per visit: the build reads published snapshots once, through listLive().

export type BlogPostRow = typeof blogPosts.$inferSelect;
export type BlogPostInsert = typeof blogPosts.$inferInsert;
export type BlogCategoryRow = typeof blogCategories.$inferSelect;

export const BLOG_SORT_FIELDS = ["updatedAt", "createdAt", "title", "publishedAt", "status"] as const;
export type BlogStatus = "draft" | "published" | "archived";

const sortColumn = (field: string) => {
  switch (field) {
    case "title": return blogPosts.title;
    case "createdAt": return blogPosts.createdAt;
    case "publishedAt": return blogPosts.publishedAt;
    case "status": return blogPosts.status;
    default: return blogPosts.updatedAt;
  }
};

export type BlogListOptions = {
  search: string | null;
  status: BlogStatus | null;
  categoryId: number | null;
  featured: boolean | null;
  sort: { field: string; direction: "asc" | "desc" };
  limit: number;
  offset: number;
};

export const blogRepo = {
  /** The admin list: search over title, slug, focus query and tags, one page at a time, without the (large) body or snapshot. */
  async list(db: Db, o: BlogListOptions) {
    const where: SQL[] = [];
    if (o.status) where.push(eq(blogPosts.status, o.status));
    if (o.categoryId) where.push(eq(blogPosts.categoryId, o.categoryId));
    if (o.featured !== null) where.push(eq(blogPosts.featured, o.featured));
    if (o.search) {
      where.push(or(
        ilike(blogPosts.title, o.search), ilike(blogPosts.slug, o.search), ilike(blogPosts.focusQuery, o.search),
        sql`${blogPosts.tags}::text ILIKE ${o.search}`,
      )!);
    }
    const cond = where.length ? and(...where) : undefined;
    const dir = o.sort.direction === "asc" ? asc : desc;
    const rows = await db.select({
      id: blogPosts.id, slug: blogPosts.slug, status: blogPosts.status, title: blogPosts.title, excerpt: blogPosts.excerpt,
      categoryId: blogPosts.categoryId, categoryName: blogCategories.name, tags: blogPosts.tags,
      featured: blogPosts.featured, featuredOrder: blogPosts.featuredOrder, indexable: blogPosts.indexable,
      focusQuery: blogPosts.focusQuery, publishedAt: blogPosts.publishedAt, contentUpdatedAt: blogPosts.contentUpdatedAt,
      publishedHash: blogPosts.publishedHash, createdAt: blogPosts.createdAt, updatedAt: blogPosts.updatedAt,
      coverR2Key: blogPosts.coverR2Key,
    })
      .from(blogPosts)
      .leftJoin(blogCategories, eq(blogCategories.id, blogPosts.categoryId))
      .where(cond)
      .orderBy(dir(sortColumn(o.sort.field)), desc(blogPosts.id))
      .limit(o.limit).offset(o.offset);
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(blogPosts).where(cond);
    return { rows, total: count };
  },

  /** The search-facing fields of every post (small rows), so the SEO checklist can say "another article has this title". */
  async searchFields(db: Db) {
    return db.select({ id: blogPosts.id, title: blogPosts.title, seoTitle: blogPosts.seoTitle, seoDescription: blogPosts.seoDescription, focusQuery: blogPosts.focusQuery })
      .from(blogPosts).where(sql`${blogPosts.status} <> 'archived'`).limit(2000);
  },

  async findById(db: Db, id: number): Promise<BlogPostRow | null> {
    const [row] = await db.select().from(blogPosts).where(eq(blogPosts.id, id)).limit(1);
    return row ?? null;
  },
  async findBySlug(db: Db, slug: string): Promise<BlogPostRow | null> {
    const [row] = await db.select().from(blogPosts).where(eq(blogPosts.slug, slug)).limit(1);
    return row ?? null;
  },

  async insert(db: Db, values: BlogPostInsert): Promise<BlogPostRow> {
    const [row] = await db.insert(blogPosts).values(values).returning();
    return row;
  },

  /** Saves the working copy. With `expected`, matches only if nobody saved since the editor loaded (null = changed underneath). */
  async update(db: Db, id: number, set: Partial<BlogPostInsert>, expected: Date | null): Promise<BlogPostRow | null> {
    const where = expected ? and(eq(blogPosts.id, id), updatedAtBucketCondition(blogPosts.updatedAt, expected)) : eq(blogPosts.id, id);
    const [row] = await db.update(blogPosts).set({ ...set, updatedAt: new Date() }).where(where).returning();
    return row ?? null;
  },

  async delete(db: Db, id: number): Promise<boolean> {
    const rows = await db.delete(blogPosts).where(eq(blogPosts.id, id)).returning();
    return rows.length > 0;
  },

  /** Every LIVE post's snapshot: what the storefront build renders. The ONLY read the public site depends on, run once per build. */
  async listLive(db: Db) {
    return db.select({
      id: blogPosts.id, slug: blogPosts.slug, snapshot: blogPosts.published, hash: blogPosts.publishedHash,
    }).from(blogPosts).where(and(eq(blogPosts.status, "published"), isNotNull(blogPosts.published))).orderBy(desc(blogPosts.publishedAt), desc(blogPosts.id));
  },

  async liveCount(db: Db): Promise<number> {
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(blogPosts).where(and(eq(blogPosts.status, "published"), isNotNull(blogPosts.published)));
    return count;
  },

  async featuredLiveCount(db: Db, exceptId?: number): Promise<number> {
    const base = and(eq(blogPosts.status, "published"), eq(blogPosts.featured, true));
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(blogPosts)
      .where(exceptId ? and(base, sql`${blogPosts.id} <> ${exceptId}`) : base);
    return count;
  },

  // --- categories -------------------------------------------------------------------------------------------------------------
  async categories(db: Db) {
    return db.select({
      id: blogCategories.id, slug: blogCategories.slug, name: blogCategories.name, sortOrder: blogCategories.sortOrder,
      postCount: sql<number>`(select count(*)::int from blog_posts p where p.category_id = ${blogCategories.id})`,
    }).from(blogCategories).orderBy(asc(blogCategories.sortOrder), asc(blogCategories.name));
  },
  async categoryById(db: Db, id: number) {
    const [row] = await db.select().from(blogCategories).where(eq(blogCategories.id, id)).limit(1);
    return row ?? null;
  },
  async categoryBySlug(db: Db, slug: string) {
    const [row] = await db.select().from(blogCategories).where(eq(blogCategories.slug, slug)).limit(1);
    return row ?? null;
  },
  async insertCategory(db: Db, v: { slug: string; name: string }) {
    const [row] = await db.insert(blogCategories).values(v).returning();
    return row;
  },
  async categoryUsage(db: Db, id: number): Promise<number> {
    const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(blogPosts).where(eq(blogPosts.categoryId, id));
    return count;
  },
  async deleteCategory(db: Db, id: number) {
    await db.delete(blogCategories).where(eq(blogCategories.id, id));
  },

  // --- redirects --------------------------------------------------------------------------------------------------------------
  async addRedirect(db: Db, oldSlug: string, postId: number) {
    await db.insert(blogSlugRedirects).values({ oldSlug, postId })
      .onConflictDoUpdate({ target: blogSlugRedirects.oldSlug, set: { postId } });
  },
  /** An address in use again (a post renamed back, or a new post taking a freed slug) must stop redirecting elsewhere. */
  async removeRedirect(db: Db, oldSlug: string) {
    await db.delete(blogSlugRedirects).where(eq(blogSlugRedirects.oldSlug, oldSlug));
  },
  async redirectFor(db: Db, oldSlug: string) {
    const [row] = await db.select().from(blogSlugRedirects).where(eq(blogSlugRedirects.oldSlug, oldSlug)).limit(1);
    return row ?? null;
  },
  /** Old address -> current address, only for posts that are live now (a redirect to a page that is gone would be a redirect to a 404). */
  async liveRedirects(db: Db): Promise<Array<{ from: string; to: string }>> {
    const rows = await db.select({ from: blogSlugRedirects.oldSlug, to: blogPosts.slug })
      .from(blogSlugRedirects)
      .innerJoin(blogPosts, eq(blogPosts.id, blogSlugRedirects.postId))
      .where(and(eq(blogPosts.status, "published"), isNotNull(blogPosts.published)))
      .orderBy(asc(blogSlugRedirects.oldSlug));
    return rows;
  },
  async slugsTaken(db: Db, slugs: string[]): Promise<string[]> {
    if (!slugs.length) return [];
    const rows = await db.select({ slug: blogPosts.slug }).from(blogPosts).where(inArray(blogPosts.slug, slugs));
    return rows.map((r) => r.slug);
  },
};
