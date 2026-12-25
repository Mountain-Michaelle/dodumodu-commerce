// Composes the homepage (/) from the frame (dodumodu_site/home/index.html) and the published snapshots. Static: the result is one
// string plus its ETag and CSP, computed at build time, so serving it is a lookup. No request, no database, no checkout (the cart is the visitor's own browser storage).
import { createHash } from 'node:crypto'
import { buildHomeModel } from './home/model.mjs'
import { renderHeader, renderHero, renderProducts, renderOffer, renderReviews, renderBlog, renderFooter, imageSources } from './home/sections.mjs'
import { absoluteUrl, escapeHtmlAttr, escapeJsonString, escapeUrl } from './render-core.mjs'
import { shareImage, shareImageTags } from './share-image.mjs'
import { SITE_NAME } from './site-name.mjs'

const sha256b64 = (s) => createHash('sha256').update(s).digest('base64')

/** The homepage's Content-Security-Policy: nothing but its own script, its own inline sheet (by hash) and images. */
export function homeCsp({ styleHash, imageOrigins = [] }) {
  return [
    "default-src 'none'",
    "script-src 'self'",
    `style-src 'sha256-${styleHash}'`,
    `img-src 'self' data:${imageOrigins.length ? ' ' + imageOrigins.join(' ') : ''}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ')
}

function headExtras(model, ctx, siteUrl) {
  const out = []
  const f = model.featured
  const hero = f && f.image ? imageSources(f.image, 'hero', ctx) : null
  if (hero) {
    out.push(`<link rel="preload" as="image" href="${escapeUrl(hero.src)}"${hero.srcset ? ` imagesrcset="${escapeHtmlAttr(hero.srcset)}" imagesizes="${hero.sizes}"` : ''} fetchpriority="high">`)
    // The link preview (WhatsApp, Facebook, X…) gets the same first hero image as a JPEG card, absolute, with its size declared.
    out.push(shareImageTags(shareImage(f.image.key, { deliveryBase: ctx.deliveryBase, imageMode: ctx.imageMode, siteUrl }) || (absoluteUrl(hero.src, siteUrl) ? { url: absoluteUrl(hero.src, siteUrl), width: 0, height: 0, type: '' } : null), f.name || SITE_NAME, escapeHtmlAttr))
  }
  // The name and the logo are what Google reads for the site name and the search-result icon.
  const graph = [{ '@type': 'WebSite', name: SITE_NAME, alternateName: ['dodumo.com'], url: absoluteUrl('/', siteUrl) || '/' }]
  if (siteUrl) graph.push({ '@type': 'Organization', name: SITE_NAME, url: absoluteUrl('/', siteUrl), logo: absoluteUrl('/favicon-512.png', siteUrl) })
  if (model.items.length) {
    graph.push({
      '@type': 'ItemList',
      itemListElement: model.items.map((i, n) => ({ '@type': 'ListItem', position: n + 1, url: absoluteUrl(i.href, siteUrl), name: i.name })),
    })
  }
  // Built from real values and serialised by JSON.stringify, then "<" is escaped so no product name can close the tag.
  const json = JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c')
  out.push(`<script type="application/ld+json">${json}</script>`)
  return out.join('')
}

// What must never be on this page, checked on the finished HTML so a future edit that adds any of it fails the build. It looks at
// STRUCTURE only (element names, attributes, ids and classes), never at text: a product called "Travel Cart Kit" or a review that
// says "straight into my cart" is real content and must not fail a publish. Every id and class on this page is static (none comes
// from data), so matching them for checkout or bot-check names cannot be tripped by a product.
const FORBIDDEN_ELEMENTS = /^(form|input|select|textarea|iframe|object|embed|dialog)$/i
const FORBIDDEN_ID_OR_CLASS = /order|checkout|turnstile|cf-|package-|quantity|payment/i
function assertStructure(html) {
  let searchFields = 0
  for (const tag of html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    const [, name, attrs] = tag
    if (FORBIDDEN_ELEMENTS.test(name)) {
      const isProductSearch = name.toLowerCase() === 'input'
        && /\btype="search"/i.test(attrs)
        && /\bid="home-product-search"/i.test(attrs)
        && /\bdata-home-search\b/i.test(attrs)
      if (!isProductSearch) throw new Error(`home page must not contain <${name}>`)
      searchFields += 1
      if (searchFields > 1) throw new Error('home page may contain only one product search field')
    }
    // Attributes are tokenised (name, then its quoted value as one unit), so words INSIDE a value ("... onerror=...") are never
    // mistaken for an attribute name.
    for (const a of attrs.matchAll(/([^\s"'=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|[^\s>]+))?/g)) {
      const attr = a[1].toLowerCase()
      if (attr === 'style') throw new Error('home page must not carry a style="" attribute (the CSP allows only the hashed sheet)')
      if (/^on[a-z]/.test(attr)) throw new Error('home page must not carry an inline event handler')
      if ((attr === 'id' || attr === 'class') && FORBIDDEN_ID_OR_CLASS.test(a[2] ?? a[3] ?? '')) throw new Error(`home page must not carry checkout or bot-check markup (${a[2] ?? a[3]})`)
    }
  }
}

/**
 * @param frame  dist/home/index.html (tokens still in place)
 * @param rows   [{ slug, name, price, snapshot }] the published snapshots
 * @param opts   { css, sprite, deliveryBase, imageMode, siteUrl, flagshipSlug }
 */
export function renderHome(frame, rows, opts) {
  const { css, sprite, deliveryBase = '/media', imageMode = 'transform', siteUrl = '', flagshipSlug = 'glow-serum', hasBlog = false, blog = null } = opts
  const ctx = { deliveryBase, imageMode }
  const model = buildHomeModel(rows, { flagshipSlug, hasBlog, blog })

  const tokens = {
    '{{HOME_HEAD}}': headExtras(model, ctx, siteUrl),
    '{{SPRITE}}': sprite,
    '{{HOME_HEADER}}': renderHeader(model),
    '{{HOME_MAIN}}': [renderHero(model, ctx), renderProducts(model, ctx), renderOffer(model, ctx), renderReviews(model), renderBlog(model, ctx)].join(''),
    '{{HOME_FOOTER}}': renderFooter(model),
  }
  // Function replacers throughout: a "$&" in a product name or in the CSS must stay literal text.
  let html = frame.replace(/<link rel="stylesheet" href="[^"]+">/, () => `<style>${css}</style>`)
  for (const [token, value] of Object.entries(tokens)) {
    if (!html.includes(token)) throw new Error(`home frame is missing ${token}`)
    html = html.replace(token, () => value)
  }
  if (/\{\{[A-Z_]+\}\}/.test(html)) throw new Error('home page still has an unfilled {{TOKEN}}')

  // The page is checked as a whole, not trusted by construction.
  const scripts = html.match(/<script\b[^>]*>/gi) ?? []
  const external = scripts.filter((s) => /\ssrc=/.test(s))
  const data = scripts.filter((s) => /application\/ld\+json/.test(s))
  if (external.length !== 1 || external.length + data.length !== scripts.length) throw new Error('home page may carry exactly one external script (and JSON-LD data)')
  assertStructure(html.replace(sprite, '').replace(/<style>[\s\S]*?<\/style>/, ''))

  // img-src names every absolute origin an image is actually loaded from (and nothing else: not the canonical link, not og:image).
  const origins = new Set()
  for (const tag of html.matchAll(/<(?:img|link rel="preload")\b[^>]*>/g)) {
    for (const attr of tag[0].matchAll(/\s(?:src|srcset|imagesrcset|href)="([^"]*)"/g)) {
      for (const candidate of attr[1].split(',')) {
        const url = candidate.trim().split(/\s+/)[0]
        if (/^https?:\/\//i.test(url)) { try { origins.add(new URL(url).origin) } catch { /* not a URL: ignored */ } }
      }
    }
  }
  const imageOrigins = [...origins]
  return { html, csp: homeCsp({ styleHash: sha256b64(css), imageOrigins }), model }
}
