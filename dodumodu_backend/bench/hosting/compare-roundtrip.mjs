// Compares a results/run.json (this run) with a saved baseline and prints a Markdown table of round trips, with the change in %.
//   node compare-roundtrip.mjs results/run.json baseline-2026-12-04.json
// "per query" = median time of one SELECT 1 measured INSIDE the Worker (Worker -> Neon -> Worker), the number placement and region change.
// "page-data read" = a real read of your products table, timed inside the Worker. "full request" = what the client waited for, including the runner's own hop.
import { readFileSync } from "node:fs";
export function compare(run, base) {
  const get = (db, pl, test) => run.rows.find((r) => r.db === db && r.placement === pl && r.test === test);
  const pct = (a, b) => (a == null || b == null || b === 0 ? "-" : `${a <= b ? "" : "+"}${(100 * (a - b) / b).toFixed(0)}%`);
  const f = (x) => (x == null ? "-" : String(Math.round(x * 10) / 10));
  const out = ["## Round trip: now vs last run", "", `Client: **${run.network}** (IP country ${run.geo?.country || "?"}). Baseline: ${base.source}.`, "",
    "| Neon | Worker | per query now (ms) | last run | change | page-data read now | full request p50 now | last run | change | errors |", "|---|---|---|---|---|---|---|---|---|---|"];
  const keys = Object.keys(base.variants);
  for (const k of keys) {
    const [db, pl] = k.split("/"), b = base.variants[k];
    const dl = get(db, pl, "dbloop/seq"), rr = get(db, pl, "readreal/seq");
    out.push(`| ${db} | ${pl === "default" ? "default" : pl.replace("pl-", "pinned ")} | ${f(dl?.dbP50)} | ${f(b.perQueryP50)} | ${pct(dl?.dbP50, b.perQueryP50)} | ${f(rr?.dbP50)} | ${f(rr?.p50)} | ${f(b.readP50)} | ${pct(rr?.p50, b.readP50)} | ${[dl, rr].filter(Boolean).map((r) => r.errorPct + "%").join(" / ") || "-"} |`);
  }
  const fp = get("frankfurt", "pl-frankfurt", "dbloop/seq"), op = get("ohio", "pl-frankfurt", "dbloop/seq"), od = get("ohio", "default", "dbloop/seq");
  out.push("");
  if (fp?.dbP50 != null && op?.dbP50 != null) out.push(`Same Frankfurt-pinned Worker: database in Frankfurt **${f(fp.dbP50)} ms** per query vs database in Ohio **${f(op.dbP50)} ms** (${(op.dbP50 / fp.dbP50).toFixed(0)}x).`);
  if (od?.dbP50 != null && fp?.dbP50 != null) out.push(`Today's setup (Worker at default placement, database in Ohio): ${f(od.dbP50)} ms from a US runner. **That number is flattering: a US client lands next to Ohio. A customer in Lagos pays the Atlantic crossing instead, which is exactly what the pinned-Frankfurt row removes.**`);
  if (!run.rows.some((r) => r.db === "ohio" && r.test === "readreal/seq")) out.push("", "Ohio page-data read: not measured. The read-only role used for production cannot read the products table, and production permissions are deliberately not changed. The per-query column (SELECT 1 inside the Worker) measures the same network hop.");
  out.push("", "Real queries per order are several in a row, so the per-query difference multiplies.");
  return out.join("\n");
}
if (import.meta.url === `file://${process.argv[1]}`) console.log(compare(JSON.parse(readFileSync(process.argv[2], "utf8")), JSON.parse(readFileSync(process.argv[3], "utf8"))));
