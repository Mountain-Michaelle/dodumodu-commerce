// Fetches the bottom order button's effects (dockfx.<hash>.min.js, built first so the name always matches) once the page has finished
// loading and the browser is idle. Phones only (the button is not shown on wider screens), never on data saver. It is the only thing
// the first script carries for them: the effects themselves are not part of it.
/* global __DOCKFX_JS__ */
// @ts-ignore: replaced at build time by esbuild `define` (bundle.mjs); absent when the source runs unbundled
const FX = typeof __DOCKFX_JS__ === "string" ? __DOCKFX_JS__ : ""; // empty when the script runs outside the built page (tests)
if (FX && document.querySelector(".order-dock") && matchMedia("(max-width:767px)").matches && !((/** @type {any} */ (navigator)).connection && (/** @type {any} */ (navigator)).connection.saveData)) {
  const go = () => { const s = document.createElement("script"); s.src = FX; s.async = true; document.head.appendChild(s); };
  addEventListener("load", () => (window.requestIdleCallback ? requestIdleCallback(go, { timeout: 4000 }) : setTimeout(go, 2500)));
}
