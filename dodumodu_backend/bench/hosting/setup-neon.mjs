// Creates THREE throwaway Neon projects (London, Frankfurt, Virginia) with identical settings and seeds the synthetic schema.
// It never touches an existing project. Needs NEON_API_KEY. Prints nothing secret; writes connection strings to .bench-env.json (gitignored).
//   NEON_API_KEY=... node setup-neon.mjs [--teardown]
// UNTESTED against live Neon from the authoring sandbox (it cannot reach Neon); review before running. Delete the projects afterwards (--teardown).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import pg from "pg"; // npm i pg (setup only)
const KEY = process.env.NEON_API_KEY; if (!KEY) throw new Error("set NEON_API_KEY");
const API = process.env.NEON_API_URL || "https://console.neon.tech/api/v2"; // override only for tests
const call = async (m, path, body) => { const r = await fetch(API + path, { method: m, headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); if (!r.ok) throw new Error(`${m} ${path} ${r.status} ${await r.text()}`); return r.json(); };
const REGIONS = { london: "aws-eu-west-2", frankfurt: "aws-eu-central-1", virginia: "aws-us-east-1" };
if (process.env.INCLUDE_OHIO === "1") REGIONS.ohio = "aws-us-east-2"; // optional control: where production lives today
const FILE = ".bench-env.json";
if (process.argv.includes("--teardown")) { const env = JSON.parse(readFileSync(FILE, "utf8")); for (const [k, v] of Object.entries(env)) { await call("DELETE", `/projects/${v.projectId}`); console.log("deleted", k); } process.exit(0); }
const out = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
for (const [name, region] of Object.entries(REGIONS)) {
  if (out[name]) continue;
  // Identical spec everywhere. Preferred: autoscaling 0.25-2 CU like production and scale-to-zero disabled, so cold starts are not what we
  // measure. Some plans (the free plan) refuse to change the suspend interval (HTTP 412): then every project gets the plan's default
  // instead, still identical across regions. The client warms each variant before measuring, and rounds run minutes apart, so the compute stays awake.
  const spec = (settings) => ({ project: { name: `dodumodu-bench-${name}`, region_id: region, pg_version: 17, ...(settings ? { default_endpoint_settings: settings } : {}) } });
  let r; try { r = await call("POST", "/projects", spec({ autoscaling_limit_min_cu: 0.25, autoscaling_limit_max_cu: 2, suspend_timeout_seconds: -1 })); }
  catch (e) { if (!/ 412 /.test(String(e))) throw e; console.log(`${name}: plan refused the custom compute settings, using plan defaults`); r = await call("POST", "/projects", spec(null)); }
  const url = r.connection_uris[0].connection_uri; const host = new URL(url).hostname;
  const pooler = url.replace(host, host.replace(/^(ep-[a-z0-9-]+)/, "$1-pooler"));
  out[name] = { projectId: r.project.id, region, DATABASE_URL: url, POOLER_URL: pooler }; writeFileSync(FILE, JSON.stringify(out, null, 2)); // recorded BEFORE seeding, so a failed seed is still torn down
  const c = new pg.Client({ connectionString: url, ssl: true }); await c.connect(); await c.query(readFileSync(new URL("./schema.sql", import.meta.url), "utf8")); await c.end();
  console.log("ready", name, region);
}
