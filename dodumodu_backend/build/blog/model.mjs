// Turns the live snapshots (what the CMS froze at Publish) into the blog's structure: ordering, categories, pagination, related posts.
// Pure: same snapshots in, same site out (the same bytes, which is what keeps ETags and deploys quiet). Nothing reads the clock or the
// database here. The CMS decides WHAT is live; this decides how it is laid out.
//
// What is listed (index, categories, search, RSS, sitemap) is every live, INDEXABLE article. An article marked "do not index" still has
// its page (reachable by its address) but is never listed or put in the sitemap, and says noindex.
import { transformBody } from './body.mjs'

export const PAGE_SIZE = 9
export const RELATED_COUNT = 3
export const HOME_FEATURED_MAX = 5
export const UNCATEGORISED = { slug: 'articles', name: 'Articles' }

const day = (iso) => String(iso).slice(0, 10)

/** One snapshot -> the post shape the page builders use. */
export function postFromSnapshot(s, ctx) {
  const body = transformBody(s, ctx)
  const cat = s.category ?? UNCATEGORISED
  return {
    slug: s.slug,
    title: s.title,
    seoTitle: s.seoTitle,
    description: s.seoDescription, // for <meta> and social cards
    excerpt: s.excerpt, // for cards and the lead paragraph: what a reader sees
    date: day(s.dates.published),
    updated: day(s.dates.updated),
    publishedIso: s.dates.published,
    updatedIso: s.dates.updated,
    author: s.author.name,
    authorRole: s.author.role,
    category: cat.name,
    categorySlug: cat.slug,
    categoryName: cat.name,
    tags: s.tags,
    cover: s.cover?.r2Key ?? '',
    coverAlt: s.cover?.alt ?? '',
    coverWidth: s.cover?.width ?? null,
    coverHeight: s.cover?.height ?? null,
    products: s.relatedProducts ?? [],
    cta: s.cta,
    videos: s.videos ?? [],
    noindex: s.indexable === false,
    canonical: s.canonicalUrl || '',
    featured: Boolean(s.featured),
    featuredOrder: s.featuredOrder ?? 0,
    html: body.html,
    css: body.css,
    headings: body.headings,
    words: body.words,
    minutes: body.minutes,
  }
}

/**
 * @param snapshots  published snapshots (from /ci/blog)
 * @param ctx        { deliveryBase, imageMode }
 */
export function buildBlogModel(snapshots, ctx) {
  const seen = new Set()
  const posts = []
  for (const s of snapshots) {
    if (!s || s.v !== 1 || typeof s.slug !== 'string') throw new Error('blog: a published article has an unknown shape (was it written by a newer CMS?)')
    if (seen.has(s.slug)) throw new Error(`blog: two published articles share the address "${s.slug}"`)
    seen.add(s.slug)
    posts.push(postFromSnapshot(s, ctx))
  }

  const byNewest = (a, b) => (a.publishedIso === b.publishedIso ? (a.slug < b.slug ? -1 : 1) : a.publishedIso < b.publishedIso ? 1 : -1)
  posts.sort(byNewest)
  const listed = posts.filter((p) => !p.noindex)

  const cats = new Map()
  for (const p of listed) {
    if (!cats.has(p.categorySlug)) cats.set(p.categorySlug, { name: p.category, slug: p.categorySlug, posts: [] })
    cats.get(p.categorySlug).posts.push(p)
  }
  const categories = [...cats.values()].sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))

  const pages = []
  for (let i = 0; i < listed.length; i += PAGE_SIZE) pages.push(listed.slice(i, i + PAGE_SIZE))

  // The homepage shows only the ones the owner picked, in the order the owner chose (then newest), at most five.
  const featured = listed.filter((p) => p.featured)
    .sort((a, b) => a.featuredOrder - b.featuredOrder || byNewest(a, b))
    .slice(0, HOME_FEATURED_MAX)

  function related(post) {
    const tagSet = new Set(post.tags.map((t) => t.toLowerCase()))
    const score = (p) => (p.categorySlug === post.categorySlug ? 3 : 0) + p.tags.filter((t) => tagSet.has(t.toLowerCase())).length
    const ranked = listed.filter((p) => p.slug !== post.slug).map((p) => ({ p, s: score(p) })).sort((a, b) => b.s - a.s || byNewest(a.p, b.p))
    return ranked.slice(0, RELATED_COUNT).map((x) => x.p) // related first, then the newest: an article is never a dead end
  }

  return { posts, listed, categories, pages, featured, related, bySlug: new Map(posts.map((p) => [p.slug, p])) }
}
