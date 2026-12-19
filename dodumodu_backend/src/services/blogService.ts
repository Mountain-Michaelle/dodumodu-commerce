import { sql } from "drizzle-orm";
import type { Db } from "../db";
import type { Env } from "../env";
import { media } from "../schema";
import { blogRepo, type BlogPostRow } from "../data/blogRepo";
import { productsRepo } from "../data/productsRepo";
import { siteBuildsRepo } from "../data/siteBuildsRepo";
import { triggerGitHubDispatch } from "../external/githubDeployTrigger";
import { ConflictError, NotFoundError, ValidationError } from "../shared/httpError";
import { contentHashOf } from "./publishRef";
import { newBuildId } from "./publishService";
import { htmlToText, parseVideoUrl, sanitizeBlogHtml, VIDEO_PROVIDERS, type VideoProvider } from "./blogSanitizer";
import { seoChecks, type SeoInput } from "./blogSeo";
import { applyGates } from "./blogGates";

// Blog rules. The shape, in one paragraph:
//
//   The editor saves a WORKING COPY (blog_posts columns). Every save re-sanitizes the article, so what is stored is never raw editor
//   output. Publish freezes a SNAPSHOT of that copy (blog_posts.published): the storefront build renders only snapshots, so an edit
//   reaches readers when someone presses Publish, a half-finished edit never does, and a failed build changes nothing that is live.
//   Anything that changes what is live (publish, unpublish, archive, delete of a live post) then asks GitHub to rebuild, exactly as
//   a product publish does; the build rewrites the post pages, the homepage blog section, the search index, the sitemap and the
//   redirects as static files. No visitor ever causes a database read.

export const FEATURED_MAX = 5;
export const RESERVED_SLUGS = new Set(["page", "category", "rss", "rss.xml", "feed", "fast", "avif", "lean", "search", "search.json", "sitemap", "sitemap.xml", "tag", "new"]);
export const INTENTS = ["", "informational", "commercial", "transactional", "navigational"] as const;

export type BlogVideo = {
  provider: VideoProvider;
  videoId: string;
  title: string;
  description: string;
  thumbKey: string;
  thumbAlt: string;
  thumbWidth: number | null;
  thumbHeight: number | null;
  uploadDate: string; // YYYY-MM-DD, optional ("" = unknown)
  durationSeconds: number | null;
};

export type BlogCover = { r2Key: string; alt: string; width: number | null; height: number | null; variants: Array<{ width: number; key: string }> };

/** Everything the public page needs, frozen. Internal fields (focus query, intent, who edited) are deliberately not here. */
export type BlogSnapshot = {
  v: 1;
  id: number;
  slug: string;
  title: string;
  excerpt: string;
  bodyHtml: string;
  category: { slug: string; name: string } | null;
  tags: string[];
  author: { name: string; role: string };
  seoTitle: string;
  seoDescription: string;
  canonicalUrl: string;
  indexable: boolean;
  featured: boolean;
  featuredOrder: number;
  cover: BlogCover | null;
  videos: BlogVideo[];
  relatedProducts: string[];
  cta: { productSlug: string; text: string } | null;
  words: number;
  /** ISO timestamps. NOT part of the content fingerprint: re-publishing identical content must not move them. */
  dates: { published: string; updated: string };
};

export type BlogInput = {
  slug: string;
  title: string;
  excerpt: string;
  bodyHtml: string;
  categoryId: number | null;
  tags: string[];
  authorName: string;
  authorRole: string;
  searchIntent: string;
  focusQuery: string;
  relatedTerms: string[];
  cover: { r2Key: string; width?: number | null; height?: number | null; variants?: Array<{ width: number; key: string }> } | null;
  coverAlt: string;
  videos: Array<Partial<BlogVideo> & { url?: string }>;
  relatedProducts: string[];
  ctaProductSlug: string;
  ctaText: string;
  seoTitle: string;
  seoDescription: string;
  canonicalUrl: string;
  indexable: boolean;
  featured: boolean;
  featuredOrder: number;
};

export function slugify(input: string): string {
  return input.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/g, "");
}

export function validSlug(slug: string): boolean {
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) && slug.length <= 90;
}

const cleanList = (items: string[], max: number, maxLen: number): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    const t = raw.replace(/\s+/g, " ").trim().slice(0, maxLen);
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
    if (out.length >= max) break;
  }
  return out;
};

/** The origins an <img> in an article may load from besides /media/: the configured image host. */
export function mediaOriginsOf(env: Env): string[] {
  const out: string[] = [];
  try { const o = new URL(env.IMAGE_DELIVERY_BASE).origin; if (o.startsWith("https://")) out.push(o); } catch { /* a relative base ("/media") is our own */ }
  return out;
}

const isoOrNow = (d: Date | null | undefined) => (d ? new Date(d.getTime()) : new Date()).toISOString();
const isUrlHttps = (s: string) => { try { return new URL(s).protocol === "https:"; } catch { return false; } };

type Prepared = { values: Partial<typeof import("../schema").blogPosts.$inferInsert>; warnings: string[] };

export const blogService = {
  /** Validates and normalises an editor payload into column values. Sanitizes the article. Throws ValidationError with per-field notes. */
  async prepare(db: Db, env: Env, input: BlogInput, selfId: number | null): Promise<Prepared> {
    const errors: Record<string, string[]> = {};
    const bad = (field: string, msg: string) => { (errors[field] ??= []).push(msg); };

    const slug = input.slug.trim();
    if (!validSlug(slug)) bad("slug", "Use lowercase letters, numbers and single hyphens, at most 90 characters.");
    else if (RESERVED_SLUGS.has(slug)) bad("slug", `"${slug}" is reserved for the site itself. Choose another.`);
    else {
      const other = await blogRepo.findBySlug(db, slug);
      if (other && other.id !== selfId) bad("slug", "Another article already uses this address.");
    }
    if (input.searchIntent && !(INTENTS as readonly string[]).includes(input.searchIntent)) bad("searchIntent", "Choose one of the listed intents.");
    if (input.canonicalUrl.trim() && !isUrlHttps(input.canonicalUrl.trim())) bad("canonicalUrl", "A canonical address must be a full https:// address.");
    if (input.categoryId && !(await blogRepo.categoryById(db, input.categoryId))) bad("categoryId", "That category no longer exists.");

    // Media must be ours: a cover or thumbnail key that is not in the media library is a typo or a hand-made request.
    const prefix = `${(env.IMAGE_KEY_PREFIX ?? "uploads").trim() || "uploads"}/`;
    const keysWanted = [input.cover?.r2Key, ...input.videos.map((v) => v.thumbKey)].filter((k): k is string => !!k);
    for (const k of keysWanted) if (!k.startsWith(prefix) || k.includes("..")) bad("cover", `"${k}" is not a media library image.`);
    if (!Object.keys(errors).length && keysWanted.length) {
      const have = await db.select({ key: media.r2Key }).from(media).where(sql`${media.r2Key} in (${sql.join(keysWanted.map((k) => sql`${k}`), sql`, `)})`);
      const found = new Set(have.map((r) => r.key));
      for (const k of keysWanted) if (!found.has(k)) bad("cover", `"${k}" is not in the media library. Upload it there first.`);
    }

    // Videos: provider and id are parsed from the URL, never taken from the client's word.
    const videos: BlogVideo[] = [];
    input.videos.forEach((v, n) => {
      const parsed = v.url ? parseVideoUrl(v.url) : v.provider && v.videoId ? parseVideoUrl(`${v.provider}:${v.videoId}`) : null;
      if (!parsed || !(VIDEO_PROVIDERS as readonly string[]).includes(parsed.provider)) { bad("videos", `Video ${n + 1}: use a full YouTube or Vimeo address.`); return; }
      if (videos.some((x) => x.provider === parsed.provider && x.videoId === parsed.videoId)) return;
      videos.push({
        provider: parsed.provider, videoId: parsed.videoId,
        title: (v.title ?? "").trim().slice(0, 150), description: (v.description ?? "").trim().slice(0, 500),
        thumbKey: (v.thumbKey ?? "").trim(), thumbAlt: (v.thumbAlt ?? "").trim().slice(0, 300),
        thumbWidth: v.thumbWidth ?? null, thumbHeight: v.thumbHeight ?? null,
        uploadDate: /^\d{4}-\d{2}-\d{2}$/.test(v.uploadDate ?? "") ? (v.uploadDate as string) : "",
        durationSeconds: v.durationSeconds && v.durationSeconds > 0 && v.durationSeconds < 86_400 ? Math.round(v.durationSeconds) : null,
      });
    });

    // Products named in the article must exist (an unknown slug would silently show nothing).
    const productSlugs = cleanList(input.relatedProducts, 4, 80);
    for (const s of [...productSlugs, ...(input.ctaProductSlug.trim() ? [input.ctaProductSlug.trim()] : [])]) {
      if (!(await productsRepo.findBySlug(db, s))) bad("relatedProducts", `There is no active product "${s}".`);
    }

    const cleaned = sanitizeBlogHtml(input.bodyHtml, { mediaOrigins: mediaOriginsOf(env) });
    if (Object.keys(errors).length) throw new ValidationError("Check the highlighted fields", errors);

    const cover = input.cover;
    return {
      warnings: cleaned.warnings,
      values: {
        slug,
        title: input.title.trim().slice(0, 200),
        excerpt: input.excerpt.trim().slice(0, 600),
        bodyHtml: cleaned.html,
        categoryId: input.categoryId,
        tags: cleanList(input.tags, 10, 40),
        authorName: input.authorName.trim().slice(0, 100),
        authorRole: input.authorRole.trim().slice(0, 100),
        searchIntent: input.searchIntent,
        focusQuery: input.focusQuery.replace(/\s+/g, " ").trim().slice(0, 120),
        relatedTerms: cleanList(input.relatedTerms, 12, 60),
        coverR2Key: cover?.r2Key ?? null,
        coverAlt: cover ? input.coverAlt.replace(/\s+/g, " ").trim().slice(0, 300) : "",
        coverWidth: cover?.width ?? null,
        coverHeight: cover?.height ?? null,
        coverVariants: cover?.variants ?? [],
        videos,
        relatedProducts: productSlugs,
        ctaProductSlug: input.ctaProductSlug.trim(),
        ctaText: input.ctaText.trim().slice(0, 120),
        seoTitle: input.seoTitle.trim().slice(0, 120),
        seoDescription: input.seoDescription.replace(/\s+/g, " ").trim().slice(0, 320),
        canonicalUrl: input.canonicalUrl.trim(),
        indexable: input.indexable,
        featured: input.featured,
        featuredOrder: Math.max(0, Math.min(1000, Math.round(input.featuredOrder))),
      },
    };
  },

  async create(db: Db, env: Env, input: BlogInput, by: string) {
    const { values, warnings } = await blogService.prepare(db, env, input, null);
    const post = await blogRepo.insert(db, { ...values, slug: values.slug!, status: "draft", createdBy: by, updatedBy: by });
    // A freed address that used to redirect elsewhere now belongs to this post.
    await blogRepo.removeRedirect(db, post.slug);
    return { post, warnings };
  },

  /** Saves the working copy. A live post stays exactly as published until Publish is pressed again. */
  async save(db: Db, env: Env, id: number, input: BlogInput, expected: Date | null, by: string) {
    const current = await blogRepo.findById(db, id);
    if (!current) throw new NotFoundError("Blog post", id);
    const { values, warnings } = await blogService.prepare(db, env, input, id);
    const row = await blogRepo.update(db, id, { ...values, updatedBy: by }, expected);
    if (!row) throw new ConflictError("This article was changed by someone else while you were editing. Reload it and apply your changes again.");
    if (row.slug !== current.slug) {
      // The address changed. If the old one ever served a page, it keeps answering with a permanent redirect to the new one.
      if (current.firstPublishedAt) await blogRepo.addRedirect(db, current.slug, id);
      await blogRepo.removeRedirect(db, row.slug);
    }
    return { post: row, warnings, slugChanged: row.slug !== current.slug };
  },

  /** What a reader would get from this post's current working copy, frozen. Throws ValidationError listing everything that blocks publishing. */
  async snapshotOf(db: Db, env: Env, post: BlogPostRow, forPublish: boolean, gateOverrides: Record<string, string> = {}): Promise<BlogSnapshot> {
    const problems: Record<string, string[]> = {};
    const bad = (f: string, m: string) => { (problems[f] ??= []).push(m); };

    // The article is sanitized AGAIN here: the snapshot must be clean even if a row was edited by hand in the database.
    const body = sanitizeBlogHtml(post.bodyHtml, { mediaOrigins: mediaOriginsOf(env) });
    const text = htmlToText(body.html);
    const words = text ? text.split(/\s+/).length : 0;
    const videos = (post.videos as BlogVideo[]) ?? [];

    if (post.title.trim().length < 10) bad("title", "The title needs at least 10 characters.");
    if (!validSlug(post.slug) || RESERVED_SLUGS.has(post.slug)) bad("slug", "The address is not valid.");
    if (post.excerpt.trim().length < 50) bad("excerpt", "The excerpt needs at least 50 characters: it is the summary readers and search engines see.");
    if (text.length < 300) bad("bodyHtml", "The article is too short to publish (under 300 characters).");
    if (post.coverR2Key && !post.coverAlt.trim()) bad("coverAlt", "Describe the cover image (alt text).");
    if (!post.authorName.trim()) bad("authorName", "Add an author.");
    for (const m of body.html.matchAll(/data-blog-video="([a-z]+):([^"]+)"/g)) {
      const v = videos.find((x) => x.provider === m[1] && x.videoId === m[2]);
      if (!v) bad("videos", "A video in the article has no details. Add its title and thumbnail.");
      else if (!v.title || !v.thumbKey || !v.thumbAlt) bad("videos", `Video "${v.title || v.videoId}" needs a title, a thumbnail and a thumbnail description.`);
    }
    const slugs = [...((post.relatedProducts as string[]) ?? []), ...(post.ctaProductSlug ? [post.ctaProductSlug] : [])];
    for (const s of slugs) if (!(await productsRepo.findBySlug(db, s))) bad("relatedProducts", `The product "${s}" is not active, so the article cannot point to it.`);

    const seoTitle = post.seoTitle.trim() || post.title.trim();
    const seoDescription = post.seoDescription.trim() || post.excerpt.trim();
    if (forPublish) {
      // Unique metadata: two live pages must never share a title or a description.
      const others = (await blogRepo.listLive(db)).filter((o) => o.id !== post.id).map((o) => o.snapshot as BlogSnapshot);
      const dupT = others.find((o) => o.seoTitle.trim().toLowerCase() === seoTitle.toLowerCase());
      const dupD = others.find((o) => o.seoDescription.trim().toLowerCase() === seoDescription.toLowerCase());
      if (dupT) bad("seoTitle", `Another live article ("${dupT.title}") has the same title.`);
      if (dupD) bad("seoDescription", `Another live article ("${dupD.title}") has the same description.`);
      if (post.featured && (await blogRepo.featuredLiveCount(db, post.id)) >= FEATURED_MAX) bad("featured", `Only ${FEATURED_MAX} articles can be featured on the home page. Un-feature one first.`);
    }
    if (forPublish && env.BLOG_PUBLISH_GATES !== "off") {
      // The writing rules (blogGates.ts): the search-intent checklist, enforced. Saving and previewing never get here.
      const gates = applyGates(seoChecks({
        title: post.title, seoTitle: post.seoTitle, seoDescription: post.seoDescription, excerpt: post.excerpt, slug: post.slug, bodyHtml: body.html,
        focusQuery: post.focusQuery, relatedTerms: (post.relatedTerms as string[]) ?? [], searchIntent: post.searchIntent, coverAlt: post.coverAlt,
        hasCover: !!post.coverR2Key, canonicalUrl: post.canonicalUrl, indexable: post.indexable, ctaProductSlug: post.ctaProductSlug,
        relatedProducts: (post.relatedProducts as string[]) ?? [], others: await blogRepo.searchFields(db), selfId: post.id,
      }), gateOverrides);
      for (const [field, list] of Object.entries(gates.problems)) for (const m of list) bad(field, m);
      if (gates.blocking.length) problems._gateIds = gates.blocking; // machine-readable: the editor offers an admin override for exactly these
      for (const o of gates.overridden) console.info(JSON.stringify({ event: "blog.gate.override", post: post.id, slug: post.slug, check: o.check, reason: o.reason }));
    }
    if (Object.keys(problems).length) throw new ValidationError("This article cannot be published yet", problems);

    const category = post.categoryId ? await blogRepo.categoryById(db, post.categoryId) : null;
    const now = new Date();
    return {
      v: 1, id: post.id, slug: post.slug, title: post.title.trim(), excerpt: post.excerpt.trim(), bodyHtml: body.html,
      category: category ? { slug: category.slug, name: category.name } : null,
      tags: (post.tags as string[]) ?? [],
      author: { name: post.authorName.trim(), role: post.authorRole.trim() },
      seoTitle, seoDescription, canonicalUrl: post.canonicalUrl.trim(), indexable: post.indexable,
      featured: post.featured, featuredOrder: post.featuredOrder,
      cover: post.coverR2Key ? { r2Key: post.coverR2Key, alt: post.coverAlt.trim(), width: post.coverWidth, height: post.coverHeight, variants: (post.coverVariants as BlogCover["variants"]) ?? [] } : null,
      videos: videos.filter((v) => body.html.includes(`data-blog-video="${v.provider}:${v.videoId}"`)),
      relatedProducts: (post.relatedProducts as string[]) ?? [],
      cta: post.ctaProductSlug ? { productSlug: post.ctaProductSlug, text: post.ctaText.trim() } : null,
      words,
      dates: { published: isoOrNow(post.firstPublishedAt ?? now), updated: isoOrNow(now) },
    };
  },

  async fingerprint(s: BlogSnapshot): Promise<string> {
    const { dates: _d, ...content } = s;
    void _d;
    return contentHashOf(content as unknown as Record<string, unknown>);
  },

  /** True when the working copy would publish differently from what is live; null when that cannot be worked out. */
  async hasUnpublishedChanges(db: Db, env: Env, post: BlogPostRow): Promise<boolean | null> {
    if (post.status !== "published" || !post.publishedHash) return null;
    try { return (await blogService.fingerprint(await blogService.snapshotOf(db, env, post, false))) !== post.publishedHash; } catch { return true; }
  },

  async publish(db: Db, env: Env, id: number, by: string, gateOverrides: Record<string, string> = {}) {
    const post = await blogRepo.findById(db, id);
    if (!post) throw new NotFoundError("Blog post", id);
    if (post.status === "archived") throw new ConflictError("Restore this archived article before publishing it.");
    const snap = await blogService.snapshotOf(db, env, post, true, gateOverrides);
    const hash = await blogService.fingerprint(snap);
    if (post.status === "published" && post.publishedHash === hash) {
      return { post, changed: false, build: null };
    }
    const now = new Date();
    // The "updated" date moves only when the CONTENT moved; the first publication date never moves again.
    const firstAt = post.firstPublishedAt ?? now;
    snap.dates = { published: firstAt.toISOString(), updated: now.toISOString() };
    const updated = await blogRepo.update(db, id, {
      status: "published", published: snap, publishedHash: hash, publishedAt: firstAt, firstPublishedAt: firstAt, contentUpdatedAt: now, updatedBy: by,
    }, null);
    const build = await blogService.requestBuild(db, env, by);
    return { post: updated!, changed: true, build };
  },

  async unpublish(db: Db, env: Env, id: number, by: string) { return blogService.takeDown(db, env, id, "draft", by); },
  async archive(db: Db, env: Env, id: number, by: string) { return blogService.takeDown(db, env, id, "archived", by); },

  async takeDown(db: Db, env: Env, id: number, to: "draft" | "archived", by: string) {
    const post = await blogRepo.findById(db, id);
    if (!post) throw new NotFoundError("Blog post", id);
    const wasLive = post.status === "published";
    const updated = await blogRepo.update(db, id, { status: to, published: null, publishedHash: null, updatedBy: by }, null);
    const build = wasLive ? await blogService.requestBuild(db, env, by) : null;
    return { post: updated!, build };
  },

  async restore(db: Db, id: number, by: string) {
    const post = await blogRepo.findById(db, id);
    if (!post) throw new NotFoundError("Blog post", id);
    if (post.status !== "archived") throw new ConflictError("Only an archived article can be restored.");
    return (await blogRepo.update(db, id, { status: "draft", updatedBy: by }, null))!;
  },

  async remove(db: Db, env: Env, id: number, by: string) {
    const post = await blogRepo.findById(db, id);
    if (!post) throw new NotFoundError("Blog post", id);
    const wasLive = post.status === "published";
    await blogRepo.delete(db, id);
    const build = wasLive ? await blogService.requestBuild(db, env, by) : null;
    return { build };
  },

  /**
   * Asks GitHub to rebuild the storefront so the static pages, the sitemap, the search index and the redirects match the database.
   * Same pipeline as a product publish: a site_builds row exists BEFORE the dispatch (visible in the admin even if GitHub is down),
   * and a failed dispatch is reported, never thrown: the change is already saved and Retry can ask again.
   */
  async requestBuild(db: Db, env: Env, by: string) {
    const buildId = newBuildId();
    await siteBuildsRepo.record(db, { buildId, intendedPublications: [], triggeredBy: `${by} (blog)`, status: "queued" });
    await siteBuildsRepo.addEvent(db, { buildId, step: "dispatch", label: "Asking GitHub to rebuild the blog", status: "running" });
    const deployment = await triggerGitHubDispatch(env, { buildId });
    if (deployment.status === "triggered") {
      await siteBuildsRepo.addEvent(db, { buildId, step: "dispatch", label: "Asking GitHub to rebuild the blog", status: "ok", message: "GitHub accepted the request. Waiting for the workflow run to start." });
    } else {
      await siteBuildsRepo.addEvent(db, { buildId, step: "dispatch", label: "Asking GitHub to rebuild the blog", status: "failed", message: deployment.error });
      await siteBuildsRepo.markFailed(db, buildId, deployment.error, "dispatch");
    }
    console.log(JSON.stringify({ event: "blog_rebuild_requested", by, buildId, deployment: deployment.status, httpStatus: deployment.httpStatus }));
    return { buildId, deployment: { status: deployment.status, error: deployment.error, httpStatus: deployment.httpStatus, retryable: deployment.retryable } };
  },

  /** The checklist for what the editor is looking at right now (unsaved fields included), plus how it compares with other articles. */
  async seoFor(db: Db, input: Omit<SeoInput, "others">, selfId: number | undefined) {
    return seoChecks({ ...input, others: await blogRepo.searchFields(db), selfId });
  },
};

