// Writes one wrangler config per (database region x placement) into ./generated and prints the deploy commands.
//   node make-configs.mjs   then run the printed commands from inside ./worker (after `npm i` there)
// Smart Placement and explicit placement hints are NEVER combined: a config has exactly one of [none | smart | region].
import { writeFileSync, mkdirSync } from "node:fs";
export const DBS = { london: "aws-eu-west-2", frankfurt: "aws-eu-central-1", virginia: "aws-us-east-1", ...(process.env.INCLUDE_OHIO === "1" ? { ohio: "aws-us-east-2" } : {}) };
export const PLACEMENTS = { default: null, smart: { mode: "smart" }, "pl-frankfurt": { region: "aws:eu-central-1" }, "pl-london": { region: "aws:eu-west-2" } };
export function render(db, place) {
  const p = PLACEMENTS[place];
  if (p && p.mode && p.region) throw new Error("smart placement and an explicit region must not be combined");
  const name = `dodumodu-bench-${db}-${place}`;
  const block = !p ? "" : p.mode ? `\n[placement]\nmode = "smart"\n` : `\n[placement]\nregion = "${p.region}"\n`;
  return { name, toml: `name = "${name}"\nmain = "../index.mjs"\ncompatibility_date = "2024-09-23"\ncompatibility_flags = ["nodejs_compat"]\nworkers_dev = true\n\n[vars]\nVARIANT = "${db}/${place}"\n${process.env.READ_ONLY === "1" ? 'READ_ONLY = "1"\n' : ""}${block}` };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  mkdirSync("worker/generated", { recursive: true }); const cmds = [];
  const onlyDb = process.env.ONLY_DBS?.split(","), onlyPl = process.env.ONLY_PLACES?.split(",");
  for (const db of Object.keys(DBS).filter((d) => !onlyDb || onlyDb.includes(d))) for (const place of Object.keys(PLACEMENTS).filter((p) => !onlyPl || onlyPl.includes(p))) {
    const { name, toml } = render(db, place); writeFileSync(`worker/generated/${name}.toml`, toml);
    cmds.push(`npx wrangler deploy -c generated/${name}.toml && jq -r .${db}.DATABASE_URL ../.bench-env.json | npx wrangler secret put DATABASE_URL -c generated/${name}.toml && jq -r .${db}.POOLER_URL ../.bench-env.json | npx wrangler secret put POOLER_URL -c generated/${name}.toml`);
  }
  console.log(cmds.join("\n"));
}
