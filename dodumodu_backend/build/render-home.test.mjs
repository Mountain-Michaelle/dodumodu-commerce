// The homepage (/): model, sections, composition, CSP. Pure functions over published snapshots; no browser, no database.
// Run by `node --test build/*.test.mjs` (part of test:deploy).
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { renderHome, homeCsp } from './render-home.mjs'
import { buildHomeModel } from './home/model.mjs'

const CSS = 'body{margin:0}.card{display:block}'
const SPRITE = '<svg class="dm-defs" width="0" height="0" aria-hidden="true"><symbol id="dm-logo"/><symbol id="icon-chevron-left"/><symbol id="icon-chevron-right"/></svg>'
const FRAME = '<!doctype html><html lang="en"><head><meta charset="utf-8">{{HOME_HEAD}}<link rel="stylesheet" href="/home.aaaaaaaa.min.css"></head><body>{{SPRITE}}{{HOME_HEADER}}<main id="main">{{HOME_MAIN}}</main>{{HOME_FOOTER}}<script src="/home.bbbbbbbb.min.js" defer></script></body></html>'
const OPTS = { css: CSS, sprite: SPRITE, deliveryBase: '/media', imageMode: 'transform', siteUrl: 'https://shop.example' }

const pkg = (id, label, quantity, price, tiers = [[1, 0]]) => ({ id, label, quantity, price, discountTiers: tiers.map(([minQuantity, discountBps]) => ({ minQuantity, discountBps })) })
const row = (slug, name, over = {}) => ({
  slug, name, price: over.price ?? 1500000,
  snapshot: {
    product: { slug, name, price: over.price ?? 1500000, packageOptions: over.packages ?? [] },
    page: { ratingValue: '4.9', ratingCount: '1,048', ...(over.page ?? {}) },
    images: over.images ?? [{ r2Key: `uploads/${slug}.jpg`, altText: '', width: 800, height: 800 }],
    testimonials: over.testimonials ?? [],
    paymentRules: over.paymentRules ?? { codStates: ['Lagos'] },
  },
})
const render = (rows, extra = {}) => renderHome(FRAME, rows, { ...OPTS, ...extra })

test('empty catalogue: a real page with no products, links, offer, reviews or invented content', () => {
  const { html, model } = render([])
  assert.equal(model.items.length, 0)
  assert.match(html, /<h1 id="hero-h">Skincare, simply delivered\.<\/h1>/)
  assert.match(html, /Our collection is being prepared/)
  assert.doesNotMatch(html, /id="products"|id="offers"|id="reviews"|class="card"|class="nav"|Shop now|btn-primary/)
  assert.doesNotMatch(html, /lorem|placeholder|coming soon|₦/i)
  assert.match(html, /<footer class="ft">/)
  assert.match(html, /\u00a9 DODUMODU/)
  assert.doesNotMatch(html, /Pay on delivery/, 'no policy claim without a product to back it')
})

test('populated catalogue: real names, real prices, links to /slug/, flagship first', () => {
  const { html, model } = render([row('toner', 'Vitamin C Toner', { price: 1200000 }), row('glow-serum', 'Glow Serum', { price: 1500000 })])
  assert.deepEqual(model.items.map((i) => i.slug), ['glow-serum', 'toner'])
  assert.match(html, /<a class="card" href="\/glow-serum\/">/)
  assert.match(html, /<a class="card" href="\/toner\/">/)
  assert.match(html, /Glow Serum<\/h3>/)
  assert.match(html, /₦15,000/)
  assert.match(html, /₦12,000/)
  assert.match(html, /<a class="btn btn-primary" href="\/glow-serum\/">Shop Glow Serum<\/a>/)
  assert.match(html, /<section class="hero" data-home-hero aria-labelledby="hero-h">/)
  assert.match(html, /Pay on delivery is available in selected states/)
})

test('pay on delivery is claimed only when some published product really offers it', () => {
  const { html } = render([row('glow-serum', 'Glow Serum', { paymentRules: { codStates: [] } })])
  assert.doesNotMatch(html, /Pay on delivery/)
})

test('package prices use the real per-package arithmetic and discounts, and only real discounts become badges or an offer', () => {
  const rows = [
    row('glow-serum', 'Glow Serum', { packages: [pkg('one', '1 bottle', 1, 1500000), pkg('duo', '2 bottles', 2, 2700000, [[1, 2750], [2, 3000]]), pkg('trio', 'Buy 2 get 1 free', 3, 3000000, [[1, 2709]])] }),
    row('toner', 'Vitamin C Toner', { packages: [pkg('a', '1 bottle', 1, 1200000), pkg('b', '3 bottles', 3, 3300000)] }),
  ]
  const { html, model } = render(rows)
  const serum = model.items[0]
  assert.equal(serum.price.from, 1500000, 'from = the cheapest package at one unit')
  assert.equal(serum.price.ranged, true)
  assert.equal(serum.price.maxBps, 3000, '"up to" is the largest tier any package carries')
  assert.match(html, /Save up to 30%/)
  assert.match(html, /From ₦15,000/)
  // 27.5% off 2 bottles at 1 unit: 2,700,000 - round(2,700,000 x 0.275) = 1,957,500 kobo
  assert.deepEqual({ pct: model.offer.pct, amount: model.offer.amount, subtotal: model.offer.subtotal }, { pct: '27.5', amount: 1957500, subtotal: 2700000 })
  assert.match(html, /Glow Serum: 2 bottles<\/h2><p>Save 27\.5%\. ₦19,575 instead of ₦27,000\./)
  // the toner has no discount: no badge, and it is not the offer
  assert.doesNotMatch(html.match(/<li data-home-product><a class="card" href="\/toner\/">.*?<\/a><\/li>/)[0], /card-badge/)
  assert.equal(model.offer.item.slug, 'glow-serum')
})

test('no discount anywhere means no offer section and no Offers link', () => {
  const { html, model } = render([row('glow-serum', 'Glow Serum', { packages: [pkg('one', '1 bottle', 1, 1500000)] })])
  assert.equal(model.offer, null)
  assert.doesNotMatch(html, /id="offers"|>Offers</)
})

test('responsive header uses reusable inline icons and a labelled mobile navigation control', () => {
  const { html } = render([row('glow-serum', 'Glow Serum')])
  assert.match(html, /<div class="hd-search" role="search">/)
  assert.match(html, /type="search" placeholder="What are you looking for\?" autocomplete="off" data-home-search/)
  assert.match(html, /data-home-search-status role="status" aria-live="polite"/)
  assert.match(html, /data-home-products/)
  assert.match(html, /<div class="nf" data-home-empty hidden>[\s\S]*?data-home-empty-text[\s\S]*?data-home-clear>Show all products<\/button><\/div>/, 'a real not-found block, hidden until a search finds nothing')
  assert.match(html, /<button class="hd-menu" type="button" aria-label="Open navigation" aria-expanded="false" aria-controls="home-navigation" hidden>/)
  assert.match(html, /<nav class="nav" id="home-navigation" aria-label="Main">/)
  assert.match(html, /<symbol id="home-icon-search"/)
  assert.match(html, /<symbol id="home-icon-menu"/)
  assert.match(html, /<div class="hd-slot"><header class="hd" data-home-header>/)
  assert.match(html, /<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><use href="#home-icon-search"\/><\/svg>/)
  assert.ok(html.match(/<symbol id="home-icon-search"[\s\S]*?<\/svg>/)[0].length < 2048, 'header icon sprite stays lightweight')
  assert.match(html, /<symbol id="home-icon-dcart-add"/)
  assert.match(html, /<a class="hd-cart" href="\/cart\/" aria-label="Cart">[\s\S]*?data-cart-count hidden>/)
  assert.match(html, /<button class="card-add" type="button" data-cart-add="glow-serum" data-cart-pkg="" data-cart-name="Glow Serum" aria-label="Add Glow Serum to cart">/)
})

test('ratings: the seeded column defaults are never shown, real ones are, thousands separators are read correctly', () => {
  const seeded = buildHomeModel([row('a', 'A')]).items[0].rating
  assert.equal(seeded, null, '4.9 / 1,048 is the schema default on every page nobody edited')
  assert.equal(buildHomeModel([row('a', 'A', { page: { ratingValue: '4.8', ratingCount: '120' } })]).items[0].rating.countText, '120')
  const big = buildHomeModel([row('a', 'A', { page: { ratingValue: '4.7', ratingCount: '1,200' } })]).items[0].rating
  assert.equal(big.count, 1200, '"1,200" must not be read as 1')
  assert.equal(big.countText, '1,200')
  for (const bad of [{ ratingValue: '0', ratingCount: '5' }, { ratingValue: '6', ratingCount: '5' }, { ratingValue: 'x', ratingCount: '5' }, { ratingValue: '4.5', ratingCount: '0' }, { ratingValue: '4.5', ratingCount: '' }]) {
    assert.equal(buildHomeModel([row('a', 'A', { page: bad })]).items[0].rating, null, JSON.stringify(bad))
  }
  const { html } = render([row('a', 'A', { page: { ratingValue: '4.8', ratingCount: '120' } })])
  assert.match(html, /4\.8 <span class="visually-hidden">out of 5, <\/span>\(120<span class="visually-hidden"> reviews<\/span>\)/)
})

test('reviews: only real published reviews with text; screenshots, empty and duplicate ones are left out', () => {
  const t = (title, description, kind = 'review') => ({ r2Key: null, title, description, kind })
  const { html, model } = render([
    row('glow-serum', 'Glow Serum', { testimonials: [t('Chioma', 'Brighter in two weeks.'), t('Ada', '', 'whatsapp'), t('Photo only', ''), t('Chioma', 'Brighter in two weeks.'), t('', 'No name given.')] }),
    row('toner', 'Toner', { testimonials: [t('Ngozi', 'Light and fresh.')] }),
  ])
  assert.deepEqual(model.reviews.map((r) => r.author), ['Chioma', 'Customer', 'Ngozi'])
  assert.match(html, /id="reviews"/)
  assert.match(html, /<a href="\/toner\/">Toner<\/a>/)
  assert.doesNotMatch(html, /Photo only|Ada/)
  assert.equal(render([row('a', 'A')]).html.includes('id="reviews"'), false, 'no reviews, no section')
  const many = Array.from({ length: 30 }, (_, i) => t(`P${i}`, `Quote ${i}`))
  assert.equal(buildHomeModel([row('a', 'A', { testimonials: many })]).reviews.length, 8, 'capped')
})

test('everything dynamic is escaped: names, labels, quotes, alt text; and nothing can close the JSON-LD tag', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&</script><script>alert(2)</script>'
  const { html } = render([row('glow-serum', evil, {
    packages: [pkg('one', evil, 1, 1000000, [[1, 1000]])],
    images: [{ r2Key: 'uploads/x.jpg', altText: evil, width: 10, height: 10 }],
    testimonials: [{ r2Key: null, title: evil, description: evil, kind: 'review' }],
  })])
  assert.doesNotMatch(html, /<img src=x|<script>alert/, 'no raw injected tag')
  // The attack string survives only as inert, escaped TEXT; what matters is that no real tag carries an on* or style attribute.
  const attrNames = [...html.replace(SPRITE, '').matchAll(/<[a-z][^>]*>/gi)]
    .flatMap((tag) => [...tag[0].matchAll(/\s([^\s"'=<>\/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'))?/g)].map((a) => a[1].toLowerCase()))
  assert.ok(attrNames.length > 20)
  assert.deepEqual(attrNames.filter((n) => /^on[a-z]/.test(n) || n === 'style'), [])
  assert.equal((html.match(/<script\b/g) ?? []).length, 2, 'exactly the JSON-LD data block and the one external script')
  const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]
  assert.doesNotThrow(() => JSON.parse(ld))
  assert.ok(!ld.includes('<'))
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/)
})

test('a "$&" or "$1" in a name or in the CSS stays literal text', () => {
  const { html } = render([row('glow-serum', 'Serum $& $1 $`')], { css: 'a{content:"$&"}' })
  assert.ok(html.includes('Serum $&amp; $1 $`'))
  assert.ok(html.includes('<style>a{content:"$&"}</style>'))
})

test('invalid slugs and products without a name or price are skipped, never rendered', () => {
  const { model } = render([row('Bad Slug!', 'X'), row('../x', 'Y'), row('ok-slug', ''), { slug: 'no-price', snapshot: { product: { slug: 'no-price', name: 'N' } } }, row('good', 'Good')])
  assert.deepEqual(model.items.map((i) => i.slug), ['good'])
})

test('a product without an image shows a letter tile, not a broken or invented picture', () => {
  const { html } = render([row('eye-gel', 'Eye Gel', { images: [] })])
  assert.match(html, /<span class="card-ph" aria-hidden="true">E<\/span>/)
  assert.doesNotMatch(html, /<img/)
})

for (const [imageMode, deliveryBase, widthOf] of [['transform', 'https://img.example.com', /width=(\d+),/g], ['derivative', '/media', /\.w(\d+)\./g]]) {
  test(`images (${imageMode}) only ask for widths that exist for their slot, and the hero preload matches the hero image exactly`, () => {
    const { html } = render([row('glow-serum', 'Glow Serum')], { imageMode, deliveryBase })
    const widths = (s) => [...s.matchAll(widthOf)].map((m) => Number(m[1]))
    const cardSet = html.match(/class="card-media"><img[^>]*srcset="([^"]+)"/)[1]
    const heroImg = html.match(/class="hero-media"[^>]*><img src="([^"]+)" srcset="([^"]+)" sizes="([^"]+)"/)
    assert.deepEqual(widths(cardSet), [320, 640, 960], cardSet)
    assert.deepEqual(widths(heroImg[2]), [480, 768, 1200], heroImg[2])
    const preload = html.match(/<link rel="preload" as="image" href="([^"]+)" imagesrcset="([^"]+)" imagesizes="([^"]+)"/)
    assert.deepEqual(preload.slice(1), heroImg.slice(1), 'preload and <img> share one computation')
    assert.match(html, /<img[^>]*width="800" height="800"/, 'intrinsic size is set so nothing shifts when it loads')
  })
}

test('same-origin /media delivery in transform mode serves the single original: no srcset, and still a valid page', () => {
  const { html } = render([row('glow-serum', 'Glow Serum')])
  assert.doesNotMatch(html, /srcset=|imagesrcset=/)
  assert.match(html, /<img src="\/media\/uploads\/glow-serum\.jpg" width="800" height="800"/)
})

test('no checkout, no order API, no bot check, no forms, no inline scripts or styles', () => {
  const { html } = render([row('glow-serum', 'Glow Serum', { packages: [pkg('one', '1 bottle', 1, 1500000)], testimonials: [{ r2Key: null, title: 'A', description: 'B', kind: 'review' }] })])
  for (const re of [/<form\b/i, /<input\b(?![^>]*type="search")/i, /<select\b/i, /<textarea\b/i, /<iframe\b/i, /create-order|API_BASE|page-data/, /turnstile|challenges\.cloudflare/i, /\sstyle=/i, /\son[a-z]+=/i]) {
    assert.doesNotMatch(html.replace(SPRITE, ''), re, String(re))
  }
  assert.equal((html.match(/<input\b[^>]*type="search"/gi) ?? []).length, 1, 'only the homepage product search field is present')
  const scripts = html.match(/<script\b[^>]*>/g)
  assert.equal(scripts.filter((s) => / src=/.test(s)).length, 1)
  assert.match(scripts.find((s) => / src=/.test(s)), /src="\/home\.bbbbbbbb\.min\.js"/)
})

test('real content that merely MENTIONS a cart or Turnstile never fails the build', () => {
  assert.doesNotThrow(() => render([row('glow-serum', 'Travel Cart Kit', { testimonials: [{ r2Key: null, title: 'Dee', description: 'It went straight into my cart; no Turnstile, no fuss.', kind: 'review' }] })]))
})

test('the page is deterministic: same snapshots, same bytes', () => {
  const rows = [row('glow-serum', 'Glow Serum'), row('toner', 'Toner')]
  assert.equal(render(rows).html, render(rows).html)
  assert.notEqual(render(rows).html, render([row('glow-serum', 'Glow Serum Two'), row('toner', 'Toner')]).html)
})

test('CSP: only its own script, its own inline sheet by hash, images; nothing that allows injection or leaving', () => {
  const { csp } = render([row('glow-serum', 'Glow Serum', { images: [{ r2Key: 'https://cdn.example/a.jpg', altText: '', width: 8, height: 8 }] })])
  const hash = createHash('sha256').update(CSS).digest('base64')
  assert.match(csp, new RegExp(`style-src 'sha256-${hash.replace(/[+/=]/g, '\\$&')}'(;|$)`))
  for (const need of ["default-src 'none'", "script-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'", "object-src 'none'"]) assert.ok(csp.includes(need), need)
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval|\*|connect-src|frame-src|https:\s|http:\s/)
  assert.match(csp, /img-src 'self' data:( https:\/\/cdn\.example)?(;|$)/)
  assert.equal(homeCsp({ styleHash: 'x', imageOrigins: [] }), "default-src 'none'; script-src 'self'; style-src 'sha256-x'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'")
})

test('accessibility structure: one h1, labelled landmarks and sections, skip target, no duplicate ids, alt on every image', () => {
  const { html } = render([row('glow-serum', 'Glow Serum', { packages: [pkg('one', '1 bottle', 1, 1500000), pkg('duo', '2 bottles', 2, 2700000, [[1, 2750]])], testimonials: [{ r2Key: null, title: 'A', description: 'B', kind: 'review' }] })])
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1)
  assert.match(html, /<main id="main">/)
  for (const id of ['hero-h', 'offers-h', 'reviews-h']) assert.match(html, new RegExp(`aria-labelledby="${id}"[\\s\\S]*id="${id}"`))
  assert.match(html, /<section class="sec" id="products" aria-label="Product collection">/)
  assert.doesNotMatch(html, /Shop Dodumo|Shop DODUMODU|products-h/)
  const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])
  assert.equal(new Set(ids).size, ids.length, 'duplicate ids')
  assert.ok([...html.matchAll(/<img\b[^>]*>/g)].every((m) => / alt="/.test(m[0])))
  assert.match(html, /aria-label="Main"/)
  assert.match(html, /aria-label="Footer"/)
  assert.match(html, /<button class="rv-btn rv-prev" type="button" data-reviews-prev hidden aria-label="Previous reviews">/)
})

test('the home page names the site "Dodumo" in its structured data and declares the logo for the search-result icon', () => {
  const { html } = render([row('serum', 'Serum')])
  assert.match(html, /"@type":"WebSite","name":"Dodumo"/)
  assert.match(html, /"@type":"Organization","name":"Dodumo","url":"https:\/\/shop\.example\/","logo":"https:\/\/shop\.example\/favicon-512\.png"/)
  assert.doesNotMatch(html.match(/<script type="application\/ld\+json">[\s\S]*?<\/script>/)[0], /DODUMODU/)
})
