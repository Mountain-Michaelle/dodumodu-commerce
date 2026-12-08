// Lighthouse (the engine behind PageSpeed Insights, same default mobile settings: simulated slow 4G, 4x CPU) on the page with its script as a
// FILE (/<slug>/) against the page with its script INSIDE it (/<slug>/fast/). The two are alternated and each is run several times; the table
// shows MEDIANS of the lab metrics PageSpeed shows (score, first paint, largest paint, blocking time, layout shift, speed index).
//
//   node scripts/lighthouse-variants.mjs --url https://your.site --slug glow-serum [--runs 5]
//   --path /<slug>/   with --only inline: the address to measure as the inline page (default /<slug>/fast/)
//   --only file|inline   measure just one kind (use it once INLINE_JS=on, when /fast/ no longer exists: then /<slug>/ IS the inline page)
//   node scripts/lighthouse-variants.mjs --dir <static assets dir> --slug glow-serum     (serves the folder locally, gzip)
//
// Needs `lighthouse` (npm i --no-save lighthouse) and a Chrome: CHROME_PATH, or Playwright's Chromium.
import http from 'node:http'
import zlib from 'node:zlib'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, appendFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, extname } from 'node:path'
import { createRequire } from 'node:module'
const require = createRequire(process.cwd() + '/')

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true']] : a), []))
const slug = args.slug || 'glow-serum'
const runs = Number(args.runs || 5)
let base = args.url?.replace(/\/+$/, ''), server
if (args.dir) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
  server = http.createServer((q, res) => {
    let u = q.url.split('?')[0]; if (u.endsWith('/')) u += 'index.html'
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
// --net 3g: a slower, bandwidth-bound connection (400 kbps, 400 ms RTT) instead of Lighthouse's default simulated slow 4G;
// --cpu 6: a weaker phone (CPU slowdown 6x instead of 4x). Both change how much a smaller image can save.
// --method devtools: Chrome really shapes the connection (real TCP, real slow start) instead of Lighthouse estimating the load from a model.
const DEVTOOLS = args.method === 'devtools'
  ? ['--throttling-method=devtools', ...(args.net === '3g' ? ['--throttling.requestLatencyMs=1500', '--throttling.downloadThroughputKbps=360', '--throttling.uploadThroughputKbps=360'] : [])]
  : []
const THROTTLE = [...DEVTOOLS, ...(args.method === 'devtools' ? [] : [...(args.net === '3g' ? ['--throttling.rttMs=400', '--throttling.throughputKbps=400'] : [])]), ...(args.cpu ? [`--throttling.cpuSlowdownMultiplier=${Number(args.cpu)}`] : [])]
const chrome = process.env.CHROME_PATH || require('playwright').chromium.executablePath()
const lhBin = join(process.cwd(), 'node_modules/.bin/lighthouse')
const tmp = mkdtempSync(join(tmpdir(), 'lh-'))

async function run(path, n) {
  const out = join(tmp, `r${n}.json`)
  // async (not spawnSync): with --dir the page server runs in THIS process and must keep answering while Lighthouse loads the page
  const r = await new Promise((resolve) => {
    const c = spawn(lhBin, [base + path, '--output=json', `--output-path=${out}`, '--only-categories=performance', '--quiet', ...THROTTLE, '--chrome-flags=--headless=new --no-sandbox --disable-gpu'], { env: { ...process.env, CHROME_PATH: chrome } })
    let err = ''; c.stderr.on('data', (d) => { err += d })
    const t = setTimeout(() => c.kill('SIGKILL'), 240000)
    c.on('close', () => { clearTimeout(t); resolve({ stderr: err }) })
  })
  if (!existsSync(out)) { console.warn(`lighthouse failed for ${path}: ${(r.stderr || '').slice(-300)}`); return null }
  const j = JSON.parse(readFileSync(out, 'utf8')), a = j.audits
  if (!globalThis.__diag) { // one run's anatomy: what the largest paint is, and when each request starts and ends in Lighthouse's simulated timeline
    const nr = (a['network-requests']?.details?.items || []).slice(0, 14).map((r) => `| ${r.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 60)} | ${r.resourceType} | ${Math.round(r.networkRequestTime)} | ${Math.round(r.networkEndTime)} | ${r.transferSize} | ${r.priority} |`)
    const tb = (k) => JSON.stringify((a[k]?.details?.items || []).map((i) => (i.items ? i.items.map((x) => x.node?.snippet ? { node: x.node.snippet.slice(0, 160), sel: x.node.selector } : { phase: x.phase, ms: Math.round(x.timing ?? 0) }) : i.node?.snippet || i)))
    const el = tb('largest-contentful-paint-element') + ' ; breakdown ' + tb('lcp-breakdown-insight') + ' ; discovery ' + JSON.stringify(a['lcp-discovery-insight']?.details?.items || a['lcp-discovery-insight']?.displayValue || '').slice(0, 300)
    const dis = ['render-blocking-insight', 'render-blocking-resources', 'unused-css-rules', 'uses-long-cache-ttl', 'server-response-time'].map((k) => a[k] && `${k}: ${a[k].displayValue || a[k].score}`).filter(Boolean)
    globalThis.__diag = `\n#### anatomy of one run\nLCP element: ${el}\n${dis.join('\n')}\n\n| request | type | start ms | end ms | bytes | priority |\n|---|---|---|---|---|---|\n${nr.join('\n')}\n`
  }
  return { score: j.categories.performance.score * 100, fcp: a['first-contentful-paint'].numericValue, lcp: a['largest-contentful-paint'].numericValue, tbt: a['total-blocking-time'].numericValue, cls: a['cumulative-layout-shift'].numericValue, si: a['speed-index'].numericValue, bytes: a['total-byte-weight'].numericValue, reqs: a['network-requests']?.details?.items?.length ?? NaN }
}
const med = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : NaN }
// INLINE_JS=on has no /fast/ copy: then /<slug>/ IS the inline page and only that one is measured (compare it with an earlier table).
let alone = false
if (!args.only && !args.path) {
  const probe = await fetch(`${base}/${slug}/fast/`, { redirect: 'manual' }).catch(() => null)
  if (!probe || probe.status >= 400) { alone = true; args.only = 'inline'; args.path = `/${slug}/`; console.log(`no /${slug}/fast/ (INLINE_JS=on?): measuring /${slug}/ alone`) }
}
const only = args.only === 'file' ? 'a' : args.only === 'inline' ? 'b' : ''
const A = [], B = []
for (let i = 0; i < runs; i += 1) {
  const order = (i % 2 === 0 ? ['a', 'b'] : ['b', 'a']).filter((k) => !only || k === only)
  for (const k of order) { const m = await run(k === 'a' ? `/${slug}/` : args.path || `/${slug}/fast/`, `${i}${k}`); if (m) (k === 'a' ? A : B).push(m) }
}
let md = `### Lighthouse (mobile, simulated slow 4G, 4x CPU): ${only ? `${only === 'b' ? 'the inline page' : 'the file page'} alone` : 'script as a file vs inside the page'} (${runs} runs each, medians${args.net ? `, ${args.net}` : ''}${args.cpu ? `, CPU ${args.cpu}x` : ''})\n\n| metric | file | inline | change |\n|---|---|---|---|\n`
const rows = [['score', 'performance score (higher is better)', 0], ['fcp', 'first contentful paint ms', 0], ['lcp', 'largest contentful paint ms', 0], ['tbt', 'total blocking time ms', 0], ['si', 'speed index ms', 0], ['cls', 'layout shift', 3], ['bytes', 'bytes on the wire', 0], ['reqs', 'requests', 0]]
for (const [k, label, d] of rows) {
  const a = med(A.map((x) => x[k])), b = med(B.map((x) => x[k]))
  md += `| ${label} | ${Number.isFinite(a) ? a.toFixed(d) : '-'} | ${Number.isFinite(b) ? b.toFixed(d) : '-'} | ${a && b ? (((b - a) / a) * 100).toFixed(1) + '%' : ''} |\n`
}
md += `\nruns kept: file ${A.length}, inline ${B.length}\n`
md += globalThis.__diag || ''
console.log(md)
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n')
server?.close()
