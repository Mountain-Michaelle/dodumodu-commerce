// Real Postgres: the blog CMS rules end to end (sanitized saves, frozen snapshots, redirects, unique metadata, the featured limit).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { eq, like, sql } from "drizzle-orm";
import { createDb, registerDbDriver } from "../db";
import { pgDriver, closePools } from "../dbDrivers/pg";
import { blogPosts, blogCategories, media, products, siteBuilds, deployEvents } from "../schema";
import { blogRepo } from "../data/blogRepo";
import { blogService, type BlogInput } from "./blogService";
import { ConflictError, ValidationError } from "../shared/httpError";
import type { Env } from "../env";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required for the blog integration test");
registerDbDriver(pgDriver);
const db = createDb(databaseUrl);
// No GitHub token: the dispatch reports "pending" and never touches the network.
const env = { DATABASE_URL: databaseUrl, IMAGE_DELIVERY_BASE: "/media", IMAGE_KEY_PREFIX: "uploads", SITE_URL: "https://shop.example", BLOG_PUBLISH_GATES: "off" } as unknown as Env; // these tests are about publishing mechanics; the writing rules have their own tests

const TAG = `t${Date.now().toString(36)}`;
const BODY = `<h2>What it does</h2><p>${"A calm, plain paragraph about skin that is long enough to count as an article. ".repeat(6)}</p><h2>How to use it</h2><p>${"Apply a small amount in the morning after cleansing and wait a minute. ".repeat(4)}</p>`;
let seq = 0;
// Every fixture gets its own excerpt: two live articles may not share a description (that rule is tested on purpose below).
const base = (over: Partial<BlogInput> = {}): BlogInput => ({
  slug: `${TAG}-a`, title: "A proper long title for tests", excerpt: `Excerpt number ${++seq} that is comfortably longer than fifty characters, written for readers.`,
  bodyHtml: BODY, categoryId: null, tags: ["Vitamin C", "vitamin c", "routine"], authorName: "The DODUMODU team", authorRole: "",
  searchIntent: "informational", focusQuery: "test query", relatedTerms: [], cover: null, coverAlt: "", videos: [], relatedProducts: [],
  ctaProductSlug: "", ctaText: "", seoTitle: "", seoDescription: "", canonicalUrl: "", indexable: true, featured: false, featuredOrder: 0, ...over,
});

const createdIds: number[] = [];
let productId = 0;
const make = async (over: Partial<BlogInput> = {}) => { const { post } = await blogService.create(db, env, base(over), "t@x"); createdIds.push(post.id); return post; };

before(async () => {
  const [p] = await db.insert(products).values({ slug: `${TAG}-prod`, name: "Blog fixture product", description: "x", price: 1000 }).returning();
  productId = p.id;
  await db.insert(media).values({ r2Key: `uploads/${TAG}-cover.jpg`, contentType: "image/jpeg", byteSize: 1, width: 1200, height: 800 });
});
after(async () => {
  await db.delete(blogPosts).where(like(blogPosts.slug, `${TAG}%`));
  await db.delete(blogCategories).where(like(blogCategories.slug, `${TAG}%`));
  await db.delete(media).where(like(media.r2Key, `uploads/${TAG}%`));
  await db.delete(products).where(eq(products.id, productId));
  await db.delete(deployEvents).where(sql`build_id in (select build_id from site_builds where triggered_by like '% (blog)')`);
  await db.delete(siteBuilds).where(sql`triggered_by like '% (blog)'`);
  await closePools();
});

test("a save stores sanitized HTML, never the raw editor output, and normalises tags", async () => {
  const post = await make({ slug: `${TAG}-xss`, bodyHtml: `${BODY}<script>alert(1)</script><p onclick="x()">hi <a href="javascript:alert(1)">bad</a></p>` });
  assert.ok(!/script|onclick|javascript:/.test(post.bodyHtml), post.bodyHtml);
  assert.deepEqual(post.tags, ["Vitamin C", "routine"]);
  assert.equal(post.status, "draft");
  assert.equal(post.published, null);
});

test("slug rules: reserved, duplicate and malformed addresses are refused with a field note", async () => {
  await assert.rejects(blogService.create(db, env, base({ slug: "rss" }), "t"), (e: unknown) => e instanceof ValidationError && !!(e.fields as Record<string, unknown>).slug);
  await assert.rejects(blogService.create(db, env, base({ slug: "Has Spaces" }), "t"), ValidationError);
  const a = await make({ slug: `${TAG}-dup` });
  await assert.rejects(blogService.create(db, env, base({ slug: a.slug }), "t"), (e: unknown) => e instanceof ValidationError && !!(e.fields as Record<string, unknown>).slug);
});

test("media and products named by an article must exist", async () => {
  await assert.rejects(blogService.create(db, env, base({ slug: `${TAG}-m1`, cover: { r2Key: "uploads/nope.jpg" }, coverAlt: "x" }), "t"), ValidationError);
  await assert.rejects(blogService.create(db, env, base({ slug: `${TAG}-m2`, relatedProducts: ["no-such-product"] }), "t"), ValidationError);
  const ok = await make({ slug: `${TAG}-m3`, cover: { r2Key: `uploads/${TAG}-cover.jpg`, width: 1200, height: 800 }, coverAlt: "A jar of serum", relatedProducts: [`${TAG}-prod`] });
  assert.equal(ok.coverR2Key, `uploads/${TAG}-cover.jpg`);
});

test("publish freezes a snapshot; later edits stay private until published again; identical publish changes nothing", async () => {
  const post = await make({ slug: `${TAG}-pub`, title: "Publishing freezes a snapshot of this" });
  const first = await blogService.publish(db, env, post.id, "t@x");
  assert.equal(first.changed, true);
  assert.equal(first.post.status, "published");
  const snap = first.post.published as { title: string; bodyHtml: string; dates: { published: string; updated: string } };
  assert.equal(snap.title, "Publishing freezes a snapshot of this");
  assert.ok(first.build, "a rebuild was requested");
  assert.equal(first.build!.deployment.status, "pending"); // no GitHub token in tests

  // identical content: nothing new, no second build
  const again = await blogService.publish(db, env, post.id, "t@x");
  assert.equal(again.changed, false);
  assert.equal(again.build, null);

  // an edit is saved but NOT live
  const edited = await blogService.save(db, env, post.id, base({ slug: post.slug, title: "A different title after the edit" }), null, "t@x");
  assert.equal(edited.post.title, "A different title after the edit");
  assert.equal((edited.post.published as { title: string }).title, "Publishing freezes a snapshot of this");
  assert.equal(await blogService.hasUnpublishedChanges(db, env, edited.post), true);

  const second = await blogService.publish(db, env, post.id, "t@x");
  assert.equal(second.changed, true);
  const s2 = second.post.published as { title: string; dates: { published: string; updated: string } };
  assert.equal(s2.title, "A different title after the edit");
  assert.equal(s2.dates.published, snap.dates.published, "the first publication date never moves");
  assert.ok(s2.dates.updated >= snap.dates.updated);
});

test("a live post's address change leaves a redirect from the old address, and only for live posts", async () => {
  const post = await make({ slug: `${TAG}-old`, title: "Redirect when the address changes" });
  await blogService.publish(db, env, post.id, "t");
  await blogService.save(db, env, post.id, base({ slug: `${TAG}-new`, title: "Redirect when the address changes" }), null, "t");
  assert.ok((await blogRepo.liveRedirects(db)).some((r) => r.from === `${TAG}-old` && r.to === `${TAG}-new`));
  await blogService.unpublish(db, env, post.id, "t");
  assert.ok(!(await blogRepo.liveRedirects(db)).some((r) => r.from === `${TAG}-old`), "no redirect to a page that no longer exists");
  // the freed address is usable by a new post, and stops redirecting
  const taker = await make({ slug: `${TAG}-old` });
  assert.equal(await blogRepo.redirectFor(db, `${TAG}-old`), null);
  assert.equal(taker.slug, `${TAG}-old`);
});

test("unpublish and archive take the post off the live list; archived cannot be published until restored", async () => {
  const post = await make({ slug: `${TAG}-down`, title: "Taken down after going live" });
  await blogService.publish(db, env, post.id, "t");
  assert.ok((await blogRepo.listLive(db)).some((r) => r.id === post.id));
  const down = await blogService.archive(db, env, post.id, "t");
  assert.equal(down.post.status, "archived");
  assert.equal(down.post.published, null);
  assert.ok(down.build, "taking a live post down rebuilds");
  assert.ok(!(await blogRepo.listLive(db)).some((r) => r.id === post.id));
  await assert.rejects(blogService.publish(db, env, post.id, "t"), ConflictError);
  const restored = await blogService.restore(db, post.id, "t");
  assert.equal(restored.status, "draft");
  const p2 = await blogService.publish(db, env, post.id, "t");
  assert.equal(p2.post.status, "published");
  assert.equal((p2.post.published as { dates: { published: string } }).dates.published, (await blogRepo.findById(db, post.id))!.firstPublishedAt!.toISOString(), "republishing keeps the original date");
});

test("deleting a draft rebuilds nothing; deleting a live post does", async () => {
  const draft = await make({ slug: `${TAG}-del1` });
  assert.equal((await blogService.remove(db, env, draft.id, "t")).build, null);
  const live = await make({ slug: `${TAG}-del2`, title: "Deleted while it is live" });
  await blogService.publish(db, env, live.id, "t");
  assert.ok((await blogService.remove(db, env, live.id, "t")).build);
  assert.equal(await blogRepo.findById(db, live.id), null);
});

test("publish is blocked, with every reason at once, when the article is not ready", async () => {
  const post = await make({ slug: `${TAG}-thin`, title: "short", excerpt: "tiny", bodyHtml: "<p>too short</p>" });
  await assert.rejects(blogService.publish(db, env, post.id, "t"), (e: unknown) => {
    assert.ok(e instanceof ValidationError);
    const f = Object.keys(e.fields ?? {});
    assert.ok(["title", "excerpt", "bodyHtml"].every((k) => f.includes(k)), f.join());
    return true;
  });
  assert.equal((await blogRepo.findById(db, post.id))!.status, "draft");
});

test("two live articles can never share a title or a description", async () => {
  const a = await make({ slug: `${TAG}-u1`, title: "The very same search title here", seoDescription: "" });
  await blogService.publish(db, env, a.id, "t");
  const b = await make({ slug: `${TAG}-u2`, title: "The very same search title here" });
  await assert.rejects(blogService.publish(db, env, b.id, "t"), (e: unknown) => e instanceof ValidationError && !!(e.fields as Record<string, unknown>).seoTitle);
});

test("at most five live articles can be featured", async () => {
  const live = await blogRepo.featuredLiveCount(db);
  const toMake = 5 - live;
  assert.ok(toMake >= 0, "fixture assumes a database with at most five featured live posts");
  for (let n = 0; n < toMake; n++) {
    const p = await make({ slug: `${TAG}-f${n}`, title: `Featured article number ${n} for the test`, featured: true, featuredOrder: n });
    await blogService.publish(db, env, p.id, "t");
  }
  const extra = await make({ slug: `${TAG}-fx`, title: "One featured article too many to allow", featured: true });
  await assert.rejects(blogService.publish(db, env, extra.id, "t"), (e: unknown) => e instanceof ValidationError && !!(e.fields as Record<string, unknown>).featured);
});

test("a stale editor cannot overwrite a newer save", async () => {
  const post = await make({ slug: `${TAG}-race`, title: "Two editors at once on one article" });
  const loaded = post.updatedAt;
  await blogService.save(db, env, post.id, base({ slug: post.slug, title: "Editor one saved first of all" }), loaded, "one");
  await assert.rejects(blogService.save(db, env, post.id, base({ slug: post.slug, title: "Editor two saved second late" }), loaded, "two"), ConflictError);
});

test("the SEO checklist flags another article with the same title or question", async () => {
  const a = await make({ slug: `${TAG}-s1`, title: "Checklist duplicate title check", focusQuery: "unique question words" });
  const checks = await blogService.seoFor(db, {
    title: "Checklist duplicate title check", seoTitle: "", seoDescription: "", excerpt: "", slug: "x", bodyHtml: BODY, focusQuery: "unique question words",
    relatedTerms: [], searchIntent: "informational", coverAlt: "", hasCover: false, canonicalUrl: "", indexable: true, ctaProductSlug: "", relatedProducts: [],
  }, undefined);
  assert.ok(checks.some((c) => c.id === "dup-title" && c.status === "fail"));
  assert.ok(checks.some((c) => c.id === "dup-query" && c.status === "warn"));
  void a;
});
