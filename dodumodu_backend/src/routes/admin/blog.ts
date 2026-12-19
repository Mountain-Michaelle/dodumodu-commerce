import { recoverEscapedMarkup } from "../../services/blogSanitizer";
import { Hono } from "hono";
import type { Env } from "../../env";
import { z } from "zod";
import { createDb } from "../../db";
import { blogRepo, BLOG_SORT_FIELDS, type BlogPostRow, type BlogStatus } from "../../data/blogRepo";
import { blogService, slugify, INTENTS, FEATURED_MAX, type BlogInput } from "../../services/blogService";
import { htmlToText } from "../../services/blogSanitizer";
import { parseListQuery, pageMeta, normalizeSearch, likePattern } from "../../shared/listQuery";
import { PERMISSIONS } from "../../auth/adminAuth";
import { ConflictError, NotFoundError, ValidationError } from "../../shared/httpError";
import { ForbiddenError } from "../../auth/adminAuth";
import { gateIds } from "../../services/blogGates";
import { requirePermissionOf, readBody, expectedVersion, actorOf } from "./helpers";
import type { Principal } from "../../auth/adminAuth";

// Blog: the admin side. Routes are thin (parse, authorise, delegate); the rules live in blogService.
//   read    list, one post, categories, the SEO checklist
//   write   create, save, categories
//   publish publish, unpublish, archive, restore, delete: everything that changes what is LIVE (and so rebuilds the storefront)

export const blogListFiltersSchema = z.object({
  status: z.enum(["draft", "published", "archived"]).optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  featured: z.enum(["true", "false"]).optional(),
});

const text = (max: number) => z.string().max(max).default("");
const videoSchema = z.object({
  url: z.string().trim().max(300).optional(),
  provider: z.string().max(20).optional(),
  videoId: z.string().max(40).optional(),
  title: z.string().max(150).optional(),
  description: z.string().max(500).optional(),
  thumbKey: z.string().max(400).optional(),
  thumbAlt: z.string().max(300).optional(),
  thumbWidth: z.number().int().positive().max(20000).nullish(),
  thumbHeight: z.number().int().positive().max(20000).nullish(),
  uploadDate: z.string().max(10).optional(),
  durationSeconds: z.number().int().positive().max(86_400).nullish(),
});

export const blogInputSchema = z.object({
  slug: z.string().trim().max(90).default(""),
  title: text(200),
  excerpt: text(600),
  bodyHtml: z.string().max(400_000).default(""),
  categoryId: z.number().int().positive().nullish().transform((v) => v ?? null),
  tags: z.array(z.string().max(60)).max(30).default([]),
  authorName: text(100),
  authorRole: text(100),
  searchIntent: z.string().max(20).default(""),
  focusQuery: text(200),
  relatedTerms: z.array(z.string().max(80)).max(30).default([]),
  cover: z.object({
    r2Key: z.string().trim().min(1).max(400),
    width: z.number().int().positive().max(20000).nullish(),
    height: z.number().int().positive().max(20000).nullish(),
    variants: z.array(z.object({ width: z.number().int().positive(), key: z.string().trim().min(1).max(400) })).max(8).default([]),
  }).nullish().transform((v) => v ?? null),
  coverAlt: text(400),
  videos: z.array(videoSchema).max(10).default([]),
  relatedProducts: z.array(z.string().max(80)).max(10).default([]),
  ctaProductSlug: text(80),
  ctaText: text(200),
  seoTitle: text(200),
  seoDescription: text(400),
  canonicalUrl: text(500),
  indexable: z.boolean().default(true),
  featured: z.boolean().default(false),
  featuredOrder: z.number().int().min(0).max(1000).default(0),
  expectedUpdatedAt: z.string().datetime({ offset: true }).nullish(),
});

const createSchema = z.object({ title: z.string().trim().min(1).max(200), slug: z.string().trim().max(90).optional() });
const categorySchema = z.object({ name: z.string().trim().min(1).max(80) });
const seoSchema = blogInputSchema.partial().extend({ id: z.number().int().positive().optional() });

/** Everything the editor needs about one post, with the live state worked out (never trusted from a stored flag). */
async function detail(c: { env: Env }, post: BlogPostRow) {
  const db = createDb(c.env.DATABASE_URL);
  const live = post.status === "published" && post.published !== null;
  const site = (c.env.SITE_URL ?? "").replace(/\/+$/, "");
  return {
    post: {
      ...post,
      published: undefined, // the snapshot is large and is the build's business; the editor needs only whether it exists
      live,
      livePath: live ? `/blog/${post.slug}/` : null,
      liveUrl: live && site ? `${site}/blog/${post.slug}/` : null,
      hasUnpublishedChanges: await blogService.hasUnpublishedChanges(db, c.env, post),
      wordCount: (() => { const t = htmlToText(post.bodyHtml); return t ? t.split(/\s+/).length : 0; })(),
    },
    featuredMax: FEATURED_MAX,
    intents: INTENTS.filter(Boolean),
  };
}

const toInput = (b: z.infer<typeof blogInputSchema>): BlogInput => {
  const { expectedUpdatedAt: _v, ...rest } = b;
  void _v;
  return rest as BlogInput;
};

export function blogRoutes() {
  const route = new Hono<{ Bindings: Env; Variables: { principal: Principal } }>();

  route.get("/", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogRead);
    const query = parseListQuery(c.req.query(), { filters: blogListFiltersSchema, sortable: BLOG_SORT_FIELDS, defaultSort: "updatedAt", defaultOrder: "desc" });
    if (!query) throw new ValidationError("That filter combination is not valid", { query: ["Unsupported filter"] });
    const db = createDb(c.env.DATABASE_URL);
    const search = normalizeSearch(query.search);
    const { rows, total } = await blogRepo.list(db, {
      search: search ? likePattern(search) : null,
      status: (query.filters.status ?? null) as BlogStatus | null,
      categoryId: query.filters.categoryId ?? null,
      featured: query.filters.featured === undefined ? null : query.filters.featured === "true",
      sort: query.sort, limit: query.limit, offset: query.offset,
    });
    return c.json({
      posts: rows.map((r) => ({ ...r, live: r.status === "published" })),
      page: pageMeta(query, total),
    });
  });

  route.get("/groups", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogRead);
    return c.json({ categories: await blogRepo.categories(createDb(c.env.DATABASE_URL)) });
  });

  route.post("/groups", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogWrite);
    const { name } = await readBody(c, categorySchema, "category");
    const db = createDb(c.env.DATABASE_URL);
    const slug = slugify(name);
    if (!slug) throw new ValidationError("Use letters or numbers in the name", { name: ["Use letters or numbers"] });
    const existing = await blogRepo.categoryBySlug(db, slug);
    if (existing) return c.json({ category: existing, created: false });
    return c.json({ category: await blogRepo.insertCategory(db, { slug, name }), created: true }, 201);
  });

  route.delete("/groups/:id", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogWrite);
    const db = createDb(c.env.DATABASE_URL);
    const id = Number(c.req.param("id"));
    if (!(await blogRepo.categoryById(db, id))) throw new NotFoundError("Blog category", id);
    const used = await blogRepo.categoryUsage(db, id);
    if (used > 0) throw new ConflictError(`${used} ${used === 1 ? "article uses" : "articles use"} this category. Move them first.`, "none");
    await blogRepo.deleteCategory(db, id);
    return c.json({ deleted: true });
  });

  // The checklist for the form AS IT IS NOW (unsaved edits included). Advice only; see services/blogSeo.ts.
  route.post("/seo-check", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogRead);
    const b = await readBody(c, seoSchema, "article");
    const db = createDb(c.env.DATABASE_URL);
    const checks = await blogService.seoFor(db, {
      title: b.title ?? "", seoTitle: b.seoTitle ?? "", seoDescription: b.seoDescription ?? "", excerpt: b.excerpt ?? "", slug: b.slug ?? "",
      bodyHtml: b.bodyHtml ?? "", focusQuery: b.focusQuery ?? "", relatedTerms: b.relatedTerms ?? [], searchIntent: b.searchIntent ?? "",
      coverAlt: b.coverAlt ?? "", hasCover: !!b.cover, canonicalUrl: b.canonicalUrl ?? "", indexable: b.indexable ?? true,
      ctaProductSlug: b.ctaProductSlug ?? "", relatedProducts: b.relatedProducts ?? [],
    }, b.id);
    // `required`: the check is one of the writing rules enforced at publish (services/blogGates.ts), so the editor can say so.
    const required = new Set(gateIds());
    return c.json({ checks: checks.map((x) => ({ ...x, required: required.has(x.id) })), gatesOn: c.env.BLOG_PUBLISH_GATES !== "off" });
  });

  route.get("/:id", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogRead);
    const post = await blogRepo.findById(createDb(c.env.DATABASE_URL), Number(c.req.param("id")));
    if (!post) throw new NotFoundError("Blog post", Number(c.req.param("id")));
    // An article saved before pasted HTML source was understood opens in the editor as the markup it was meant to be.
    return c.json(await detail(c, { ...post, bodyHtml: recoverEscapedMarkup(post.bodyHtml) }));
  });

  route.post("/", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogWrite);
    const b = await readBody(c, createSchema, "article");
    const db = createDb(c.env.DATABASE_URL);
    let slug = slugify(b.slug || b.title) || "article";
    // A new article never fails because its natural address is taken: it gets the next free one, and the editor can change it.
    for (let n = 2; await blogRepo.findBySlug(db, slug); n += 1) slug = `${slugify(b.slug || b.title).slice(0, 80) || "article"}-${n}`;
    const input = blogInputSchema.parse({ slug, title: b.title });
    const { post } = await blogService.create(db, c.env, toInput(input), actorOf(c));
    return c.json(await detail(c, post), 201);
  });

  route.put("/:id", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogWrite);
    const body = await readBody(c, blogInputSchema, "article");
    const db = createDb(c.env.DATABASE_URL);
    const { post, warnings, slugChanged } = await blogService.save(db, c.env, Number(c.req.param("id")), toInput(body), expectedVersion(body), actorOf(c));
    return c.json({ ...(await detail(c, post)), warnings, slugChanged });
  });

  const lifecycle = (name: "publish" | "unpublish" | "archive" | "restore") => {
    route.post(`/:id/${name}`, async (c) => {
      requirePermissionOf(c, PERMISSIONS.blogPublish);
      const db = createDb(c.env.DATABASE_URL);
      const id = Number(c.req.param("id"));
      const by = actorOf(c);
      let build: unknown = null;
      let changed = true;
      let post: BlogPostRow;
      if (name === "publish") {
        // Publishing past a writing rule is an admin decision with a written reason (recorded in the log with who did it).
        const raw = (await c.req.json().catch(() => ({}))) as { overrides?: Record<string, unknown> };
        const overrides: Record<string, string> = {};
        for (const [k, v] of Object.entries(raw.overrides ?? {})) if (typeof v === "string") overrides[k] = v.slice(0, 500);
        const role = c.get("principal").role;
        if (Object.keys(overrides).length && role && role !== "admin") throw new ForbiddenError(PERMISSIONS.blogPublish); // publishing past a writing rule is administrator-only
        const r = await blogService.publish(db, c.env, id, by, overrides); post = r.post; build = r.build; changed = r.changed;
      }
      else if (name === "unpublish") { const r = await blogService.unpublish(db, c.env, id, by); post = r.post; build = r.build; }
      else if (name === "archive") { const r = await blogService.archive(db, c.env, id, by); post = r.post; build = r.build; }
      else post = await blogService.restore(db, id, by);
      return c.json({ ...(await detail(c, post)), changed, build });
    });
  };
  (["publish", "unpublish", "archive", "restore"] as const).forEach(lifecycle);

  route.delete("/:id", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogPublish);
    const r = await blogService.remove(createDb(c.env.DATABASE_URL), c.env, Number(c.req.param("id")), actorOf(c));
    return c.json({ deleted: true, build: r.build });
  });

  // Retry the rebuild (GitHub was unreachable, or a run failed): publishes nothing, changes nothing that is live.
  route.post("/rebuild", async (c) => {
    requirePermissionOf(c, PERMISSIONS.blogPublish);
    return c.json({ build: await blogService.requestBuild(createDb(c.env.DATABASE_URL), c.env, actorOf(c)) });
  });

  return route;
}
