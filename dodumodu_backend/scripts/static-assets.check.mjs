// End-to-end check of the static-assets build: a stand-in for the Worker's /ci routes feeds the REAL scripts/build-site.mjs, and the
// files it writes are inspected. Proves: pages are emitted only when the build could bake them and read the Worker's settings;
// the Turnstile key and order address are in the pages; the bundle, thank-you page and _headers are written; nothing else is.
//   node scripts/static-assets.check.mjs
import http from 'node:http'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync, readdirSync, cpSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixtureSet } from '../build/blog/fixtures.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const SECRET = 'test-secret-0123456789abcdef'
const snapshot = (slug) => ({
  productId: slug === 'glow-serum' ? 1 : 2, slug, publishId: slug === 'glow-serum' ? 11 : 12, publishRef: slug === 'glow-serum' ? 'pub_0123456789abcdef0123' : 'pub_abcdef01234567890123',
  name: slug, description: 'd', price: 1500000,
  payload: { publishRef: 'x', slug, product: { id: 1, slug, name: slug, description: 'd', price: 1500000, packageOptions: [] },
    page: { benefits: [], faq: [], howToUse: [] }, images: slug === 'glow-serum' ? [{ r2Key: 'uploads/2026/abc.webp', alt: 'serum', width: 1200, height: 1500 }] : [], testimonials: [], deliveryOptions: [], discountTiers: [], maxOrderQuantity: 20,
    paymentRules: {}, freeDeliveryStates: [], botCheckEnabled: slug === 'glow-serum' },
})
let runtimeConfig = { turnstileSiteKey: '0x4AAAAAAAAAAAAAAA', orderPublicApi: 'rfdgttddj_fggfghhjh', adminBasePath: '/xyz-admin' }
let runtimeStatus = 200
let renamed = false // true: ONE product whose slug was changed from glow-serum (the build must not depend on any particular slug)
const snapshotSet = () => renamed ? [{ ...snapshot('sadoer-set'), previousSlugs: ['glow-serum', 'older-name'] }] : [snapshot('glow-serum'), snapshot('night-cream')]
// A real (photo-like) WebP, so the AVIF step has something it can really encode and measure.
const { default: sharp } = await import('sharp')
const REAL = await (async () => {
  const w = 640, h = 640, raw = Buffer.alloc(w * h * 3)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3, v = 128 + 90 * Math.sin(x / 61) * Math.cos(y / 47) + 25 * Math.sin((x + y) / 9) + ((x * 7 + y * 13) % 11)
    raw[i] = v; raw[i + 1] = v * 0.8; raw[i + 2] = 255 - v * 0.6
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).webp({ quality: 75 }).toBuffer()
})()
const mediaHits = []
const server = http.createServer((req, res) => {
  // The Worker's /media route is public: uploaded photos exist, anything else is a 404.
  if (req.url.startsWith('/media/')) {
    mediaHits.push(req.url)
    if (/^\/media\/uploads\/2026\/abc[^/]*\.webp$/.test(req.url)) return void res.writeHead(200, { 'content-type': 'image/webp' }).end(REAL)
    return void res.writeHead(404).end('Not found')
  }
  if (req.headers.authorization !== `Bearer ${SECRET}`) { res.writeHead(401).end(); return }
  if (req.url.startsWith('/ci/snapshots')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ snapshots: snapshotSet() }))
  if (/^\/ci\/builds\/[^/]+\/start$/.test(req.url)) { req.resume(); return void res.writeHead(200, { 'content-type': 'application/json' }).end('{}') } // set when the workflow's BUILD_ID is present
  if (req.url.startsWith('/ci/blog')) return void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(fixtureSet()))
  if (req.url === '/ci/runtime-config') return void res.writeHead(runtimeStatus, { 'content-type': 'application/json' }).end(JSON.stringify(runtimeConfig))
  res.writeHead(404).end()
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const WORKER_URL = `http://127.0.0.1:${server.address().port}`

// Async on purpose: the stand-in Worker lives in THIS process, so a blocking spawn would starve it and the build would hang.
function build(extraArgs = [], env = {}) {
  env = { IMAGE_MODE: 'derivative', ...env }
  const dir = mkdtempSync(join(tmpdir(), 'assets-'))
  return new Promise((resolve) => {
    const childEnv = { ...process.env }
    delete childEnv.INLINE_JS
    delete childEnv.IMAGE_AVIF
    delete childEnv.IMAGE_AVIF_HERO
    delete childEnv.HTML_TRIM
    Object.assign(childEnv, { WORKER_URL, DEPLOY_TRIGGER_SECRET: SECRET, SITE_URL: 'https://shop.example.com', TURNSTILE_SITE_KEY: '', BUILD_ID: 'build_check_0001', OUT: join(dir, 'site.ts'), ASSETS_OUT: join(dir, 'assets'), ...env })
    const child = spawn(process.execPath, ['--import', 'tsx', join(here, 'build-site.mjs'), ...extraArgs], {
      env: childEnv,
    })
    let log = ''
    child.stdout.on('data', (d) => { log += d }); child.stderr.on('data', (d) => { log += d })
    child.on('close', (status) => resolve({ dir, assets: join(dir, 'assets'), status, log }))
  })
}
const ls = (d) => (existsSync(d) ? readdirSync(d, { recursive: true }).map((f) => String(f).replace(/\\/g, '/')).sort() : [])
let failures = 0
const check = (name, fn) => { try { fn(); console.log(`PASS  ${name}`) } catch (e) { failures += 1; console.log(`FAIL  ${name}\n      ${String(e.message).split('\n')[0]}`) } }

// 0) a renamed product: no "glow-serum" anywhere. The build must still succeed, serve the product at "/", and 301 the old addresses.
renamed = true
const r0 = await build(['--snapshots'])
check('a product renamed away from glow-serum still builds (no hard-coded flagship), is served at /, and the old addresses redirect', () => {
  assert.equal(r0.status, 0, r0.log.slice(-500).replace(/\n/g, ' ; '))
  assert.ok(existsSync(join(r0.assets, 'sadoer-set/index.html')) && existsSync(join(r0.assets, 'index.html')))
  const red = readFileSync(join(r0.assets, '_redirects'), 'utf8')
  assert.match(red, /^\/glow-serum\/ \/sadoer-set\/ 301$/m)
  assert.match(red, /^\/older-name\/ \/sadoer-set\/ 301$/m)
})
renamed = false

// 1) the publish build: everything is emitted and carries the Worker's settings
const a = await build(['--snapshots'])
check('publish build succeeds', () => assert.equal(a.status, 0, a.log.slice(-600).replace(/\n/g, ' ; ')))
const files = ls(a.assets)
check('pages, home, thank-you, bundle, robots, sitemap and _headers are written', () => {
  for (const f of ['_headers', 'index.html', 'glow-serum/index.html', 'night-cream/index.html', 'thank-you.html', 'robots.txt', 'sitemap.xml']) assert.ok(files.includes(f), `${f} missing from ${files.join(', ')}`)
  assert.ok(files.some((f) => /^site\.[a-f0-9]{8}\.min\.js$/.test(f)), 'hashed JS bundle')
  if (existsSync(new URL('../../dodumodu_site/dist/', import.meta.url))) assert.ok(files.some((f) => /^check\.[a-f0-9]{8}\.min\.js$/.test(f)), 'hashed bot check file')
})
const glow = existsSync(join(a.assets, 'glow-serum/index.html')) ? readFileSync(join(a.assets, 'glow-serum/index.html'), 'utf8') : ''
const cream = existsSync(join(a.assets, 'night-cream/index.html')) ? readFileSync(join(a.assets, 'night-cream/index.html'), 'utf8') : ''
check("the Worker's Turnstile key and order address are baked in", () => {
  assert.match(glow, /data-sitekey="0x4AAAAAAAAAAAAAAA"/)
  assert.match(glow, /<meta name="rt" content="\/rfdgttddj_fggfghhjh">/)
})
check('the favicon family ships at the site root, is linked from every page (no inline icon) and has a cache rule', () => {
  for (const f of ['favicon.ico', 'favicon.svg', 'favicon-48.png', 'favicon-96.png', 'favicon-192.png', 'favicon-512.png', 'apple-touch-icon.png']) assert.ok(files.includes(f), `${f} missing`)
  assert.doesNotMatch(readFileSync(join(a.assets, 'favicon.svg'), 'utf8'), /c2pa|<metadata/, 'the vector icon carries no embedded metadata')
  for (const [name, html] of [['glow-serum', glow], ['night-cream', cream], ['home', readFileSync(join(a.assets, 'index.html'), 'utf8')]]) {
    assert.match(html, /<link rel="icon" href="\/favicon\.ico" sizes="48x48">/, name)
    assert.match(html, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml" sizes="any">/, name)
    assert.match(html, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/, name)
    assert.doesNotMatch(html, /rel="icon"[^>]*data:image/, `${name}: no inline data-URI icon`)
  }
  assert.match(readFileSync(join(a.assets, '_headers'), 'utf8'), /\/favicon\.ico\n  Cache-Control: public, max-age=86400/)
})
check('a product with the bot check off has no key', () => assert.match(cream, /id="cf-turnstile" data-sitekey=""/))
check('the lazy effect chunks (button, star, form, thank-you) are written as immutable assets and the product page policy lets its own stylesheets load', () => {
  const names = readdirSync(a.assets).filter((f) => /^fx[a-z]+\.[a-f0-9]{8}\.min\.(js|css)$/.test(f))
  for (const k of ['fxdock', 'fxstar', 'fxform']) assert.ok(names.some((f) => f.startsWith(k + '.') && f.endsWith('.js')) && names.some((f) => f.startsWith(k + '.') && f.endsWith('.css')), k)
  assert.ok(names.some((f) => f.startsWith('fxthanks.') && f.endsWith('.css')))
  const headers = readFileSync(join(a.assets, '_headers'), 'utf8')
  for (const f of names) assert.match(headers, new RegExp('\\n/' + f.replace(/\./g, '\\.') + '\\n[^\\n]*\\n?[\\s\\S]*?immutable'))
  assert.match(headers, /style-src 'self' 'sha256-/)
})
check('"/" is the new homepage (the Worker home page), not the flagship product page; it has its own policy header and its hashed script', () => {
  const idx = readFileSync(join(a.assets, 'index.html'), 'utf8')
  assert.notEqual(idx, glow)
  const meta = JSON.parse(readFileSync(join(a.dir, 'build-meta.json'), 'utf8'))
  const js = idx.match(/<script[^>]*src="(\/[^"]+\.js)"/)?.[1]
  assert.ok(js && ls(a.assets).includes(js.slice(1)), 'the home script ships: ' + js)
  assert.match(readFileSync(join(a.assets, '_headers'), 'utf8'), /\n\/\n {2}Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'sha256-/)
  assert.match(readFileSync(join(a.assets, '_headers'), 'utf8'), new RegExp(js.replace(/[.]/g, '\\.') + '\\n {2}Content-Security-Policy: default-src \'none\''))
  assert.ok(meta.staticPages)
})
check('nothing links away: pages carry their own CSP meta and the markers the verifier reads', () => {
  assert.match(glow, /http-equiv="Content-Security-Policy"/)
  assert.match(glow, /name="storefront-publish-id" content="pub_0123456789abcdef0123"/)
})
check('sitemap lists every baked product', () => assert.match(readFileSync(join(a.assets, 'sitemap.xml'), 'utf8'), /shop\.example\.com\/night-cream\//))
check('the blog (published snapshots from /ci/blog) is written as static pages, listed in the sitemap, linked from the homepage and has its own header rules', () => {
  for (const f of ['blog/index.html', 'blog/rss.xml', 'blog/search.json', 'blog/harmattan-skin-care-tips/index.html', 'blog/category/skincare-tips/index.html']) assert.ok(readFileSync(join(a.assets, f), 'utf8').length > 200, f)
  const sm = readFileSync(join(a.assets, 'sitemap.xml'), 'utf8')
  assert.match(sm, /shop\.example\.com\/blog\/harmattan-skin-care-tips\/<\/loc>\s*<lastmod>2026-12-05/)
  assert.doesNotMatch(sm, /hidden-note/)
  assert.match(sm, /shop\.example\.com\/night-cream\//, 'products stay in the sitemap')
  const home = readFileSync(join(a.assets, 'index.html'), 'utf8')
  assert.match(home, /href="\/blog\/"/)
  assert.match(home, /id="blog"/)
  const headers = readFileSync(join(a.assets, '_headers'), 'utf8')
  assert.match(headers, /\/blog\/:slug\//)
  assert.match(headers, /\/blog\/search\.json/)
  assert.match(readFileSync(join(a.assets, '_redirects'), 'utf8'), /\/blog\/old-harmattan-tips\/ \/blog\/harmattan-skin-care-tips\/ 301/)
  assert.doesNotMatch(readFileSync(join(a.assets, 'blog/harmattan-skin-care-tips/index.html'), 'utf8'), /<script(?![^>]*ld\+json)/)
  assert.match(readFileSync(join(a.assets, 'blog/index.html'), 'utf8'), /<script src="\/blogsearch\.[a-f0-9]{8}\.min\.js" defer>/)
})

// 1b) uploaded photos the pages use are shipped as static files at the same /media/... address, and nothing else is
check('the images the page uses are written under /media/ with an immutable cache rule', () => {
  const imgs = files.filter((f) => f.startsWith('media/uploads/2026/') && !f.endsWith('.avif'))
  assert.ok(imgs.length >= 1, `no image shipped; page media refs: ${(glow.match(/\/media\/[^"\s,]+/g) ?? []).join(' ')}`)
  for (const f of imgs) assert.ok(readFileSync(join(a.assets, f)).equals(REAL))
  assert.match(readFileSync(join(a.assets, '_headers'), 'utf8'), /\/media\/uploads\/\*\n  Content-Security-Policy: default-src 'none'; frame-ancestors 'none'\n  Cache-Control: public, max-age=31536000, immutable/)
})
check('an image the Worker does not have is skipped, not fatal', () => assert.ok(a.log.includes('media:') && !/media: 0 image/.test(a.log) ))

// 2) a repository Variable wins over the Worker's value (as it does at deploy time)
const b = await build(['--snapshots'], { TURNSTILE_SITE_KEY: '0x4BBBBBBBBBBBBBBB' })
check('TURNSTILE_SITE_KEY from the environment wins', () => assert.match(readFileSync(join(b.assets, 'glow-serum/index.html'), 'utf8'), /data-sitekey="0x4BBBBBBBBBBBBBBB"/))

// 2b) INLINE_JS: off is the default; ab adds a noindex inline copy; on inlines every page; a nonsense value fails the build.
const policyOk = (html) => {
  const csp = (/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1] ?? '').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
  const allowed = /(?:^|;\s*)script-src([^;]*)/.exec(csp)?.[1] ?? ''
  const bad = []
  const hash = (t) => `'sha256-${createHash('sha256').update(t).digest('base64')}'`
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)) {
    const plain = /\btype="text\/plain"/.test(m[1])
    if (/\btype="application\/(?:ld\+)?json"/.test(m[1]) || (plain && !/\bid="app-src"/.test(m[1]))) continue
    // an executable inline script, or the inert bundle text the bootstrap runs: both must be allowed
    if (!allowed.includes(hash(m[2]))) bad.push(m[2].length)
  }
  return bad
}
check('INLINE_JS unset: no /fast/ copy and the page loads its script as a file', () => {
  assert.ok(!files.some((f) => f.includes('/fast/')))
  assert.match(glow, /<script src="\/site\.[a-f0-9]{8}\.min\.js" defer>/)
})
const ab = await build(['--snapshots'], { INLINE_JS: 'ab' })
check('INLINE_JS=ab: main pages unchanged, /fast/ copies inline, noindex, every inline script allowed by its own policy', () => {
  assert.equal(ab.status, 0, ab.log.slice(-600))
  const f = ls(ab.assets)
  assert.ok(f.includes('glow-serum/fast/index.html') && f.includes('night-cream/fast/index.html'))
  const main = readFileSync(join(ab.assets, 'glow-serum/index.html'), 'utf8')
  const fast = readFileSync(join(ab.assets, 'glow-serum/fast/index.html'), 'utf8')
  assert.match(main, /<script src="\/site\.[a-f0-9]{8}\.min\.js" defer>/)
  assert.ok(!/<script[^>]*src="\/?site\./.test(fast) && /<html data-pv="i"/.test(fast) && /noindex/.test(fast))
  assert.deepEqual(policyOk(fast), [], 'inline scripts not covered by the policy')
  assert.ok(!readFileSync(join(ab.assets, 'sitemap.xml'), 'utf8').includes('/fast/'))
  assert.match(readFileSync(join(ab.assets, '_headers'), 'utf8'), /\/:slug\/fast\//)
})
if (process.env.KEEP_ASSETS) cpSync(ab.assets, process.env.KEEP_ASSETS, { recursive: true }) // for scripts/perf-variants.mjs --dir
const on = await build(['--snapshots'], { INLINE_JS: 'on' })
check('INLINE_JS=on: every product page is inline and covered by their policy; no /fast/ copy', () => {
  assert.equal(on.status, 0, on.log.slice(-600))
  for (const p of ['glow-serum/index.html', 'night-cream/index.html']) {
    const h = readFileSync(join(on.assets, p), 'utf8')
    assert.ok(!/<script[^>]*src="\/?site\./.test(h) && /<html data-pv="i"/.test(h), p)
    assert.deepEqual(policyOk(h), [], p)
  }
  assert.ok(!ls(on.assets).some((f) => f.includes('/fast/')))
})
const bad = await build(['--snapshots'], { INLINE_JS: 'yes' })
check('INLINE_JS with a value that is not off/ab/on fails the build instead of guessing', () => { assert.notEqual(bad.status, 0); assert.match(bad.log, /INLINE_JS must be off, ab or on/) })

// 3) the Worker's settings cannot be read: a publish build FAILS, an application build emits no pages
runtimeStatus = 500
const c = await build(['--snapshots'])
check('publish build fails loudly when /ci/runtime-config is unreachable', () => { assert.notEqual(c.status, 0); assert.match(c.log, /runtime-config/) })
const d = await build([])
check('application build still succeeds but emits NO page, robots or sitemap (the Worker keeps serving them)', () => {
  assert.equal(d.status, 0, d.log.slice(-400))
  const f = ls(d.assets)
  assert.ok(f.includes('thank-you.html') && f.includes('_headers'))
  for (const p of ['index.html', 'glow-serum/index.html', 'robots.txt', 'sitemap.xml']) assert.ok(!f.includes(p), `${p} must not shadow the Worker`)
})
// 3b) a Worker that has no /ci/runtime-config yet (first deploy): even the strict publish build succeeds, and emits no page
runtimeStatus = 404
const c2 = await build(['--snapshots'])
check('first deploy (route not there yet): the publish build succeeds but emits no page, so nothing is guessed', () => {
  assert.equal(c2.status, 0, c2.log.slice(-400))
  const f = ls(c2.assets)
  assert.ok(f.includes('_headers') && !f.includes('index.html') && !f.includes('glow-serum/index.html'))
})
runtimeStatus = 200

// 4) no Worker at all (no credentials): same as above
const e = await build([], { WORKER_URL: '', DEPLOY_TRIGGER_SECRET: '' })
check('a build with no Worker credentials emits no pages either', () => {
  assert.equal(e.status, 0, e.log.slice(-400))
  assert.ok(!ls(e.assets).includes('index.html'))
})

// 2c) IMAGE_AVIF: off is the default and changes nothing; ab adds a noindex AVIF copy at /<slug>/avif/; on switches every page; twins are
// only written for photos that ship, only where smaller, and every AVIF a page names is a file that ships; a nonsense value fails the build.
const avifNames = (html) => [...html.matchAll(/(\/media\/[^"\s,]+?\.avif)/g)].map((m) => m[1])
const avOff = await build(['--snapshots'], { IMAGE_AVIF: 'off' })
check('IMAGE_AVIF=off: no AVIF file, no <picture>, no /avif/ copy (an explicit off beats the temporary default)', () => {
  assert.equal(avOff.status, 0, avOff.log.slice(-600))
  const f = ls(avOff.assets)
  assert.ok(!f.some((x) => x.endsWith('.avif') || x.includes('/avif/')))
  assert.ok(!/<picture>/.test(readFileSync(join(avOff.assets, 'glow-serum/index.html'), 'utf8')))
})
check('IMAGE_AVIF unset: the build behaves as ab (temporary test default): control page WebP, AVIF twins made', () => {
  assert.equal(JSON.parse(readFileSync(join(a.dir, 'build-meta.json'), 'utf8')).avifMode, 'ab')
  assert.ok(files.some((f) => f.endsWith('.avif')))
  assert.ok(!/<picture>/.test(glow))
})
const avAb = await build(['--snapshots'], { IMAGE_AVIF: 'ab', IMAGE_AVIF_HERO: 'on' })
check('IMAGE_AVIF=ab: control page unchanged; /avif/ copy is noindex, uses <picture>, and every AVIF it names ships as a real, smaller file', () => {
  assert.equal(avAb.status, 0, avAb.log.slice(-600))
  const f = ls(avAb.assets)
  const main = readFileSync(join(avAb.assets, 'glow-serum/index.html'), 'utf8')
  const copy = readFileSync(join(avAb.assets, 'glow-serum/avif/index.html'), 'utf8')
  assert.ok(!/<picture>|image\/avif/.test(main), 'control stays WebP')
  assert.match(copy, /<picture><source type="image\/avif"/); assert.match(copy, /noindex/)
  assert.ok(!f.includes('night-cream/avif/index.html'), 'a page with no photo has no AVIF copy')
  const names = avifNames(copy); assert.ok(names.length >= 2, 'srcset + preload name twins')
  for (const n of names) { const file = f.find((x) => '/' + x === n); assert.ok(file, `${n} ships`); const b = readFileSync(join(avAb.assets, file)); assert.ok(b.length < REAL.length * 0.9, `${n} is at least 10% smaller than the WebP`); assert.equal(b.subarray(4, 12).toString('latin1'), 'ftypavif') }
  assert.match(readFileSync(join(avAb.assets, '_headers'), 'utf8'), /\/:slug\/avif\//)
  assert.ok(!readFileSync(join(avAb.assets, 'sitemap.xml'), 'utf8').includes('/avif/'))
  assert.match(avAb.log, /avif: \d+ of \d+ photo\(s\) have an AVIF twin/)
})
const avNoHero = await build(['--snapshots'], { IMAGE_AVIF: 'on' })
check('IMAGE_AVIF=on without IMAGE_AVIF_HERO: the first-screen photo and its preload stay WebP', () => {
  assert.equal(avNoHero.status, 0, avNoHero.log.slice(-600))
  const h = readFileSync(join(avNoHero.assets, 'glow-serum/index.html'), 'utf8')
  assert.ok(!/<link rel="preload"[^>]*avif/.test(h), 'preload is WebP')
  assert.ok(!/<picture><source type="image\/avif" srcset=/.test(h), 'no live AVIF source on the first screen')
})
const avOn = await build(['--snapshots'], { IMAGE_AVIF: 'on', IMAGE_AVIF_HERO: 'on' })
check('IMAGE_AVIF=on: the product page uses AVIF; no /avif/ copy; the WebP files are still shipped (fallback)', () => {
  assert.equal(avOn.status, 0, avOn.log.slice(-600))
  for (const p of ['glow-serum/index.html']) assert.match(readFileSync(join(avOn.assets, p), 'utf8'), /<picture><source type="image\/avif"/, p)
  const f = ls(avOn.assets); assert.ok(!f.some((x) => x.includes('/avif/')))
  assert.ok(f.some((x) => x.endsWith('.webp')) && f.some((x) => x.endsWith('.avif')))
  const meta = JSON.parse(readFileSync(join(avOn.dir, 'build-meta.json'), 'utf8'))
  assert.equal(meta.avifMode, 'on'); assert.ok(meta.avifOnPages.includes('glow-serum'))
})
const avBad = await build(['--snapshots'], { IMAGE_AVIF: 'yes' })
check('IMAGE_AVIF with a value that is not off/ab/on fails the build instead of guessing', () => { assert.notEqual(avBad.status, 0); assert.match(avBad.log, /IMAGE_AVIF must be off, ab or on/) })

// 2d) HTML_TRIM: off changes nothing; ab adds a trimmed noindex copy at /<slug>/lean/; on trims every page. The trim only removes comments,
// unused icons and the data-URI favicon (moved to one hashed file), and a failed safety check ships the page untouched.
const trOff = await build(['--snapshots'], { HTML_TRIM: 'off', IMAGE_AVIF: 'off' })
const trAb = await build(['--snapshots'], { HTML_TRIM: 'ab', IMAGE_AVIF: 'off' })
const trOn = await build(['--snapshots'], { HTML_TRIM: 'on', IMAGE_AVIF: 'off' })
const trUnset = await build(['--snapshots'], { IMAGE_AVIF: 'off' })
const rd = (b, f) => readFileSync(join(b.assets, f), 'utf8')
check('HTML_TRIM=off: no /lean/ copy', () => {
  assert.equal(trOff.status, 0, trOff.log.slice(-600))
  assert.ok(!ls(trOff.assets).some((x) => x.includes('/lean/')))
})
check('HTML_TRIM unset: behaves as ab (temporary test default)', () => {
  assert.equal(JSON.parse(readFileSync(join(trUnset.dir, 'build-meta.json'), 'utf8')).trimMode, 'ab')
})
check('HTML_TRIM=ab: control identical to off; /lean/ is smaller, noindex, every <use> still resolves', () => {
  assert.equal(trAb.status, 0, trAb.log.slice(-600))
  assert.equal(rd(trAb, 'glow-serum/index.html'), rd(trOff, 'glow-serum/index.html'))
  const lean = rd(trAb, 'glow-serum/lean/index.html')
  assert.ok(lean.length < rd(trOff, 'glow-serum/index.html').length)
  assert.match(lean, /name="robots" content="noindex/)
  assert.ok(!/<!--/.test(lean.replace(/<script[\s\S]*?<\/script>/g, '')))
  for (const m of lean.matchAll(/<use\b[^>]*href="#([^"]+)"/g)) assert.ok(lean.includes(`id="${m[1]}"`), m[1])
})
check('HTML_TRIM=on: the page itself is trimmed, no /lean/ copy', () => {
  assert.ok(!ls(trOn.assets).some((x) => x.includes('/lean/')))
  assert.ok(rd(trOn, 'glow-serum/index.html').length < rd(trOff, 'glow-serum/index.html').length)
})
const trBad = await build(['--snapshots'], { HTML_TRIM: 'yes' })
check('HTML_TRIM with a value that is not off/ab/on fails the build instead of guessing', () => { assert.notEqual(trBad.status, 0); assert.match(trBad.log, /HTML_TRIM must be off, ab or on/) })

server.close()
console.log(failures ? `\n${failures} CHECK(S) FAILED` : '\nall checks passed')
process.exit(failures ? 1 : 0)
