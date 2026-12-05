// Proves the MEASURING code is right (percentiles, interleaving, error accounting, concurrency) against a fake server with known delays.
// It says nothing about Cloudflare or Neon. Run: node selftest.mjs
import http from "node:http"; import assert from "node:assert/strict"; import { spawn } from "node:child_process"; import { readFileSync } from "node:fs";
import { pct } from "./bench-client.mjs"; import { render, PLACEMENTS } from "./make-configs.mjs";
assert.equal(pct([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], .5), 5); assert.equal(pct([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], .95), 10); assert.equal(pct(Array.from({ length: 100 }, (_, i) => i + 1), .99), 99); assert.equal(pct([], .5), null);
for (const place of Object.keys(PLACEMENTS)) { const { toml } = render("london", place); assert.ok(!(toml.includes("mode") && toml.includes("region")), "never both"); }
assert.match(render("london", "smart").toml, /mode = "smart"/); assert.ok(!/placement/.test(render("london", "default").toml));
const delay = { "dodumodu-bench-london-default": 20, "dodumodu-bench-london-smart": 5, "dodumodu-bench-london-pl-frankfurt": 60, "dodumodu-bench-london-pl-london": 20 };
const srv = http.createServer((req, res) => { const [, name, ep] = req.url.split("?")[0].split("/"); const d = delay[name]; let k = 0;
  setTimeout(() => { if (name.endsWith("pl-london") && Math.random() < 0.2) return res.writeHead(500, { "content-type": "application/json" }).end('{"error":"boom"}');
    res.writeHead(200, { "content-type": "application/json", "cf-placement": "remote-LHR" }).end(JSON.stringify({ colo: "LOS", dbMs: d, totalMs: d + 1, p50: d, first: d * 2, connectMs: d })); }, d); }).listen(0, async () => {
  const port = srv.address().port;
  const r = await new Promise((done) => { let err = ""; const c = spawn("node", ["bench-client.mjs", "--url-template", `http://localhost:${port}/{name}`, "--only", "london", "--rounds", "2", "--seq", "15", "--conc", "5", "--endpoints", "read,write", "--out", "/tmp/hosting-selftest", "--network", "selftest"]); c.stderr.on("data", (d) => (err += d)); c.stdout.resume(); c.on("close", (status) => done({ status, stderr: err })); });
  assert.equal(r.status, 0, r.stderr); const j = JSON.parse(readFileSync("/tmp/hosting-selftest.json", "utf8")); const row = (p, t) => j.rows.find((x) => x.placement === p && x.test === t);
  assert.ok(row("smart", "read/seq").p50 < row("default", "read/seq").p50, "faster fake server must measure faster");
  assert.ok(row("pl-frankfurt", "read/seq").p50 > row("default", "read/seq").p50 + 25, "+40 ms fake delay must show");
  assert.equal(row("default", "read/seq").errorPct, 0); const e = row("pl-london", "read/seq").errorPct; assert.ok(e > 3 && e < 50, "20% injected failures are counted, not hidden: " + e);
  assert.equal(row("smart", "read/conc5").n, 10); assert.ok(row("smart", "read/conc5").rps > 0); assert.equal(row("smart", "read/seq").cfPlacement, "remote-LHR");
  console.log("selftest passed: percentiles, config guard, interleaved run, error accounting, concurrency"); srv.close(); process.exit(0); });
