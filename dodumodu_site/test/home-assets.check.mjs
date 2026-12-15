// The homepage (/) ships its own sheet and script, isolated from the product pages and the checkout. This test pins that:
//   - the manifests keep it out of the product and admin bundles (and the product bundle out of it)
//   - its CSS and JS use nothing the product pages' older-device floor forbids, and the JS makes no request and keeps no state
//   - the built files are content-hashed, separate from site.*, and within budget
//   - the product bundle contains no homepage code (and the existing size-budget test pins that its hashes did not move)
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { transformSync } from "esbuild";
import { ADMIN_STYLES, HOME_STYLES, SITE_STYLES } from "../build/styles.manifest.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const read = (p) => readFileSync(join(root, p), "utf8");
const gz = (s) => gzipSync(Buffer.from(s), { level: 9 }).length;
let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks += 1; console.log(`PASS  ${msg}`); };

// ---- manifests -----------------------------------------------------------------------------------------------------------
ok(JSON.stringify(HOME_STYLES) === JSON.stringify(["tokens.css", "chrome.css", "product-card.css", "home.css"]), "HOME_STYLES is exactly the shared tokens, the shared chrome, the shared product card and home.css");
ok(!["home.css", "chrome.css", "product-card.css"].some((f) => SITE_STYLES.includes(f) || ADMIN_STYLES.includes(f)), "the homepage sheets are in neither SITE_STYLES (product pages) nor ADMIN_STYLES");
ok(HOME_STYLES.every((f) => existsSync(join(root, "shared/styles", f))), "every HOME_STYLES file exists");
ok(!HOME_STYLES.some((f) => SITE_STYLES.includes(f) && f !== "tokens.css"), "the homepage shares only the brand tokens with the product pages");

// ---- the source CSS --------------------------------------------------------------------------------------------------------------
const css = HOME_STYLES.filter((f) => f !== "tokens.css").map((f) => read(`shared/styles/${f}`)).join("\n"); // the page chrome, the product card and the homepage rules: all three are the homepage's own CSS
const code = css.replace(/\/\*[\s\S]*?\*\//g, ""); // comments may name what is banned
for (const [re, why] of [
  [/:has\(/, ":has() (Chrome 105)"], [/[^-\w]gap\s*:/, "flex/grid gap"], [/aspect-ratio/, "aspect-ratio (Chrome 88)"],
  [/[^-\w]inset\s*:/, "inset (Chrome 87)"], [/[^-\w](min|max|clamp)\(/, "min()/max()/clamp() (Chrome 79)"],
  [/@import/, "@import"], [/url\(/, "any url() (the page loads no CSS-referenced file)"], [/@font-face/, "@font-face (no web fonts)"],
]) ok(!re.test(code), `the homepage sheets avoid ${why}`);
ok(/:focus\s*\{|:focus,/.test(code) && /:focus:not\(:focus-visible\)/.test(code), "the homepage sheets keep keyboard focus visible (:focus with a :focus-visible refinement)");
ok(/prefers-reduced-motion/.test(code), "the homepage sheets honour prefers-reduced-motion");
const productOnly = /\.(order|package|quantity|checkout|field|radio|cf-|carousel|gallery|stepper|review-|price-|thumbs?|sticky)[\w-]*/g;
ok(!productOnly.test(code), `the homepage sheets name no checkout or product-page selector (${(code.match(productOnly) ?? []).join(", ") || "none"})`);

// ---- the source JS --------------------------------------------------------------------------------------------------------------
const js = read("shared/scripts/home.js");
const jsCode = js.replace(/\/\/.*$/gm, "");
ok(!/^\s*import\s|\bimport\(/m.test(jsCode), "home.js imports nothing (no checkout, pricing or API module)");
for (const banned of ["fetch", "XMLHttpRequest", "sendBeacon", "WebSocket", "EventSource", "localStorage", "sessionStorage", "indexedDB", "document.cookie", "eval", "new Function", "innerHTML", "insertAdjacentHTML", "document.write", "turnstile", "orchestrate"]) {
  ok(!new RegExp(`\\b${banned.replace(".", "\\.")}\\b`).test(jsCode), `home.js never uses ${banned}`);
}
assert.doesNotThrow(() => transformSync(js, { target: "es2015" }), "home.js must be ES2015");
ok(true, "home.js is ES2015 (the product pages' floor)");

// ---- the built files ----------------------------------------------------------------------------------------------------------------
const files = readdirSync(dist);
const homeCss = files.find((f) => /^home\.[0-9a-f]{8}\.min\.css$/.test(f));
const homeJs = files.find((f) => /^home\.[0-9a-f]{8}\.min\.js$/.test(f));
ok(homeCss && homeJs, `own content-hashed files exist (${homeCss}, ${homeJs})`);
ok(existsSync(join(dist, "home", "frame.html")) && !existsSync(join(dist, "home", "index.html")), "the frame is dist/home/frame.html (never a page-looking index.html)");
const builtCss = readFileSync(join(dist, homeCss), "utf8");
const builtJs = readFileSync(join(dist, homeJs), "utf8");
const HOME_CSS_BUDGET = 4.3 * 1024; // 4.0 KB measured (cart button, header link and toast included; was 3.55) (was 3.36; +0.2 for the not-found block, the overlay menu and the reserved status line, less the removed animations): tokens + responsive header + homepage sheet, gzipped
const HOME_JS_BUDGET = 3.4 * 1024; // 3.2 KB measured (+1.3 KB: the cart store, add buttons, header count and toast; was 1.88, was 0.89): the header slides in/out at the products (pin, hysteresis, no shift), the search now keeps the visitor's place when the hero goes and returns, menu panel, not-found state
ok(gz(builtCss) <= HOME_CSS_BUDGET, `home sheet ${(gz(builtCss) / 1024).toFixed(2)} KB gzipped <= ${(HOME_CSS_BUDGET / 1024).toFixed(1)} KB`);
ok(gz(builtJs) <= HOME_JS_BUDGET, `home script ${(gz(builtJs) / 1024).toFixed(2)} KB gzipped <= ${(HOME_JS_BUDGET / 1024).toFixed(1)} KB`);

const frame = readFileSync(join(dist, "home", "frame.html"), "utf8");
ok(/<link rel="stylesheet" href="\/home\.[0-9a-f]{8}\.min\.css">/.test(frame) && /<script src="\/home\.[0-9a-f]{8}\.min\.js" defer><\/script>/.test(frame), "the frame links only its own hashed sheet and script");
ok(!/<style|<form|API_BASE|IMAGE_DELIVERY_BASE|turnstile/i.test(frame), "the frame carries no inline style, form, runtime config or bot check");
const tokens = [...frame.matchAll(/\{\{([A-Z_]+)\}\}/g)].map((m) => m[1]).sort();
ok(JSON.stringify(tokens) === JSON.stringify(["HOME_FOOTER", "HOME_HEAD", "HOME_HEADER", "HOME_MAIN", "SPRITE"]), `the frame has exactly the five fill-in tokens (${tokens.join(", ")})`);

// ---- the product bundle holds none of it ------------------------------------------------------------------------------------------
const siteCss = readFileSync(join(dist, files.find((f) => /^site\.[0-9a-f]{8}\.min\.css$/.test(f))), "utf8");
const siteJs = readFileSync(join(dist, files.find((f) => /^site\.[0-9a-f]{8}\.min\.js$/.test(f))), "utf8");
for (const marker of [".hero-in", ".rv-track", ".card-badge", ".promo-copy", ".hd-in"]) ok(!siteCss.includes(marker), `the product stylesheet has no homepage rule (${marker})`);
for (const marker of ["data-reviews-track", "data-home-header"]) ok(!siteJs.includes(marker), `the product script has no homepage code (${marker})`);
ok(!builtCss.includes("order-form") && !builtJs.includes("create-order"), "the homepage assets contain no checkout code");

console.log(`${checks} HOME ASSET CHECKS PASSED`);
