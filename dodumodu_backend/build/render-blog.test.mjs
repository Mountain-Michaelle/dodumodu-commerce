// The blog: published snapshots -> model -> static pages. Pure functions; no browser, no database.
// Run by `node --test build/*.test.mjs` (part of test:deploy).
import test from 'node:test'
import assert from 'node:assert/strict'
import { buildBlogModel, PAGE_SIZE, HOME_FEATURED_MAX } from './blog/model.mjs'
import { renderBlog, assertBlogStructure } from './render-blog.mjs'
import { snap, fixtureSet } from './blog/fixtures.mjs'
import { transformBody } from './blog/body.mjs'

const FRAME = '<!doctype html><html lang="en"><head><meta charset="utf-8">{{BLOG_HEAD}}<link rel="stylesheet" href="/blog.aaaaaaaa.min.css"></head><body>{{SPRITE}}{{BLOG_HEADER}}{{BLOG_MAIN}}{{BLOG_FOOTER}}{{BLOG_SCRIPT}}</body></html>'
const CTX = { deliveryBase: '/media', imageMode: 'transform' }
const model = (posts) => buildBlogModel(posts, CTX)
const render = (m) => renderBlog(FRAME, m, { css: 'body{margin:0}', sprite: '', siteUrl: 'https://shop.example', searchJs: 'blogsearch.abcd1234.min.js', searchJsSource: '/*s*/' })

test('every published article gets a page; indexable ones are listed, linked from the archive and in the sitemap; noindex ones are not', () => {
  const m = model(fixtureSet().posts)
  const r = render(m)
  for (const s of ['harmattan-skin-care-tips', 'vitamin-c-guide', 'hidden-note']) assert.ok(r.files[`blog/${s}/index.html`], s)
  const idx = r.files['blog/index.html']
  assert.match(idx, /href="\/blog\/harmattan-skin-care-tips\/"/)
  assert.doesNotMatch(idx, /hidden-note/)
  assert.doesNotMatch(r.files['blog/rss.xml'], /hidden-note/)
  assert.doesNotMatch(r.files['blog/search.json'], /hidden-note/)
  const locs = r.entries.map((e) => e.path ?? e.loc ?? JSON.stringify(e)).join(' ')
  assert.match(locs, /harmattan-skin-care-tips/)
  assert.doesNotMatch(locs, /hidden-note/)
  assert.match(r.files['blog/hidden-note/index.html'], /<meta name="robots" content="noindex/)
})

test('sitemap lastmod is the content-update date, not the build date', () => {
  const r = render(model(fixtureSet().posts))
  const e = r.entries.find((x) => JSON.stringify(x).includes('harmattan-skin-care-tips'))
  assert.match(JSON.stringify(e), /2026-12-05/)
})

test('the search script is on archive pages only; article pages carry no script and pass the structure check', () => {
  const r = render(model(fixtureSet().posts))
  assert.match(r.files['blog/index.html'], /<script src="\/blogsearch\.abcd1234\.min\.js" defer>/)
  assert.match(r.files['blog/index.html'], /<form[^>]*role="search"|<form[^>]*action="\/blog\//)
  for (const [f, html] of Object.entries(r.files)) {
    if (!f.endsWith('.html')) continue
    const archive = f === 'blog/index.html' || /^blog\/(page|category)\//.test(f)
    assert.doesNotThrow(() => assertBlogStructure(html, f, { search: archive && /blogsearch/.test(html) }), f)
    if (/^blog\/[^/]+\/index\.html$/.test(f) && f !== 'blog/index.html') assert.doesNotMatch(html, /<script(?![^>]*ld\+json)/, f)
  }
})

test('pagination is clean: page 1 is /blog/, later pages are /blog/page/N/, every article is reachable by a plain link', () => {
  const posts = Array.from({ length: PAGE_SIZE + 3 }, (_, i) => snap({ id: i + 1, slug: `p-${i + 1}`, dates: { published: `2026-11-${String(i + 1).padStart(2, '0')}T09:00:00.000Z`, updated: `2026-11-${String(i + 1).padStart(2, '0')}T09:00:00.000Z` } }))
  const r = render(model(posts))
  assert.ok(r.files['blog/page/2/index.html'])
  assert.ok(!r.files['blog/page/1/index.html'])
  const linked = new Set()
  for (const f of ['blog/index.html', 'blog/page/2/index.html']) for (const m of r.files[f].matchAll(/href="\/blog\/(p-\d+)\/"/g)) linked.add(m[1])
  assert.equal(linked.size, posts.length)
})

test('category pages exist for categories with articles, and the search index is compact and lazy', () => {
  const r = render(model(fixtureSet().posts))
  assert.ok(r.files['blog/category/skincare-tips/index.html'] && r.files['blog/category/ingredients/index.html'])
  const j = JSON.parse(r.files['blog/search.json'])
  assert.equal(j.v, 1)
  assert.equal(j.posts.length, 2)
  assert.ok(!r.files['blog/index.html'].includes('word5 word6 word7'), 'article text is not duplicated into the archive')
})

test('home featured list is the manual picks only, ordered, capped at five', () => {
  const posts = Array.from({ length: 8 }, (_, i) => snap({ id: i + 1, slug: `f-${i + 1}`, featured: i !== 6, featuredOrder: i + 1 }))
  const m = model(posts)
  assert.ok(m.featured.length <= HOME_FEATURED_MAX)
  assert.equal(m.featured[0].slug, 'f-1')
  assert.ok(!m.featured.some((p) => p.slug === 'f-7'))
})

test('article pages: BlogPosting + BreadcrumbList JSON-LD, canonical, OG/Twitter, TOC from headings', () => {
  const html = render(model(fixtureSet().posts)).files['blog/harmattan-skin-care-tips/index.html']
  assert.match(html, /"@type":\s*"BlogPosting"/)
  assert.match(html, /"@type":\s*"BreadcrumbList"/)
  assert.match(html, /<link rel="canonical" href="https:\/\/shop\.example\/blog\/harmattan-skin-care-tips\/">/)
  assert.match(html, /property="og:title"/)
  assert.match(html, /name="twitter:card"/)
  assert.match(html, /href="#first-part"/)
  assert.match(html, /<h2 id="first-part">/)
})

test('a canonical override replaces the canonical link', () => {
  const html = render(model([snap({ id: 1, slug: 'a', canonicalUrl: 'https://elsewhere.example/original/' })])).files['blog/a/index.html']
  assert.match(html, /rel="canonical" href="https:\/\/elsewhere\.example\/original\/"/)
})

test('text from a post is escaped everywhere it is printed', () => {
  const html = render(model([snap({ id: 1, slug: 'x', title: 'A <script>alert(1)</script> title that is long', excerpt: '"><img src=x onerror=1> excerpt long enough to be a real sentence here ok' })])).files['blog/index.html']
  assert.doesNotMatch(html, /<script>alert/)
  assert.doesNotMatch(html, /<img src=x/)
})

test('video blocks are plain links to the provider (no iframe, no script) and the transform adds heading ids', () => {
  const s = snap({ id: 1, slug: 'v', bodyHtml: '<h2>Hello there</h2><p>x</p><div data-blog-video="youtube:abcdefghijk"></div>', videos: [{ provider: 'youtube', videoId: 'abcdefghijk', title: 'Demo', description: '', thumbKey: 'uploads/2026/t.webp', thumbAlt: 'thumb', thumbWidth: 640, thumbHeight: 360 }] })
  const t = transformBody(s, CTX)
  assert.match(t.html, /<h2 id="hello-there">/)
  assert.match(t.html, /href="https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk"/)
  assert.doesNotMatch(t.html, /<iframe|<script/)
})

test('a positioned video keeps its position and size classes on the published block (it used to lose them and never render)', () => {
  const s = snap({ id: 1, slug: 'v', bodyHtml: '<p>a</p><div data-blog-video="youtube:abcdefghijk" data-w="40%" data-wm="100%" data-al="right"></div><p>b</p>', videos: [{ provider: 'youtube', videoId: 'abcdefghijk', title: 'Demo', description: '', thumbKey: 'uploads/2026/t.webp', thumbAlt: 'thumb', thumbWidth: 640, thumbHeight: 360 }] })
  const t = transformBody(s, CTX)
  assert.match(t.html, /<figure class="video bx[0-9a-f]{6} fa-right" data-video="youtube:abcdefghijk"/)
  assert.doesNotMatch(t.html, /data-blog-video/)
  assert.match(t.css, /width:40%/)
  assert.match(t.css, /@media \(max-width: 640px\)\{\.bx[0-9a-f]{6}\{width:100%\}\}/)
})

test('an article whose canonical points elsewhere stays reachable but is not offered in the sitemap', () => {
  const r = render(model([snap({ id: 1, slug: 'a' }), snap({ id: 2, slug: 'b', canonicalUrl: 'https://elsewhere.example/original/' })]))
  const paths = r.entries.map((e) => e.path)
  assert.ok(paths.includes('/blog/a/') && !paths.includes('/blog/b/'))
  assert.ok(r.files['blog/b/index.html'])
})

test('design: style attributes, size/position hints and the scoped <style> become classes inside the page\'s ONE hashed sheet (no inline CSS), with phone rules', () => {
  const body = '<style>.prose .u-card{padding:10px}</style><div class="u-card" style="display:flex;width:900px"><p>x</p></div><figure data-w="40%" data-wm="100%" data-al="left"><img src="/media/a.jpg" alt="a"></figure>'
  const html = render(model([snap({ id: 1, slug: 'd', bodyHtml: body + '<h2>a</h2><p>x</p><h2>b</h2><p>y</p><h2>c</h2><p>z</p>' })])).files['blog/d/index.html']
  assert.doesNotMatch(html, /\sstyle="|data-w=|data-al=/)
  const sheet = /<style>([\s\S]*?)<\/style>/.exec(html)[1]
  assert.match(sheet, /\.prose \.u-card\{padding:10px\}/)
  assert.match(sheet, /\.bx[0-9a-f]{6}\{[^}]*display:flex[^}]*max-width:100%[^}]*flex-wrap:wrap/)
  assert.match(sheet, /\.bx[0-9a-f]{6}\{[^}]*width:40%/)
  assert.match(sheet, /@media \(max-width: 640px\)\{\.bx[0-9a-f]{6}\{[^}]*width:100%/)
  assert.match(html, /class="[^"]*\bfa-left\b/)
  const csp = /Content-Security-Policy" content="([^"]*)"/.exec(html)[1]
  assert.match(csp, /style-src 'sha256-/)
})

test('share and topics: real icon links with labels, icon sprite once, no script', () => {
  const html = render(model([snap({ id: 1, slug: 's', tags: ['harmattan'] })])).files['blog/s/index.html']
  assert.equal((html.match(/class="share-btn /g) || []).length, 4)
  assert.match(html, /aria-label="Share on WhatsApp"/)
  assert.equal((html.match(/<symbol id="i-whatsapp"/g) || []).length, 1)
  assert.match(html, /class="tags"/)
})

test('a row of pictures becomes one wrapping flex row with the pictures inside it', () => {
  const s = snap({ id: 1, slug: 'r', bodyHtml: '<div data-row="1"><figure><img src="/media/a.jpg" alt="a" width="800" height="600"></figure><figure><img src="/media/b.jpg" alt="b" width="800" height="600"></figure></div>' })
  const t = transformBody(s, CTX)
  assert.match(t.html, /<div class="fr-row"><figure>/)
  assert.equal((t.html.match(/<figure/g) || []).length, 2)
  assert.doesNotMatch(t.html, /data-row/)
})

const VID = { provider: 'youtube', videoId: 'abcdefghijk', title: 'Demo', description: '', thumbKey: 'uploads/2026/t.webp', thumbAlt: 'thumb', thumbWidth: 640, thumbHeight: 360 }
const renderVideo = (posts) => renderBlog(FRAME, model(posts), { css: 'body{margin:0}', sprite: '', siteUrl: 'https://shop.example', searchJs: 'blogsearch.abcd1234.min.js', videoJs: 'blogvideo.abcd1234.min.js', videoJsSource: '/*v*/' })

test('a video is a 16:9 frame holding the thumbnail link (the no-script player) and what the player script needs', () => {
  const t = transformBody(snap({ id: 1, slug: 'v', bodyHtml: '<div data-blog-video="youtube:abcdefghijk"></div>', videos: [VID] }), CTX)
  assert.match(t.html, /<div class="video-frame"><a class="video-link" href="https:\/\/www\.youtube\.com\/watch\?v=abcdefghijk"[^>]*aria-label="Play video: Demo"><img [^>]*loading="lazy"/)
  assert.match(t.html, /data-video-title="Demo"/)
  assert.match(t.html, /<figcaption class="video-caption"><a class="video-cap"/)
})

test('only an article with a video loads the player script, and it may frame only that video site', () => {
  const posts = fixtureSet().posts
  const withVideo = posts.map((p, i) => (i === 0 ? { ...p, bodyHtml: `${p.bodyHtml}<div data-blog-video="youtube:abcdefghijk"></div>`, videos: [VID] } : p))
  const r = renderVideo(withVideo)
  const page = r.files[`blog/${withVideo[0].slug}/index.html`]
  assert.match(page, /<script src="\/blogvideo\.abcd1234\.min\.js" defer>/)
  assert.match(page, /frame-src https:\/\/www\.youtube-nocookie\.com(;|")/)
  assert.doesNotMatch(page, /player\.vimeo\.com/)
  assert.match(page, /script-src 'self'/)
  assert.equal(r.files['blogvideo.abcd1234.min.js'], '/*v*/')
  const other = r.files[`blog/${withVideo[1].slug}/index.html`]
  assert.doesNotMatch(other, /blogvideo|frame-src|script-src/)
  assert.throws(() => assertBlogStructure('<p>x</p><script src="/blogvideo.abcd1234.min.js" defer></script>', 'p'), /no script/)
  assert.throws(() => assertBlogStructure('<script src="/evil.js"></script>', 'p', { video: true }), /no script/)
})

test('link previews: a post with a cover shares it as an absolute 1200x630 JPEG; one without borrows the first product photo', () => {
  const edge = { deliveryBase: 'https://media.shop.example', imageMode: 'transform' }
  const m = buildBlogModel([snap({ id: 1, slug: 'with', cover: { r2Key: 'uploads/cover.webp', alt: 'A cover', width: 1600, height: 900 } }), snap({ id: 2, slug: 'without' })], edge)
  const r = renderBlog(FRAME, m, { css: 'body{margin:0}', sprite: '', siteUrl: 'https://shop.example', searchJs: 'blogsearch.abcd1234.min.js', searchJsSource: '/*s*/', deliveryBase: edge.deliveryBase, imageMode: 'transform', productItems: new Map([['glow', { image: { key: 'uploads/glow.jpg' } }]]) })
  const withCover = r.files['blog/with/index.html']
  assert.match(withCover, /property="og:image" content="https:\/\/media\.shop\.example\/cdn-cgi\/image\/width=1200,height=630,fit=cover,gravity=auto,quality=82,format=jpeg\/uploads\/cover\.webp"/)
  assert.match(withCover, /og:image:width" content="1200"/)
  assert.match(withCover, /og:image:alt" content="A cover"/)
  assert.match(withCover, /name="twitter:card" content="summary_large_image"/)
  assert.match(r.files['blog/without/index.html'], /og:image" content="https:\/\/media\.shop\.example\/cdn-cgi\/image\/[^"]*\/uploads\/glow\.jpg"/)
  assert.match(r.files['blog/index.html'], /og:image" content="https:\/\//)
})

test('search-engine details: rich snippet directives, author, blog entity, reading time, and a different description on every archive page', () => {
  const posts = Array.from({ length: PAGE_SIZE + 2 }, (_, i) => snap({ id: i + 1, slug: `q-${i + 1}`, dates: { published: `2026-11-${String(i + 1).padStart(2, '0')}T09:00:00.000Z`, updated: `2026-11-${String(i + 1).padStart(2, '0')}T09:00:00.000Z` } }))
  const r = render(model(posts))
  const post = r.files['blog/q-1/index.html']
  assert.match(post, /name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1"/)
  assert.match(post, /<meta name="author" content="[^"]+">/)
  assert.match(post, /"@type":\s*"Blog"/)
  assert.match(post, /"isAccessibleForFree":\s*true/)
  assert.match(post, /"timeRequired":\s*"PT\d+M"/)
  const desc = (f) => /<meta name="description" content="([^"]*)"/.exec(r.files[f])[1]
  assert.notEqual(desc('blog/index.html'), desc('blog/page/2/index.html'), 'page 2 must not repeat page 1 description')
  assert.match(r.files['blog/page/2/index.html'], /<main|<section class="bh"/)
  assert.match(post, /<article>/)
  assert.equal((post.match(/<h1\b/g) || []).length, 1, 'exactly one h1')
})

test('every name a search engine or a feed reads is "Dodumo" (titles, og:site_name, JSON-LD, RSS), never "DODUMODU"', () => {
  const r = render(model(fixtureSet().posts))
  for (const f of ['blog/index.html', 'blog/harmattan-skin-care-tips/index.html', 'blog/rss.xml']) {
    const html = r.files[f]
    const seo = f.endsWith('.xml') ? html : (html.match(/<head>[\s\S]*?<\/head>/) || [''])[0]
    assert.doesNotMatch(seo, /DODUMODU|Dodumodu/, `${f}: head/feed names the brand "Dodumo"`)
    assert.match(seo, /Dodumo/, f)
  }
  assert.match(r.files["blog/index.html"], /<title>[^<]*The Dodumo journal<\/title>/)
  assert.match(r.files['blog/index.html'], /property="og:site_name" content="Dodumo"/)
  assert.match(r.files['blog/harmattan-skin-care-tips/index.html'], /<title>[^<]*\| Dodumo<\/title>|<title>[^<]{61,}<\/title>/)
  assert.match(r.files['blog/index.html'], /<h1>The Dodumo journal<\/h1>/)
})
