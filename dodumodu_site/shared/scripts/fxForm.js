/* Effect chunk 3 of 4 (fxform.<hash>.min.js + .css): the order form's extras (pageFx.js). ES2015, no globals. */
/* global __FX_CSS__, __FX_EFFECTS__ */
// @ts-ignore: replaced at build time by esbuild `define` (bundle.mjs)
const FX_EFFECTS = typeof __FX_EFFECTS__ === "object" ? __FX_EFFECTS__ : {};
const CSS = typeof __FX_CSS__ === "string" ? __FX_CSS__ : "";
import { loadCss } from "./fxLoad.js";
import { pageFx } from "./pageFx.js";

// The styling of the copy below the first screen is a separate file the page names with <link data-rc media="print"> (fetched at low
// priority, never blocking). Now that the page is up, switch it on.
const rc = document.querySelector("link[data-rc]");
if (rc) rc.media = "all";

if (CSS) loadCss(CSS, (ok) => { if (ok) pageFx(FX_EFFECTS); });
