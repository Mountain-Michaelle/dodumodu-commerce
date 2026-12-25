// Storefront section configuration: visibility, order, CTA bands, footer and checkout safety.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderProduct } from './render-product.mjs'
import { mergeStorefront, isSafeFooterHref, normalizeStorefront } from '../../dodumodu_site/shared/scripts/storefrontSections.js'

const base = {
  publishRef: 'pub_0123456789abcdef0123',
  slug: 'glow-serum',
  product: { id: 1, slug: 'glow-serum', name: 'Radiance Glow Serum', description: 'Serum', price: 1500000, packageOptions: [] },
  page: {
    summaryHtml: 'Bright <strong>skin</strong>',
    benefits: [{ icon: 'shield', title: 'Gentle', body: 'For daily use' }],
    howToUse: [{ title: 'Apply', body: 'Use 3 drops.' }],
    faq: [{ q: 'Safe?', a: 'Yes.' }],
    sectionTitles: {}, ratingValue: '4.9', ratingCount: '10',
  },
  images: [{ r2Key: 'uploads/hero.jpg', altText: 'hero' }],
  testimonials: [
    { r2Key: null, title: 'Ada', description: 'Great', kind: 'review' },
    { r2Key: 'uploads/w.png', title: 'Shot', description: '', kind: 'whatsapp', width: 540, height: 960 },
  ],
  maxOrderQuantity: 20,
}
const render = (storefront) => renderProduct({ ...base, page: { ...base.page, ...(storefront ? { storefront } : {}) } }, { siteUrl: 'https://shop.example.com' })
const ALL = ['gallery', 'summary', 'benefits', 'testimonials', 'middleCta', 'whatsapp', 'howToUse', 'order', 'faq', 'finalCta', 'footer']
const MARKERS = {
  gallery: 'class="hero"', summary: 'product-summary', benefits: 'id="benefits"', testimonials: 'testimonials-title',
  middleCta: 'id="cta-middle"', whatsapp: 'whatsapp-title', howToUse: 'how-to-use-title', order: 'id="order-form"',
  faq: 'faq-title', finalCta: 'id="cta-final"', footer: 'class="site-footer"',
}
const ids = (html) => [...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1])

test('every section is visible by default and an old snapshot renders without a storefront key', () => {
  const html = render()
  for (const id of ALL) assert.ok(html.includes(MARKERS[id]), id)
  assert.ok(!html.includes('<!--section:'), 'no internal markers leak')
  assert.ok(!html.match(/\{\{[A-Z_]+\}\}/))
})

test('each section hides independently and comes back when re-enabled', () => {
  for (const id of ALL) {
    const hidden = render({ sections: { [id]: { enabled: false } } })
    assert.ok(!hidden.includes(MARKERS[id]), `${id} hidden`)
    for (const other of ALL.filter((x) => x !== id && !(id === 'order' && x === 'order'))) {
      assert.ok(hidden.includes(MARKERS[other]), `${other} survives hiding ${id}`)
    }
    assert.ok(render({ sections: { [id]: { enabled: true } } }).includes(MARKERS[id]), `${id} restored`)
  }
})

test('hiding the summary keeps one accessible H1; hiding one intro column switches to one column', () => {
  const html = render({ sections: { summary: { enabled: false } } })
  assert.equal(html.match(/<h1\b/g).length, 1)
  assert.ok(html.includes('class="visually-hidden">Radiance Glow Serum</h1>'))
  assert.ok(html.includes('product-layout product-layout--single'))
  assert.ok(!render({ sections: { gallery: { enabled: false } } }).includes('rel="preload" as="image"'), 'no hero preload without a gallery')
})

test('both CTA bands accept multiline, escaped descriptions', () => {
  // Plain text (no tags) is escaped and keeps its paragraphs and line breaks. Text that carries tags is formatted copy: see rich-copy.test.mjs.
  const description = 'First 3 < 5 line\nsame paragraph\n\nSecond & last'
  const html = render({ middleCta: { description }, finalCta: { description } })
  const expected = '<p class="cta-line cta-copy cta-copy--center">First 3 &lt; 5 line<br>same paragraph</p><p class="cta-line cta-copy cta-copy--center">Second &amp; last</p>'
  assert.equal(html.split(expected).length, 3)
})

test('all four alignments work and the subtle background can be added and removed', () => {
  for (const alignment of ['left', 'center', 'right', 'justify']) {
    assert.ok(render({ middleCta: { alignment } }).includes(`cta-copy--${alignment}`), alignment)
  }
  assert.ok(render({ finalCta: { background: 'subtle' } }).includes('cta-copy--panel'))
  assert.ok(!render({ finalCta: { background: 'none' } }).includes('cta-copy--panel'))
})

test('the CTA description font size: 16px and 20px for either band, nothing added by default, an unknown value is ignored', () => {
  for (const key of ['middleCta', 'finalCta']) {
    assert.ok(render({ [key]: { fontSize: '16' } }).includes('cta-copy--fs16'), `${key} 16`)
    assert.ok(render({ [key]: { fontSize: '20' } }).includes('cta-copy--fs20'), `${key} 20`)
    assert.ok(!/cta-copy--fs/.test(render({ [key]: { fontSize: 'default' } })), `${key} default`)
    assert.ok(!/cta-copy--fs/.test(render({ [key]: { fontSize: '99" onclick="x' } })), `${key} junk is never put in a class`)
  }
  const both = render({ middleCta: { fontSize: '20' }, finalCta: { fontSize: '16' } })
  assert.ok(both.includes('cta-copy--fs20') && both.includes('cta-copy--fs16'), 'the two bands are independent')
  assert.ok(!/cta-copy--fs/.test(render({})), 'an untouched page renders exactly as before')
})

test('CTA heading, description, button and note are independently configurable', () => {
  const html = render({ middleCta: { showHeading: false, showDescription: false, buttonText: 'Buy today', note: 'Note here' } })
  const band = html.match(/<section class="section cta-band" id="cta-middle"[^>]*>[\s\S]*?<\/section>/)[0]
  assert.ok(band.includes('aria-label="Ready to place your order?"') && !band.includes('<h2'))
  assert.ok(!band.includes('cta-line') && band.includes('>Buy today</a>') && band.includes('Note here'))
  const noButton = render({ middleCta: { showButton: false, showNote: false } }).match(/id="cta-middle"[\s\S]*?<\/section>/)[0]
  assert.ok(!noButton.includes('cta-btn') && !noButton.includes('cta-note'))
  assert.ok(!render({ middleCta: { showHeading: false, showDescription: false, showButton: false, showNote: false } }).includes('id="cta-middle"'), 'empty band leaves no markup')
})

test('footer copy and links update; unsafe destinations are rejected and never rendered', () => {
  const html = render({ footer: { copyright: '© Dodu', text: 'Legal <text>', links: [
    { label: 'FAQ', href: '#faq' }, { label: 'Mail', href: 'mailto:help@dodumodu.com' },
    { label: 'Bad', href: 'javascript:alert(1)' }, { label: 'Site', href: 'https://dodumodu.com/about' },
  ] } })
  assert.ok(html.includes('<p class="footer-copyright">© Dodu Legal &lt;text&gt;</p>'))
  assert.ok(/<li><a href="#faq"><svg class="icon" aria-hidden="true"><use href="#icon-chevron-right"><\/use><\/svg>FAQ<\/a><\/li>/.test(html) && /href="mailto:help@dodumodu.com"><svg class="icon" aria-hidden="true"><use href="#icon-mail">/.test(html) && html.includes('href="mailto:help@dodumodu.com"') && !html.includes('dodumodu.com/about'), 'a link that leaves the page is not rendered')
  assert.ok(!html.includes('javascript:'))
  for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://x.com', '//evil.com', 'vbscript:x', 'https://user:pw@x.com', 'relative/path', 'https://localhost', 'https://dodumodu.com', '/about']) {
    assert.equal(isSafeFooterHref(bad), false, bad)
  }
  for (const good of ['/', '#faq', 'tel:+2348000000000', 'mailto:a@b.co']) assert.equal(isSafeFooterHref(good), true, good)
})

test('saved ordering decides the render order and the intro stays together', () => {
  const html = render({ sections: { faq: { order: 1 }, finalCta: { order: 2 }, benefits: { order: 200 } } })
  const at = (marker) => html.indexOf(marker)
  assert.ok(at('faq-title') < at('id="cta-final"') && at('id="cta-final"') < at('product-layout'))
  assert.ok(at('product-layout') < at('id="benefits"'))
  assert.ok(html.includes('<section class="hero"') && html.indexOf('class="hero"') < html.indexOf('product-summary'), 'gallery stays left of summary')
})

test('a hidden order form leaves no anchor to it and the sticky header targets a real element', () => {
  const html = render({ sections: { order: { enabled: false } } })
  assert.ok(!html.includes('#order-form') && !html.includes('id="order-form"'))
  assert.ok(html.includes('href="#main-content" class="skip-link"'))
  assert.ok(html.includes('data-stick-hide=".site-footer"'))
  assert.ok(render({ sections: { order: { enabled: false }, footer: { enabled: false } } }).includes('data-stick-hide="#main-content"'))
})

test('no duplicate ids and every aria-labelledby points at a real id', () => {
  for (const sf of [undefined, { sections: { benefits: { enabled: false }, summary: { enabled: false } } }]) {
    const html = render(sf)
    const list = ids(html)
    assert.deepEqual(list.filter((id, i) => list.indexOf(id) !== i), [])
    for (const [, ref] of html.matchAll(/aria-labelledby="([^"]+)"/g)) assert.ok(list.includes(ref), ref)
    assert.equal((html.match(/data-stick-sentinel/g) || []).length, 1)
  }
})

test('the sticky marker sits right after the intro, whatever happens to Benefits', () => {
  const afterIntro = (html) => /<div class="product-layout[^"]*">[\s\S]*?<\/div>\s*<div class="stick-sentinel" data-stick-sentinel/.test(html)
  for (const sf of [undefined, { sections: { benefits: { enabled: false } } }, { sections: { benefits: { order: 500 }, faq: { order: 5 } } }, { sections: { gallery: { enabled: false } } }]) {
    const html = render(sf)
    assert.equal((html.match(/data-stick-sentinel/g) || []).length, 1)
    assert.ok(afterIntro(html), JSON.stringify(sf))
  }
  const noIntro = render({ sections: { gallery: { enabled: false }, summary: { enabled: false } } })
  assert.equal((noIntro.match(/data-stick-sentinel/g) || []).length, 1)
})

test('checkout fields, names, Turnstile and submit behaviour hooks are unchanged; only labels move', () => {
  const field = (html) => [...html.matchAll(/<(input|select|textarea|button)\b[^>]*>/g)].map((m) => m[0].replace(/>[^<]*$/, '')).join('\n')
  const before = render()
  const after = render({ order: { labels: { customerName: 'Your name', submit: 'Send order' }, intro: 'Hi', submitNote: '' } })
  assert.equal(field(before), field(after))
  assert.ok(after.includes('<label for="customerName">Your name</label>') && after.includes('class="submit-button">Send order</button>'))
  assert.ok(after.includes('id="cf-turnstile"') && after.includes('name="turnstileToken"') && !after.includes('class="submit-note"'))
})

test('partial merges keep unrelated settings and malformed values fall back to defaults', () => {
  const saved = mergeStorefront({}, { footer: { text: 'Kept' }, middleCta: { alignment: 'left' } })
  const next = mergeStorefront(saved, { finalCta: { note: 'New' } })
  assert.equal(next.footer.text, 'Kept')
  assert.equal(next.middleCta.alignment, 'left')
  assert.equal(next.finalCta.note, 'New')
  const bad = normalizeStorefront({ sections: { faq: { enabled: 'yes', order: -5 } }, rogue: 1 })
  assert.equal(bad.sections.faq.enabled, true)
  assert.equal(bad.sections.faq.order, 90)
  assert.ok(!('rogue' in bad))
})

test('bottom order button: on by default, text and visibility come from the admin, text is escaped, never without an order form', () => {
  const dock = (html) => (html.match(/<div class="order-dock"[^>]*>[\s\S]*?<\/div>/) || [''])[0]
  const def = dock(render())
  assert.ok(def.includes('href="#order-form"') && def.includes('aria-label="Place your order now"'), 'default: on, named "Place your order now"')
  assert.ok(def.includes('class="dock-art"') && def.includes('class="dock-arrow"') && !def.includes('<text'), 'default wording = the brand art with drawn letters')
  assert.ok(def.includes('stroke="url(#dkg)"') && def.includes('class="vp vh"') && def.includes('class="vq vh"'), 'gold-orange gradient veins on the pill and on the pointer, hidden until the lazy script moves them')
  assert.ok(!/<(script|style)/.test(def), 'no script or style inside the button')
  const custom = dock(render({ dock: { text: 'Buy now - pay on delivery' } }))
  assert.ok(custom.includes('aria-label="Buy now - pay on delivery"') && custom.includes('>Buy now - pay on delivery</text>'), 'custom text is drawn live in the same pill')
  const hostile = dock(render({ dock: { text: '<img src=x onerror=alert(1)>' } }))
  assert.ok(!hostile.includes('<img') && hostile.includes('&lt;img'), 'escaped')
  assert.equal(dock(render({ dock: { enabled: false } })), '', 'disabled in admin -> not in the page at all')
  assert.equal(dock(render({ sections: { order: { enabled: false } } })), '', 'no order form -> no button pointing at it')
  assert.ok(dock(render({ dock: { text: '   ' } })).includes('aria-label="Place your order now"'), 'blank text falls back')
  assert.ok(!render().match(/\{\{[A-Z_]+\}\}/), 'no placeholder leaks')
})

test('WhatsApp field: label reads "WhatsApp number (if different)" with no "(optional)" tag; an admin override still wins', () => {
  const label = (html) => (html.match(/<label for="whatsapp">([\s\S]*?)<\/label>/) || [, ''])[1]
  assert.equal(label(render()), 'WhatsApp number (if different)')
  assert.ok(!label(render()).includes('optional'), 'no optional tag')
  assert.equal(label(render({ order: { labels: { whatsapp: 'Another WhatsApp number' } } })), 'Another WhatsApp number')
})

test('bottom order button: the discount badge value is the best package saving, rounded down, baked at build time', async () => {
  const { bestPackageOff } = await import('./dock-art.mjs')
  const base = { price: 1000000 }
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 1, price: 1000000 }, { quantity: 2, price: 1500000 }, { quantity: 3, price: 1650000 }] }), 45)
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 2, price: 1100001 }] }), 44.9, 'rounded down to a tenth, never over-promises')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 1, price: 1000000, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 3, discountBps: 2750 }] }, { quantity: 2, price: 2000000, discountTiers: [{ minQuantity: 2, discountBps: 1000 }] }] }), 27.5, 'the package quantity discounts count')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 1, price: 1000000, discountPercent: 12 }] }), 12, 'the old whole-percent field counts')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 1, price: 1000000 }] }), 0, 'no saving, no badge')
  assert.equal(bestPackageOff({ ...base, packageOptions: [] }), 0)
  assert.equal(bestPackageOff({ price: 0, packageOptions: [{ quantity: 2, price: 1 }] }), 0)
  const tiers = [{ minQuantity: 1, discountPercent: 0 }, { minQuantity: 2, discountPercent: 10 }, { minQuantity: 5, discountPercent: 25 }]
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 1, price: 1000000 }] }, tiers), 0, 'product-level tiers never reach a packaged order, so they promise nothing')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 2, price: 1500000 }] }, tiers), 25, 'product tiers ignored; the bundle saving counts')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 3, price: 1650000 }] }, [{ minQuantity: 2, discountPercent: 10 }]), 45, 'a bigger bundle saving still wins')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 1, price: 1000000 }] }, [{ minQuantity: 1, discountPercent: 0 }]), 0, 'zero tiers: no badge')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 1, price: 1000000 }] }, [{ minQuantity: 2, discountPercent: 95 }]), 0, 'out-of-range tiers ignored')
  assert.equal(bestPackageOff({ ...base }, tiers), 25, 'no packages at all: the product tiers still count')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 1, price: 1000000, discountTiers: [{ minQuantity: 1, discountBps: 4000 }, { minQuantity: 5, discountBps: 5500 }] }] }, tiers), 55, 'package tiers are what count (the real Glow Serum shape)')
  assert.equal(bestPackageOff({ ...base, packageOptions: [{ quantity: 2, price: 100 }] }), 90, 'capped')
})
