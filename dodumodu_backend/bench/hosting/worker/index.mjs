// Benchmark Worker. Deploy the SAME code under 12 names (3 databases x 4 placements). It touches only bench_* tables of a throwaway database.
// Driver: Neon's HTTP driver like production (one HTTPS request per statement), plus a WebSocket Pool route to separate connect time.
// Every response carries its own server-side timings, so Worker->Neon latency is measured inside the Worker, free of the client's network.
import { neon, Pool, neonConfig } from "@neondatabase/serverless";
const now = () => performance.now();
const stats = (a) => { const s = [...a].sort((x, y) => x - y); const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))]; return { n: s.length, p50: q(.5), p95: q(.95), p99: q(.99), max: s[s.length - 1] }; };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url); const t0 = now();
    const meta = { variant: env.VARIANT, colo: req.cf?.colo, placement: req.headers.get("cf-placement") || null };
    try {
      if (url.pathname === "/ping") return json({ ...meta, totalMs: now() - t0 }); // Worker only: no database
      const sql = neon(env.DATABASE_URL);
      if (env.READ_ONLY === "1" && (url.pathname === "/write" || url.pathname === "/pool")) return json({ ...meta, error: "read-only deployment" }, 403);
      if (url.pathname === "/readreal") { // one read of the REAL products table (no writes anywhere): what the storefront's page-data does first
        const t = now(); const rows = await sql`SELECT id, slug FROM products ORDER BY id LIMIT 1`;
        return json({ ...meta, rows: rows.length, dbMs: now() - t, totalMs: now() - t0 });
      }
      if (url.pathname === "/read") { // one cheap read, like a product lookup
        const t = now(); const rows = await sql`SELECT id, name, price FROM bench_products WHERE slug = ${"p-" + (1 + Math.floor(Math.random() * 200))}`;
        return json({ ...meta, rows: rows.length, dbMs: now() - t, totalMs: now() - t0 });
      }
      if (url.pathname === "/dbloop") { // N sequential reads inside the Worker: the pure Worker->Neon round-trip distribution
        const n = Math.min(Number(url.searchParams.get("n") || 20), 50); const per = [];
        for (let i = 0; i < n; i++) { const t = now(); await sql`SELECT 1`; per.push(now() - t); }
        return json({ ...meta, ...stats(per), first: per[0], totalMs: now() - t0 });
      }
      if (url.pathname === "/write") { // order-shaped write: lookup + insert with an idempotency key (2 statements)
        const t = now(); const key = crypto.randomUUID();
        const [p] = await sql`SELECT id FROM bench_products WHERE slug = ${"p-" + (1 + Math.floor(Math.random() * 200))}`;
        await sql`INSERT INTO bench_orders (idem, product_id, qty, phone) VALUES (${key}, ${p.id}, 1, '08000000000') ON CONFLICT (idem) DO NOTHING`;
        return json({ ...meta, dbMs: now() - t, totalMs: now() - t0 });
      }
      if (url.pathname === "/pool") { // fresh WebSocket connection + query: connection time separated from query time. Use the -pooler URL to test pooling.
        neonConfig.poolQueryViaFetch = false;
        const pool = new Pool({ connectionString: env.POOLER_URL || env.DATABASE_URL, max: 1 });
        const tc = now(); const client = await pool.connect(); const connectMs = now() - tc;
        const tq = now(); await client.query("SELECT 1"); const queryMs = now() - tq;
        client.release(); ctx.waitUntil(pool.end());
        return json({ ...meta, connectMs, queryMs, totalMs: now() - t0 });
      }
      return json({ error: "not found" }, 404);
    } catch (e) { return json({ ...meta, error: String(e?.message || e).slice(0, 200), totalMs: now() - t0 }, 500); }
  },
};
