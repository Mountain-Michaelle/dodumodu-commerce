// A blog post is one markdown file: a YAML front-matter block, then the article. This module turns the file into a validated post.
//
// Content authors are people writing for search, not developers, so the rules are strict and the messages are plain:
//  - every problem in a file is reported at once, with the file name and the field, never one error per build;
//  - what is only "worth fixing" (a long title, a short description) is a WARNING that is printed but does not stop a deploy,
//    and what would publish a broken page (no description, no alt text, a bad date, an unknown field) is an ERROR that does.
import YAML from 'yaml'

export const BLOG_DEFAULT_AUTHOR = 'The DODUMODU team'

// The only fields a post may have. An unknown field is almost always a typo ("discription:") that would silently do nothing.
const FIELDS = new Set(['title', 'seoTitle', 'description', 'date', 'updated', 'author', 'category', 'tags', 'cover', 'coverAlt', 'products', 'slug', 'draft', 'noindex', 'canonical'])

// Addresses a post may not take: blog sections, the feed, and the A/B page variants the static-asset header rules would also match.
const RESERVED_SLUGS = new Set(['page', 'category', 'rss', 'rss.xml', 'feed', 'fast', 'avif', 'lean'])
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const MEDIA_KEY = /^[A-Za-z0-9][A-Za-z0-9/_.\-]*$/

export class BlogError extends Error {
  constructor(problems) {
    super(problems.join('\n'))
    this.name = 'BlogError'
    this.problems = problems
  }
}

export function slugify(text) {
  return String(text)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // accents: "crème" -> "creme"
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** "2026-12-09-how-to-layer.md" and "how-to-layer.md" both become "how-to-layer". */
export function slugFromFile(file) {
  return file.replace(/\.md$/i, '').replace(/^\d{4}-\d{2}-\d{2}-/, '')
}

export function splitFrontMatter(source, file) {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const m = text.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/)
  if (!m) throw new BlogError([`${file}: the file must start with a front-matter block between two "---" lines (title, description, date, category...). See blog/README.md.`])
  let data
  try {
    data = YAML.parse(m[1])
  } catch (e) {
    const where = e.linePos?.[0]?.line ? ` (line ${e.linePos[0].line} of the front matter)` : ''
    throw new BlogError([`${file}: the front matter is not valid YAML${where}: ${String(e.message).split('\n')[0]}. Tip: put quotes around any value that contains a colon.`])
  }
  if (data == null || typeof data !== 'object' || Array.isArray(data)) throw new BlogError([`${file}: the front matter must be "key: value" lines.`])
  return { data, body: text.slice(m[0].length) }
}

const asDate = (v) => (v instanceof Date && !Number.isNaN(v.getTime()) ? v.toISOString().slice(0, 10) : typeof v === 'string' ? v.trim() : v)
const validDate = (s) => typeof s === 'string' && DATE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

/**
 * @returns {{ post: object|null, errors: string[], warnings: string[] }}
 */
export function validatePost(file, data, body) {
  const errors = []
  const warnings = []
  const err = (field, msg) => errors.push(`${file}: ${field}: ${msg}`)
  const warn = (field, msg) => warnings.push(`${file}: ${field}: ${msg}`)

  for (const key of Object.keys(data)) if (!FIELDS.has(key)) err(key, `unknown field. Allowed: ${[...FIELDS].join(', ')}.`)

  const str = (key) => (typeof data[key] === 'string' ? data[key].trim() : data[key])

  const title = str('title')
  if (typeof title !== 'string' || !title) err('title', 'required.')
  else {
    if (title.length < 10) err('title', `too short (${title.length} characters): write a real headline.`)
    if (title.length > 120) err('title', `too long (${title.length} characters, 120 at most).`)
    else if (title.length > 65) warn('title', `${title.length} characters: search results usually cut a title near 60. Use "seoTitle" for a shorter search title.`)
  }

  const seoTitle = str('seoTitle')
  if (seoTitle !== undefined && (typeof seoTitle !== 'string' || !seoTitle)) err('seoTitle', 'must be text.')
  else if (typeof seoTitle === 'string' && seoTitle.length > 70) warn('seoTitle', `${seoTitle.length} characters: aim for 60 or fewer.`)

  const description = str('description')
  if (typeof description !== 'string' || !description) err('description', 'required: it is the text under your link in search results.')
  else {
    if (description.length < 50) err('description', `too short (${description.length} characters, at least 50): write a real sentence.`)
    else if (description.length > 300) err('description', `too long (${description.length} characters, 300 at most).`)
    else if (description.length < 110 || description.length > 165) warn('description', `${description.length} characters: 110 to 160 reads best in search results.`)
  }

  const date = asDate(data.date)
  if (!validDate(date)) err('date', 'required, as YYYY-MM-DD (for example 2026-12-09).')
  const updated = data.updated === undefined ? undefined : asDate(data.updated)
  if (updated !== undefined) {
    if (!validDate(updated)) err('updated', 'must be YYYY-MM-DD.')
    else if (validDate(date) && updated < date) err('updated', 'is earlier than "date".')
  }

  let author = str('author')
  if (author === undefined) author = BLOG_DEFAULT_AUTHOR
  else if (typeof author !== 'string' || !author) err('author', 'must be a name.')

  const category = str('category')
  if (typeof category !== 'string' || !category) err('category', 'required: one category, such as "Skincare Tips". It becomes a page of its own.')
  else if (!slugify(category)) err('category', 'must contain letters or numbers.')
  else if (category.length > 40) err('category', 'too long (40 characters at most).')

  let tags = data.tags ?? []
  if (typeof tags === 'string') tags = tags.split(',').map((t) => t.trim()).filter(Boolean)
  if (!Array.isArray(tags) || tags.some((t) => typeof t !== 'string' || !t.trim())) { err('tags', 'must be a list of words, e.g. tags: [vitamin c, serum].'); tags = [] }
  tags = [...new Set(tags.map((t) => t.trim()))]
  if (tags.length > 8) err('tags', `${tags.length} tags: use 8 or fewer.`)

  const cover = str('cover')
  const coverAlt = str('coverAlt')
  if (cover !== undefined) {
    if (typeof cover !== 'string' || !(MEDIA_KEY.test(cover) || /^https:\/\/[^\s"'<>]+$/.test(cover))) err('cover', 'must be an uploaded image key (as shown in the admin Media library, e.g. uploads/abc.jpg) or an https:// address.')
    if (typeof coverAlt !== 'string' || !coverAlt) err('coverAlt', 'required when there is a cover image: describe it in a sentence (this is read aloud and indexed).')
    else if (coverAlt.length > 160) warn('coverAlt', `${coverAlt.length} characters: describe the image in about 125 or fewer.`)
  } else if (coverAlt !== undefined) warn('coverAlt', 'is set but there is no "cover" image.')

  let products = data.products ?? []
  if (!Array.isArray(products) || products.some((p) => typeof p !== 'string' || !SLUG.test(p))) { err('products', 'must be a list of product slugs, e.g. products: [glow-serum].'); products = [] }

  const slug = data.slug === undefined ? slugFromFile(file) : data.slug
  if (typeof slug !== 'string' || !SLUG.test(slug)) err('slug', `"${slug}" is not a valid web address part: use lower-case letters, numbers and single hyphens (from the file name, or set "slug").`)
  else if (RESERVED_SLUGS.has(slug)) err('slug', `"${slug}" is reserved (it would collide with a blog page or a site feature).`)

  const draft = data.draft ?? false
  if (typeof draft !== 'boolean') err('draft', 'must be true or false.')
  const noindex = data.noindex ?? false
  if (typeof noindex !== 'boolean') err('noindex', 'must be true or false.')
  const canonical = str('canonical')
  if (canonical !== undefined && !(typeof canonical === 'string' && /^https:\/\/[^\s"'<>]+$/.test(canonical))) err('canonical', 'must be a full https:// address.')

  if (typeof body !== 'string' || !body.trim()) err('body', 'the article is empty.')
  else if (body.trim().split(/\s+/).length < 150) warn('body', `only ${body.trim().split(/\s+/).length} words: pages under about 300 words rarely rank.`)

  if (errors.length) return { post: null, errors, warnings }
  return {
    post: {
      file,
      slug,
      title,
      seoTitle: seoTitle ?? null,
      description,
      date,
      updated: updated ?? null,
      author,
      category,
      categorySlug: slugify(category),
      tags,
      cover: cover ?? null,
      coverAlt: coverAlt ?? '',
      products,
      draft,
      noindex,
      canonical: canonical ?? null,
      body,
    },
    errors,
    warnings,
  }
}
