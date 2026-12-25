// scripts/build-site.mjs — zero dependencies, Node 18+
// Reads the built storefront from dodumodu_site/dist/, inlines the CSS into
// the root HTML, extracts the content-hashed JS URL, computes strict CSP hashes
// for the remaining inline blocks, fetches the latest published snapshot for
// every product from the database, renders each product page, and writes
// src/generated/site.ts with INDEX_HTML (flagship /), PRODUCTS map, BUILD_ID,
// APP_JS, and CSP.
//
// No database read happens at request time: every product page is pre-rendered
// at build time and served from memory.
import { readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash, randomBytes } from 'node:crypto'
import { renderProduct, productTemplate } from '../build/render-product.mjs'
import { renderHome } from '../build/render-home.mjs'
import { renderCartPages } from '../build/render-cart.mjs'
import { buildBlogModel } from '../build/blog/model.mjs'
import { renderBlog } from '../build/render-blog.mjs'
import { buildHomeModel } from '../build/home/model.mjs'
import { pickFlagshipSlug, productRedirects } from '../build/flagship.mjs'
import { pageSeoFacts } from '../build/seo.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const backendRoot = resolve(__dirname, '..')
const repoRoot = resolve(backendRoot, '..')
const rootEnvPath = join(repoRoot, '.env')
if (existsSync(rootEnvPath)) process.loadEnvFile(rootEnvPath)

const IN = process.env.WEB_DIR ?? join(__dirname, '..', '..', 'dodumodu_site', 'dist')
const OUT = process.env.OUT ?? join(__dirname, '..', 'src', 'generated', 'site.ts')
// The static-assets directory wrangler.toml serves BEFORE the Worker runs (see src/services/storefrontAssets.ts).
const ASSETS_OUT = process.env.ASSETS_OUT ?? join(__dirname, '..', 'public-assets')
const read = (f) => readFileSync(join(IN, f), 'utf8')
const sha = (s, enc) => createHash('sha256').update(s).digest(enc)
const etag = (s) => `"${sha(s, 'hex').slice(0, 16)}"`
const lit = (k, v) => `export const ${k} = ${JSON.stringify(v)}\n`

// A build id derived from the current time plus random bytes so each deploy
// is distinguishable even when two builds start in the same millisecond.
// Stored in site_builds and revalidated before deploy (safeguard 1).
const BUILD_ID = (process.env.BUILD_ID ?? '').trim() || `build_${Date.now()}_${randomBytes(4).toString('hex')}`

// ---------------------------------------------------------------------------
// Facts the published pages must reproduce EXACTLY, taken from the built page
// (dist/products/glow-serum/index.html) that the CSP hashes are computed from.
// Taking them from that one place means a published page can never carry a
// different logo sprite, a different inline script, or different runtime
// config than the page the CSP was written for.
// ---------------------------------------------------------------------------
// Every inline <script> in a source page must say what it is for. The build never guesses from the code inside:
//   data-role="production"  ships in every published page (it is part of what a customer's browser must run);
//   data-role="preview"     exists so the page works opened straight off disk, and is NEVER copied into a published page.
// A script with no role (or an unknown one) fails the build, so a new inline script cannot slip into production, or out of
// it, by accident. JSON blocks (JSON-LD) are data, not code, and need no role.
export const SCRIPT_ROLES = ['production', 'preview']
const INLINE_SCRIPT = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g
const isDataBlock = (attrs) => /\btype="application\/(?:ld\+)?json"/.test(attrs)

/** SHA-256 CSP source expressions for every executable inline script in `html`, in document order, de-duplicated. */
export function inlineScriptHashes(html) {
  const out = []
  for (const m of html.matchAll(INLINE_SCRIPT)) {
    if (isDataBlock(m[1])) continue
    const h = `'sha256-${sha(m[2], 'base64')}'`
    if (!out.includes(h)) out.push(h)
  }
  return out
}

/** Throws unless every executable inline script in a finished page is allowed by its CSP. */
export function assertScriptsCovered(html, csp, label = 'page') {
  const allowed = csp.match(/script-src[^;]*/)?.[0] ?? ''
  const missing = inlineScriptHashes(html).filter((h) => !allowed.includes(h))
  if (missing.length) throw new Error(`${label}: ${missing.length} inline script(s) are not covered by the page CSP (${missing.join(' ')})`)
}

export function extractPageParts(html) {
  const runtimeConfig = html.match(/<script>window\.API_BASE=[^<]*<\/script>/)?.[0]
  const sprite = html.match(/<svg class="dm-defs"[\s\S]*?(?=<a href="#order-form" class="skip-link">)/)?.[0]
  const scripts = []
  let previewScripts = 0
  for (const m of html.matchAll(INLINE_SCRIPT)) {
    if (isDataBlock(m[1]) || /window\.API_BASE=/.test(m[2])) continue
    const role = m[1].match(/\bdata-role="([^"]*)"/)?.[1]
    if (!SCRIPT_ROLES.includes(role ?? '')) {
      throw new Error(`inline script starting "${m[2].trim().slice(0, 40)}" has no data-role="production" or data-role="preview"; classify it in the source page`)
    }
    if (role === 'production') scripts.push(m[0])
    else previewScripts += 1
  }
  if (!runtimeConfig) throw new Error('built page has no runtime config script (window.API_BASE)')
  if (!sprite) throw new Error('built page has no logo/icon sprite before the skip link')
  if (scripts.length === 0) throw new Error('built page has no production inline scripts to carry into published pages')
  const cfg = (name) => {
    const m = runtimeConfig.match(new RegExp(`window\\.${name}=("(?:[^"\\\\]|\\\\.)*")`))
    return m ? JSON.parse(m[1]) : ''
  }
  return {
    runtimeConfig,
    sprite,
    inlineScripts: scripts.join(''),
    previewScripts,
    turnstileSiteKey: html.match(/data-sitekey="([^"]*)"/)?.[1] ?? '',
    apiBase: cfg('API_BASE'),
    imageDeliveryBase: cfg('IMAGE_DELIVERY_BASE'),
    imageMode: cfg('IMAGE_MODE') || 'transform',
  }
}

const CF_CHALLENGES = 'https://challenges.cloudflare.com'
const originOf = (url) => { try { return new URL(url).origin } catch { return null } }

// The page CSP. Everything beyond 'self' is something the page really loads:
// the image host (a CSP of img-src 'self' blocks the hero when media lives on
// its own R2 domain), the API host when it is not same-origin, and Turnstile's
// script + iframe when a site key is configured (without them no order can be
// placed, because the server refuses an order that carries no token).
export function buildCsp({ scriptHashes, styleHashes, imgOrigins = [], connectOrigins = [], turnstile = false }) {
  return [
    `default-src 'none'`,
    `script-src 'self' ${scriptHashes.join(' ')}${turnstile ? ` ${CF_CHALLENGES}` : ''}`,
    // 'self' lets the lazy effect stylesheets (fx*.css, same origin) load; inline styles still need a hash and style attributes stay blocked.
    `style-src 'self' ${styleHashes.join(' ')}`.trim(),
    `img-src ${["'self'", 'data:', ...imgOrigins].join(' ')}`,
    `connect-src ${["'self'", ...connectOrigins].join(' ')}`,
    ...(turnstile ? [`frame-src ${CF_CHALLENGES}`] : []),
    `base-uri 'none'`,
    `form-action 'self'`,
    // No frame-ancestors here: browsers ignore it in a <meta> policy and log a console error. Framing is refused by the
    // response headers instead (securityHeaders.ts: X-Frame-Options DENY + a frame-ancestors-only Content-Security-Policy).
  ].join('; ')
}

// ---------------------------------------------------------------------------
// Empty-catalog storefront root page.
// Used when no published products exist: the build must still emit a valid
// INDEX_HTML so the Worker can serve /, without fabricating any product data.
// No snapshot is rendered here — PRODUCTS stays {} and the page simply states
// that no products are published yet.
// ---------------------------------------------------------------------------
export function renderEmptyCatalog({ css, jsPath, csp, buildId }) {
  const jsFile = jsPath.replace(/^\//, '')
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Storefront — Dodumo</title>
<meta name="description" content="No products published yet.">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#fff8f5">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml" sizes="any">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<style>${css}</style>
</head>
<body>
<main>
<h1>Storefront</h1>
<p>No products are published yet.</p>
</main>
<script src="${jsFile}" defer></script>
</body>
</html>`
}

// ---------------------------------------------------------------------------
// 1) Read the base storefront page (glow-serum) for CSS + JS extraction.
//    Every product page shares the same CSS and JS bundle.
// ---------------------------------------------------------------------------
async function main() {
  let baseHtml = read('products/glow-serum/index.html')

// 1a) inline the CSS
const LINK = /<link[^>]*rel="stylesheet"[^>]*href="([^"]+\.css)">/
const linkMatch = baseHtml.match(LINK)
if (!linkMatch) throw new Error('index.html must contain <link rel="stylesheet" href="...">')
const cssFile = linkMatch[1]
const css = read(cssFile)
baseHtml = baseHtml.replace(LINK, () => `<style>${css}</style>`)

// 1b) extract content-hashed JS
const SCRIPT = /<script[^>]*src="([^"]+\.js)"[^>]*><\/script>/
const jsMatch = baseHtml.match(SCRIPT)
if (!jsMatch) throw new Error('index.html must contain <script src="..." defer></script>')
const jsPath = jsMatch[1]
const js = read(jsMatch[1])
// The bot check's own file (check.<hash>.min.js, see dodumodu_site/build/bundle.mjs): a second script the page fetches at the first
// selection in the form. Optional, so a site build from before the split still works.
const checkJsName = readdirSync(IN).find((f) => /^check\.[a-f0-9]{8}\.min\.js$/.test(f)) ?? ''
const checkJsPath = checkJsName ? `/${checkJsName}` : ''
const checkJs = checkJsName ? read(checkJsName) : ''
// The lazy effect chunks (fx<name>.<hash>.min.js / .css, see dodumodu_site/build/bundle.mjs): fetched after load, one after another by
// importance. Optional like the check file; every one is served as its own immutable asset. Keyed by "/<file>".
const fxFiles = Object.fromEntries(
  readdirSync(IN).filter((f) => /^fx[a-z]+\.[a-f0-9]{8}\.min\.(js|css)$/.test(f)).sort().map((f) => [`/${f}`, read(f)]),
)

// 1c) strict CSP validation + hashes
const bad = baseHtml.match(/\sstyle="|\son[a-z]+="/)
if (bad) throw new Error(`index.html still has an inline style/handler attribute: ${bad[0]}`)
const inline = (tag) =>
  [...baseHtml.matchAll(new RegExp(`<${tag}(?![^>]*\\bsrc=)[^>]*>([\\s\\S]*?)</${tag}>`, 'g'))]
    .map((m) => `'sha256-${sha(m[1], 'base64')}'`)
const parts = extractPageParts(baseHtml)
// Hashes come from the scripts that are actually EMITTED into a published page (runtime config + production scripts),
// never from the source page: a preview-only script that is left out must not be allowed, and one that is shipped must be.
const scriptHashes = inlineScriptHashes(parts.runtimeConfig + parts.inlineScripts)
const styleHashes = inline('style')

// ---------------------------------------------------------------------------
// 2) Fetch the latest published snapshot of every product from the Worker.
//
// The build holds NO database credential. The Worker (which already owns the database) serves the
// snapshots at GET /ci/snapshots, guarded by DEPLOY_TRIGGER_SECRET, so a leaked CI secret can read
// published page content and nothing else - it cannot open a connection to the database.
// ---------------------------------------------------------------------------
const workerUrl = (process.env.WORKER_URL ?? '').replace(/\/+$/, '')
const ciSecret = (process.env.DEPLOY_TRIGGER_SECRET ?? '').trim()

async function ci(path, init = {}) {
  const res = await fetch(`${workerUrl}/ci${path}`, {
    ...init,
    signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${ciSecret}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  })
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 300)
    const err = new Error(`Worker ${init.method ?? 'GET'} /ci${path} returned HTTP ${res.status}${text ? `: ${text}` : ''}`)
    err.status = res.status
    throw err
  }
  return res.json()
}

// Two separate jobs, deliberately not one:
//
//   APPLICATION BUILD  (npm run build:site, and every Cloudflare/git build)
//       Builds the app. Publishes nothing, fetches nothing, needs no credentials: it renders the empty catalog
//       and always succeeds on its own merits. Products are not its business.
//   PUBLISH BUILD      (npm run build:site:snapshots, run only by the deploy-storefront workflow)
//       Renders every published product from the snapshots the Worker serves. It is strict: missing credentials or
//       an unreachable Worker FAIL it, because a publish that silently rendered nothing would be worse than none.
//
// A failed publish build deploys nothing, so the storefront that is live keeps serving.
const wantSnapshots = process.argv.includes('--snapshots')
let snapshots = []
let bootstrap = null
if (!wantSnapshots) {
  // An application build (a Cloudflare git deploy) used to bake NOTHING, which is why a live page then had to be rendered from the
  // database on request. When this build has WORKER_URL and DEPLOY_TRIGGER_SECRET it now bakes the published pages itself, so
  // the store is fully static whichever way it was deployed. Best effort: without them, or if the Worker cannot be reached, it
  // still builds (an unreachable Worker must not stop a code deploy) and says so loudly.
  if (workerUrl && ciSecret) {
    try {
      snapshots = (await ci('/snapshots')).snapshots
    } catch (err) {
      bootstrap = `the published pages could not be fetched for baking (${String(err?.message ?? err).slice(0, 160)})`
    }
  } else {
    bootstrap = 'this is the application build and it has no WORKER_URL / DEPLOY_TRIGGER_SECRET, so it cannot bake the published pages'
  }
} else {
  if (!workerUrl || !ciSecret) {
    throw new Error('the publish build needs WORKER_URL and DEPLOY_TRIGGER_SECRET (GitHub Actions secrets) to fetch the published snapshots from the Worker')
  }
  snapshots = (await ci('/snapshots')).snapshots
}
if (bootstrap) {
  console.warn(
    `\nbuild-site: ${bootstrap}. Rendering the empty catalog.\n` +
    '  Already-published products keep being served from their saved snapshots ONLY while STOREFRONT_DB_FALLBACK is not "off".\n' +
    '  To make every build fully static, give the build WORKER_URL and DEPLOY_TRIGGER_SECRET, then set STOREFRONT_DB_FALLBACK = "off".\n',
  )
}

const REF = /^pub_[0-9a-f]{20}$/
const products = snapshots
  .filter((r) => r.payload)
  .map((r) => {
    if (!REF.test(r.publishRef ?? '')) throw new Error(`snapshot for ${r.slug} has no valid publish ref (${r.publishRef})`)
    return { id: r.productId, slug: r.slug, name: r.name, description: r.description, price: r.price,
      publishId: r.publishId, publishRef: r.publishRef, previousSlugs: r.previousSlugs ?? [], snapshot: r.payload }
  })

// A run the Worker dispatched (BUILD_ID given) reports what it will build BEFORE rendering, so a failure from here
// on is attached to a build the admin can see. A build nobody queued has no row to report to and records nothing:
// the admin still sees it go LIVE, because that is decided by the page's own publish marker.
const intendedPublications = products.map((p) => ({ slug: p.slug, publishId: p.publishId, publishRef: p.publishRef }))
if (process.env.BUILD_ID && !bootstrap) {
  await ci(`/builds/${encodeURIComponent(BUILD_ID)}/start`, {
    method: 'POST',
    body: JSON.stringify({
      intendedPublications,
      ...(process.env.RUN_URL ? { runUrl: process.env.RUN_URL } : {}),
    }),
  })
  console.log(`build-site: build ${BUILD_ID} recorded with ${intendedPublications.length} publication(s)`)
}

// ---------------------------------------------------------------------------
// 2b) Deployment facts. In CI these come from the workflow environment; a build that
//     silently fell back to the placeholder origin would publish canonical URLs and
//     link previews that point at yoursite.com, so CI refuses to build without them.
// ---------------------------------------------------------------------------
const siteUrl = (process.env.SITE_URL ?? '').trim().replace(/\/+$/, '')
if (process.env.GITHUB_ACTIONS === 'true' && (!/^https:\/\//.test(siteUrl) || /yoursite\.com/.test(siteUrl))) {
  throw new Error('SITE_URL must be the real https:// origin of the storefront in CI (set the SITE_URL secret); refusing to publish placeholder canonical and og:url values')
}

// Absolute image URLs (demo data, or a row pointing at a CDN asset) need their origin in img-src too.
const imgOrigins = new Set()
const deliveryOrigin = originOf(parts.imageDeliveryBase)
if (deliveryOrigin) imgOrigins.add(deliveryOrigin)
for (const row of products) {
  for (const img of [...(row.snapshot?.images ?? []), ...(row.snapshot?.testimonials ?? [])]) {
    if (/^https?:\/\//i.test(img?.r2Key ?? '')) { const o = originOf(img.r2Key); if (o) imgOrigins.add(o) }
  }
}
const apiOrigin = originOf(parts.apiBase)
const CSP = buildCsp({
  scriptHashes,
  styleHashes,
  imgOrigins: [...imgOrigins],
  connectOrigins: apiOrigin ? [apiOrigin] : [],
  turnstile: parts.turnstileSiteKey !== '',
})

// ---------------------------------------------------------------------------
// 3) Render every product page from its snapshot.
//    The flagship (also served at /) is chosen by pickFlagshipSlug: never a hard-coded slug.
// ---------------------------------------------------------------------------
const flagshipSlug = pickFlagshipSlug(products.filter((p) => p.slug && p.snapshot).map((p) => p.slug), process.env.FLAGSHIP_SLUG) ?? 'glow-serum' // no product at all: the empty-catalog page is rendered and the name is never looked up
console.log(`  flagship (served at /): ${flagshipSlug}`)
const PRODUCTS = {}
let flagshipHtml = null

for (const row of products) {
  const { slug, snapshot, publishId, publishRef } = row
  if (!slug || !snapshot) continue

  const out = {}
  const html = renderProduct({ ...snapshot, publishRef }, {
    out,
    css,
    jsPath,
    csp: CSP,
    buildId: BUILD_ID,
    maxOrderQuantity: process.env.MAX_ORDER_QUANTITY ?? '20',
    siteUrl,
    deliveryBase: parts.imageDeliveryBase,
    imageMode: parts.imageMode,
    sprite: parts.sprite,
    runtimeConfig: parts.runtimeConfig,
    inlineScripts: parts.inlineScripts,
    turnstileSiteKey: parts.turnstileSiteKey,
  })

  assertScriptsCovered(html, CSP, `product ${slug}`)
  PRODUCTS[slug] = {
    html,
    publishId,
    publishRef,
    etag: etag(html),
    lazyCss: out.lazyCss || undefined, // the file behind the page's <link data-rc>, served at /rc/<slug>/<name>.css
    seo: pageSeoFacts(snapshot, siteUrl, { deliveryBase: parts.imageDeliveryBase }),
    botCheckEnabled: snapshot.botCheckEnabled !== false, // a snapshot older than the field keeps the check ON, as before
  }

  if (slug === flagshipSlug) flagshipHtml = html
}

if (!flagshipHtml) {
  if (products.length > 0) {
    throw new Error('no products could be rendered — flagship page is missing')
  }
  // Empty catalog: render a valid root page instead of failing the build.
  // No product data is fabricated; PRODUCTS stays {}.
  flagshipHtml = renderEmptyCatalog({ css, jsPath, csp: CSP, buildId: BUILD_ID })
}

// ---------------------------------------------------------------------------
// 3b) The homepage (/): its own page, its own inline sheet, its own hashed script.
//     Built from the same published snapshots as the product pages, and only from products that were actually baked above,
//     so it never links to a page that does not exist. Nothing here touches PRODUCTS, the product CSS/JS or the checkout.
//     INDEX_HTML (the flagship copy) is still written below for anything that reads it; "/" no longer serves it.
// ---------------------------------------------------------------------------
const homeFrame = read('home/frame.html')
const homeCssFile = homeFrame.match(LINK)?.[1]
const homeJsPath = homeFrame.match(SCRIPT)?.[1]
if (!homeCssFile || !homeJsPath) throw new Error('home/frame.html must link its own stylesheet and script (run the site build first)')
// The blog is decided first: the homepage and the header link to it only when it has a live article. What is live is whatever the CMS froze at
// Publish (GET /ci/blog), never anything half-edited. A publish build is strict (an unreachable Worker FAILS it: silently rendering "no blog"
// would delete every article from the site); the application build is best effort, like the product pages.
const bakedRows = products.filter((p) => PRODUCTS[p.slug])
let blogLive = { posts: [], redirects: [] }
if (process.env.BLOG_SNAPSHOTS_FILE) {
  blogLive = JSON.parse(readFileSync(process.env.BLOG_SNAPSHOTS_FILE, 'utf8')) // local preview and tests: a file instead of the Worker
} else if (workerUrl && ciSecret) {
  try { blogLive = await ci('/blog') } catch (err) {
    if (wantSnapshots) throw new Error(`the blog could not be fetched (${String(err?.message ?? err).slice(0, 160)}): refusing to publish a site without its articles`)
    console.warn(`  blog: could not be fetched (${String(err?.message ?? err).slice(0, 120)}); building without it`)
  }
}
const blogModel = buildBlogModel(blogLive.posts ?? [], { deliveryBase: parts.imageDeliveryBase, imageMode: parts.imageMode })
const hasBlog = blogModel.listed.length > 0
const home = renderHome(homeFrame, bakedRows, {
  hasBlog,
  blog: { featured: blogModel.featured },
  css: read(homeCssFile),
  sprite: parts.sprite,
  deliveryBase: parts.imageDeliveryBase,
  imageMode: parts.imageMode,
  siteUrl,
  flagshipSlug,
})
const homeJs = read(homeJsPath)


// ---------------------------------------------------------------------------
// 4) Write src/generated/site.ts
// ---------------------------------------------------------------------------
mkdirSync(dirname(OUT), { recursive: true })
const out =
  `// GENERATED by scripts/build-site.mjs, do not edit\n` +
  lit('BUILD_ID', BUILD_ID) +
  lit('INDEX_HTML', flagshipHtml) +
  lit('INDEX_ETAG', etag(flagshipHtml)) +
  lit('HOME_HTML', home.html) +
  lit('HOME_ETAG', etag(home.html)) +
  lit('HOME_CSP', home.csp) +
  lit('HOME_JS_PATH', homeJsPath) +
  lit('HOME_JS', homeJs) +
  lit('HOME_JS_ETAG', etag(homeJs)) +
  lit('PRODUCTS', JSON.stringify(PRODUCTS)) +
  lit('THANK_YOU_HTML', read('thank-you.html')) +
  // Everything the Worker needs to render a stored snapshot at request time, with THIS build's hashed JS/CSS and CSP.
  // This is what keeps published products alive across any rebuild, including one that never saw the database.
  lit('PRODUCT_TEMPLATE', productTemplate()) +
  lit('PAGE_PARTS', JSON.stringify({
    css, jsPath, csp: CSP, buildId: BUILD_ID, siteUrl,
    deliveryBase: parts.imageDeliveryBase, imageMode: parts.imageMode, sprite: parts.sprite,
    runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts, turnstileSiteKey: parts.turnstileSiteKey,
    maxOrderQuantity: process.env.MAX_ORDER_QUANTITY ?? '20',
  })) +
  lit('APP_JS', js) +
  lit('APP_JS_PATH', jsPath) +
  lit('CHECK_JS', checkJs) +
  lit('CHECK_JS_PATH', checkJsPath) +
  lit('FX_FILES', fxFiles) +
  lit('APP_JS_ETAG', etag(js)) +
  lit('CSP', CSP)

writeFileSync(OUT, out)

// ---------------------------------------------------------------------------
// 5) The same pages as STATIC ASSETS, so a page view never starts the Worker (and never counts against its request quota).
//
// The pages are only emitted when this build really baked the published products AND could read what the Worker writes into
// every page (its Turnstile key and order address). A build that cannot (an application build with no WORKER_URL, an unreachable
// Worker) emits NO page, robots.txt or sitemap.xml: an empty catalog page there would sit in front of the Worker and hide the
// pages it can still serve from its own copy. The JS bundle, thank-you page and headers are always written.
// ---------------------------------------------------------------------------
let runtime = null
if (!bootstrap && Object.keys(PRODUCTS).length > 0) {
  try {
    const live = await ci('/runtime-config')
    runtime = {
      // A repository Variable wins, exactly as it does at deploy time (`wrangler deploy --var TURNSTILE_SITE_KEY:...`).
      turnstileSiteKey: (process.env.TURNSTILE_SITE_KEY ?? '').trim() || String(live.turnstileSiteKey ?? ''),
      orderPublicApi: String(live.orderPublicApi ?? ''),
      adminBasePath: String(live.adminBasePath ?? ''),
      imageKeyPrefix: String(live.imageKeyPrefix ?? 'uploads'),
    }
  } catch (err) {
    if (err?.status === 404) {
      // The Worker that is live now predates /ci/runtime-config (this very deploy brings it), so the settings it writes into pages
      // cannot be read yet. Guessing them could ship a page without its bot check, so NO static page is emitted by this build: the
      // Worker keeps serving them, and the next build (which can read the settings) switches them to static assets.
      console.warn("build-site: the live Worker has no /ci/runtime-config yet (first deploy of static assets); static pages are skipped this once. Run the deploy again afterwards.")
    } else if (wantSnapshots) throw new Error(`cannot read the Worker's page settings (GET /ci/runtime-config): ${String(err?.message ?? err).slice(0, 200)}`)
    else console.warn(`build-site: ${String(err?.message ?? err).slice(0, 160)}; static pages are NOT emitted, the Worker keeps serving them.`)
  }
}
// Loaded here, not at the top: other scripts and tests import this file under plain Node (for buildCsp, extractPageParts), which cannot
// load TypeScript. Only a real build runs through tsx.
const { buildAssetFiles, collectMediaKeys, parseInlineMode } = await import('../src/services/storefrontAssets.ts')
const { parseAvifMode } = await import('../src/services/avifPage.ts')
const { parseTrimMode } = await import('../src/services/htmlTrim.ts')
const { addAvifTwins } = await import('./avif-encode.mjs')
const inlineMode = parseInlineMode(process.env.INLINE_JS)
const { mediaOrigin } = await import('../src/middleware/securityHeaders.ts')
// Uploaded photos the pages use, fetched from the live Worker and shipped as static files at the SAME /media/... addresses, so the
// page needs no change and an image view stops costing a Worker request and an R2 read. Best effort by design: an image that cannot
// be fetched is simply left to the Worker, which still serves it, so this can never break a page.
const mediaFiles = new Map()
if (runtime) {
  const hosts = [workerUrl, siteUrl].map((u) => { try { return new URL(u).host } catch { return '' } })
  const keys = collectMediaKeys(Object.values(PRODUCTS).map((p) => p.html), hosts, runtime.imageKeyPrefix || 'uploads')
  const MAX_FILE = 8 * 1024 * 1024, MAX_TOTAL = 150 * 1024 * 1024
  let total = 0, skipped = 0
  const queue = [...keys]
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
      try {
        const res = await fetch(`${workerUrl}/media/${key.split('/').map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(20_000) })
        const bytes = res.ok && /^image\//i.test(res.headers.get('content-type') ?? '') ? Buffer.from(await res.arrayBuffer()) : null
        if (!bytes || bytes.length > MAX_FILE || total + bytes.length > MAX_TOTAL) { skipped += 1; continue }
        total += bytes.length
        mediaFiles.set(`media/${key}`, bytes)
      } catch { skipped += 1 }
    }
  }))
  console.log(`  media: ${mediaFiles.size} image(s), ${(total / 1024).toFixed(0)} KB shipped as static files${skipped ? `; ${skipped} left to the Worker` : ''}`)
}

// AVIF twins (IMAGE_AVIF=off|ab|on, default off). Twins are encoded only when the mode asks for them, only for photos that ship as
// static files, and only kept where they are really smaller; the page transform (avifPage) then names only twins that exist.
// TEMPORARY test default: with IMAGE_AVIF unset the build behaves as 'ab' (WebP pages untouched, plus the noindex AVIF copy at /<slug>/avif/).
// To revert: change 'ab' to 'off' here (one word). Setting IMAGE_AVIF=off always wins over this default.
const AVIF_WHEN_UNSET = 'ab'
const avifMode = parseAvifMode(process.env.IMAGE_AVIF, AVIF_WHEN_UNSET)
// TEMPORARY test default, same idea: with HTML_TRIM unset the build behaves as 'ab' (pages untouched, plus the trimmed noindex copy at /<slug>/lean/).
// To revert: change 'ab' to 'off' here. HTML_TRIM=off always wins. A failed safety check ships the untrimmed page whatever the mode.
const TRIM_WHEN_UNSET = 'ab'
const trimMode = parseTrimMode(process.env.HTML_TRIM, TRIM_WHEN_UNSET)
let trimReport = { pages: 0, fellBack: [], savedBytes: 0 }
let avifFiles = new Set()
if (avifMode !== 'off' && mediaFiles.size > 0) {
  const t = await addAvifTwins(mediaFiles)
  avifFiles = t.files
  console.log(`  avif: ${t.kept} of ${t.tried} photo(s) have an AVIF twin${t.kept ? ` (${(t.bytesWebp / 1024).toFixed(0)} KB -> ${(t.bytesAvif / 1024).toFixed(0)} KB, ${(100 * (t.bytesAvif - t.bytesWebp) / t.bytesWebp).toFixed(0)}%)` : ''}; mode ${avifMode}`)
}
// 3c) The cart (/cart/) and its thank-you page (/cart/thank-you/): static shells with their own sheet, policy and script.
const cartFrame = read('cart/frame.html')
const cartCssFile = cartFrame.match(LINK)?.[1]
const cartJsPath = cartFrame.match(SCRIPT)?.[1]
if (!cartCssFile || !cartJsPath) throw new Error('cart/frame.html must link its own stylesheet and script (run the site build first)')
const cartPages = renderCartPages(cartFrame, products.filter((p) => PRODUCTS[p.slug]), {
  css: read(cartCssFile),
  sprite: parts.sprite,
  deliveryBase: parts.imageDeliveryBase,
  imageMode: parts.imageMode,
  apiBase: parts.apiBase || '',
  turnstileSiteKey: runtime?.turnstileSiteKey || '',
  flagshipSlug,
})
const cartJs = read(cartJsPath)

// 3d) The blog (/blog/...): static pages with its own sheet and no script.
let blog
if (runtime && hasBlog) {
  const blogFrame = read('blog/frame.html')
  const blogCssFile = blogFrame.match(LINK)?.[1]
  if (!blogCssFile) throw new Error('blog/frame.html must link its own stylesheet (run the site build first)')
  const productItems = new Map(buildHomeModel(bakedRows, { flagshipSlug }).items.map((i) => [i.slug, i]))
  const searchJs = readdirSync(IN).find((f) => /^blogsearch\.[a-f0-9]{8}\.min\.js$/.test(f)) ?? ''
  const videoJs = readdirSync(IN).find((f) => /^blogvideo\.[a-f0-9]{8}\.min\.js$/.test(f)) ?? ''
  const rendered = renderBlog(blogFrame, blogModel, {
    videoJs, videoJsSource: videoJs ? read(videoJs) : '', searchJs, searchJsSource: searchJs ? read(searchJs) : '',
    css: read(blogCssFile), sprite: parts.sprite, siteUrl, deliveryBase: parts.imageDeliveryBase, imageMode: parts.imageMode,
    productItems, hasShop: bakedRows.length > 0,
  })
  blog = { files: rendered.files, entries: rendered.entries, redirects: blogLive.redirects ?? [] }
  console.log(`  blog: ${rendered.counts.posts} post(s), ${rendered.counts.categories} categor${rendered.counts.categories === 1 ? 'y' : 'ies'}, ${rendered.counts.pages} index page(s)${blogModel.featured.length ? `, ${blogModel.featured.length} featured on the home page` : ''}`)
}

// The favicon family (dodumodu_site/brand/favicon) is served from the site root: /favicon.ico, /favicon.svg, /favicon-96.png, /apple-touch-icon.png ...
// (Google and every browser look there). The pages carry no inline icon any more.
const BRAND_DIR = join(__dirname, '..', '..', 'dodumodu_site', 'brand', 'favicon')
const brandFiles = readdirSync(BRAND_DIR).sort()
const assetFiles = await buildAssetFiles({
  pages: runtime ? Object.entries(PRODUCTS).map(([slug, p]) => ({ slug, html: p.html, botCheckEnabled: p.botCheckEnabled, ...p.seo })) : [],
  flagshipSlug,
  productRedirects: productRedirects(products),
  home: runtime ? { html: home.html, csp: home.csp, js: homeJs, jsPath: homeJsPath } : undefined,
  blog,
  cart: runtime ? { cartHtml: cartPages.cart.html, doneHtml: cartPages.done.html, csp: cartPages.cart.csp, js: cartJs, jsPath: cartJsPath } : undefined,
  thankYouHtml: read('thank-you.html'),
  js,
  jsPath,
  inlineMode,
  avifMode,
  trimMode,
  onTrimReport: (r) => { trimReport = r },
  avifFiles,
  avifHero: /^(1|true|on|yes)$/i.test((process.env.IMAGE_AVIF_HERO ?? '').trim()),
  checkJs,
  checkJsPath,
  fxFiles,
  siteUrl: runtime ? siteUrl : '',
  imageOrigin: mediaOrigin(parts.imageDeliveryBase),
  runtime: runtime ?? { turnstileSiteKey: '', orderPublicApi: '' },
  mediaPrefix: runtime ? (runtime.imageKeyPrefix || 'uploads') : undefined,
  brandFiles,
})

rmSync(ASSETS_OUT, { recursive: true, force: true })
for (const [file, body] of Object.entries(assetFiles)) {
  const target = join(ASSETS_OUT, file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, body)
}
for (const f of brandFiles) writeFileSync(join(ASSETS_OUT, f), readFileSync(join(BRAND_DIR, f)))
for (const [file, bytes] of mediaFiles) {
  const target = join(ASSETS_OUT, file)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, bytes)
}
console.log(`  html trim: mode ${trimMode}; ${trimReport.pages} page(s) trimmed, ${trimReport.savedBytes} raw byte(s) removed${trimReport.fellBack.length ? `; FELL BACK on: ${trimReport.fellBack.join(' | ')}` : ''}`)
console.log(`  static assets: ${Object.keys(assetFiles).length + mediaFiles.size} file(s) in ${ASSETS_OUT}${runtime ? '' : ' (no pages: the Worker serves them)'}`)
// What the verifier must find on the live pages once this build is deployed.
writeFileSync(
  join(dirname(OUT), 'build-meta.json'),
  JSON.stringify({ buildId: BUILD_ID, staticPages: Boolean(runtime), inlineMode, homeJsPath: runtime ? homeJsPath : null, avifMode, trimMode, trimPages: Object.keys(assetFiles).filter((f) => f.endsWith('/lean/index.html')).map((f) => f.split('/')[0]), trimFellBack: trimReport.fellBack, avifPages: Object.keys(assetFiles).filter((f) => f.endsWith('/avif/index.html')).map((f) => f.split('/')[0]), avifOnPages: avifMode === 'on' ? Object.entries(assetFiles).filter(([f, h]) => f.endsWith('/index.html') && !f.includes('/avif/') && !f.includes('/fast/') && /type="image\/avif"/.test(h)).map(([f]) => f.split('/')[0]) : [], runtime, media: [...mediaFiles.keys()], checks: Object.fromEntries(Object.entries(PRODUCTS).map(([slug, p]) => [slug, p.botCheckEnabled])), expected: Object.fromEntries(products.filter((p) => PRODUCTS[p.slug]).map((p) => [p.slug, p.publishRef])) }, null, 2),
)

const kb = (s) => (Buffer.byteLength(s) / 1024).toFixed(1) + ' KB'
console.log(
  `built ${OUT}\n` +
    `  BUILD_ID ${BUILD_ID}\n` +
    `  products rendered: ${Object.keys(PRODUCTS).length} (${Object.keys(PRODUCTS).join(', ')})\n` +
    `  index.html ${kb(flagshipHtml)}  ${jsPath} ${kb(js)}\n` +
    `  home (/) ${kb(home.html)} with ${home.model.items.length} products, ${home.model.reviews.length} reviews, offer: ${home.model.offer ? 'yes' : 'no'}  ${homeJsPath} ${kb(homeJs)}\n` +
    `  CSP hashes: ${scriptHashes.length} script, ${styleHashes.length} style | img origins: ${[...imgOrigins].join(', ') || 'self'}${parts.turnstileSiteKey ? ' | turnstile allowed' : ''}`
  )
}

// Run the build only when this file is executed directly (e.g.
// `tsx scripts/build-site.mjs`), not when imported (e.g. in tests that only
// need renderEmptyCatalog). When imported, main() is intentionally skipped so
// that DATABASE_URL is not required just to import a pure function.
const _entryFile = process.argv[1]?.replace(/\\/g, "/") ?? ""
if (_entryFile && import.meta.url.endsWith(_entryFile)) {
  main()
}
