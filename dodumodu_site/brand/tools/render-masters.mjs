// Renders the two source SVGs to big transparent PNG masters (Chromium, 4x). Run: node tools/render-masters.mjs <outDir>
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url)), out = process.argv[2];
const jobs = [["dodumodu-logo", 2142, 504], ["dodumodu-icon-mark", 2142, 504]];
const b = await chromium.launch();
for (const [name, w, h] of jobs) {
  const svg = readFileSync(join(here, "../source", name + ".svg"), "utf8").replace(/ width="2142" height="504"/, ` width="${w * 2}" height="${h * 2}"`);
  const p = await b.newPage({ viewport: { width: w * 2, height: h * 2 } });
  await p.setContent(`<body style="margin:0;background:transparent">${svg}</body>`);
  await p.screenshot({ path: join(out, name + "-master.png"), omitBackground: true });
  await p.close();
}
await b.close();
