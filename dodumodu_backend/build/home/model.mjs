// The homepage's data, derived ONLY from the published snapshots the build already holds. Pure: no I/O, no clock, no randomness,
// so the same snapshots always give the same page (and the same ETag).
//
// Nothing is invented. A product appears because it was published; its price is its real price (or its real cheapest package, with
// the same arithmetic the product page and the server use); its rating appears only when the admin entered one; an offer exists
// only when a package really carries a discount; a review is a real published review with text. Where the data is absent the
// section is absent: there is no placeholder product, quote or number anywhere in this file.
import { computePackageBreakdown, formatBps } from '../../../dodumodu_site/shared/scripts/pricing.js'
import { normalizeStorefront } from '../../../dodumodu_site/shared/scripts/storefrontSections.js'
import { validateSlug } from '../render-core.mjs'

const list = (v) => (Array.isArray(v) ? v : [])
const text = (v) => (typeof v === 'string' ? v.trim() : '')
const posInt = (n) => (Number.isInteger(n) && n > 0 ? n : 0)

const MAX_REVIEWS = 8

const validPackage = (p) => !!p && typeof p === 'object' && typeof p.id === 'string' && p.id !== '' && Number.isInteger(p.price) && p.price > 0

function firstImage(images) {
  for (const i of list(images)) {
    if (i && typeof i.r2Key === 'string' && i.r2Key !== '') {
      return { key: i.r2Key, alt: text(i.altText), width: posInt(i.width), height: posInt(i.height) }
    }
  }
  return null
}

// The rating is typed by the admin as text ("4.8", "1,048"). Two things keep the homepage honest:
//  - the count is read with its thousands separators ("1,048" is 1048, not 1);
//  - 4.9 / 1,048 are the product_pages COLUMN DEFAULTS (schema.ts), present on every page nobody has edited and impossible to tell
//    from an entry in a snapshot. That exact pair is treated as "not set", so seeded sample data never appears as a real rating.
const SEEDED_RATING = { value: 4.9, count: 1048 }
function ratingOf(page) {
  const value = Math.round(Number.parseFloat(page?.ratingValue) * 10) / 10
  const count = Number.parseInt(String(page?.ratingCount ?? '').replace(/[^\d]/g, ''), 10)
  if (!(value >= 1 && value <= 5) || !(count >= 1)) return null
  if (value === SEEDED_RATING.value && count === SEEDED_RATING.count) return null
  return { value: String(value), count, countText: count.toLocaleString('en-US') }
}

function priceOf(row) {
  const product = row.snapshot.product
  const base = Number.isInteger(product.price) ? product.price : Number.isInteger(row.price) ? row.price : null
  const packages = list(product.packageOptions).filter(validPackage)
  if (!packages.length) return base == null ? null : { from: base, ranged: false, deal: null, maxBps: 0, pkg: '' }

  // What a customer actually pays for ONE of each package, with each package's own discount: the same function the page uses.
  const lines = packages.map((p) => ({ p, b: computePackageBreakdown(p, 1) }))
  const from = Math.min(...lines.map((l) => l.b.amount))
  const ranged = new Set(lines.map((l) => l.b.amount)).size > 1
  const best = lines
    .filter((l) => l.b.discountBps > 0 && l.b.amount < l.b.subtotal)
    .sort((x, y) => y.b.discountBps - x.b.discountBps)[0]
  // The biggest discount any package really carries at any quantity: what "Save up to" on a card may truthfully say.
  const maxBps = Math.max(0, ...packages.flatMap((p) => list(p.discountTiers).map((t) => t?.discountBps).filter((b) => Number.isInteger(b) && b > 0 && b <= 10000)))
  const deal = best
    ? { label: text(best.p.label) || 'Package offer', pct: formatBps(best.b.discountBps), bps: best.b.discountBps, subtotal: best.b.subtotal, amount: best.b.amount }
    : null
  // The package a one-tap "add to cart" puts in: the one the card's "From" price is for.
  const cheapest = lines.find((l) => l.b.amount === from)
  return { from, ranged, deal, maxBps, pkg: cheapest ? cheapest.p.id : '' }
}

/**
 * @param rows  [{ slug, name, price, snapshot }] exactly as build-site.mjs holds them (published snapshots only)
 * @returns the homepage model; every list may be empty
 */
export function buildHomeModel(rows, { flagshipSlug = 'glow-serum', hasBlog = false, blog = null } = {}) {
  const items = []
  const reviews = []
  const seen = new Set()
  let hasCod = false

  for (const row of list(rows)) {
    const snapshot = row?.snapshot
    if (!snapshot?.product || !validateSlug(row.slug)) continue
    const price = priceOf(row)
    const name = text(snapshot.product.name) || text(row.name)
    if (!price || !name) continue // a product that cannot show a name and a price is not shown at all

    items.push({
      slug: row.slug,
      href: `/${row.slug}/`,
      name,
      image: firstImage(snapshot.images),
      price,
      rating: ratingOf(snapshot.page),
    })
    if (list(snapshot.paymentRules?.codStates).length > 0) hasCod = true

    for (const t of list(snapshot.testimonials)) {
      if (t?.kind === 'whatsapp') continue // screenshots carry no text to quote
      const quote = text(t?.description)
      if (!quote) continue
      const author = text(t?.title)
      const key = `${author}|${quote}`.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      reviews.push({ author: author || 'Customer', quote, about: { name, href: `/${row.slug}/` } })
    }
  }

  // The flagship leads when it is published; everything else keeps the order the snapshots came in.
  items.sort((a, b) => (a.slug === flagshipSlug ? -1 : 0) - (b.slug === flagshipSlug ? -1 : 0))
  const featured = items.find((i) => i.image) ?? items[0] ?? null

  const offer = items
    .filter((i) => i.price.deal)
    .sort((a, b) => b.price.deal.bps - a.price.deal.bps)[0] ?? null

  // The copyright line is the admin's own (storefront settings), taken from the lead product, never typed here. Two things the same
  // settings carry are deliberately NOT reused: the placeholder contact link, and the delivery sentence (its default names states
  // whether or not any product offers pay on delivery there). The hero states pay on delivery only from the real payment rules.
  const leadRow = list(rows).find((r) => r?.slug === (items[0]?.slug) && r.snapshot)
  const footer = items.length ? normalizeStorefront(leadRow?.snapshot?.page?.storefront).footer : null

  return {
    items,
    featured,
    offer: offer ? { item: offer, ...offer.price.deal } : null,
    reviews: reviews.slice(0, MAX_REVIEWS),
    hasCod,
    hasBlog: Boolean(hasBlog), // the blog has published posts: the footer links to /blog/
    // The owner's hand-picked articles (3 to 5), already ordered. Header and footer links, and the #blog section, come from this.
    blog: blog && blog.featured?.length
      ? { featured: blog.featured.slice(0, 5).map((p) => ({ href: `/blog/${p.slug}/`, title: p.title, excerpt: p.excerpt, category: p.categoryName, cover: p.cover ? { key: p.cover, width: p.coverWidth, height: p.coverHeight } : null, coverAlt: p.coverAlt, minutes: p.minutes })) }
      : null,
    footer: footer ? { copyright: text(footer.copyright) } : null,
  }
}
