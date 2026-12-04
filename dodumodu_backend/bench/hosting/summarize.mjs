// Turns results/*.json into a ranked Markdown report using the rules in README.md. Prints to stdout (the workflow appends it to the job summary).
//   node summarize.mjs results/run.json [more.json ...]
import { readFileSync } from "node:fs";
export function summarize(runs) {
  const out = []; const rows = runs.flatMap((r) => r.rows.map((x) => ({ ...x, network: r.network, country: r.geo?.country || "?" })));
  const nigeria = runs.some((r) => r.geo?.country === "NG");
  out.push("## Hosting & Neon benchmark", "");
  for (const r of runs) out.push(`- client: **${r.network}**, IP country **${r.geo?.country || "unknown"}** ${r.geo?.city || ""} (${r.rounds} rounds x ${r.seq} sequential)`);
  if (!nigeria) out.push("", "> **These numbers were NOT measured from Nigeria.** The in-Worker Worker→Neon time (`dbloop`) is valid for explicit-region placements, because those run where the hint says. Default and Smart Placement put the Worker near the *client*, so for them this run describes the runner's location, not Lagos customers. Run `bench-client.mjs` from a Lagos network to decide placement.");
  const by = (test) => rows.filter((x) => x.test === test);
  const table = (test, key, title) => { const r = by(test).filter((x) => x[key] != null).sort((a, b) => a[key] - b[key]); if (!r.length) return; out.push("", `### ${title}`, "", "| rank | DB region | placement | p50 | p95 | p99 | err% | Worker→DB p50 | colo | cf-placement |", "|---|---|---|---|---|---|---|---|---|---|"); r.forEach((x, i) => out.push(`| ${i + 1} | ${x.db} | ${x.placement} | ${Math.round(x.p50)} | ${Math.round(x.p95)} | ${Math.round(x.p99)} | ${x.errorPct} | ${x.dbP50 == null ? "-" : Math.round(x.dbP50)} | ${x.colos} | ${x.cfPlacement || "-"} |`)); };
  table("dbloop/seq", "dbP50", "Worker→Neon round trip, 20 sequential queries inside the Worker (lower is better)");
  table("read/seq", "p95", "Complete API response: read, sequential (ranked by p95)");
  table("write/seq", "p95", "Complete API response: order-shaped write, sequential (ranked by p95)");
  for (const c of ["conc10", "conc25"]) table(`read/${c}`, "p95", `Concurrency: read, ${c.replace("conc", "")} at once (ranked by p95)`);
  const pool = by("pool/seq").filter((x) => x.wsConnectP50 != null); if (pool.length) { out.push("", "### Fresh WebSocket connection (connect vs query)", "", "| DB region | placement | connect p50 | first query p50 |", "|---|---|---|---|"); pool.sort((a, b) => a.wsConnectP50 - b.wsConnectP50).forEach((x) => out.push(`| ${x.db} | ${x.placement} | ${Math.round(x.wsConnectP50)} | ${x.dbP50 == null ? "-" : Math.round(x.dbP50)} |`)); }
  // Winner by the README rule: lowest read p95 AND write p95 (sum), among variants with error rate < 0.5% and p99 < 2x p95 on both.
  const ok = (x) => x && x.errorPct < 0.5 && x.p99 < 2 * x.p95;
  const cands = []; for (const db of new Set(rows.map((x) => x.db))) for (const pl of new Set(rows.map((x) => x.placement))) { const r = rows.find((x) => x.db === db && x.placement === pl && x.test === "read/seq"), w = rows.find((x) => x.db === db && x.placement === pl && x.test === "write/seq"); if (ok(r) && ok(w)) cands.push({ db, pl, score: r.p95 + w.p95, r: r.p95, w: w.p95 }); }
  cands.sort((a, b) => a.score - b.score);
  out.push("", "### Verdict (rule: lowest read p95 + write p95 with error < 0.5% and p99 < 2x p95)", "");
  if (!cands.length) out.push("No variant met the reliability bar, so there is no winner. Look at the err% and p99 columns above.");
  else { const w = cands[0], second = cands[1]; out.push(`Best measured combination in this run: **Neon ${w.db} + ${w.pl} placement** (read p95 ${Math.round(w.r)} ms, write p95 ${Math.round(w.w)} ms).`); if (second) out.push(`Runner-up: ${second.db} + ${second.pl} (${Math.round(second.score)} ms combined vs ${Math.round(w.score)} ms).`); if (second && (second.score - w.score) / w.score < 0.05) out.push("The gap is under 5%, which is inside run-to-run noise: do not treat this as a real difference without more runs."); out.push("", nigeria ? "Measured from a Nigerian network." : "Not measured from Nigeria: treat the placement part of this verdict as provisional.", "One run cannot show time-of-day or ISP effects; repeat in the morning and at evening peak before changing production."); }
  return out.join("\n");
}
if (import.meta.url === `file://${process.argv[1]}`) console.log(summarize(process.argv.slice(2).map((f) => JSON.parse(readFileSync(f, "utf8")))));
