// Justified call-to-action text must keep even word spacing on phones. Measures the widest gap between words on every line of the
// real paragraph (admin's mid CTA text, 20px choice) in Chromium at phone widths.   node scripts/justify-spacing.check.mjs
import { readFileSync, readdirSync } from "node:fs";
import { chromium } from "./perf-lib.mjs";
import { hyphenateEnglish } from "../build/render-product.mjs";
const css = readFileSync("../dodumodu_site/dist/" + readdirSync("../dodumodu_site/dist").find((f) => /^site\..*\.min\.css$/.test(f)), "utf8");
const TEXT = "This combo set has worked for over 3500 men and women in clearing Roughness, Pimples, Acne scars, Fine lines, Dullness, Dark spots and Premature wrinkles off their face, giving them a younger, smoother and brighter look";
// The build hyphenates justified CTA text (soft hyphens); measure what the page really serves.
const HTML = hyphenateEnglish(TEXT);
const results = []; const check = (n, ok, d = "") => { results.push(ok); console.log(`${ok ? "PASS" : "FAIL"}  ${n}${d ? "  " + d : ""}`); };
const b = await chromium.launch();
async function measure(W, cls) {
  const p = await (await b.newContext({ viewport: { width: W, height: 900 } })).newPage();
  await p.setContent(`<!doctype html><html lang="en"><meta name=viewport content="width=device-width"><style>${css}body{margin:0}</style><div style="padding:0 16px"><p class="cta-line cta-copy cta-copy--justify cta-copy--panel ${cls}" id="t">${HTML}</p></div>`);
  const r = await p.evaluate(() => {
    const el = document.getElementById("t"), tn = el.firstChild, s = tn.data, lines = new Map(), re = /\S+/g; let m;
    while ((m = re.exec(s))) { const rg = document.createRange(); rg.setStart(tn, m.index); rg.setEnd(tn, m.index + m[0].length); for (const q of rg.getClientRects()) { const k = Math.round(q.top); (lines.get(k) || lines.set(k, []).get(k)).push([q.left, q.right]); } }
    const keys = [...lines.keys()].sort((a, c) => a - c), worst = [];
    keys.slice(0, -1).forEach((k) => { const w = lines.get(k).sort((a, c) => a[0] - c[0]); let g = 0; for (let i = 1; i < w.length; i++) g = Math.max(g, w[i][0] - w[i - 1][1]); worst.push(Math.round(g)); });
    return { size: getComputedStyle(el).fontSize, worst, overflow: el.scrollWidth > el.clientWidth + 1 };
  });
  await p.context().close(); return r;
}
for (const W of [320, 360, 390, 412]) {
  const r = await measure(W, "cta-copy--fs20");
  check(`${W}px phone: the 20px choice shows at 16px`, r.size === "16px", r.size);
  check(`${W}px phone: widest word gap on any line <= 20px (a normal space is ~5px)`, Math.max(...r.worst) <= 20, `gaps ${r.worst.join(",")}`);
  check(`${W}px phone: no horizontal overflow`, !r.overflow);
}
const wide = await measure(768, "cta-copy--fs20"); check("768px tablet: the 20px choice is kept", wide.size === "20px", wide.size);
const def = await measure(390, ""); check("default size on a phone is untouched (about 14.7px)", def.size === "14.72px", def.size);
await b.close();
const bad = results.filter((r) => !r).length; console.log(`\n${results.length - bad}/${results.length} passed`); process.exit(bad ? 1 : 0);
