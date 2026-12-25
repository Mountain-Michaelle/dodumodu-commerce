// Composes the whole blog from the frame (dodumodu_site/blog/index.html, built to dist/blog/frame.html) and the validated posts.
// Static: the result is a { path -> bytes } map written to public-assets and served by Cloudflare before the Worker runs, so a post
// costs no Worker time at all. An article page ships no JavaScript. The archive's index pages ship ONE small script (the search box), and
// work without it.
import { createHash } from 'node:crypto'
import { absoluteUrl } from './render-core.mjs'
import { shareImage } from './share-image.mjs'
import { renderHeader, renderFooter, renderIndexMain, renderCategoryMain, renderPostMain, coverSources, postPath, categoryPath, pagePath } from './blog/sections.mjs'
import { pageHead, postJsonLd, listJsonLd, rssXml, sitemapEntries, searchIndexJson, BLOG_TITLE, BLOG_DESCRIPTION, SITE_NAME } from './blog/head.mjs'

const sha256b64 = (s) => createHash('sha256').update(s).digest('base64')

/** The blog's Content-Security-Policy (as a <meta>: the header adds only frame-ancestors, like the product pages). No script at all. */
export function blogCsp({ styleHash, imageOrigins = [], search = false, video = [] }) {
  return [
    "default-src 'none'",
    `style-src 'sha256-${styleHash}'`,
    // The search box: its own script and its own index file, nothing else, and a form that can only go back to this site.
    ...(search || video.length ? ["script-src 'self'"] : []),
    ...(search ? ["connect-src 'self'"] : []),
    // Video: the player script is ours; the player itself is the provider's own frame, and only the providers this page uses.
    ...(video.length ? [`frame-src ${video.map((p) => VIDEO_FRAME_ORIGINS[p]).join(' ')}`] : []),
    `img-src 'self' data:${imageOrigins.length ? ' ' + imageOrigins.join(' ') : ''}`,
    "base-uri 'none'",
    `form-action ${search ? "'self'" : "'none'"}`,
    "object-src 'none'",
  ].join('; ')
}

// Where each video provider's player lives (what a page may frame). Keep in step with scripts/blog/videoProviders.js.
const VIDEO_FRAME_ORIGINS = { youtube: 'https://www.youtube-nocookie.com', vimeo: 'https://player.vimeo.com' }
const videoProvidersIn = (html) => [...new Set([...html.matchAll(/\sdata-video="(youtube|vimeo):/g)].map((m) => m[1]))]

const FORBIDDEN_ELEMENTS = /^(form|input|select|textarea|iframe|object|embed|dialog|button)$/i
const SEARCH_ELEMENTS = /^(form|input|button)$/i
const SEARCH_SCRIPT = /^\/blogsearch\.[a-f0-9]{8}\.min\.js$/
const VIDEO_SCRIPT = /^\/blogvideo\.[a-f0-9]{8}\.min\.js$/

/**
 * The finished page is checked as a whole. STRUCTURE only: element names and attribute names, never ids, classes or text, because
 * all of those can legitimately come from a post (a heading "Order of application" gets the id "order-of-application").
 */
export function assertBlogStructure(html, where, { search = false, video = false } = {}) {
  let searchScripts = 0
  let videoScripts = 0
  for (const s of html.matchAll(/<script\b([^>]*)>/gi)) {
    if (/\stype="application\/ld\+json"/.test(s[1]) && !/\ssrc=/.test(s[1])) continue
    // The archive's search script: exactly one, deferred, and only the hashed file this build produced.
    const src = /\ssrc="([^"]*)"/.exec(s[1])?.[1] ?? ''
    if (search && SEARCH_SCRIPT.test(src) && ++searchScripts === 1) continue
    if (video && VIDEO_SCRIPT.test(src) && ++videoScripts === 1) continue
    throw new Error(`${where}: a blog page may carry no script (only JSON-LD data${search ? ', the search script' : ''}${video ? ', the video script' : ''})`)
  }
  for (const tag of html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    const [, name, attrs] = tag
    if (FORBIDDEN_ELEMENTS.test(name) && !(search && SEARCH_ELEMENTS.test(name))) throw new Error(`${where}: a blog page must not contain <${name}>`)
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
  const { searchJs = '', videoJs = '', css, sprite, siteUrl = '', deliveryBase = '/media', imageMode = 'transform', productItems = new Map(), copyright = '', hasShop = false } = opts
  if (!model.listed.length) return { files: {}, entries: [], counts: { posts: 0, pages: 0, categories: 0 } }
  const fallbackKey = [...productItems.values()].map((i) => i && i.image && i.image.key).find(Boolean) || ''
  const ctx = { deliveryBase, imageMode, siteUrl, productItems, copyright, hasShop, current: 'blog' }
  const abs = (path) => absoluteUrl(path, siteUrl) || path
  const files = {}

  function assemble(path, { head, main, search = false, extraCss = '' }) {
    const pageCss = extraCss ? `${css}\n${extraCss}` : css
    const styleHash = sha256b64(pageCss)
    const header = renderHeader(ctx)
    const footer = renderFooter(ctx)
    const videoProviders = videoJs ? videoProvidersIn(main) : [] // only an article that has a video loads the player script
    const csp = `<meta http-equiv="Content-Security-Policy" content="${blogCsp({ styleHash, imageOrigins: imageOriginsOf(header + main + footer), search, video: videoProviders })}">`
    const scripts = (search ? `<script src="/${searchJs}" defer></script>` : '') + (videoProviders.length ? `<script src="/${videoJs}" defer></script>` : '')
    const values = { BLOG_HEAD: csp + head, SPRITE: sprite, BLOG_HEADER: header, BLOG_MAIN: main, BLOG_FOOTER: footer, BLOG_SCRIPT: scripts }
    // One pass over the FRAME: whatever a post says is never scanned for tokens.
    let html = frame.replace(/<link rel="stylesheet" href="[^"]+">/, () => `<style>${pageCss}</style>`)
    html = html.replace(/\{\{([A-Z_]+)\}\}/g, (all, name) => {
      if (!(name in values)) throw new Error(`blog frame has an unknown token ${all}`)
      return values[name]
    })
    assertBlogStructure(html, path, { search, video: videoProviders.length > 0 })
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
        title, description: n === 1 ? BLOG_DESCRIPTION : `Page ${n} of ${total}: ${BLOG_DESCRIPTION}`, path, siteUrl,
        prev: n > 1 ? pagePath(n - 1) : null, next: n < total ? pagePath(n + 1) : null,
        image: coverUrl(model.pages[i][0], 'feat'), share: shareFor(model.pages[i][0]),
        jsonld: listJsonLd(BLOG_TITLE, BLOG_DESCRIPTION, path, model.pages[i], { siteUrl, crumbs: n === 1 ? [['Home', '/'], ['Blog', '/blog/']] : [['Home', '/'], ['Blog', '/blog/'], [`Page ${n}`, path]] }),
      }),
      main: renderIndexMain(model, n, ctx),
      search: Boolean(searchJs),
    })
  })

  // ---- categories ----
  for (const c of model.categories) {
    const path = categoryPath(c.slug)
    const description = `Read ${c.posts.length} ${c.posts.length === 1 ? 'article' : 'articles'} about ${c.name} from the ${SITE_NAME} team.`
    assemble(path, {
      head: pageHead({
        title: `${c.name} articles | ${BLOG_TITLE}`, description, path, siteUrl, image: coverUrl(c.posts[0], 'feat'), share: shareFor(c.posts[0]),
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
        title, description: p.description, path, siteUrl, image, share: shareFor(p), canonical: p.canonical, noindex: p.noindex,
        article: { date: p.publishedIso, updated: p.updatedIso !== p.publishedIso ? p.updatedIso : null, category: p.categoryName ?? p.category, tags: p.tags, author: p.author },
        jsonld: postJsonLd({ ...p, videos: (p.videos || []).map((v) => ({ ...v, thumbUrl: coverUrl({ cover: v.thumbKey }, 'post') })) }, { siteUrl, image }),
      }),
      main: renderPostMain(p, model, ctx),
      extraCss: p.css,
    })
  }

  // What a link preview shows: the post's own cover as a 1200x630 JPEG card; a post or page without one borrows the first product photo,
  // so a shared link is never a bare grey box.
  function shareFor(post) {
    const opts = { deliveryBase, imageMode, siteUrl }
    const own = post && post.cover ? shareImage(post.cover, opts) : null
    if (own) return { image: own, alt: post.coverAlt || post.title || '' }
    const fb = fallbackKey ? shareImage(fallbackKey, opts) : null
    return fb ? { image: fb, alt: SITE_NAME } : null
  }
  function coverUrl(post, kind) {
    if (!post) return ''
    const s = coverSources(post, kind, ctx)
    return s ? abs(s.src) : ''
  }

  files['blog/rss.xml'] = rssXml(model.listed, siteUrl)
  files['blog/search.json'] = searchIndexJson(model.listed)
  if (searchJs) files[searchJs] = opts.searchJsSource ?? ''
  if (videoJs) files[videoJs] = opts.videoJsSource ?? ''
  return {
    files,
    entries: sitemapEntries(model),
    counts: { posts: model.posts.length, pages: total, categories: model.categories.length },
  }
}
