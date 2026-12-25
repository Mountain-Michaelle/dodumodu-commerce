import { test } from 'node:test'
import assert from 'node:assert/strict'
import { seoAudit, structuredData, seoSettings, pageSeoFacts } from './seo.mjs'
import { renderProduct } from './render-product.mjs'
import { sitemapFiles, robotsTxt } from '../src/staticAssets.ts'

const good = () => ({
  slug: 'collagen-serum',
  publishedAt: '2026-12-20T10:00:00Z',
  product: {
    id: 1, slug: 'collagen-serum', name: 'Collagen Serum', price: 1500000,
    description: 'A collagen serum for glowing skin, delivered across Nigeria with pay on delivery available.',
    seoTitle: 'Collagen Serum Nigeria - Glow Skin Fast | Dodumo',
    seoDescription: 'Buy the Dodumo collagen serum in Nigeria. Hydrates, smooths and brightens skin. Free delivery in Lagos and Ogun, pay on delivery available.',
    packageOptions: [
      { id: 'one', label: 'Single bottle', price: 1500000, discountTiers: [{ minQuantity: 1, discountBps: 3500 }] },
      { id: 'two', label: 'Family pack', price: 2800000, discountTiers: [{ minQuantity: 1, discountBps: 4000 }] },
    ],
  },
  page: {
    summaryHtml: '<p>' + 'serum collagen glow '.repeat(10) + '</p>',
    benefits: [{ title: 'a', body: 'b' }, { title: 'c', body: 'd' }, { title: 'e', body: 'f' }],
    faq: [{ q: 'Safe?', a: 'Yes' }, { q: 'Fast?', a: 'Yes' }, { q: 'Cod?', a: 'Yes' }],
    ratingValue: '4.9', ratingCount: '10',
    storefront: { seo: { focusKeyword: 'collagen serum' } },
  },
  images: [1, 2, 3].map((n) => ({ r2Key: `u/${n}.jpg`, altText: `collagen serum bottle ${n}`, width: 800, height: 800 })),
  freeDeliveryStates: ['Lagos'],
})

test('a complete page passes the audit with no errors', () => {
  const a = seoAudit(good())
  assert.equal(a.errors.length, 0)
  assert.ok(a.score >= 75, `score ${a.score}`)
})

test('missing image, alt text, description and price are blocking errors', () => {
  const s = good(); s.images = []; s.product.description = ''; s.product.seoDescription = ''; s.product.price = 0; s.product.packageOptions = []
  const codes = seoAudit(s).errors.map((e) => e.code)
  for (const c of ['no-image', 'description-missing', 'price-missing']) assert.ok(codes.includes(c), c)
  const t = good(); t.images[0].altText = ''
  assert.ok(seoAudit(t).errors.some((e) => e.code === 'image-alt-missing'))
})

test('warnings lower the score but never block', () => {
  const s = good(); s.page.faq = []; s.product.seoTitle = 'Short'
  const a = seoAudit(s)
  assert.equal(a.errors.length, 0)
  assert.ok(a.warnings.some((w) => w.code === 'title-length'))
  assert.ok(a.score < seoAudit(good()).score)
})

test('structured data: Product with AggregateOffer for packages, FAQ and noindex setting', () => {
  const g = JSON.parse(structuredData(good(), { canonicalUrl: 'https://dodumo.com/collagen-serum/', siteUrl: 'https://dodumo.com', imageUrls: ['https://dodumo.com/media/u/1.jpg'] }))['@graph']
  const types = g.map((n) => n['@type'])
  for (const t of ['Product', 'FAQPage', 'BreadcrumbList']) assert.ok(types.includes(t), t)
  const product = g.find((n) => n['@type'] === 'Product')
  assert.equal(product.offers['@type'], 'AggregateOffer')
  assert.equal(product.offers.offerCount, 2)
  assert.equal(seoSettings({ page: { storefront: { seo: { noindex: true } } } }).noindex, true)
})

test('sitemap: lastmod and images are listed, noindex pages are left out, robots allows the site', () => {
  const facts = pageSeoFacts(good(), 'https://dodumo.com', { deliveryBase: '/media' })
  assert.equal(facts.lastmod, '2026-12-20')
  assert.equal(facts.images[0], 'https://dodumo.com/media/u/1.jpg')
  const xml = sitemapFiles('https://dodumo.com', { 'collagen-serum': facts, hidden: { noindex: true }, legacy: true })['sitemap.xml']
  assert.match(xml, /<lastmod>2026-12-20<\/lastmod>/)
  assert.match(xml, /<image:loc>https:\/\/dodumo.com\/media\/u\/1.jpg<\/image:loc>/)
  assert.ok(!xml.includes('/hidden/'))
  assert.match(xml, /\/legacy\//)
  assert.match(robotsTxt('https://dodumo.com'), /Allow: \//)
})

test('the rendered page carries robots noindex only when the admin asked for it', () => {
  const base = { publishRef: 'pub_0123456789abcdef0123', ...good(), testimonials: [], deliveryOptions: [], discountTiers: [], maxOrderQuantity: 20, paymentRules: {} }
  assert.match(renderProduct(base, {}), /name="robots" content="index, follow, max-image-preview:large/)
  base.page.storefront = { seo: { noindex: true } }
  assert.match(renderProduct(base, {}), /name="robots" content="noindex, nofollow"/)
})
