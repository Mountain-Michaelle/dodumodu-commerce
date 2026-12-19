import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRich, lazyName } from './rich-copy.mjs'
import { renderProduct } from './render-product.mjs'

test('style attributes become classes in one block whose hash joins the page policy', () => {
  const r = createRich()
  const out = r.apply('<p style="color: #b00020; font-size: 20px">Hi <strong style="text-decoration: underline">there</strong></p>', true)
  assert.ok(!/style=/.test(out))
  assert.match(out, /<p class="cp[0-9a-z]+">/)
  const css = r.css()
  assert.match(css, /body \.cp[0-9a-z]+\{color:#b00020;font-size:20px\}/)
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

test('editor noise is removed, what the writer chose is kept', () => {
  const r = createRich()
  const out = r.apply('<p style="text-align:left;font-family:-apple-system, &quot;Segoe UI&quot;, sans-serif;display:block;width:100%;max-width:none;padding:0px;margin:0px 0px 22px;color:rgb(255, 194, 71)"><span style="font-family:-apple-system, Roboto"><span style="text-align:center;font-size:16px">Hi   there</span></span></p>')
  assert.equal(out, '<p class="' + out.match(/class="([^"]+)"/)[1] + '"><span class="' + out.match(/<span class="([^"]+)"/)[1] + '">Hi there</span></p>')
  const css = r.css()
  assert.match(css, /text-align:left;margin:0 0 22px;color:#ffc247\}/)
  assert.match(css, /\{font-size:16px\}/)
  assert.ok(!/display:block|width:100%|apple-system|text-align:center/.test(css.slice(css.indexOf('body .cp'))))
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
  const out = {}
  const html = renderProduct(rich, { css: 'body{margin:0}', csp, siteUrl: 'https://x.test', out })
  assert.ok(!/\sstyle="/.test(html.replace(/<style[\s\S]*?<\/style>/g, '')), 'no style attribute left')
  assert.match(html, /class="rich-copy"/)
  assert.match(html, /<div class="cta-line cta-copy cta-copy--[a-z]+[^"]*rich-copy">/)
  assert.match(html, /<p class="cta-line cta-copy[^"]*">Plain<\/p>/)
  const block = html.match(/<style>(\.rich-copy[\s\S]*?)<\/style>/)[1]
  assert.match(block, /color:#b00020/, 'the first-screen summary is styled by the page itself')
  assert.ok(!/text-align:center/.test(block), 'copy below the first screen is not in the page')
  assert.ok(/text-align:center/.test(out.lazyCss), 'it is in the lazy file')
  const link = html.match(/<link rel="stylesheet" media="print" data-rc href="(\/rc\/[^"/]+\/([A-Za-z0-9]+)\.css)">/)
  assert.ok(link, 'the page names the lazy file')
  assert.equal(link[2], lazyName(out.lazyCss), 'the name is the fingerprint of its text')
  assert.ok(html.includes(`sha256-${createHash('sha256').update(block).digest('base64')}`))
  const plain = renderProduct(base, { css: 'body{margin:0}', csp, siteUrl: 'https://x.test' })
  assert.ok(!plain.includes('rich-copy'))
})

test('a page whose only formatted text is below the first screen carries no inline block, just the link, and the file brings the base look', () => {
  const only = { ...base, page: { ...base.page, storefront: { middleCta: { description: '<p style="text-align:center">Hi</p>' } } } }
  const out = {}
  const html = renderProduct(only, { css: 'body{margin:0}', siteUrl: 'https://x.test', out })
  assert.ok(!/<style>\.rich-copy/.test(html))
  assert.match(html, /data-rc href="\/rc\//)
  assert.match(out.lazyCss, /^\.rich-copy>:first-child/)
})
