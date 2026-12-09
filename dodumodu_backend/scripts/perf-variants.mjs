// Compares the page with its script as a FILE (/<slug>/) against the page with its script INSIDE it (/<slug>/fast/), the same way every time:
// a fresh browser context per run (cold cache = a first visit), the two kinds alternated so drift hits both equally, a throttled network and CPU.
//
//   node scripts/perf-variants.mjs --url https://your.site --slug glow-serum [--runs 21] [--profile slow4g|3g|none]
//   node scripts/perf-variants.mjs --dir <static assets dir> --slug glow-serum        (serves the folder locally, gzip like Cloudflare)
//
// It reports medians (not averages: one slow run must not decide) and the share of paired runs the inline page won. It measures a
// MECHANISM on one machine; the decision about real customers is made from the order beacon (see docs/storefront-performance.md).
import http from 'node:http'
import zlib from 'node:zlib'
import { existsSync, readFileSync, appendFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(process.cwd() + '/')
const { chromium } = require('playwright')

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']] : a), []))
const slug = args.slug || 'glow-serum'
const runs = Number(args.runs || 21)
const PROFILES = { slow4g: { latency: 150, down: (1.6 * 1024 * 1024) / 8 * 0.9, up: (750 * 1024) / 8, cpu: 4 }, '3g': { latency: 400, down: (400 * 1024) / 8, up: (400 * 1024) / 8, cpu: 4 }, none: null }
const profiles = (args.profile ? [args.profile] : ['slow4g', '3g']).map((n) => [n, PROFILES[n]])

let base = args.url?.replace(/\/+$/, ''), server
if (args.dir) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
  server = http.createServer((q, res) => {
    let u = q.url.split('?')[0]
    if (u.endsWith('/')) u += 'index.html'
    if (u.startsWith('/page-data/')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}') }
    const f = join(args.dir, u)
    if (!existsSync(f)) { res.writeHead(404); return res.end() }
    res.writeHead(200, { 'content-type': types[extname(f)] || 'application/octet-stream', 'cache-control': 'no-cache', 'content-encoding': 'gzip' })
    res.end(zlib.gzipSync(readFileSync(f), { level: 6 }))
  })
  await new Promise((r) => server.listen(0, r))
  base = `http://localhost:${server.address().port}`
}
if (!base) { console.error('give --url or --dir'); process.exit(2) }
const origin = new URL(base).origin

const browser = await chromium.launch()
async function once(path, profile) {
  const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } })
  const page = await ctx.newPage()
  await page.route((u) => new URL(u).origin !== origin, (r) => r.abort()) // images/fonts from elsewhere would only add noise
  if (profile) {
    const c = await ctx.newCDPSession(page)
    await c.send('Network.enable')
    await c.send('Network.emulateNetworkConditions', { offline: false, latency: profile.latency, downloadThroughput: profile.down, uploadThroughput: profile.up })
    await c.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu })
  }
  // The moment the form became ready is RECORDED when the page flags it, not read after `load` (which would measure the slowest image).
  await page.addInitScript(() => {
    window.__ready = null; window.__lcp = NaN
    try { new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime }).observe({ type: 'largest-contentful-paint', buffered: true }) } catch { /* no LCP support */ }
    const check = () => { const f = document.getElementById('order-form'); if (window.__ready == null && f && f.dataset.enhanced === 'true') window.__ready = performance.now() }
    const mo = new MutationObserver(check)
    mo.observe(document, { subtree: true, attributes: true, childList: true, attributeFilter: ['data-enhanced'] })
    document.addEventListener('DOMContentLoaded', check)
    const tick = setInterval(() => { check(); if (window.__ready != null) clearInterval(tick) }, 20) // belt and braces: a missed mutation must not lose the run
  })
  await page.goto(base + path, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__ready != null, null, { timeout: 8000 }).catch(() => {})
  await page.waitForTimeout(300) // let the largest paint settle
  if (!(await page.evaluate(() => window.__ready != null)) && !globalThis.__dumped) {
    globalThis.__dumped = true
    console.warn('form never flagged ready on', path, JSON.stringify(await page.evaluate(() => ({ form: document.getElementById('order-form')?.outerHTML.slice(0, 160) ?? null, enhanced: document.getElementById('order-form')?.dataset.enhanced ?? null, errors: window.__errs ?? null }))))
  }
  const m = await page.evaluate(() => {
    const n = performance.getEntriesByType('navigation')[0]
    const fcp = performance.getEntriesByName('first-contentful-paint')[0]
    const js = performance.getEntriesByType('resource').filter((r) => /\.js(\?|$)/.test(r.name))
    return { dcl: n.domContentLoadedEventEnd, fcp: fcp ? fcp.startTime : NaN, ready: window.__ready ?? NaN, lcp: window.__lcp, requests: performance.getEntriesByType('resource').length, bytes: n.transferSize + js.reduce((a, r) => a + r.transferSize, 0), enhanced: window.__ready != null }
  })
  await ctx.close()
  return m
}
const med = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN }
let summary = `### Inline script vs file (${base}, ${runs} runs each, cold cache)\n\n| network | metric | file | inline | change | inline faster in |\n|---|---|---|---|---|---|\n`
for (const [name, profile] of profiles) {
  const a = [], b = []
  for (let i = 0; i < runs; i += 1) {
    const first = i % 2 === 0 ? 'a' : 'b'
    for (const k of first === 'a' ? ['a', 'b'] : ['b', 'a']) (k === 'a' ? a : b).push(await once(k === 'a' ? `/${slug}/` : `/${slug}/fast/`, profile))
  }
  if (a.some((x) => !x.enhanced) || b.some((x) => !x.enhanced)) console.warn(`WARNING (${name}): the form was not ready on some runs (file ${a.filter((x) => !x.enhanced).length}, inline ${b.filter((x) => !x.enhanced).length})`)
  for (const k of ['fcp', 'lcp', 'dcl', 'ready']) {
    const ma = med(a.map((x) => x[k])), mb = med(b.map((x) => x[k]))
    const wins = a.filter((x, i) => b[i][k] < x[k]).length
    summary += `| ${name} | ${k === 'dcl' ? 'page ready (DOMContentLoaded)' : k === 'ready' ? 'form ready (script started)' : k === 'lcp' ? 'largest paint' : 'first paint'} | ${ma.toFixed(0)} ms | ${mb.toFixed(0)} ms | ${(((mb - ma) / ma) * 100).toFixed(1)}% | ${wins}/${runs} |\n`
  }
  summary += `| ${name} | bytes on the wire | ${med(a.map((x) => x.bytes))} | ${med(b.map((x) => x.bytes))} | | |\n`
}
console.log(summary)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary + '\n')
await browser.close(); server?.close()
