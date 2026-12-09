// scripts/verify-deploy.mjs - post-deploy verification (CI).
//
// Reads the PUBLIC storefront - the same bytes a customer gets - and checks every product page carries the publish
// ref and build id this build rendered. `wrangler deploy` succeeding proves nothing about what is served, so a
// publication is only ever reported LIVE after this has seen it. Then it asks the Worker to read the pages itself
// and record the result: the Worker's own reading, not this script's word, is what marks the build verified.
//
// It also refuses to verify a build that has been overtaken: if a product was published again while this build
// ran, the newer publish belongs to a newer build.
//
// Env: SITE_URL, WORKER_URL, DEPLOY_TRIGGER_SECRET, BUILD_ID.   Optional: VERIFY_ATTEMPTS (8), VERIFY_DELAY_MS (6000).
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { post, redact } from './ci.mjs'
import { avifProblems } from './avif-verify.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const SITE_URL = (process.env.SITE_URL ?? '').replace(/\/+$/, '')
const WORKER_URL = (process.env.WORKER_URL ?? '').replace(/\/+$/, '')
const SECRET = (process.env.DEPLOY_TRIGGER_SECRET ?? '').trim()
const ATTEMPTS = Number(process.env.VERIFY_ATTEMPTS ?? 8)
const DELAY_MS = Number(process.env.VERIFY_DELAY_MS ?? 6000)
const TIMEOUT_MS = Number(process.env.VERIFY_TIMEOUT_MS ?? 8000)

const STEP = 'verify'
const LABEL = 'Reading the live storefront'

async function fail(message) {
  console.error(`verify-deploy: ${message}`)
  const r = await post('events', { step: STEP, label: LABEL, status: 'failed', message: redact(message).slice(0, 3500) })
  if (!r.ok) console.warn(`verify-deploy: could not report the failure (${r.status}): ${r.text}`)
  process.exit(1)
}

if (!SITE_URL) await fail('SITE_URL is not set. Add it as a GitHub Actions secret (the public storefront origin).')

let meta
try {
  meta = JSON.parse(readFileSync(join(here, '..', 'src', 'generated', 'build-meta.json'), 'utf8'))
} catch (err) {
  await fail(`cannot read the build metadata: ${err.message}`)
}
const expected = meta.expected ?? {}
const buildId = meta.buildId
const slugs = Object.keys(expected)
if (slugs.length === 0) {
  console.log('verify-deploy: no products are published, so there is nothing to look for - asking the Worker to close the build.')
}
await post('events', { step: STEP, label: LABEL, status: 'running' })

function readMarker(html, name) {
  const direct = new RegExp(`<meta\\s+name=["']${name}["']\\s+content=["']([^"']*)["']\\s*\\/?>`, 'i')
  const reversed = new RegExp(`<meta\\s+content=["']([^"']*)["']\\s+name=["']${name}["']\\s*\\/?>`, 'i')
  return direct.exec(html)?.[1] ?? reversed.exec(html)?.[1] ?? null
}

// Static pages carry what the Worker would have written into them (its Turnstile key, its order address). The build read those from the
// Worker; this proves the live page still agrees, so a setting changed in the dashboard between build and deploy cannot go unnoticed.
function settingsProblems(slug, html) {
  const rt = meta.runtime
  if (!meta.staticPages || !rt) return []
  const out = []
  const key = /id="cf-turnstile" data-sitekey="([^"]*)"/.exec(html)?.[1] ?? ''
  const wantKey = meta.checks?.[slug] === false ? '' : rt.turnstileSiteKey
  if (wantKey && key !== wantKey) out.push(`/${slug}/ has Turnstile key "${key}", expected the Worker's key`)
  const active = rt.orderPublicApi ? `/${rt.orderPublicApi.split(',')[0].trim().replace(/^\//, '')}` : ''
  const address = /<meta name="rt" content="([^"]*)">/.exec(html)?.[1] ?? ''
  if (active && address !== active) out.push(`/${slug}/ has order address "${address}", expected "${active}"`)
  if (!active && address) out.push(`/${slug}/ has an order address but the Worker has none`)
  return out
}

// An inlined script that the page's policy does not list is silently dead (the browser refuses to run it and shows nothing), so the LIVE
// page is read back and every executable inline script is checked against its own policy, the same way a browser would.
function inlineProblems(label, html, { variant }) {
  const out = []
  const csp = (/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1] ?? '')
    .replace(/&#39;|&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  const allowed = /(?:^|;\s*)script-src([^;]*)/.exec(csp)?.[1] ?? ''
  if (!/<html[^>]*data-pv="i"/.test(html)) out.push(`${label} is not the inline page (no data-pv marker)`)
  if (/<script[^>]*\bsrc="\/?site\.[^"]*"/.test(html)) out.push(`${label} still loads the main script as a file`)
  let big = 0
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/g)) {
    const plain = /\btype="text\/plain"/.test(m[1])
    if (/\btype="application\/(?:ld\+)?json"/.test(m[1]) || (plain && !/\bid="app-src"/.test(m[1]))) continue
    if (plain) big += 1 // the bundle, carried as inert text and run by the bootstrap after the first frame; its hash is checked below like the rest
    else if (m[2].length > 20000) big += 100 // a large EXECUTING inline script would run before the first paint: never expected
    const h = `'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`
    if (!allowed.includes(h)) out.push(`${label}: an inline script (${m[2].length} bytes) is not allowed by the page policy`)
  }
  if (big !== 1) out.push(`${label}: expected exactly one inert app bundle and no large executing inline script (score ${big})`)
  if (variant && !/<meta name="robots" content="noindex/.test(html)) out.push(`${label} is not marked noindex`)
  return out
}

async function problems() {
  const found = []
  // "/" must be the new homepage (its own script), not a product page, and its script must really be served.
  if (meta.homeJsPath) {
    try {
      const r = await fetch(`${SITE_URL}/`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'dodumodu-deploy-verifier', 'Cache-Control': 'no-cache' } })
      const h = r.ok ? await r.text() : ''
      if (!r.ok) found.push(`/ answered HTTP ${r.status}`)
      else if (!h.includes(`src="${meta.homeJsPath}"`) || /id="cf-turnstile"/.test(h)) found.push('/ is not the new homepage (its script is missing or it is a product page)')
      else {
        const j = await fetch(`${SITE_URL}${meta.homeJsPath}`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'dodumodu-deploy-verifier' } })
        if (!j.ok || !/javascript/.test(j.headers.get('content-type') ?? '')) found.push(`the homepage script ${meta.homeJsPath} is not served as JavaScript (HTTP ${j.status})`)
      }
    } catch (err) { found.push(`/ could not be fetched (${err.name ?? err})`) }
  }
  for (const slug of slugs) {
    try {
      const res = await fetch(`${SITE_URL}/${slug}/`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { 'User-Agent': 'dodumodu-deploy-verifier', 'Cache-Control': 'no-cache' },
      })
      if (!res.ok) { found.push(`/${slug}/ answered HTTP ${res.status}`); continue }
      const html = await res.text()
      const ref = readMarker(html, 'storefront-publish-id')
      const build = readMarker(html, 'storefront-build-id')
      if (ref !== expected[slug]) found.push(`/${slug}/ serves ${ref ?? '(no marker)'}, expected ${expected[slug]}`)
      else if (build !== buildId) found.push(`/${slug}/ is from build ${build ?? '(no marker)'}, expected ${buildId}`)
      else {
        found.push(...settingsProblems(slug, html))
        if (meta.inlineMode === 'on') found.push(...inlineProblems(`/${slug}/`, html, { variant: false }))
        found.push(...await avifProblems(SITE_URL, `/${slug}/`, html, { expectAvif: meta.avifMode === 'on' && (meta.avifOnPages ?? []).includes(slug), variant: false }))
        if (meta.avifMode === 'ab' && (meta.avifPages ?? []).includes(slug)) {
          const v = await fetch(`${SITE_URL}/${slug}/avif/`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'dodumodu-deploy-verifier', 'Cache-Control': 'no-cache' } })
          if (!v.ok) found.push(`/${slug}/avif/ answered HTTP ${v.status}`)
          else {
            const vh = await v.text()
            if (readMarker(vh, 'storefront-build-id') !== buildId) found.push(`/${slug}/avif/ is not from build ${buildId}`)
            found.push(...await avifProblems(SITE_URL, `/${slug}/avif/`, vh, { expectAvif: true, variant: true }))
          }
        }
        // The favicon file any trimmed page names must really be served as an SVG; and the trimmed copy must be from this build.
        const favs = [...new Set([html, ...[]].flatMap((h) => [...h.matchAll(/rel="icon"[^>]*href="(\/fav\.[a-f0-9]{8}\.svg)"/g)].map((m) => m[1])))]
        if ((meta.trimPages ?? []).includes(slug) && meta.trimMode === 'ab') {
          const v = await fetch(`${SITE_URL}/${slug}/lean/`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'dodumodu-deploy-verifier', 'Cache-Control': 'no-cache' } })
          if (!v.ok) found.push(`/${slug}/lean/ answered HTTP ${v.status}`)
          else {
            const vh = await v.text()
            if (readMarker(vh, 'storefront-build-id') !== buildId) found.push(`/${slug}/lean/ is not from build ${buildId}`)
            if (!/name="robots" content="noindex/.test(vh)) found.push(`/${slug}/lean/ is not noindex`)
            favs.push(...[...vh.matchAll(/rel="icon"[^>]*href="(\/fav\.[a-f0-9]{8}\.svg)"/g)].map((m) => m[1]))
          }
        }
        for (const f of new Set(favs)) {
          const r = await fetch(`${SITE_URL}${f}`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'dodumodu-deploy-verifier' } })
          const body = r.ok ? await r.text() : ''
          if (!r.ok || !/^\s*<svg/.test(body) || !/image\/svg\+xml/.test(r.headers.get('content-type') ?? '')) found.push(`favicon ${f} is not served as an SVG (HTTP ${r.status})`)
        }
        if (meta.inlineMode === 'ab') {
          const v = await fetch(`${SITE_URL}/${slug}/fast/`, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'User-Agent': 'dodumodu-deploy-verifier', 'Cache-Control': 'no-cache' } })
          if (!v.ok) found.push(`/${slug}/fast/ answered HTTP ${v.status}`)
          else {
            const vh = await v.text()
            if (readMarker(vh, 'storefront-build-id') !== buildId) found.push(`/${slug}/fast/ is not from build ${buildId}`)
            found.push(...inlineProblems(`/${slug}/fast/`, vh, { variant: true }))
          }
        }
      }
    } catch (err) {
      found.push(`/${slug}/ could not be fetched (${err.name ?? err})`)
    }
  }
  return found
}

// A fresh deploy can take a few seconds to reach every edge location, so look more than once before concluding.
let remaining = []
for (let i = 1; i <= ATTEMPTS; i += 1) {
  remaining = await problems()
  if (remaining.length === 0) break
  console.log(`verify-deploy: attempt ${i}/${ATTEMPTS} - ${remaining.join('; ')}`)
  if (i < ATTEMPTS) await new Promise((r) => setTimeout(r, DELAY_MS))
}
if (remaining.length > 0) {
  await fail(`the live storefront does not match this build after ${ATTEMPTS} checks: ${remaining.join('; ')}`)
}

// Shipped images must really be served at the address the pages use: a page whose photos 404 is a broken page.
for (const path of (meta.media ?? []).slice(0, 3)) {
  let last = ''
  for (let attempt = 1; attempt <= 4; attempt += 1) { // a new deployment can take a few seconds to reach every location
    try {
      const res = await fetch(`${SITE_URL}/${path}`, { signal: AbortSignal.timeout(20_000) })
      if (res.ok && /^image\//i.test(res.headers.get('content-type') ?? '')) { last = ''; break }
      last = `/${path} is not served as an image (HTTP ${res.status})`
    } catch (err) { last = `/${path} could not be fetched: ${err.message}` }
    await new Promise((r) => setTimeout(r, 5000))
  }
  if (last) await fail(last)
}

// The Worker's page settings may have changed while this build ran (a variable edited in the dashboard): static pages would then
// disagree with the Worker. Say so, rather than let it go live quietly.
if (meta.staticPages && meta.runtime) {
  try {
    const res = await fetch(`${WORKER_URL}/ci/runtime-config`, { signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${SECRET}` } })
    if (res.ok) {
      const now = await res.json()
      const wantKey = (process.env.TURNSTILE_SITE_KEY ?? '').trim() || String(now.turnstileSiteKey ?? '')
      if (wantKey !== meta.runtime.turnstileSiteKey || String(now.orderPublicApi ?? '') !== meta.runtime.orderPublicApi) {
        await fail('the Worker\'s Turnstile key or order address changed while this build ran, so the static pages disagree with it. Run the deploy again.')
      }
    } else console.warn(`verify-deploy: could not re-read the Worker's page settings (HTTP ${res.status}); continuing.`)
  } catch (err) {
    console.warn(`verify-deploy: could not re-read the Worker's page settings: ${err.message}; continuing.`)
  }
}

// Overtaken? Ask which publish each product is at NOW.
try {
  const res = await fetch(`${WORKER_URL}/ci/snapshots?summary=1`, {
    signal: AbortSignal.timeout(15_000), headers: { Authorization: `Bearer ${SECRET}` },
  })
  if (res.ok) {
    const { snapshots } = await res.json()
    const current = Object.fromEntries(snapshots.map((s) => [s.slug, s.publishRef]))
    const moved = slugs.find((s) => current[s] !== expected[s])
    const extra = Object.keys(current).find((s) => !(s in expected))
    if (moved || extra) {
      await fail(`superseded: ${moved ? `/${moved}/ was published again` : `/${extra}/ was published`} while this build ran. The newer publish is built by its own run.`)
    }
  } else {
    console.warn(`verify-deploy: could not check for newer publishes (HTTP ${res.status}); continuing.`)
  }
} catch (err) {
  console.warn(`verify-deploy: could not check for newer publishes: ${err.message}; continuing.`)
}

const verdict = await post('mark-verified', {}, { retries: 4 })
let status = null
try { status = JSON.parse(verdict.text).status } catch { /* not JSON */ }
if (!verdict.ok || status !== 'verified') {
  await fail(`the Worker did not accept the build as verified (HTTP ${verdict.status}): ${verdict.text}`)
}
console.log(`verify-deploy: OK - ${slugs.length} product page(s) verified against their publish refs.`)
