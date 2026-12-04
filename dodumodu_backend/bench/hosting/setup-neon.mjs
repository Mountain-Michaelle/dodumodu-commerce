// Creates THREE throwaway Neon projects (London, Frankfurt, Virginia) with identical settings and seeds the synthetic schema.
// It never touches an existing project. Needs NEON_API_KEY. Prints nothing secret; writes connection strings to .bench-env.json (gitignored).
//   NEON_API_KEY=... node setup-neon.mjs [--teardown]
// UNTESTED against live Neon from the authoring sandbox (it cannot reach Neon); review before running. Delete the projects afterwards (--teardown).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import pg from "pg"; // npm i pg (setup only)
const KEY = process.env.NEON_API_KEY; if (!KEY) throw new Error("set NEON_API_KEY");
const API = "https://console.neon.tech/api/v2";
const call = async (m, path, body) => { const r = await fetch(API + path, { method: m, headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${m} ${path} ${r.status} ${await r.text()}`); return r.json(); };
const REGIONS = { london: "aws-eu-west-2", frankfurt: "aws-eu-central-1", virginia: "aws-us-east-1" };
if (process.env.INCLUDE_OHIO === "1") REGIONS.ohio = "aws-us-east-2"; // optional control: where production lives today
const FILE = ".bench-env.json";
if (process.argv.includes("--teardown")) { const env = JSON.parse(readFileSync(FILE, "utf8")); for (const [k, v] of Object.entries(env)) { await call("DELETE", `/projects/${v.projectId}`); console.log("deleted", k); } process.exit(0); }
const out = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
for (const [name, region] of Object.entries(REGIONS)) {
  if (out[name]) continue;
  // identical spec everywhere: Postgres 17, autoscaling 0.25-2 CU like production, scale-to-zero DISABLED so cold starts are not what we measure
  const r = await call("POST", "/projects", { project: { name: `dodumodu-bench-${name}`, region_id: region, pg_version: 17, default_endpoint_settings: { autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 2, suspend_timeout_seconds: -1 } } });
  const url = r.connection_uris[0].connection_uri; const host = new URL(url).hostname;
  const pooler = url.replace(host, host.replace(/^(ep-[a-z0-9-]+)/, "$1-pooler"));
  const c = new pg.Client({ connectionString: url, ssl: true }); await c.connect(); await c.query(readFileSync(new URL("./schema.sql", import.meta.url), "utf8")); await c.end();
  out[name] = { projectId: r.project.id, region, DATABASE_URL: url, POOLER_URL: pooler }; writeFileSync(FILE, JSON.stringify(out, null, 2)); console.log("ready", name, region);
}
