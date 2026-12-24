/* Effect chunk 1 of 4 (fxdock.<hash>.min.js + .css): the bottom order button - a gold light that fills its border and stays lit, and the
   pointer's nudge. It is fetched after the page has loaded and the browser is idle (dockLoad.js), and every page works fully without it.
   Chunks load by importance: this one, then the star (fxStar.js), then the order form's extras (fxForm.js); the thank-you page loads
   only its stylesheet (fxthanks). Light on every pause in scrolling (held 5-10 s); scrolling stops the pointer at once, and the light
   waits 3 s into a scroll before it fades. The star hooks into the state machine below through dock.fx.
   No var(), no calc() in the styles, so an old Android WebView draws exactly what a new browser does. ES2015, no globals. */
/* global __FX_CSS__, __FX_STAR__, __FX_FORM__ */
// @ts-ignore: replaced at build time by esbuild `define` (bundle.mjs); empty when the source runs unbundled
const CSS = typeof __FX_CSS__ === "string" ? __FX_CSS__ : "";
// @ts-ignore
const STAR = typeof __FX_STAR__ === "string" ? __FX_STAR__ : "";
// @ts-ignore
const FORM = typeof __FX_FORM__ === "string" ? __FX_FORM__ : "";
import { loadCss, loadJs } from "./fxLoad.js";

(function () {
  var D = document, B = D.body;
  var dock = D.querySelector(".order-dock");
  var phone = window.matchMedia && matchMedia("(max-width:767px)").matches;
  var off = dock ? parseFloat(dock.getAttribute("data-off")) || 0 : 0;
  // the button is a phone-only element (a wider screen hides it): nothing of it runs there
  if (!dock || dock.getAttribute("data-fx") || !phone) { loadJs(FORM); return; }
  dock.setAttribute("data-fx", "1");
  if (!CSS) return;
  loadCss(CSS, function (ok) {
    if (ok) run();
    loadJs(off && ok ? STAR : FORM);
  });

  function run() {
  dock.fx = { m: [], s: [], h: [] }; // the star's hooks: scrolling started, scrolling settled, page hidden
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  var lite = (navigator.deviceMemory && navigator.deviceMemory <= 2) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);
  var GRACE = lite ? 0 : 3000; // how long into a scroll the light keeps going
  if (lite) dock.classList.add("dkl");

  // ---- when to play ----
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function visible() { return B.classList.contains("stick-on") && !B.classList.contains("dock-off") && !D.hidden; }
  dock.fx.v = visible;
  dock.fx.still = function () { return !moving && dock.classList.contains("dkpz"); };
  var moving = false, idleT = 0, holdT = 0, outT = 0, fadeT = 0;

  // the light: it fills the outline, stays lit 5-10 s, then fades smoothly (a pause in scrolling starts it again)
  function stopLight(soft) {
    clearTimeout(holdT); clearTimeout(outT);
    if (!dock.classList.contains("dkfx")) return;
    if (!soft) { dock.classList.remove("dkfx", "dkfo"); return; }
    dock.classList.add("dkfo");
    outT = setTimeout(function () { dock.classList.remove("dkfx", "dkfo"); }, 700);
  }
  function startLight() {
    clearTimeout(holdT); clearTimeout(outT);
    dock.classList.remove("dkfx", "dkfo");
    void dock.offsetWidth; // start the drawing from the beginning
    dock.classList.add("dkfx");
    holdT = setTimeout(function () { stopLight(true); }, rnd(5000, 10000));
  }

  // Scrolling sends the pointer back to rest (a short glide from wherever it was), and it waits there for the next pause to start again.
  var arrow = dock.querySelector(".dock-arrow");
  function rest() {
    if (!arrow || !dock.classList.contains("dkpz")) { dock.classList.remove("dkpz"); return; }
    var ty = 0, m = /matrix\(([^)]*)\)/.exec(getComputedStyle(arrow).transform || "");
    if (m) ty = parseFloat(m[1].split(",")[5]) || 0;
    dock.classList.remove("dkpz"); // the nudge animation ends (the pointer would jump to rest)
    if (!ty) return;
    arrow.style.transition = "none"; // CSSOM only: the page's policy bans style attributes, not this
    arrow.style.transform = "translateY(" + ty + "px)"; // hold where it was
    void arrow.getBoundingClientRect();
    arrow.style.transition = "transform .28s ease-out";
    arrow.style.transform = "translateY(0)"; // then glide back
    setTimeout(function () { arrow.style.transition = ""; arrow.style.transform = ""; }, 340);
  }

  function settled() {
    moving = false;
    clearTimeout(fadeT);
    dock.classList.remove("dkmv", "dksc");
    if (!visible()) return;
    dock.classList.add("dkpz"); // the pointer starts its nudging on the first pause
    dock.fx.s.forEach(function (f) { f(); });
    if (reduce) return;
    if (!dock.classList.contains("dkfx") || dock.classList.contains("dkfo")) startLight(); // a light still burning from before is left alone
  }
  addEventListener("scroll", function () {
    if (!moving) {
      moving = true;
      dock.classList.add("dkmv"); // the pointer goes back to rest at once
      rest();
      dock.fx.m.forEach(function (f) { f(); });
      clearTimeout(fadeT);
      // the light fades and the sparks wait only after GRACE of scrolling, not the moment a finger touches the screen
      fadeT = setTimeout(function () { if (moving) { dock.classList.add("dksc"); stopLight(true); } }, GRACE);
    }
    clearTimeout(idleT);
    idleT = setTimeout(settled, 700);
  }, { passive: true });
  D.addEventListener("visibilitychange", function () { if (D.hidden) { stopLight(false); clearTimeout(fadeT); dock.fx.h.forEach(function (f) { f(); }); } else { clearTimeout(idleT); idleT = setTimeout(settled, 700); } });
  // Nothing animates while the button is out of sight (hidden by the page, or the form on screen): when it goes, the light, the pointer and the
  // star stop at once; the next pause in scrolling with the button showing starts them again.
  var wasVisible = visible();
  if (window.MutationObserver) new MutationObserver(function () {
    var v = visible();
    if (wasVisible && !v) { stopLight(false); clearTimeout(idleT); clearTimeout(fadeT); moving = false; dock.classList.remove("dkpz", "dkmv", "dksc"); dock.fx.h.forEach(function (f) { f(); }); }
    else if (!wasVisible && v) { clearTimeout(idleT); idleT = setTimeout(settled, 700); }
    wasVisible = v;
  }).observe(B, { attributes: true, attributeFilter: ["class"] });
  idleT = setTimeout(settled, 700); // the page may already be showing the button (a reload part-way down)
  }
})();
