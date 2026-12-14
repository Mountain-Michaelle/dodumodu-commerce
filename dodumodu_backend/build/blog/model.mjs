// Reads the markdown files and decides what the blog is. Pure apart from reading the directory: the clock is passed in, so the same
// files and the same "now" always give the same site (and the same bytes, which is what keeps ETags and deploys quiet).
//
// What is published: not a draft, and dated today (UTC) or earlier. A post dated in the future is held back until the first build on
// or after that day, so writers can schedule: merging it to main does not publish it early, and any later deploy (the next product
// publish or content change) picks it up. Nothing here runs on a timer.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BlogError, splitFrontMatter, validatePost } from './frontmatter.mjs'
import { renderMarkdown } from './markdown.mjs'

export const PAGE_SIZE = 9
export const RELATED_COUNT = 3

const todayUtc = (now) => now.toISOString().slice(0, 10)

/** Files that are posts: *.md, not starting with "_" (templates and notes) or "." */
export function listPostFiles(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => /\.md$/i.test(f) && !f.startsWith('_') && !f.startsWith('.')).sort()
}

/**
 * Parse and validate every post. Throws ONE BlogError that lists every problem in every file, so a writer fixes them in one go.
 * @returns {{ posts: object[], warnings: string[] }}  posts are validated but not yet rendered
 */
export function loadPosts(dir) {
  const errors = []
  const warnings = []
  const posts = []
  for (const file of listPostFiles(dir)) {
    let parsed
    try { parsed = splitFrontMatter(readFileSync(join(dir, file), 'utf8'), file) } catch (e) {
      if (e instanceof BlogError) { errors.push(...e.problems); continue }
      throw e
    }
    const v = validatePost(file, parsed.data, parsed.body)
    errors.push(...v.errors)
    if (!v.post?.draft) warnings.push(...v.warnings) // a draft is work in progress: its style hints are not worth printing yet
    if (v.post) posts.push(v.post)
  }

  const bySlug = new Map()
  for (const p of posts) {
    const other = bySlug.get(p.slug)
    if (other) errors.push(`${p.file}: slug "${p.slug}" is already used by ${other.file}. Two posts cannot share an address.`)
    else bySlug.set(p.slug, p)
  }
  // One category, one name: "Skincare Tips" and "skincare tips" are the same page, so the spelling must agree.
  const names = new Map()
  for (const p of posts) {
    const known = names.get(p.categorySlug)
    if (known && known.name !== p.category) warnings.push(`${p.file}: category "${p.category}" is spelled "${known.name}" in ${known.file}. The first spelling is used on the site.`)
    else if (!known) names.set(p.categorySlug, { name: p.category, file: p.file })
  }
  if (errors.length) throw new BlogError(errors)
  return { posts, warnings }
}

/**
 * Render every post's markdown and build the site structure.
 * @param posts   from loadPosts
 * @param ctx     { now: Date, deliveryBase, imageMode, productSlugs?: Set<string> }
 */
export function buildBlogModel(posts, ctx) {
  const today = todayUtc(ctx.now)
  const published = posts.filter((p) => !p.draft && p.date <= today)
  const held = posts.filter((p) => !p.draft && p.date > today)
  const drafts = posts.filter((p) => p.draft)
  const postSlugs = new Set(published.map((p) => p.slug))

  const errors = []
  const warnings = []
  const rendered = published.map((p) => {
    const r = renderMarkdown(p.body, { file: p.file, deliveryBase: ctx.deliveryBase, imageMode: ctx.imageMode, productSlugs: ctx.productSlugs, postSlugs })
    errors.push(...r.errors)
    warnings.push(...r.warnings)
    return { ...p, html: r.html, headings: r.headings, words: r.words, minutes: r.minutes }
  })
  if (errors.length) throw new BlogError(errors)

  const byNewest = (a, b) => (a.date === b.date ? (a.slug < b.slug ? -1 : 1) : a.date < b.date ? 1 : -1)
  rendered.sort(byNewest)
  const listed = rendered.filter((p) => !p.noindex)

  // Categories: the first spelling met (newest post first) names the page.
  const cats = new Map()
  for (const p of listed) {
    if (!cats.has(p.categorySlug)) cats.set(p.categorySlug, { name: p.category, slug: p.categorySlug, posts: [] })
    cats.get(p.categorySlug).posts.push(p)
  }
  const categories = [...cats.values()].sort((a, b) => (a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1))
  for (const p of rendered) p.categoryName = cats.get(p.categorySlug)?.name ?? p.category

  const pages = []
  for (let i = 0; i < listed.length; i += PAGE_SIZE) pages.push(listed.slice(i, i + PAGE_SIZE))

  function related(post) {
    const tagSet = new Set(post.tags.map((t) => t.toLowerCase()))
    const score = (p) => (p.categorySlug === post.categorySlug ? 3 : 0) + p.tags.filter((t) => tagSet.has(t.toLowerCase())).length
    const others = listed.filter((p) => p.slug !== post.slug)
    const ranked = others.map((p) => ({ p, s: score(p) })).sort((a, b) => b.s - a.s || byNewest(a.p, b.p))
    return ranked.slice(0, RELATED_COUNT).map((x) => x.p) // related first, then the newest: a post is never a dead end
  }

  return { posts: rendered, listed, categories, pages, related, held, drafts, warnings, bySlug: new Map(rendered.map((p) => [p.slug, p])) }
}
