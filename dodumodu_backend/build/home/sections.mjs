// One function per homepage module. Each takes the model (and the image delivery settings) and returns an HTML string, or '' when
// its data is absent. Every dynamic value is escaped here; nothing is ever written with a style="" attribute, an inline handler or
// an inline script, so the page's CSP can stay strict. The only cart markup is the add buttons and the header link; no form, order or checkout markup exists here.
import { escapeHtml, escapeHtmlAttr, escapeUrl } from '../render-core.mjs'
import { imageUrl, srcsetFor, DEFAULT_QUALITY } from '../../../dodumodu_site/shared/scripts/imageUrls.js'
import { formatBps, formatNaira } from '../../../dodumodu_site/shared/scripts/pricing.js'

const LOGO = (cls, w, h) => `<svg class="${cls}" viewBox="1 -16 2142 504" width="${w}" height="${h}" aria-hidden="true" focusable="false"><use href="#dm-logo"/></svg>`

// The widths each slot really has (and, in "derivative" mode, really has as uploaded files) come from imageUrls.js, so this page
// can never ask for a width that does not exist. Cards use the gallery slot, the lead image and the offer use the hero slot.
const SLOT = { card: { slot: 'gallery', src: 640 }, hero: { slot: 'hero', src: 768 } }
const SIZES = {
  card: '(max-width: 639px) 50vw, (max-width: 1023px) 33vw, 262px',
  hero: '(max-width: 767px) 100vw, 480px',
}

/** The URL, srcset and sizes for a published product image. One computation feeds both the <img> and the preload hint. */
export function imageSources(image, kind, { deliveryBase, imageMode }) {
  if (!image) return null
  const { slot, src: width } = SLOT[kind]
  const opts = { key: image.key, slot, mode: imageMode, deliveryBase }
  const src = imageUrl({ ...opts, width, quality: DEFAULT_QUALITY[slot] })
  if (!src) return null
  return { src, srcset: srcsetFor(opts), sizes: SIZES[kind] }
}

/** One responsive <img> for a published product image. `kind` is "card" or "hero". */
export function productImg(image, kind, ctx, { alt = '', eager = false } = {}) {
  const s = imageSources(image, kind, ctx)
  if (!s) return ''
  const dims = image.width && image.height ? ` width="${image.width}" height="${image.height}"` : ''
  return `<img src="${escapeUrl(s.src)}"${s.srcset ? ` srcset="${escapeHtmlAttr(s.srcset)}" sizes="${s.sizes}"` : ''}${dims} alt="${escapeHtmlAttr(alt)}"${eager ? ' fetchpriority="high" decoding="async"' : ' loading="lazy" decoding="async"'}>`
}

const priceText = (price) => `${price.ranged ? 'From ' : ''}${formatNaira(price.from)}`

// ---- header (logo, section links, one button) ----------------------------------------------------------------------------
export function renderHeader(model) {
  const links = []
  if (model.items.length) links.push(['#products', 'Products'])
  if (model.offer) links.push(['#offers', 'Offers'])
  if (model.reviews.length) links.push(['#reviews', 'Reviews'])
  // "Blog" opens the homepage's own selection when there is one, otherwise the archive.
  if (model.blog) links.push(['#blog', 'Blog'])
  else if (model.hasBlog) links.push(['/blog/', 'Blog'])
  const nav = links.length
    ? `<nav class="nav" id="home-navigation" aria-label="Main"><ul>${links.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ul></nav>`
    : ''
  const search = model.items.length
    ? '<div class="hd-search" role="search"><label class="visually-hidden" for="home-product-search">Search products</label><input class="hd-search-input" id="home-product-search" type="search" placeholder="What are you looking for?" autocomplete="off" data-home-search><span class="hd-search-scope" aria-hidden="true">Products</span><button class="hd-search-submit" type="button" aria-label="Show matching products" data-home-search-submit><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#home-icon-search"/></svg></button></div>'
    : ''
  const cta = model.items.length ? '<a class="btn btn-primary btn-sm hd-cta" href="#products">Shop now</a>' : ''
  const cartLink = '<a class="hd-cart" href="/cart/" aria-label="Cart"><svg viewBox="0 0 292 480" aria-hidden="true" focusable="false"><use href="#home-icon-dcart"/></svg><span class="hd-cart-n" data-cart-count hidden></span></a>'
  const menu = nav
    ? '<button class="hd-menu" type="button" aria-label="Open navigation" aria-expanded="false" aria-controls="home-navigation" hidden><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#home-icon-menu"/></svg></button>'
    : ''
  const icons = '<svg class="hd-icons" aria-hidden="true" focusable="false"><symbol id="home-icon-search" viewBox="0 0 24 24"><circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 5 5"/></symbol><symbol id="home-icon-menu" viewBox="0 0 24 24"><path d="M3 6h18M3 12h13M3 18h16"/></symbol><symbol id="home-icon-dcart" viewBox="0 0 292 480"><path d="M23.5 208H221.5a6 6 0 0 1 6 6V408a6 6 0 0 1-6 6H58.5a6 6 0 0 1-5.9-4.9L17.6 215.1A6 6 0 0 1 23.5 208z"/><path fill="none" stroke="currentColor" stroke-width="48" stroke-linecap="round" stroke-linejoin="round" d="M244 382V30h21.5"/><circle cx="81" cy="443" r="30"/><circle cx="181" cy="443" r="30"/></symbol><symbol id="home-icon-dcart-add" viewBox="0 64 292 416"><path d="M23.5 208H221.5a6 6 0 0 1 6 6V408a6 6 0 0 1-6 6H58.5a6 6 0 0 1-5.9-4.9L17.6 215.1A6 6 0 0 1 23.5 208z"/><path fill="none" stroke="currentColor" stroke-width="48" stroke-linecap="round" stroke-linejoin="round" d="M244 382V103h21.5"/><path fill="none" stroke="currentColor" stroke-width="32" stroke-linecap="round" d="M122 95v90M77 140h90"/><circle cx="81" cy="443" r="30"/><circle cx="181" cy="443" r="30"/></symbol></svg>'
  return `<div class="hd-slot"><header class="hd" data-home-header>${icons}<div class="wrap hd-in">${menu}<a class="logo" href="/" aria-label="DODUMODU home">${LOGO('dm', 144, 34)}</a>${search}${nav}${cta}${cartLink}</div></header></div>`
}

// ---- hero ----------------------------------------------------------------------------------------------------------------
export function renderHero(model, ctx) {
  const f = model.featured
  const lead = f
    ? `Choose a product, pick the package that suits you and place your order online.${model.hasCod ? ' Pay on delivery is available in selected states.' : ''}`
    : 'Our collection is being prepared. Please check back soon.'
  const media = f && f.image
    ? `<a class="hero-media" href="${escapeUrl(f.href)}">${productImg(f.image, 'hero', ctx, { alt: f.image.alt || f.name, eager: true })}<span class="chip"><span class="visually-hidden">${escapeHtml(f.name)}, </span><strong>${escapeHtml(priceText(f.price))}</strong></span></a>`
    : ''
  const cta = f
    ? `<div class="hero-cta"><a class="btn btn-primary" href="${escapeUrl(f.href)}">Shop ${escapeHtml(f.name)}</a>${model.items.length > 1 ? '<a class="btn btn-ghost" href="#products">Browse all products</a>' : ''}</div>`
    : ''
  return `<section class="hero" data-home-hero aria-labelledby="hero-h"><div class="wrap"><div class="hero-in"><div class="hero-copy"><p class="eyebrow">DODUMODU Skincare</p><h1 id="hero-h">Skincare, simply delivered.</h1><p>${escapeHtml(lead)}</p>${cta}</div>${media}</div></div></section>`
}

// ---- product grid ----------------------------------------------------------------------------------------------------------
/** One product card: the homepage grid and the product suggestions at the end of a blog post both use it, with the same shared CSS.
 *  The blog passes { cart: false }: its pages carry no script, so an add-to-cart button there would do nothing. */
export function renderProductCard(item, ctx, { cart = true } = {}) {
  const img = productImg(item.image, 'card', ctx)
  const media = img || `<span class="card-ph" aria-hidden="true">${escapeHtml(item.name.charAt(0).toUpperCase())}</span>`
  const badge = item.price.maxBps > 0 ? `<span class="card-badge">Save up to ${escapeHtml(formatBps(item.price.maxBps))}%</span>` : ''
  const r = item.rating
  const rating = r
    ? `<span class="card-rate"><span class="star" aria-hidden="true">&#9733;</span> ${escapeHtml(r.value)} <span class="visually-hidden">out of 5, </span>(${escapeHtml(r.countText)}<span class="visually-hidden"> reviews</span>)</span>`
    : ''
  const was = item.price.deal && !item.price.ranged
    ? `<span class="card-was"><span class="visually-hidden">was </span>${escapeHtml(formatNaira(item.price.deal.subtotal))}</span>` : ''
  // The add button is a SIBLING of the link (a button inside a link is invalid and unreliable): the <li> positions it over the card's
  // bottom-right corner, opposite the name and price. It carries only the public slug and package id; nothing about money.
  const add = !cart ? '' : `<button class="card-add" type="button" data-cart-add="${escapeHtmlAttr(item.slug)}" data-cart-pkg="${escapeHtmlAttr(item.price.pkg || '')}" data-cart-name="${escapeHtmlAttr(item.name)}" aria-label="Add ${escapeHtmlAttr(item.name)} to cart"><svg viewBox="0 0 292 416" aria-hidden="true" focusable="false"><use href="#home-icon-dcart-add"/></svg></button>`
  return `<a class="card" href="${escapeUrl(item.href)}">${badge}<span class="card-media">${media}</span><span class="card-body">${rating}<h3 class="card-name">${escapeHtml(item.name)}</h3><span class="card-price">${escapeHtml(priceText(item.price))}${was}</span></span></a>${add}`
}

// Shown (instead of an empty grid) when a search matches nothing: it says what happened, what to try, and offers one tap back.
const NOT_FOUND = '<div class="nf" data-home-empty hidden><svg class="nf-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#home-icon-search"/></svg><h3 class="nf-t">No matching products</h3><p class="nf-p" data-home-empty-text></p><button class="btn btn-ghost btn-sm" type="button" data-home-clear>Show all products</button></div>'

export function renderProducts(model, ctx) {
  if (!model.items.length) return ''
  return `<section class="sec" id="products" aria-label="Product collection"><div class="wrap"><div class="sec-head"><p class="eyebrow">The collection</p><p>Open a product to see its packages and place your order.</p></div><p class="search-status sec-head" data-home-search-status role="status" aria-live="polite" aria-atomic="true"></p><ul class="grid" role="list" data-home-products>${model.items.map((i) => `<li data-home-product>${renderProductCard(i, ctx)}</li>`).join('')}</ul>${NOT_FOUND}</div></section>`
}

// ---- offer (a package that really carries a discount) ----------------------------------------------------------------------
export function renderOffer(model, ctx) {
  const o = model.offer
  if (!o) return ''
  const it = o.item
  const media = it.image ? `<a class="promo-media" href="${escapeUrl(it.href)}" tabindex="-1" aria-hidden="true">${productImg(it.image, 'hero', ctx)}</a>` : ''
  return `<section class="promo" id="offers" aria-labelledby="offers-h"><div class="wrap promo-in">${media}<div class="promo-copy"><p class="eyebrow">Package offer</p><h2 id="offers-h">${escapeHtml(it.name)}: ${escapeHtml(o.label)}</h2><p>Save ${escapeHtml(o.pct)}%. ${escapeHtml(formatNaira(o.amount))} instead of ${escapeHtml(formatNaira(o.subtotal))}.</p><a class="btn btn-light" href="${escapeUrl(it.href)}">See this offer</a></div></div></section>`
}

// ---- reviews (real published reviews that have text) -------------------------------------------------------------------------
export function renderReviews(model) {
  if (!model.reviews.length) return ''
  const cards = model.reviews.map((r) => `<li class="rv"><figure><blockquote><p>${escapeHtml(r.quote)}</p></blockquote><figcaption><span class="rv-av" aria-hidden="true">${escapeHtml(r.author.charAt(0).toUpperCase())}</span><span><span class="rv-name">${escapeHtml(r.author)}</span><span class="rv-about">About <a href="${escapeUrl(r.about.href)}">${escapeHtml(r.about.name)}</a></span></span></figcaption></figure></li>`).join('')
  const chevron = (id) => `<svg width="22" height="22" aria-hidden="true" focusable="false"><use href="#${id}"/></svg>`
  return `<section class="reviews" id="reviews" aria-labelledby="reviews-h"><div class="wrap"><div class="sec-head"><p class="eyebrow">Reviews</p><h2 id="reviews-h">Honest reviews from customers</h2></div></div><div class="wrap rv-wrap"><button class="rv-btn rv-prev" type="button" data-reviews-prev hidden aria-label="Previous reviews">${chevron('icon-chevron-left')}</button><ul class="rv-track" role="list" tabindex="0" data-reviews-track aria-label="Customer reviews">${cards}</ul><button class="rv-btn rv-next" type="button" data-reviews-next hidden aria-label="Next reviews">${chevron('icon-chevron-right')}</button></div></section>`
}

// ---- blog (the owner's hand-picked articles; the full list is /blog/) ----------------------------------------------------------
export function renderBlog(model, ctx) {
  if (!model.blog) return ''
  const cards = model.blog.featured.map((p) => {
    const img = p.cover ? productImg(p.cover, 'card', ctx, { alt: p.coverAlt }) : ''
    const media = img || `<span class="card-ph" aria-hidden="true">${escapeHtml(p.title.charAt(0).toUpperCase())}</span>`
    return `<li><a class="card" href="${escapeUrl(p.href)}"><span class="card-media">${media}</span><span class="card-body"><span class="card-rate">${escapeHtml(p.category)} &middot; ${p.minutes} min read</span><h3 class="card-name">${escapeHtml(p.title)}</h3><span class="blog-ex">${escapeHtml(p.excerpt)}</span></span></a></li>`
  }).join('')
  return `<section class="sec" id="blog" aria-labelledby="blog-h"><div class="wrap"><div class="sec-head"><p class="eyebrow">From the journal</p><h2 id="blog-h">Skincare advice you can use</h2></div><ul class="grid" role="list">${cards}</ul><p class="blog-all"><a class="btn btn-ghost" href="/blog/">Read all articles</a></p></div></section>`
}

// ---- footer --------------------------------------------------------------------------------------------------------------------
export function renderFooter(model) {
  const links = [['/', 'Home']]
  if (model.items.length) links.push(['#products', 'Products'])
  if (model.offer) links.push(['#offers', 'Offers'])
  if (model.reviews.length) links.push(['#reviews', 'Reviews'])
  if (model.hasBlog) links.push(['/blog/', 'Blog'])
  const f = model.footer
  const notes = `<p>${escapeHtml(f?.copyright || '\u00a9 DODUMODU')}</p>`
  return `<footer class="ft"><div class="wrap"><div class="ft-in"><a class="ft-brand" href="/" aria-label="DODUMODU home">${LOGO('dm', 128, 30)}</a><nav aria-label="Footer"><ul>${links.map(([href, label]) => `<li><a href="${href}">${label}</a></li>`).join('')}</ul></nav></div>${notes}</div></footer>`
}
