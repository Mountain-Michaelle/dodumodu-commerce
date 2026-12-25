/**
 * Product-page SEO, in one place: what the page tells search engines (structured data, robots) and whether the page is good enough to
 * be published (the audit). Pure functions of the published snapshot, so the build, the Worker's live fallback, the admin's "Search & Google"
 * card and the publish gate can never disagree.
 *
 * The admin controls live in snapshot.page.storefront.seo (all optional):
 *   focusKeyword  the phrase this page should rank for ("collagen face cream Lagos")
 *   brand         brand name for the Product data (default: the site name)
 *   gtin, mpn     product identifiers, when the product has them
 *   availability  InStock | OutOfStock | PreOrder | LimitedAvailability
 *   noindex       keep this page out of search results (and out of the sitemap)
 */
import { computePackageBreakdown } from '../../dodumodu_site/shared/scripts/pricing.js'
import { SITE_NAME } from './site-name.mjs'

export const AVAILABILITY = ['InStock', 'OutOfStock', 'PreOrder', 'LimitedAvailability']
export const TITLE_RANGE = [30, 60]        // characters Google shows before cutting a title
export const DESCRIPTION_RANGE = [110, 160] // characters Google shows before cutting a description

const list = (v) => (Array.isArray(v) ? v : [])
const text = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim()
const plain = (v) => text(String(v ?? '').replace(/<[^>]*>/g, ' ')) // for HTML fields (the summary): the words a reader sees
const words = (s) => text(s).split(' ').filter(Boolean)

/** The admin's SEO controls, cleaned. Unknown or invalid values fall back to the defaults. */
export function seoSettings(snapshot) {
  const raw = snapshot?.page?.storefront?.seo
  const s = raw && typeof raw === 'object' ? raw : {}
  return {
    focusKeyword: text(s.focusKeyword).slice(0, 80),
    brand: text(s.brand).slice(0, 80) || SITE_NAME,
    gtin: String(s.gtin ?? '').replace(/\D/g, '').slice(0, 14),
    mpn: text(s.mpn).slice(0, 60),
    availability: AVAILABILITY.includes(s.availability) ? s.availability : 'InStock',
    noindex: s.noindex === true,
  }
}

/** The title and description a search result will use: the admin's words, else a derived default. */
export function effectiveMeta(snapshot) {
  const p = snapshot.product ?? {}
  const title = text(p.seoTitle) || `${text(p.name)} - ${SITE_NAME}`
  const description = text(p.seoDescription) || text(p.description)
  return { title, description }
}

/** Each package as the shopper first sees it: what one buys at quantity 1, after any quantity-1 discount, and the price before it. */
export function packageOffers(snapshot) {
  const p = snapshot.product ?? {}
  const pkgs = list(p.packageOptions).filter((x) => x && Number(x.price) > 0)
  if (!pkgs.length) {
    return Number(p.price) > 0 ? [{ id: '', name: text(p.name), price: Number(p.price), listPrice: Number(p.price) }] : []
  }
  return pkgs.map((pkg) => {
    const b = computePackageBreakdown(pkg, 1)
    return { id: String(pkg.id ?? ''), name: text(pkg.label) || text(p.name), price: b.amount, listPrice: b.subtotal }
  })
}
const naira = (kobo) => (Math.round(kobo) / 100).toFixed(2)
const oneYearAfter = (iso) => {
  const d = new Date(iso || 0)
  if (Number.isNaN(d.getTime()) || d.getTime() === 0) return ''
  d.setUTCFullYear(d.getUTCFullYear() + 1)
  return d.toISOString().slice(0, 10)
}

/**
 * The page's structured data (JSON-LD @graph): Product with one Offer per package at its real price (and the price before the
 * discount, so Google can show the saving), shipping details, FAQPage and BreadcrumbList. Everything in it is also visible on the page.
 */
export function structuredData(snapshot, { canonicalUrl, siteUrl, imageUrls }) {
  const p = snapshot.product ?? {}
  const page = snapshot.page ?? {}
  const seo = seoSettings(snapshot)
  const { description } = effectiveMeta(snapshot)
  const offers = packageOffers(snapshot)
  const validUntil = oneYearAfter(snapshot.publishedAt)
  const freeStates = list(snapshot.freeDeliveryStates).map(text).filter(Boolean)
  const shipping = freeStates.length ? [{
    '@type': 'OfferShippingDetails',
    shippingRate: { '@type': 'MonetaryAmount', value: '0', currency: 'NGN' },
    shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'NG', addressRegion: freeStates },
    deliveryTime: {
      '@type': 'ShippingDeliveryTime',
      handlingTime: { '@type': 'QuantitativeValue', minValue: 0, maxValue: 1, unitCode: 'DAY' },
      transitTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 2, unitCode: 'DAY' },
    },
  }] : undefined
  const offerNodes = offers.map((o) => ({
    '@type': 'Offer',
    name: o.name,
    url: o.id ? `${canonicalUrl}#${o.id}` : canonicalUrl,
    priceCurrency: 'NGN',
    price: naira(o.price),
    ...(o.listPrice > o.price ? { priceSpecification: { '@type': 'UnitPriceSpecification', priceType: 'https://schema.org/ListPrice', price: naira(o.listPrice), priceCurrency: 'NGN' } } : {}),
    ...(validUntil ? { priceValidUntil: validUntil } : {}),
    availability: `https://schema.org/${seo.availability}`,
    itemCondition: 'https://schema.org/NewCondition',
    ...(shipping ? { shippingDetails: shipping } : {}),
  }))
  const prices = offers.map((o) => o.price)
  const ratingValue = Number(page.ratingValue)
  const ratingCount = parseInt(String(page.ratingCount ?? '').replace(/[^\d]/g, ''), 10)
  const product = {
    '@type': 'Product',
    '@id': `${canonicalUrl}#product`,
    name: text(p.name),
    image: list(imageUrls).slice(0, 8),
    description,
    sku: text(p.slug),
    ...(seo.mpn ? { mpn: seo.mpn } : {}),
    ...(seo.gtin ? { gtin: seo.gtin } : {}),
    brand: { '@type': 'Brand', name: seo.brand },
    // Google rejects a rating with no review count, so a rating is only declared when both exist.
    ...(ratingValue > 0 && ratingValue <= 5 && ratingCount > 0
      ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: String(ratingValue), reviewCount: String(ratingCount), bestRating: '5', worstRating: '1' } } : {}),
    ...(offerNodes.length === 1 ? { offers: offerNodes[0] } : offerNodes.length ? {
      offers: { '@type': 'AggregateOffer', priceCurrency: 'NGN', lowPrice: naira(Math.min(...prices)), highPrice: naira(Math.max(...prices)), offerCount: offerNodes.length, offers: offerNodes },
    } : {}),
  }
  const graph = [product]
  const faq = list(page.faq).map((f) => ({ q: text(f?.q), a: text(f?.a) })).filter((f) => f.q && f.a)
  if (faq.length) {
    graph.push({ '@type': 'FAQPage', '@id': `${canonicalUrl}#faq`, mainEntity: faq.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) })
  }
  if (siteUrl) {
    graph.push({
      '@type': 'BreadcrumbList', '@id': `${canonicalUrl}#breadcrumb`,
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: `${siteUrl}/` },
        { '@type': 'ListItem', position: 2, name: text(p.name), item: canonicalUrl },
      ],
    })
  }
  // "<" is escaped so a product name or answer can never close the script tag.
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')
}

// ---------------------------------------------------------------------------------------------------------------------------
// The audit
// ---------------------------------------------------------------------------------------------------------------------------
const norm = (s) => text(s).toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
const has = (hay, needle) => norm(needle) !== '' && ` ${norm(hay)} `.includes(` ${norm(needle)} `)

/**
 * @returns {{score:number, grade:string, errors:Issue[], warnings:Issue[], passed:string[], title:string, description:string}}
 * errors BLOCK a publish (they would hurt ranking or break rich results); warnings are advice shown in the admin.
 * Issue = { code, field, message, fix }
 */
export function seoAudit(snapshot) {
  const p = snapshot.product ?? {}
  const page = snapshot.page ?? {}
  const seo = seoSettings(snapshot)
  const { title, description } = effectiveMeta(snapshot)
  const images = list(snapshot.images)
  const errors = []
  const warnings = []
  const passed = []
  const check = (ok, level, issue) => { if (ok) passed.push(issue.code); else (level === 'error' ? errors : warnings).push(issue) }

  // --- blocking ---
  check(images.length > 0, 'error', { code: 'no-image', field: 'images', message: 'The page has no product image.', fix: 'Add at least one clear product photo: it is what Google and WhatsApp show next to the page.' })
  const noAlt = images.filter((i) => !text(i?.altText)).length
  check(noAlt === 0, 'error', { code: 'image-alt-missing', field: 'images', message: `${noAlt} image${noAlt === 1 ? ' has' : 's have'} no alt text.`, fix: 'Describe each photo in a few words ("Sadoer collagen face cream jar on a white table"). Alt text is how Google Images finds the product.' })
  check(description.length > 0, 'error', { code: 'description-missing', field: 'seoDescription', message: 'The page has no description for search results.', fix: 'Write a 110-160 character SEO description.' })
  check(Number(p.price) > 0 || list(p.packageOptions).some((x) => Number(x?.price) > 0), 'error', { code: 'price-missing', field: 'price', message: 'The product has no price.', fix: 'Set a price: without one, Google cannot show the product as buyable.' })
  const unnamed = list(p.packageOptions).filter((x) => !text(x?.label)).length
  check(unnamed === 0, 'error', { code: 'package-label-missing', field: 'packageOptions', message: `${unnamed} package${unnamed === 1 ? ' has' : 's have'} no name.`, fix: 'Give every package a clear name: it becomes the name of its offer in Google.' })

  // --- advice ---
  const tl = title.length
  check(tl >= TITLE_RANGE[0] && tl <= TITLE_RANGE[1], 'warning', { code: 'title-length', field: 'seoTitle', message: `The title is ${tl} characters (best: ${TITLE_RANGE[0]}-${TITLE_RANGE[1]}).`, fix: tl > TITLE_RANGE[1] ? 'Shorten it: Google cuts titles after about 60 characters.' : 'Make it more descriptive: add the product type and a benefit or place.' })
  const dl = description.length
  check(dl >= DESCRIPTION_RANGE[0] && dl <= DESCRIPTION_RANGE[1], 'warning', { code: 'description-length', field: 'seoDescription', message: `The description is ${dl} characters (best: ${DESCRIPTION_RANGE[0]}-${DESCRIPTION_RANGE[1]}).`, fix: dl > DESCRIPTION_RANGE[1] ? 'Shorten it: Google cuts descriptions after about 160 characters.' : 'Use the full space: say what it does, who it is for, and add "free delivery in Lagos".' })
  check(norm(title) !== norm(description), 'warning', { code: 'title-equals-description', field: 'seoDescription', message: 'The title and the description are the same.', fix: 'Say something different in each.' })
  const kw = seo.focusKeyword
  check(kw !== '', 'warning', { code: 'focus-keyword-missing', field: 'focusKeyword', message: 'No focus keyword is set.', fix: 'Choose the phrase buyers type into Google (for example "collagen face cream in Lagos"); the checks below then use it.' })
  if (kw) {
    check(has(title, kw), 'warning', { code: 'keyword-in-title', field: 'seoTitle', message: 'The focus keyword is not in the SEO title.', fix: `Put "${kw}" near the start of the title.` })
    check(has(description, kw), 'warning', { code: 'keyword-in-description', field: 'seoDescription', message: 'The focus keyword is not in the SEO description.', fix: `Use "${kw}" once, naturally, in the description.` })
    check(has(p.name, kw) || has(plain(page.summaryHtml), kw), 'warning', { code: 'keyword-in-content', field: 'name', message: 'The focus keyword is not in the product name or the summary text on the page.', fix: 'Use it in the product name or the first paragraph of the summary: the words visitors read must match the words they searched.' })
    check(has(String(p.slug).replace(/-/g, ' '), kw), 'warning', { code: 'keyword-in-slug', field: 'slug', message: 'The focus keyword is not in the page address.', fix: 'Include it in the slug (changing a slug keeps the old address working through a redirect).' })
    check(images.some((i) => has(i?.altText, kw)), 'warning', { code: 'keyword-in-alt', field: 'images', message: 'No image alt text contains the focus keyword.', fix: 'Use the keyword in the first image\'s alt text.' })
  }
  check(String(p.slug ?? '').length <= 60, 'warning', { code: 'slug-long', field: 'slug', message: 'The page address is long.', fix: 'Keep the slug under 60 characters: short, readable addresses rank and share better.' })
  check(images.length >= 3, 'warning', { code: 'few-images', field: 'images', message: `Only ${images.length} image${images.length === 1 ? '' : 's'}.`, fix: 'Add at least 3 photos (product, texture, in use): pages with several images earn more clicks and show in Google Images.' })
  check(images.every((i) => Number(i?.width) > 0 && Number(i?.height) > 0), 'warning', { code: 'image-size-unknown', field: 'images', message: 'Some images have no recorded size.', fix: 'Re-upload them: their size lets the page reserve space and avoids layout jumps.' })
  check(list(page.faq).filter((f) => text(f?.q) && text(f?.a)).length >= 3, 'warning', { code: 'faq-thin', field: 'faq', message: 'Fewer than 3 questions in the FAQ.', fix: 'Add the questions buyers ask on WhatsApp: they become FAQ results in Google.' })
  check(list(page.benefits).length >= 3, 'warning', { code: 'benefits-thin', field: 'benefits', message: 'Fewer than 3 benefits.', fix: 'List at least 3 specific benefits with proof (days, ingredients).' })
  check(words(plain(page.summaryHtml)).length >= 25, 'warning', { code: 'summary-thin', field: 'summaryHtml', message: 'The summary text is very short.', fix: 'Write at least 2-3 sentences describing the product: pages with real text outrank pages with only pictures.' })
  const labels = list(p.packageOptions).map((x) => norm(x?.label)).filter(Boolean)
  check(new Set(labels).size === labels.length, 'warning', { code: 'duplicate-package-names', field: 'packageOptions', message: 'Two packages share a name.', fix: 'Name each package differently so each offer is distinct.' })
  check(list(p.packageOptions).every((x) => words(x?.label).length >= 2), 'warning', { code: 'package-name-short', field: 'packageOptions', message: 'A package name is a single word.', fix: 'Describe what is inside ("Collagen face cream and serum set").' })
  check(!(title === title.toUpperCase() && /[A-Z]{6,}/.test(title)), 'warning', { code: 'title-all-caps', field: 'seoTitle', message: 'The title is in capital letters.', fix: 'Use normal capitalisation: Google may rewrite shouted titles.' })
  check(!seo.noindex, 'warning', { code: 'noindex-on', field: 'noindex', message: 'This page is hidden from Google ("noindex" is on).', fix: 'Turn it off when you want the page to appear in search results.' })

  const score = Math.max(0, 100 - errors.length * 20 - warnings.length * 4)
  return { score, grade: score >= 90 ? 'excellent' : score >= 75 ? 'good' : score >= 50 ? 'needs work' : 'poor', errors, warnings, passed, title, description }
}

/**
 * What the sitemap needs to know about one rendered product page: the day it was last published, its photos as absolute URLs (so
 * Google Images finds them) and whether the admin hid it. Pure; the build calls it once per product.
 */
export function pageSeoFacts(snapshot, siteUrl, { deliveryBase = '/media' } = {}) {
  const base = String(siteUrl || '').replace(/\/+$/, '')
  const abs = (key) => {
    const u = /^https?:\/\//.test(key) ? key : `${String(deliveryBase).replace(/\/+$/, '')}/${String(key).replace(/^\/+/, '')}`
    return /^https?:\/\//.test(u) ? u : base ? `${base}${u.startsWith('/') ? '' : '/'}${u}` : ''
  }
  const at = snapshot && snapshot.publishedAt ? new Date(snapshot.publishedAt) : null
  return {
    lastmod: at && !Number.isNaN(at.getTime()) ? at.toISOString().slice(0, 10) : undefined,
    images: ((snapshot && snapshot.images) || []).map((i) => (i && i.r2Key ? abs(i.r2Key) : '')).filter(Boolean),
    noindex: seoSettings(snapshot).noindex === true,
  }
}
