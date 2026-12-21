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
// The renderer reads the storefront settings from page.storefront.
snapshot.page = { ...snapshot.page, storefront: snapshot.storefront }
delete snapshot.storefront
const hrefs = (html) => [...html.matchAll(/<a\b[^>]*\shref="([^"]*)"/g)].map((m) => m[1])

test('every link on the page stays on the page, or is customer care', () => {
  const html = renderProduct(snapshot, { css: '', jsPath: '/site.js', siteUrl: 'https://shop.example.com' })
  const bad = hrefs(html).filter((h) => !(h.startsWith('#') || h.startsWith('tel:') || h.startsWith('mailto:') || h === '/glow-serum/'))
  assert.deepEqual(bad, [])
  assert.ok(!html.includes('href="/"') && !html.includes('href="/#products"'), 'no homepage link')
  assert.ok(hrefs(html).filter((h) => h === '/glow-serum/').length >= 2, 'logo and breadcrumbs lead back to this page')
})

const footerOf = (snap) => renderProduct(snap, { css: '', jsPath: '/site.js' }).match(/<ul class="footer-links">.*?<\/ul>/s)[0]

test('footer links to other places are dropped; a saved "Home" link becomes the support email, with the mail icon', () => {
  const links = footerOf(snapshot)
  assert.ok(!links.includes('example.com') && !links.includes('/privacy'))
  assert.ok(links.includes('tel:+2348000000000') && links.includes('mailto:a@b.co'), 'the page\'s own saved links are rendered')
  assert.ok(!links.includes('icon-home') && !links.includes('>Home<'), 'no home icon or Home link in the footer')
  assert.ok(links.includes('<li><a href="mailto:support@dodumo.com"><svg class="icon" aria-hidden="true"><use href="#icon-mail"></use></svg>Email us</a></li>'), links)
})

test('the support email is never shown twice', () => {
  const twice = { ...snapshot, page: { ...snapshot.page, storefront: { footer: { copyright: 'c', text: '', links: [
    { label: 'Home', href: '/' }, { label: 'Write to us', href: 'mailto:support@dodumo.com' }, { label: 'Home again', href: '/' },
  ] } } } }
  const links = footerOf(twice)
  assert.equal((links.match(/mailto:support@dodumo\.com/g) || []).length, 1)
  assert.ok(links.includes('Write to us') && !links.includes('Email us'), 'the footer\'s own email link wins; the Home links are dropped')
})

test('the admin cannot save a link that leaves the page', () => {
  for (const ok of ['#faq', 'tel:+2348000000000', 'mailto:a@b.co', '/']) assert.ok(isSafeFooterHref(ok), ok)
  for (const no of ['https://example.com', '/privacy', '//evil.com', 'javascript:alert(1)', 'http://x.com']) assert.ok(!isSafeFooterHref(no), no)
})
