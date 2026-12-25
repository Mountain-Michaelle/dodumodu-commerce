// One function per blog module; each returns an HTML string. Every dynamic value is escaped here. There is no script, no form and no
// inline style anywhere in what these return.
import { escapeHtml, escapeHtmlAttr, escapeUrl } from '../render-core.mjs'
import { icon, iconSprite } from './icons.mjs'
import { imageUrl, srcsetFor, DEFAULT_QUALITY } from '../../../dodumodu_site/shared/scripts/imageUrls.js'
import { renderProductCard } from '../home/sections.mjs'
import { SITE_NAME } from '../site-name.mjs'

const LOGO = (cls, w, h) => `<svg class="${cls}" viewBox="1 -16 2142 504" width="${w}" height="${h}" aria-hidden="true" focusable="false"><use href="#dm-logo"/></svg>`
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

/** "2026-12-09" -> "9 December 2026". Fixed English names: the output never depends on the machine's locale. */
export const longDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}` }

export const postPath = (slug) => `/blog/${slug}/`
export const categoryPath = (slug) => `/blog/category/${slug}/`
export const pagePath = (n) => (n <= 1 ? '/blog/' : `/blog/page/${n}/`)

// ---- cover images ------------------------------------------------------------------------------------------------------------
// A cover is either an uploaded image (served through the same responsive pipeline as the product photos) or a full https address.
const COVER = {
  card: { slot: 'gallery', width: 640, sizes: '(max-width: 639px) 100vw, (max-width: 1023px) 50vw, 360px' },
  feat: { slot: 'hero', width: 768, sizes: '(max-width: 639px) 100vw, 600px' },
  post: { slot: 'hero', width: 1200, sizes: '(max-width: 1000px) 100vw, 1000px' },
}

export function coverSources(post, kind, { deliveryBase, imageMode }) {
  if (!post.cover) return null
  if (/^https:\/\//i.test(post.cover)) return { src: post.cover, srcset: '', sizes: '' }
  const { slot, width, sizes } = COVER[kind]
  const opts = { key: post.cover, slot, mode: imageMode, deliveryBase }
  const src = imageUrl({ ...opts, width, quality: DEFAULT_QUALITY[slot] })
  if (!src) return null
  return { src, srcset: srcsetFor(opts), sizes }
}

export function coverImg(post, kind, ctx, { eager = false } = {}) {
  const s = coverSources(post, kind, ctx)
  if (!s) return ''
  return `<img src="${escapeUrl(s.src)}"${s.srcset ? ` srcset="${escapeHtmlAttr(s.srcset)}" sizes="${s.sizes}"` : ''} alt="${escapeHtmlAttr(post.coverAlt)}"${eager ? ' fetchpriority="high" decoding="async"' : ' loading="lazy" decoding="async"'}>`
}

// ---- header and footer ---------------------------------------------------------------------------------------------------------
export function renderHeader(ctx) {
  const links = []
  if (ctx.hasShop) links.push(['/#products', 'Shop'])
  links.push(['/blog/', 'Blog', ctx.current === 'blog'])
  const nav = `<nav class="nav" aria-label="Main"><ul>${links.map(([href, label, here]) => `<li><a href="${href}"${here ? ' aria-current="page"' : ''}>${label}</a></li>`).join('')}</ul></nav>`
  const cta = ctx.hasShop ? '<a class="btn btn-primary btn-sm" href="/#products">Shop now</a>' : ''
  return `<header class="hd"><div class="wrap hd-in"><a class="logo" href="/" aria-label="DODUMODU home">${LOGO('dm', 144, 34)}</a>${nav}${cta}</div></header>`
}

export function renderFooter(ctx) {
  const links = [['/', 'Home']]
  if (ctx.hasShop) links.push(['/#products', 'Shop'])
  links.push(['/blog/', 'Blog'], ['/blog/rss.xml', 'RSS feed'])
  return `<footer class="ft"><div class="wrap"><div class="ft-in"><a class="ft-brand" href="/" aria-label="DODUMODU home">${LOGO('dm', 128, 30)}</a><nav aria-label="Footer"><ul>${links.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ul></nav></div><p>${escapeHtml(ctx.copyright || '\u00a9 DODUMODU')}</p></div></footer>`
}

// ---- cards ------------------------------------------------------------------------------------------------------------------------
export function renderPostCard(post, ctx, { level = 2, kind = 'card', eager = false } = {}) {
  const img = coverImg(post, kind, ctx, { eager })
  const media = img || `<span class="pcard-ph" aria-hidden="true">${escapeHtml(post.title.charAt(0).toUpperCase())}</span>`
  const h = `h${level}`
  return `<a class="pcard" href="${postPath(post.slug)}"><span class="pcard-media">${media}</span><span class="pcard-body"><span class="kicker">${escapeHtml(post.categoryName ?? post.category)}</span><${h}>${escapeHtml(post.title)}</${h}><span class="pcard-ex">${escapeHtml(post.excerpt)}</span><span class="meta"><time datetime="${post.date}">${longDate(post.date)}</time> &middot; ${post.minutes} min read</span></span></a>`
}

const cardItem = (post, ctx, opts) => `<li>${renderPostCard(post, ctx, opts)}</li>`

// ---- pagination ------------------------------------------------------------------------------------------------------------------
function pageWindow(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  const set = new Set([1, total, current - 1, current, current + 1])
  const out = []
  for (let n = 1; n <= total; n += 1) if (set.has(n) && n >= 1 && n <= total) out.push(n)
  const withGaps = []
  out.forEach((n, i) => { if (i && n - out[i - 1] > 1) withGaps.push(0); withGaps.push(n) })
  return withGaps
}

export function renderPager(current, total) {
  if (total <= 1) return ''
  const items = []
  if (current > 1) items.push(`<a href="${pagePath(current - 1)}" rel="prev" aria-label="Previous page">&larr; Newer</a>`)
  for (const n of pageWindow(current, total)) {
    if (n === 0) items.push('<span class="gap" aria-hidden="true">&hellip;</span>')
    else if (n === current) items.push(`<span aria-current="page" aria-label="Page ${n}, current page">${n}</span>`)
    else items.push(`<a href="${pagePath(n)}" aria-label="Page ${n}">${n}</a>`)
  }
  if (current < total) items.push(`<a href="${pagePath(current + 1)}" rel="next" aria-label="Next page">Older &rarr;</a>`)
  return `<nav class="pager" aria-label="Pagination">${items.join('')}</nav>`
}

// ---- category chips -----------------------------------------------------------------------------------------------------------------
function renderChips(model, activeSlug) {
  if (model.categories.length < 2) return ''
  const chip = (href, label, on) => `<a href="${href}"${on ? ' aria-current="page"' : ''}>${escapeHtml(label)}</a>`
  return `<nav class="chips" aria-label="Categories">${chip('/blog/', 'All articles', !activeSlug)}${model.categories.map((c) => chip(categoryPath(c.slug), c.name, c.slug === activeSlug)).join('')}</nav>`
}

// ---- index and category pages --------------------------------------------------------------------------------------------------------
export function renderIndexMain(model, pageNumber, ctx) {
  const posts = model.pages[pageNumber - 1]
  const first = pageNumber === 1
  const featured = first ? posts[0] : null
  const rest = first ? posts.slice(1) : posts
  const heading = first
    ? `<p class="eyebrow">Journal</p><h1>The ${SITE_NAME} journal</h1><p>Skincare guides, ingredient explainers and advice from the ${SITE_NAME} team.</p>`
    : `<p class="eyebrow">Journal</p><h1>All articles, page ${pageNumber}</h1><p>Skincare guides, ingredient explainers and advice from the ${SITE_NAME} team.</p>`
  const feat = featured ? `<section class="feat" aria-label="Latest article">${renderPostCard(featured, ctx, { level: 2, kind: 'feat', eager: true })}</section>` : ''
  const grid = rest.length ? `<section class="wrap" aria-label="Articles"><ul class="pgrid" role="list">${rest.map((p) => cardItem(p, ctx)).join('')}</ul></section>` : ''
  return `<section class="bh"><div class="wrap">${heading}${renderSearch()}${renderChips(model, null)}</div></section>${renderResults()}<div data-blog-browse>${feat}${grid}<div class="wrap">${renderPager(pageNumber, model.pages.length)}</div></div><div class="back"></div>`
}

// ---- search (the archive's only script; see dodumodu_site/shared/scripts/blogSearch.js). Without it the form reloads /blog/ and the full
// paginated list below is the way to browse. ----
function renderSearch() {
  return '<form class="bsearch" role="search" action="/blog/" method="get" data-blog-search><label class="visually-hidden" for="bq">Search articles</label><input id="bq" name="q" type="search" placeholder="Search articles" autocomplete="off" enterkeyhint="search" maxlength="80"><button class="btn btn-primary btn-sm" type="submit">Search</button></form>'
}
function renderResults() {
  return '<section class="wrap bresults" data-blog-results aria-label="Search results" hidden><p class="bstatus" data-blog-status role="status" aria-live="polite"></p><ul class="pgrid" role="list" data-blog-list></ul></section>'
}

export function renderCategoryMain(model, category, ctx) {
  const heading = `<p class="eyebrow">Category</p><h1>${escapeHtml(category.name)}</h1><p>${category.posts.length} ${category.posts.length === 1 ? 'article' : 'articles'} in ${escapeHtml(category.name)}.</p>`
  return `<section class="bh"><div class="wrap">${heading}${renderChips(model, category.slug)}</div></section><section class="wrap" aria-label="Articles"><ul class="pgrid" role="list">${category.posts.map((p) => cardItem(p, ctx)).join('')}</ul></section><div class="back"></div>`
}

// ---- a post -----------------------------------------------------------------------------------------------------------------------------
function renderToc(post) {
  const h2 = post.headings.filter((h) => h.level === 2)
  if (h2.length < 3) return ''
  return `<nav class="toc" aria-label="Contents"><p>On this page</p><ol>${h2.map((h) => `<li><a href="#${escapeHtmlAttr(h.id)}">${escapeHtml(h.text)}</a></li>`).join('')}</ol></nav>`
}

/** The contextual call to action: one product, in the article's own words, linking to its page. Plain link: these pages carry no script. */
function renderCta(post, ctx) {
  if (!post.cta) return ''
  const item = ctx.productItems?.get(post.cta.productSlug)
  if (!item) return ''
  const text = post.cta.text || `See ${item.name}`
  return `<aside class="cta" aria-label="Related product"><p class="cta-t">${escapeHtml(item.name)}</p><a class="btn btn-primary" href="${escapeUrl(item.href)}">${escapeHtml(text)}</a></aside>`
}

function renderShare(post, siteUrl) {
  if (!siteUrl) return ''
  const url = `${siteUrl}${postPath(post.slug)}`
  const u = encodeURIComponent(url)
  const t = encodeURIComponent(post.title)
  // Real links (no script): each is a round icon button with a visible-to-assistive-tech label.
  const btn = (cls, href, label, ic) => `<li><a class="share-btn ${cls}" href="${escapeHtmlAttr(href)}" rel="noopener noreferrer" target="_blank" aria-label="${escapeHtmlAttr(label)}" title="${escapeHtmlAttr(label)}">${icon(ic)}</a></li>`
  return `<div class="share"><p class="share-t">${icon('share')}<span>Share this article</span></p><ul class="share-list" role="list">${[
    btn('is-wa', `https://wa.me/?text=${encodeURIComponent(`${post.title} ${url}`)}`, 'Share on WhatsApp', 'whatsapp'),
    btn('is-fb', `https://www.facebook.com/sharer/sharer.php?u=${u}`, 'Share on Facebook', 'facebook'),
    btn('is-x', `https://twitter.com/intent/tweet?text=${t}&url=${u}`, 'Share on X', 'x'),
    btn('is-mail', `mailto:?subject=${t}&body=${u}`, 'Share by email', 'mail'),
  ].join('')}</ul></div>`
}

export function renderPostMain(post, model, ctx) {
  const crumbs = `<div class="wrap"><nav class="crumbs" aria-label="Breadcrumb"><ol><li><a href="/">Home</a></li><li><a href="/blog/">Blog</a></li><li><a href="${categoryPath(post.categorySlug)}">${escapeHtml(post.categoryName)}</a></li><li><span aria-current="page">${escapeHtml(post.title)}</span></li></ol></nav></div>`
  const updated = post.updated && post.updated !== post.date ? `<span>Updated <time datetime="${post.updated}">${longDate(post.updated)}</time></span>` : ''
  const head = `<header class="post-head"><p class="kicker"><a href="${categoryPath(post.categorySlug)}">${escapeHtml(post.categoryName)}</a></p><h1>${escapeHtml(post.title)}</h1><p class="post-lead">${escapeHtml(post.excerpt)}</p><p class="byline"><span><strong>${escapeHtml(post.author)}</strong>${post.authorRole ? `, ${escapeHtml(post.authorRole)}` : ''}</span><span><time datetime="${post.date}">${longDate(post.date)}</time></span>${updated}<span>${post.minutes} min read</span></p></header>`
  const cover = post.cover && coverSources(post, 'post', ctx) ? `<figure class="cover"><div class="cover-box">${coverImg(post, 'post', ctx, { eager: true })}</div></figure>` : ''
  const tags = post.tags.length ? `<div class="topics"><p class="share-t">${icon('tag')}<span>Topics</span></p><ul class="tags" role="list">${post.tags.map((t) => `<li>${escapeHtml(t)}</li>`).join('')}</ul></div>` : ''
  const foot = `<footer class="post-foot">${tags}${renderShare(post, ctx.siteUrl)}</footer>`
  const body = `<article><div class="wrap">${head}${cover}<div class="post-wrap">${renderToc(post)}<div class="prose">${post.html}</div>${renderCta(post, ctx)}${foot}</div></div></article>`

  const items = post.products.map((slug) => ctx.productItems?.get(slug)).filter(Boolean)
  const shop = items.length
    ? `<section class="after" aria-labelledby="shop-h"><div class="wrap"><h2 id="shop-h">Shop the ${items.length === 1 ? 'product' : 'products'} in this article</h2><ul class="pgrid" role="list">${items.map((i) => `<li>${renderProductCard(i, ctx, { cart: false })}</li>`).join('')}</ul></div></section>`
    : ''
  const more = model.related(post)
  const rel = more.length
    ? `<section class="after" aria-labelledby="rel-h"><div class="wrap"><h2 id="rel-h">Keep reading</h2><ul class="pgrid" role="list">${more.map((p) => cardItem(p, ctx, { level: 3 })).join('')}</ul></div></section>`
    : ''
  return `${crumbs}${body}${shop}${rel}<div class="wrap back"><a class="btn btn-ghost" href="/blog/">All articles</a></div>${iconSprite()}`
}
