// OPT-IN, READ-ONLY probe of the LIVE site: GET requests only, never POST, never /create-order. Shows what customers get today.
//   node prod-readonly.mjs <WORKER_URL> [n=20]
// Product page = baked HTML (no database). /page-data/<slug> = the one request that reads the database. Sends User-Agent "dodumodu-bench".
// Note: these GETs may appear in your visitor analytics.
import { pct } from "./bench-client.mjs";
const base = (process.argv[2] || "").replace(/\/$/, ""), N = +(process.argv[3] || 20);
if (!/^https:\/\/|^http:\/\/localhost/.test(base)) throw new Error("pass the https Worker URL");
const get = async (path) => { const t = performance.now(); try { const r = await fetch(base + path, { headers: { "user-agent": "dodumodu-bench", "cache-control": "no-cache" } }); const b = await r.text(); return { ok: r.ok, ms: performance.now() - t, status: r.status, b, colo: r.headers.get("cf-ray")?.split("-")[1] || null }; } catch (e) { return { ok: false, ms: performance.now() - t, status: 0, b: "", err: String(e) }; } };
const sm = await get("/sitemap.xml"); const loc = (sm.b.match(/<loc>([^<]*\/[^<\/]+)<\/loc>/g) || []).map((x) => x.replace(/<\/?loc>/g, "")).find((u) => !/\/(thank-you|index)/.test(u) && new URL(u).pathname.split("/").filter(Boolean).length >= 1 && new URL(u).pathname !== "/");
if (!loc) { console.log(JSON.stringify({ skipped: "no product URL found in sitemap" })); process.exit(0); }
const path = new URL(loc).pathname, slug = path.split("/").filter(Boolean).pop();
const res = {};
for (const [name, p] of [["baked product page (no DB)", path], ["page-data (reads DB)", `/page-data/${slug}`]]) { await get(p); const ms = [], errs = new Set(); let colo = null; for (let i = 0; i < N; i++) { const r = await get(p); if (r.ok) ms.push(r.ms); else errs.add(r.err || `HTTP ${r.status}`); colo ||= r.colo; await new Promise((s) => setTimeout(s, 250)); } res[name] = { n: N, errors: N - ms.length, p50: pct(ms, .5), p95: pct(ms, .95), p99: pct(ms, .99), edge: colo, errs: [...errs].slice(0, 2) }; }
console.log(JSON.stringify({ base, slug, results: res }, null, 2));
