// Composes the whole blog from the frame (dodumodu_site/blog/index.html, built to dist/blog/frame.html) and the validated posts.
// Static: the result is a { path -> bytes } map written to public-assets and served by Cloudflare before the Worker runs, so a post
// costs no Worker time at all. No JavaScript is shipped on any blog page.
import { createHash } from 'node:crypto'
import { absoluteUrl } from './render-core.mjs'
import { renderHeader, renderFooter, renderIndexMain, renderCategoryMain, renderPostMain, coverSources, postPath, categoryPath, pagePath } from './blog/sections.mjs'
import { pageHead, postJsonLd, listJsonLd, rssXml, sitemapEntries, BLOG_TITLE, BLOG_DESCRIPTION, SITE_NAME } from './blog/head.mjs'

const sha256b64 = (s) => createHash('sha256').update(s).digest('base64')

/** The blog's Content-Security-Policy (as a <meta>: the header adds only frame-ancestors, like the product pages). No script at all. */
export function blogCsp({ styleHash, imageOrigins = [] }) {
  return [
    "default-src 'none'",
    `style-src 'sha256-${styleHash}'`,
    `img-src 'self' data:${imageOrigins.length ? ' ' + imageOrigins.join(' ') : ''}`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join('; ')
}

const FORBIDDEN_ELEMENTS = /^(form|input|select|textarea|iframe|object|embed|dialog|button)$/i

/**
 * The finished page is checked as a whole. STRUCTURE only: element names and attribute names, never ids, classes or text, because
 * all of those can legitimately come from a post (a heading "Order of application" gets the id "order-of-application").
 */
export function assertBlogStructure(html, where) {
  for (const s of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (!/\stype="application\/ld\+json"/.test(s[1]) || /\ssrc=/.test(s[1])) throw new Error(`${where}: a blog page may carry no script (only JSON-LD data)`)
  }
  for (const tag of html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    const [, name, attrs] = tag
    if (FORBIDDEN_ELEMENTS.test(name)) throw new Error(`${where}: a blog page must not contain <${name}>`)
    for (const a of attrs.matchAll(/([^\s"'=<>\/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g)) {
      const attr = a[1].toLowerCase()
      if (attr === 'style') throw new Error(`${where}: a style="" attribute is not allowed (the CSP allows only the hashed sheet)`)
      if (/^on[a-z]/.test(attr)) throw new Error(`${where}: an inline event handler is not allowed`)
    }
  }
}

function imageOriginsOf(html) {
  const origins = new Set()
  for (const tag of html.matchAll(/<img\b[^>]*>/g)) {
    for (const attr of tag[0].matchAll(/\s(?:src|srcset)="([^"]*)"/g)) {
      for (const candidate of attr[1].split(',')) {
        const url = candidate.trim().split(/\s+/)[0]
        if (/^https?:\/\//i.test(url)) { try { origins.add(new URL(url).origin) } catch { /* not a URL: ignored */ } }
      }
    }
  }
  return [...origins]
}

/**
 * @param frame   dist/blog/frame.html (tokens in place)
 * @param model   from buildBlogModel (rendered posts, categories, pages, related)
 * @param opts    { css, sprite, siteUrl, deliveryBase, imageMode, productItems?: Map<slug, homeItem>, copyright?, hasShop? }
 * @returns { files: Record<string, string>, entries: {path, lastmod}[], counts }
 */
export function renderBlog(frame, model, opts) {
  const { css, sprite, siteUrl = '', deliveryBase = '/media', imageMode = 'transform', productItems = new Map(), copyright = '', hasShop = false } = opts
  if (!model.listed.length) return { files: {}, entries: [], counts: { posts: 0, pages: 0, categories: 0 } }
  const ctx = { deliveryBase, imageMode, siteUrl, productItems, copyright, hasShop, current: 'blog' }
  const abs = (path) => absoluteUrl(path, siteUrl) || path
  const styleHash = sha256b64(css)
  const files = {}

  function assemble(path, { head, main }) {
    const header = renderHeader(ctx)
    const footer = renderFooter(ctx)
    const csp = `<meta http-equiv="Content-Security-Policy" content="${blogCsp({ styleHash, imageOrigins: imageOriginsOf(header + main + footer) })}">`
    const values = { BLOG_HEAD: csp + head, SPRITE: sprite, BLOG_HEADER: header, BLOG_MAIN: main, BLOG_FOOTER: footer }
    // One pass over the FRAME: whatever a post says is never scanned for tokens.
    let html = frame.replace(/<link rel="stylesheet" href="[^"]+">/, () => `<style>${css}</style>`)
    html = html.replace(/\{\{([A-Z_]+)\}\}/g, (all, name) => {
      if (!(name in values)) throw new Error(`blog frame has an unknown token ${all}`)
      return values[name]
    })
    assertBlogStructure(html, path)
    const file = `${path.replace(/^\//, '')}index.html`
    if (files[file] !== undefined) throw new Error(`blog: two pages want ${file}`)
    files[file] = html
  }

  // ---- index (page 1 is /blog/, the rest /blog/page/N/) ----
  const total = model.pages.length
  model.pages.forEach((_, i) => {
    const n = i + 1
    const path = pagePath(n)
    const title = n === 1 ? `Skincare guides and advice | ${BLOG_TITLE}` : `Articles, page ${n} | ${BLOG_TITLE}`
    assemble(path, {
      head: pageHead({
        title, description: BLOG_DESCRIPTION, path, siteUrl,
        prev: n > 1 ? pagePath(n - 1) : null, next: n < total ? pagePath(n + 1) : null,
        image: coverUrl(model.pages[i][0], 'feat'),
        jsonld: listJsonLd(BLOG_TITLE, BLOG_DESCRIPTION, path, model.pages[i], { siteUrl, crumbs: n === 1 ? [['Home', '/'], ['Blog', '/blog/']] : [['Home', '/'], ['Blog', '/blog/'], [`Page ${n}`, path]] }),
      }),
      main: renderIndexMain(model, n, ctx),
    })
  })

  // ---- categories ----
  for (const c of model.categories) {
    const path = categoryPath(c.slug)
    const description = `Read ${c.posts.length} ${c.posts.length === 1 ? 'article' : 'articles'} about ${c.name} from the DODUMODU team.`
    assemble(path, {
      head: pageHead({
        title: `${c.name} articles | ${BLOG_TITLE}`, description, path, siteUrl, image: coverUrl(c.posts[0], 'feat'),
        jsonld: listJsonLd(`${c.name} articles`, description, path, c.posts, { siteUrl, crumbs: [['Home', '/'], ['Blog', '/blog/'], [c.name, path]] }),
      }),
      main: renderCategoryMain(model, c, ctx),
    })
  }

  // ---- posts (listed and unlisted alike: a noindex post still has its page) ----
  for (const p of model.posts) {
    const path = postPath(p.slug)
    const base = p.seoTitle ?? p.title
    const title = base.length > 60 ? base : `${base} | ${SITE_NAME}`
    const image = coverUrl(p, 'post')
    assemble(path, {
      head: pageHead({
        title, description: p.description, path, siteUrl, image, canonical: p.canonical, noindex: p.noindex,
        article: { date: p.date, updated: p.updated && p.updated !== p.date ? p.updated : null, category: p.categoryName ?? p.category, tags: p.tags, author: p.author },
        jsonld: postJsonLd(p, { siteUrl, image }),
      }),
      main: renderPostMain(p, model, ctx),
    })
  }

  function coverUrl(post, kind) {
    if (!post) return ''
    const s = coverSources(post, kind, ctx)
    return s ? abs(s.src) : ''
  }

  files['blog/rss.xml'] = rssXml(model.listed, siteUrl)
  return {
    files,
    entries: sitemapEntries(model),
    counts: { posts: model.posts.length, pages: total, categories: model.categories.length },
  }
}
