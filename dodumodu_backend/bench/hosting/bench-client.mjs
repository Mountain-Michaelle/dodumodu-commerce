// Run THIS from the network you want to judge (a laptop or phone on MTN/Airtel/Glo/fibre in Lagos). It is the only part that must run in Nigeria.
//   node bench-client.mjs --domain <account>.workers.dev --network "MTN 4G Lagos" [--rounds 5] [--seq 30] [--conc 10,25] [--only london,frankfurt] [--out results/run1]
// Variants are interleaved in random order every round so time-of-day drift and Neon wake-ups hit every variant equally. Nothing is averaged
// across rounds before percentiles: p50/p95/p99 come from ALL samples. Errors count as failures and are reported, never dropped.
import https from "node:https"; import http from "node:http"; import { mkdirSync, writeFileSync } from "node:fs";
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const DOMAIN = arg("domain", ""), TEMPLATE = arg("url-template", ""), NETWORK = arg("network", "unlabelled"), ROUNDS = +arg("rounds", 5), SEQ = +arg("seq", 30);
const CONC = arg("conc", "10,25").split(",").map(Number), ONLY = arg("only", ""), OUT = arg("out", "results/run");
const ENDPOINTS = arg("endpoints", "ping,read,write,dbloop,pool").split(",");
const SKIP = new Set(arg("skip", "").split(",").filter(Boolean)); // "endpoint:db", e.g. readreal:ohio

const DBS = ["london", "frankfurt", "virginia", "ohio"].filter((d) => (ONLY ? ONLY.split(",").includes(d) : d !== "ohio")), PLACES = arg("places", "default,smart,pl-frankfurt,pl-london").split(",");
const VARIANTS = DBS.flatMap((d) => PLACES.map((p) => ({ db: d, place: p, name: `dodumodu-bench-${d}-${p}` })));
const urlFor = (v, path) => (TEMPLATE ? TEMPLATE.replace("{name}", v.name) : `https://${v.name}.${DOMAIN}`) + path;

export const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))]; };
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

// One request on a socket we control, so connection setup can be timed on its own when `cold` (new TCP+TLS every time).
function hit(url, cold) {
  return new Promise((resolve) => {
    const u = new URL(url), lib = u.protocol === "https:" ? https : http, t0 = performance.now(); let tConn = null, tTls = null;
    const req = lib.get(url, { agent: cold ? new lib.Agent({ keepAlive: false }) : (hit.agents[u.protocol] ??= new lib.Agent({ keepAlive: true })), headers: { "cache-control": "no-cache" }, timeout: 30000 }, (res) => {
      let body = ""; res.on("data", (c) => (body += c)); res.on("end", () => {
        let j = {}; try { j = JSON.parse(body); } catch {}
        resolve({ ok: res.statusCode === 200 && !j.error, status: res.statusCode, ms: performance.now() - t0, connMs: tConn, tlsMs: tTls, j, placement: res.headers["cf-placement"] || null });
      });
    });
    req.on("socket", (s) => { s.once("connect", () => (tConn = performance.now() - t0)); s.once("secureConnect", () => (tTls = performance.now() - t0)); });
    req.on("timeout", () => req.destroy(new Error("timeout"))); req.on("error", (e) => resolve({ ok: false, status: 0, ms: performance.now() - t0, err: e.message, j: {} }));
  });
}
hit.agents = {};

const acc = {}; const slot = (v, k) => (acc[`${v.name}|${k}`] ??= { v, k, ms: [], db: [], total: [], conn: [], tls: [], connect: [], first: [], err: 0, n: 0, colos: new Set(), placements: new Set(), wall: [], errs: new Set() });
const rec = (s, r) => { s.n++; s.ms.push(r.ms); if (!r.ok) { s.err++; s.errs.add(r.err || `HTTP ${r.status} ${r.j?.error || ""}`.trim()); return; } if (r.j.dbMs != null) s.db.push(r.j.dbMs); if (r.j.p50 != null) { s.db.push(r.j.p50); s.first.push(r.j.first); } if (r.j.connectMs != null) s.connect.push(r.j.connectMs); if (r.j.totalMs != null) s.total.push(r.j.totalMs); if (r.connMs != null) s.conn.push(r.connMs); if (r.tlsMs != null) s.tls.push(r.tlsMs); if (r.j.colo) s.colos.add(r.j.colo); if (r.placement) s.placements.add(r.placement); };

function flush(geo) { // written after EVERY round, so a timeout or cancel still leaves real results behind
  const rows = Object.values(acc).map((s) => ({ db: s.v.db, placement: s.v.place, test: s.k, n: s.n, errorPct: +(100 * s.err / s.n).toFixed(2), p50: pct(s.ms, .5), p95: pct(s.ms, .95), p99: pct(s.ms, .99), dbP50: pct(s.db, .5), dbP95: pct(s.db, .95), workerTotalP50: pct(s.total, .5), tcpP50: pct(s.conn, .5), tlsDoneP50: pct(s.tls, .5), wsConnectP50: pct(s.connect, .5), firstQueryP50: pct(s.first, .5), colos: [...s.colos].join(","), cfPlacement: [...s.placements].join(","), errors: [...s.errs].slice(0, 2).join(" | "), rps: s.wall.length ? +(s.n / (s.wall.reduce((a, b) => a + b, 0) / 1000)).toFixed(1) : null }));
  mkdirSync(OUT.replace(/\/[^/]*$/, "") || ".", { recursive: true });
  writeFileSync(`${OUT}.json`, JSON.stringify({ network: NETWORK, geo, when: new Date().toISOString(), rounds: ROUNDS, seq: SEQ, rows }, null, 2));
  const f = (x) => (x == null ? "-" : Math.round(x));
  const md = ["| DB | placement | test | n | err% | p50 | p95 | p99 | Worker→DB p50 | colo | cf-placement |", "|---|---|---|---|---|---|---|---|---|---|---|", ...rows.map((r) => `| ${r.db} | ${r.placement} | ${r.test} | ${r.n} | ${r.errorPct} | ${f(r.p50)} | ${f(r.p95)} | ${f(r.p99)} | ${f(r.dbP50)} | ${r.colos} | ${r.cfPlacement} |`)].join("\n");
  writeFileSync(`${OUT}.md`, `Network: ${NETWORK} (${geo.country || "?"})\n\n${md}\n`); 
}

async function main() {
  if (!DOMAIN && !TEMPLATE) throw new Error("pass --domain <account>.workers.dev");
  const geo = await fetch("https://ipinfo.io/json").then((r) => r.json()).catch(() => ({}));
  console.log(`client network: ${NETWORK} | ip country: ${geo.country || "unknown"} ${geo.city || ""} ${geo.org || ""}`);
  if (geo.country && geo.country !== "NG") console.log("WARNING: this client is NOT in Nigeria. These numbers do not describe Nigerian customers.");
  for (let round = 1; round <= ROUNDS; round++) {
    for (const ep of ENDPOINTS) {
      console.log(`round ${round}/${ROUNDS}: ${ep} (${VARIANTS.length} variants) @ ${new Date().toISOString().slice(11, 19)}`);
      for (const v of shuffle([...VARIANTS].filter((x) => !SKIP.has(`${ep}:${x.db}`)))) { // sequential, warm keep-alive socket, after one discarded warm-up call
        await hit(urlFor(v, `/${ep}`), false); const s = slot(v, `${ep}/seq`);
        const count = ep === "dbloop" ? Math.min(SEQ, 6) : ep === "pool" ? Math.min(SEQ, 8) : SEQ; // dbloop = 20 queries per request; pool = a new connection per request
        for (let i = 0; i < count; i++) rec(s, await hit(urlFor(v, `/${ep}${ep === "dbloop" ? "?n=20" : ""}`), false));
      }
    }
    for (const v of shuffle([...VARIANTS])) { // cold connection from the client: DNS-free TCP + TLS + first byte, every request
      const s = slot(v, "ping/cold"); for (let i = 0; i < Math.max(5, SEQ / 3); i++) rec(s, await hit(urlFor(v, "/ping"), true));
    }
    for (const c of CONC) for (const ep of ["read", "write"].filter((e) => ENDPOINTS.includes(e))) for (const v of shuffle([...VARIANTS])) {
      const s = slot(v, `${ep}/conc${c}`), t0 = performance.now(); const rs = await Promise.all(Array.from({ length: c }, () => hit(urlFor(v, `/${ep}`), false)));
      rs.forEach((r) => rec(s, r)); s.wall.push(performance.now() - t0);
    }
    flush(geo); console.log(`round ${round}/${ROUNDS} done, partial results saved`);
  }
  flush(geo);
  console.log(`\nwrote ${OUT}.json and ${OUT}.md`);
}
if (import.meta.url === `file://${process.argv[1]}`) main();
