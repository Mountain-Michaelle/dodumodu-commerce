// Fetches the first of the storefront's lazy effect chunks (fxdock.<hash>.min.js, built first so the name always matches; it fetches the next ones itself, see fxLoad.js) once the page has finished
// loading and the browser is idle. The chunks, by importance: the bottom button's light and pointer, the discount star, the order form's extras (ribbon, countdown).
// This trigger is the only thing the first script carries for them.
// The file is small (a few KB), so it is fetched on data saver too and on low-memory phones; it never competes with the page because it
// waits for load + idle, and a failed fetch is retried once.
/* global __DOCKFX_JS__ */
// @ts-ignore: replaced at build time by esbuild `define` (bundle.mjs); absent when the source runs unbundled
const FX = typeof __DOCKFX_JS__ === "string" ? __DOCKFX_JS__ : "";
if (FX && (document.querySelector(".order-dock") || document.getElementById("order-form"))) {
  let tries = 0;
  const go = () => {
    const s = document.createElement("script");
    s.src = FX;
    s.async = true;
    s.onerror = () => { s.remove(); if (++tries < 2) setTimeout(go, 3000); };
    document.head.appendChild(s);
  };
  const idle = () => (window.requestIdleCallback ? requestIdleCallback(go, { timeout: 4000 }) : setTimeout(go, 2500));
  // the script can run after the load event (a cached page): then there is nothing to wait for
  if (document.readyState === "complete") idle(); else addEventListener("load", idle);
}
