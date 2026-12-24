/* Effect chunk 2 of 4 (fxstar.<hash>.min.js + .css): the discount star on the bottom order button, with its sparks and four lines of text.
   The number is worked out when the page was built (data-off); with no saving it reads "HUGE DISCOUNT ... ON THE WAY". It loads once the button's own
   chunk is running, and plugs into that chunk's pauses in scrolling through dock.fx.
     The star zooms in, then - in a random order - pulses in and out (3 times) and turns (2 rounds, its text staying put); when both are done and
     the page is still it goes, with 10 s of rest before it can come back. Scrolling pauses it; a hidden button or tab stops it. The sparks are
     gold and dark-gold stars with a border, fading like smoke. */
/* global __FX_CSS__, __FX_FORM__ */
// @ts-ignore: replaced at build time by esbuild `define` (bundle.mjs)
const CSS = typeof __FX_CSS__ === "string" ? __FX_CSS__ : "";
// @ts-ignore
const FORM = typeof __FX_FORM__ === "string" ? __FX_FORM__ : "";
import { loadCss, loadJs } from "./fxLoad.js";

(function () {
  var D = document, dock = D.querySelector(".order-dock");
  var off = dock ? parseFloat(dock.getAttribute("data-off")) || 0 : 0;
  if (!dock || !dock.fx || !CSS) { loadJs(FORM); return; }
  loadCss(CSS, function (ok) {
    if (ok) run();
    loadJs(FORM);
  });

  function run() {
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // [dx, dy (px from the star's centre), turn (deg), size, delay (s), duration (s), shape]: stars and sparkles first, soft puffs last.
  // Must stay in step with the keyframes in styles/fx/star.css (one dxN per row).
  var SP = [[-40, -36, 100, 1.3, 0, 2.4, 0], [-10, -58, -60, 1.5, .35, 2.8, 1], [36, -48, 90, 1.2, .8, 2.6, 4], [58, -8, -120, 1.4, .2, 2.3, 0],
    [-60, 4, 80, 1.3, 1.1, 3, 4], [24, -72, 40, 1.6, .55, 3.1, 0], [-28, -68, -70, 1.3, 1.5, 2.7, 1], [66, -32, 110, 1.1, 1.3, 2.5, 4],
    [-68, -26, -90, 1.2, .1, 3.2, 0], [-52, -52, 50, 1.2, .7, 2.9, 4], [50, -60, -40, 1.3, 1.7, 3, 0], [8, -40, 0, 3, .4, 3.4, 3],
    [-30, -26, 20, 2.6, 1.2, 3.6, 3], [40, -22, -20, 2.8, 1.9, 3.3, 3]];
  var pts = [], i, n = 11, jit = [0, 3, -2, 4, -3, 2, -4, 3, -2, 4, -3];
  for (i = 0; i < n * 2; i++) {
    var a = (i * Math.PI) / n - Math.PI / 2, r = i % 2 ? 42 : 49 + jit[(i >> 1) % n] * 0.35;
    pts.push((50 + r * Math.cos(a)).toFixed(1) + " " + (50 + r * Math.sin(a)).toFixed(1));
  }
  var burst = "M" + pts.join("L") + "Z";
  var STAR = "M6 .4l1.6 3.6 3.9.4-2.9 2.7.8 3.9L6 9 2.6 11l.8-3.9L.5 4.4l3.9-.4z";
  var SHAPES = [
    '<path d="' + STAR + '" fill="#ffc233" stroke="#9a5600" stroke-width=".8" stroke-linejoin="round"/>', // gold star, dark-gold border
    '<path d="M6 0l1.1 4.9L12 6 7.1 7.1 6 12 4.9 7.1 0 6l4.9-1.1z" fill="#fff1a8" stroke="#c27a00" stroke-width=".6" stroke-linejoin="round"/>',
    '<circle cx="6" cy="6" r="3.6" fill="#ffd45e" stroke="#b86a00" stroke-width=".9"/>',
    '<circle cx="6" cy="6" r="6" fill="url(#dkz)"/>', // smoke puff
    '<path d="' + STAR + '" fill="#c27a00" stroke="#ffe08a" stroke-width=".8" stroke-linejoin="round"/>' // dark-gold star, light-gold border
  ];
  var spark = function (g) { return '<span class="dks"><svg viewBox="0 0 12 12" width="16" height="16" aria-hidden="true">' + g + "</svg></span>"; };
  var w = D.createElement("span");
  w.className = "dkw";
  w.setAttribute("aria-hidden", "true");
  // four lines on a uniform 12-unit pitch (baselines 39 / 51 / 63 / 75); the last one is a red-gold neon ember
  var TXT = 'text-anchor="middle" font-family="Georgia,\'Times New Roman\',Times,serif" font-weight="800"';
  w.innerHTML =
    SP.map(function (p) { return spark(SHAPES[p[6]]); }).join("") + // the sparks sit behind the star, so they come out from under it
    '<svg class="dkm" viewBox="0 0 100 100" focusable="false"><defs><radialGradient id="dkz"><stop offset="0" stop-color="#ffe9a0" stop-opacity=".8"/><stop offset="1" stop-color="#ffd45e" stop-opacity="0"/></radialGradient><linearGradient id="dkv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a2a00"/><stop offset="1" stop-color="#2e1400"/></linearGradient><linearGradient id="dkh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffdc6b"/><stop offset="1" stop-color="#f59b00"/></linearGradient><linearGradient id="dkr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c8180a"/><stop offset="1" stop-color="#8a0a04"/></linearGradient></defs>' +
    '<g class="dkr"><path d="' + burst + '" fill="#f7a21b" opacity=".35" transform="translate(50 50) scale(1.1) translate(-50 -50)"/>' + // the burst turns; the words below never do
    '<path d="' + burst + '" fill="url(#dkh)" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/></g>' +
    '<g fill="url(#dkv)" stroke="#fff" stroke-width=".7" paint-order="stroke" stroke-linejoin="round" ' + TXT + '>' +
    '<text x="50" y="39" font-size="' + (off ? (String(off).length > 2 ? 22 : 26) : 24) + '" font-style="italic">' + (off ? off + "%" : "HUGE") + '</text>' + // no saving worked out for this page: "HUGE DISCOUNT ... ON THE WAY"
    '<text x="50" y="51" font-size="9.2" letter-spacing="1.6" stroke-width=".5">DISCOUNT</text>' +
    '<text class="dkt3" x="50" y="63" font-size="9.4" stroke-width="1.2" textLength="68" lengthAdjust="spacingAndGlyphs">' + (off ? "IF YOU ORDER NOW" : "ON THE WAY") + '</text></g>' + // dark brown letters inside a thick white border
    '<g fill="none" ' + TXT + ' font-size="10" textLength="60" lengthAdjust="spacingAndGlyphs">' +
    '<text x="50" y="75" fill="#fff6d6" stroke="#fff6d6" stroke-width="3.6" stroke-linejoin="round" textLength="60" lengthAdjust="spacingAndGlyphs">FREE DELIVERY</text>' + // a cream border outside...
    '<text x="50" y="75" fill="#3d0a00" stroke="#3d0a00" stroke-width="1.9" stroke-linejoin="round" textLength="60" lengthAdjust="spacingAndGlyphs">FREE DELIVERY</text>' + // ...a dark ring inside it, so the red reads on any gold
    '<text class="dkem" x="50" y="75" stroke="#ff6a1a" stroke-width=".7" stroke-linejoin="round" textLength="60" lengthAdjust="spacingAndGlyphs">FREE DELIVERY</text>' + // the ember glow, pulsing
    '<text x="50" y="75" fill="url(#dkr)" stroke-linejoin="round" textLength="60" lengthAdjust="spacingAndGlyphs">FREE DELIVERY</text>' +
    '<text class="dkhi" x="50" y="75" fill="#ffd45e" textLength="60" lengthAdjust="spacingAndGlyphs">FREE DELIVERY</text></g></svg>'; // the brightening, on top
  dock.querySelector(".order-dock-btn").appendChild(w);

  var starIn = 0, starOn = false, starSeen = 0, nextStar = 0, F = dock.fx, queue = [], pending = false, safety = 0;
  function showStar() {
    if (starOn || Date.now() < nextStar || !F.v()) return;
    starOn = true; pending = false;
    queue = Math.random() < 0.5 ? ["dkz", "dkro"] : ["dkro", "dkz"]; // pulsing and turning, either first
    dock.classList.add("dkon");
    clearTimeout(safety);
    if (reduce) safety = setTimeout(finish, 6000); // no motion: the star simply shows for a while
  }
  function phase() { // the next of the two movements, or the end
    dock.classList.remove("dkz", "dkro");
    if (queue.length) dock.classList.add(queue.shift());
    else finish();
  }
  // both done: the star goes when the page is still; if the finger is on the page it waits for the next pause
  function finish() {
    if (!starOn) return;
    if (dock.classList.contains("dkmv")) { pending = true; return; }
    hideStar(true);
  }
  function hideStar(rest) {
    clearTimeout(safety);
    dock.classList.remove("dkon", "dkz", "dkro");
    if (!starOn) return;
    starOn = false; pending = false;
    if (rest) { starSeen++; nextStar = Date.now() + 10000; }
  }
  w.addEventListener("animationend", function (e) {
    var n = e.animationName;
    if (starOn && (n === "dki" || n === "dkzoom" || n === "dkrot")) phase();
  });
  function settled() { clearTimeout(starIn); if (reduce) showStar(); else starIn = setTimeout(showStar, 2900); } // once the light has drawn the button
  function stop() { clearTimeout(starIn); }
  function settledHook() { if (pending) { pending = false; hideStar(true); } else settled(); }
  F.s.push(settledHook); F.m.push(stop); F.h.push(function () { stop(); hideStar(false); }); // hidden page or button: everything stops
  if (F.still()) settled(); // the pause may have come before this chunk arrived
  }
})();
