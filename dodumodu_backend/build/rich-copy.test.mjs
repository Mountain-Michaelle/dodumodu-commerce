import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRich } from './rich-copy.mjs'
import { renderProduct } from './render-product.mjs'
import { sanitizeCopyHtml } from '../src/validation/copyHtml.ts'

test('style attributes become classes in one block whose hash joins the page policy', () => {
  const r = createRich()
  const out = r.apply('<p style="color: #b00020; font-size: 20px">Hi <strong style="text-decoration: underline">there</strong></p>', true)
  assert.ok(!/style=/.test(out))
  assert.match(out, /<p class="cp[0-9a-z]+">/)
  const css = r.css()
  assert.match(css, /body \.cp[0-9a-z]+\{color: #b00020; font-size: 20px\}/)
  const csp = r.csp("default-src 'none'; style-src 'self' 'sha256-AAAA'; img-src 'self'")
  assert.ok(csp.includes(`'sha256-${createHash('sha256').update(css).digest('base64')}'`))
  assert.match(r.inject('<head></head>'), /<style>.*<\/style><\/head>/)
})

test('a declaration that could break out of the block is dropped, and plain copy adds nothing', () => {
  const r = createRich()
  assert.ok(!/style=|cp/.test(r.apply('<span style="color: red; background: url(//x.test/a.png)">x</span>')))
  const plain = createRich()
  plain.apply('<strong>x</strong>')
  assert.equal(plain.css(), '')
  assert.equal(plain.inject('<head></head>'), '<head></head>')
})

test('the copy sanitiser keeps formatting and drops pictures, tables, scripts and links that leave the page', () => {
  const html = sanitizeCopyHtml('<h2 style="text-align:center">Big</h2><p style="color:#b00020;font-size:20px"><b>Bold</b> <u>under</u> <mark>hi</mark></p><ul><li>One</li></ul><img src="/media/a.jpg" alt="x"><a href="https://evil.test">out</a> <a href="#order-form">order</a> <script>alert(1)</script><table><tr><td>t</td></tr></table>')
  assert.match(html, /<h2 style="text-align: ?center/)
  assert.match(html, /<p style="[^"]*color/)
  for (const keep of ['<strong>Bold</strong>', '<u>under</u>', '<mark>hi</mark>', '<li>One</li>', '<a href="#order-form">order</a>']) assert.ok(html.includes(keep), keep)
  for (const gone of ['<img', 'evil.test', 'script', 'alert', '<table', '<td']) assert.ok(!html.includes(gone), gone)
  assert.ok(html.includes('out')) // the words of a removed link stay
})

const base = {
  publishRef: 'pub_0123456789abcdef0123', slug: 'glow-serum',
  product: { id: 1, slug: 'glow-serum', name: 'Radiance Glow Serum', description: 'Serum', price: 1500000, packageOptions: [] },
  page: { summaryHtml: 'Bright <strong>skin</strong>', benefits: [{ icon: 'shield', title: 'Gentle', body: 'For daily use' }], howToUse: [{ title: 'Apply', body: 'Use 3 drops.' }], faq: [{ q: 'Safe?', a: 'Yes.' }], sectionTitles: {}, ratingValue: '4.9', ratingCount: '10' },
  images: [{ r2Key: 'uploads/hero.jpg', altText: 'hero' }], testimonials: [], maxOrderQuantity: 20,
}

test('a product page with formatted summary and descriptions renders them and allows only the one extra style block', () => {
  const csp = "default-src 'none'; script-src 'self'; style-src 'self' 'sha256-AAAA'"
  const rich = { ...base, page: { ...base.page, summaryHtml: '<p style="color:#b00020">Red <strong>bold</strong></p><p>Second</p>', storefront: { middleCta: { description: '<p style="text-align:center">Centered <em>copy</em></p>' }, finalCta: { description: 'Plain\n\nParagraphs' } } } }
  const html = renderProduct(rich, { css: 'body{margin:0}', csp, siteUrl: 'https://x.test' })
  assert.ok(!/\sstyle="/.test(html.replace(/<style[\s\S]*?<\/style>/g, '')), 'no style attribute left')
  assert.match(html, /class="rich-copy"/)
  assert.match(html, /<div class="cta-line cta-copy cta-copy--[a-z]+[^"]*rich-copy">/)
  assert.match(html, /<p class="cta-line cta-copy[^"]*">Plain<\/p>/)
  const block = html.match(/<style>(\.rich-copy[\s\S]*?)<\/style><\/head>/)[1]
  assert.ok(html.includes(`sha256-${createHash('sha256').update(block).digest('base64')}`))
  const plain = renderProduct(base, { css: 'body{margin:0}', csp, siteUrl: 'https://x.test' })
  assert.ok(!plain.includes('rich-copy'))
})
