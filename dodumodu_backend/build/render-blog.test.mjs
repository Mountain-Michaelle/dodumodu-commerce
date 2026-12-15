// The blog: posts -> model -> static pages. Pure functions over markdown files; no browser, no database.
// Run by `node --test build/*.test.mjs` (part of test:deploy).
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadPosts, buildBlogModel } from './blog/model.mjs'
import { renderBlog, assertBlogStructure } from './render-blog.mjs'
import { BlogError } from './blog/frontmatter.mjs'

const FRAME = '<!doctype html><html lang="en"><head><meta charset="utf-8">{{BLOG_HEAD}}<link rel="stylesheet" href="/blog.aaaaaaaa.min.css"></head><body>{{SPRITE}}{{BLOG_HEADER}}{{BLOG_MAIN}}{{BLOG_FOOTER}}</body></html>'
const BODY = Array.from({ length: 160 }, (_, i) => `word${i}`).join(' ')
const post = (over = {}) => {
  const fm = { title: 'A perfectly good headline here', description: 'A description that is comfortably long enough to be a real sentence for search.', date: '2026-12-01', category: 'Skincare Tips', ...over }
  return `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v)}`).join('\n')}\n---\n\n${BODY}\n`
}
function withDir(files, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'blog-'))
  try { for (const [f, c] of Object.entries(files)) writeFileSync(join(dir, f), c); return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}
const NOW = new Date('2026-12-14T10:00:00Z')
const model = (dir, extra = {}) => buildBlogModel(loadPosts(dir).posts, { now: NOW, deliveryBase: '/media', imageMode: 'transform', ...extra })
const render = (m) => renderBlog(FRAME, m, { css: 'body{margin:0}', sprite: '', siteUrl: 'https://shop.example' })

test('the real content/blog folder is valid, publishes its posts and renders pages with no script', () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'content', 'blog')
  const { posts } = loadPosts(dir)
  assert.ok(posts.length >= 3, 'three sample posts ship with the repo')
  const r = render(model(dir))
  assert.ok(r.files['blog/index.html'] && r.files['blog/rss.xml'])
  for (const [file, html] of Object.entries(r.files)) if (file.endsWith('.html')) assert.doesNotThrow(() => assertBlogStructure(html, file))
})

test('a post dated in the future is held back, a draft is never published, and a noindex post has a page but no listing', () => {
  withDir({ 'a.md': post({ title: 'Published post headline' }), 'b.md': post({ title: 'Scheduled post headline', date: '2027-01-01' }), 'c.md': post({ title: 'Draft post headline', draft: true }), 'd.md': post({ title: 'Hidden post headline', noindex: true }) }, (dir) => {
    const m = model(dir)
    assert.deepEqual(m.posts.map((p) => p.slug).sort(), ['a', 'd'])
    assert.deepEqual(m.listed.map((p) => p.slug), ['a'])
    assert.equal(m.held.length, 1)
    assert.equal(m.drafts.length, 1)
    const r = render(m)
    assert.ok(r.files['blog/a/index.html'] && r.files['blog/d/index.html'])
    assert.ok(!r.files['blog/b/index.html'] && !r.files['blog/c/index.html'])
    assert.match(r.files['blog/d/index.html'], /noindex/)
  })
})

test('every problem in every file is reported at once, and a typo in a field name is an error', () => {
  withDir({ 'a.md': post({ discription: 'typo' }), 'b.md': '---\ntitle: short\n---\n\nbody', 'c.md': post({ slug: 'rss' }) }, (dir) => {
    assert.throws(() => loadPosts(dir), (e) => e instanceof BlogError && /a\.md: discription: unknown field/.test(e.message) && /b\.md/.test(e.message) && /c\.md: slug: "rss" is reserved/.test(e.message))
  })
})

test('two posts cannot share an address, and a post with a cover needs alt text', () => {
  withDir({ 'one.md': post({ slug: 'same' }), 'two.md': post({ slug: 'same' }) }, (dir) => assert.throws(() => loadPosts(dir), /already used/))
  withDir({ 'x.md': post({ cover: 'uploads/a.jpg' }) }, (dir) => assert.throws(() => loadPosts(dir), /coverAlt: required/))
})

test('raw HTML in a post is shown as text, never rendered: no script, no style attribute, no handler can reach a page', () => {
  withDir({ 'x.md': post().replace(BODY, `${BODY}\n\n<script>alert(1)</script> <img src=x onerror=alert(1)> <p style="color:red">hi</p>`) }, (dir) => {
    let html
    try { html = render(model(dir)).files['blog/x/index.html'] } catch (e) { assert.ok(e instanceof BlogError, 'refused with a plain message'); return }
    assert.doesNotThrow(() => assertBlogStructure(html, 'x'))
    assert.ok(!/<script>alert/.test(html) && !/<img src=x/.test(html) && !/<p style=/.test(html), 'shown as escaped text, not as elements')
  })
})

test('the page policy: no script, one hashed sheet, and the pages are checked as a whole', () => {
  withDir({ 'a.md': post() }, (dir) => {
    const html = render(model(dir)).files['blog/a/index.html']
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1]
    assert.match(csp, /default-src 'none'/)
    assert.match(csp, /style-src 'sha256-[A-Za-z0-9+/=]+'/)
    assert.ok(!/script-src/.test(csp))
    assert.throws(() => assertBlogStructure('<p style="x">a</p>', 't'), /style=""/)
    assert.throws(() => assertBlogStructure('<script src="/a.js"></script>', 't'), /no script/)
    assert.throws(() => assertBlogStructure('<form></form>', 't'), /must not contain <form>/)
  })
})

test('the index paginates, categories get their own page, and the feed lists the published posts', () => {
  const files = {}
  for (let i = 0; i < 11; i++) files[`p${String(i).padStart(2, '0')}.md`] = post({ title: `Headline number ${i} for the blog`, date: `2026-11-${String(i + 1).padStart(2, '0')}`, category: i % 2 ? 'Odd Posts' : 'Even Posts' })
  withDir(files, (dir) => {
    const m = model(dir)
    assert.equal(m.pages.length, 2)
    const r = render(m)
    assert.ok(r.files['blog/index.html'] && r.files['blog/page/2/index.html'])
    assert.ok(r.files['blog/category/odd-posts/index.html'] && r.files['blog/category/even-posts/index.html'])
    assert.equal((r.files['blog/rss.xml'].match(/<item>/g) || []).length, 11)
    assert.ok(r.entries.some((e) => e.path === '/blog/'))
  })
})

test('no published post means no blog at all (the homepage then shows no Blog link)', () => {
  withDir({ 'a.md': post({ draft: true }) }, (dir) => {
    const m = model(dir)
    assert.equal(m.listed.length, 0)
    assert.deepEqual(render(m).files, {})
  })
})

test('build-site wires the blog in: content/blog is read, a bad post stops the build, and the files reach the static assets', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'build-site.mjs'), 'utf8')
  assert.match(src, /loadPosts\(BLOG_DIR\)/)
  assert.match(src, /hasBlog/)
  assert.match(src, /\n\s+blog,\n/)
})

test('product suggestions under a post are plain cards: no add-to-cart button (a blog page has no script), each in its own list item', () => {
  withDir({ 'a.md': post({ products: ['glow-serum'] }) }, (dir) => {
    const item = { slug: 'glow-serum', href: '/glow-serum/', name: 'Glow Serum', image: null, price: { amount: 1500000, from: false, pkg: 'p1', deal: null, ranged: false }, rating: null }
    const html = renderBlog(FRAME, model(dir), { css: 'body{margin:0}', sprite: '', siteUrl: 'https://shop.example', productItems: new Map([['glow-serum', item]]) }).files['blog/a/index.html']
    assert.match(html, /<li><a class="card" href="\/glow-serum\/">/)
    assert.ok(!/card-add|data-cart-add/.test(html))
  })
})
