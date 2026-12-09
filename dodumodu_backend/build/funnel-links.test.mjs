// The product page is a lead funnel: no link on it may lead away from it. Only #anchors, tel:, mailto: and this page's own address.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderProduct } from './render-product.mjs'
import { isSafeFooterHref } from '../../dodumodu_site/shared/scripts/storefrontSections.js'

const snapshot = {
  publishRef: 'pub_0123456789abcdef0123', slug: 'glow-serum',
  product: { id: 1, slug: 'glow-serum', name: 'Glow', description: 'd', price: 1500000, packageOptions: [], seoTitle: null, seoDescription: null },
  page: { benefits: [], howToUse: [], faq: [], sectionTitles: {}, ratingValue: '4.9', ratingCount: '1', heroAlt: 'x', ctaText: 'Order' },
  images: [], testimonials: [], deliveryOptions: [], discountTiers: [], maxOrderQuantity: 20, paymentRules: {}, freeDeliveryStates: [],
  storefront: { footer: { copyright: 'c', text: '', links: [
    { label: 'Home', href: '/' }, { label: 'Other page', href: '/privacy' }, { label: 'Elsewhere', href: 'https://example.com/x' },
    { label: 'Order', href: '#order-form' }, { label: 'Call', href: 'tel:+2348000000000' }, { label: 'Mail', href: 'mailto:a@b.co' },
  ] } },
}
const hrefs = (html) => [...html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((m) => m[1])

test('every link on the page stays on the page, or is customer care', () => {
  const html = renderProduct(snapshot, { css: '', jsPath: '/site.js', siteUrl: 'https://shop.example.com' })
  const bad = hrefs(html).filter((h) => !(h.startsWith('#') || h.startsWith('tel:') || h.startsWith('mailto:') || h === '/glow-serum/'))
  assert.deepEqual(bad, [])
  assert.ok(!html.includes('href="/"') && !html.includes('href="/#products"'), 'no homepage link')
  assert.ok(hrefs(html).filter((h) => h === '/glow-serum/').length >= 3, 'logo, breadcrumbs and footer lead back to this page')
})

test('footer links to other places are dropped; "/" becomes this page', () => {
  const links = renderProduct(snapshot, { css: '', jsPath: '/site.js' }).match(/<ul class="footer-links">.*?<\/ul>/s)[0]
  assert.ok(!links.includes('example.com') && !links.includes('/privacy'))
  assert.ok(links.includes('href="/glow-serum/"') && links.includes('tel:'))
})

test('the admin cannot save a link that leaves the page', () => {
  for (const ok of ['#faq', 'tel:+2348000000000', 'mailto:a@b.co', '/']) assert.ok(isSafeFooterHref(ok), ok)
  for (const no of ['https://example.com', '/privacy', '//evil.com', 'javascript:alert(1)', 'http://x.com']) assert.ok(!isSafeFooterHref(no), no)
})
