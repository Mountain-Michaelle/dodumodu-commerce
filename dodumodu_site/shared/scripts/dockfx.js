/* The storefront's lazy effects, in one file of their own (dockfx.<hash>.min.js, fetched after the page has loaded and the browser is
   idle: dockLoad.js on product pages, a few lines in thank-you.html). Nothing here is part of the first script or the first stylesheet,
   and every page works fully without it.
     - the bottom order button: a gold light that fills its border and stays lit, a discount star with sparks, the pointer's nudge.
       Light on every pause in scrolling (held 5-10 s); star 10-30 s the first time, 5-15 s later, 10 s rest. Scrolling stops the
       arrow at once; the light, star and sparks wait 3 s into a scroll before they fade or freeze.
     - the order form (pageFx.js): the best package gets a "BEST VALUE" ribbon and a gold ring pulse, and a live countdown to the
       3 pm (WAT) same-day delivery cutoff
     - the thank-you page (thanksFx.js): a gold ring and tick drawn once, then "Our team will call you shortly"
   No var(), no calc() in any style, so an old Android WebView draws exactly what a new browser does. ES2015, no globals. */
import { addRules } from "./fxSheet.js";
import { pageFx } from "./pageFx.js";
import { thanksFx } from "./thanksFx.js";

(function () {
  var D = document, B = D.body;
  if (D.querySelector(".confirm-page")) { thanksFx(addRules); return; }
  pageFx(addRules);
  var dock = D.querySelector(".order-dock");
  // the button is a phone-only element (a wider screen hides it): nothing of it runs there
  if (!dock || dock.getAttribute("data-fx") || !window.matchMedia || !matchMedia("(max-width:767px)").matches) return;
  dock.setAttribute("data-fx", "1");
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  var lite = (navigator.deviceMemory && navigator.deviceMemory <= 2) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);
  var off = parseFloat(dock.getAttribute("data-off")) || 0;
  var GRACE = lite ? 0 : 3000; // how long into a scroll the light and the star keep going

  // ---- styles ----
  var EASE = "cubic-bezier(.45,.05,.3,1)";
  // [dx, dy (px from the star's centre), turn (deg), size, delay (s), duration (s), shape]: stars, sparkles and dots first, soft puffs last
  var SP = [[-38, -34, 100, 1.2, 0, 2.4, 0], [-8, -54, -60, 1.4, .35, 2.8, 1], [34, -46, 90, 1.1, .8, 2.6, 2], [54, -8, -120, 1.3, .2, 2.3, 0],
    [-56, 4, 80, 1.2, 1.1, 3, 1], [22, -68, 40, 1.5, .55, 3.1, 0], [-26, -64, -70, 1.2, 1.5, 2.7, 2], [62, -30, 110, 1, 1.3, 2.5, 1],
    [-64, -24, -90, 1.1, .1, 3.2, 0], [8, -40, 0, 3, .4, 3.4, 3], [-30, -26, 20, 2.6, 1.2, 3.6, 3], [40, -22, -20, 2.8, 1.9, 3.3, 3]];
  var rules = [
    // the light: a core stroke and a wide soft glow, both FILLING the whole outline (a dash as long as the outline, its offset runs to 0)
    "@keyframes dtp{from{stroke-dashoffset:7492}to{stroke-dashoffset:0}}",
    "@keyframes dtq{from{stroke-dashoffset:6616}to{stroke-dashoffset:0}}",
    "@keyframes dkn{0%,100%{stroke-opacity:.16}50%{stroke-opacity:.42}}", // the finished ring breathes
    "@keyframes dkb{0%,100%{transform:scale(1) rotate(0)}50%{transform:scale(1.05) rotate(-2deg)}}",
    "@keyframes dkd{0%,45%,100%{transform:translateY(0)}22%{transform:translateY(70px)}}", // the pointer nudges down and back every 3 s
    // the star slips out from behind the button, overshoots and settles
    "@keyframes dki{0%{opacity:0;transform:translate(-30%,75%) scale(.25) rotate(-40deg)}45%{opacity:1;transform:translate(2%,-16%) scale(1.14) rotate(9deg)}68%{transform:translate(0,4%) scale(.96) rotate(-4deg)}85%{transform:translate(0,-2%) scale(1.02) rotate(1deg)}100%{opacity:1;transform:none}}",
    // "IF YOU ORDER NOW" pops out bigger and bolder with a jerk, then settles back in, every cycle
    "@keyframes dkq{0%,58%,100%{transform:scale(1);stroke-width:.45}66%{transform:scale(1.32);stroke-width:1.4}73%{transform:scale(.94);stroke-width:.6}80%{transform:scale(1.16);stroke-width:1.1}90%{transform:scale(1);stroke-width:.45}}",
    ".bd{transition:opacity .45s}",
    ".dkfx .vt,.dkfx .vh{visibility:visible;opacity:1;transition:opacity .6s}",
    ".dkfx .vp.vt{stroke-dasharray:7492 14984;animation:dtp 1.6s " + EASE + " both}",
    ".dkfx .vp.vh{stroke-dasharray:7492 14984;animation:dtp 1.6s " + EASE + " both,dkn 1.8s ease-in-out 1.6s infinite}",
    ".dkfx .vq.vt{stroke-dasharray:6616 13232;animation:dtq 1.5s " + EASE + " 1.3s both}",
    ".dkfx .vq.vh{stroke-dasharray:6616 13232;animation:dtq 1.5s " + EASE + " 1.3s both,dkn 1.8s ease-in-out 2.8s infinite}",
    ".dkfx .bd{opacity:0}", // the hairline border steps aside while the light is on, and returns as it fades
    ".dkfo .vt,.dkfo .vh{opacity:0}",
    ".dkfo .bd{opacity:1}",
    ".dkl .vp.vh{animation:dtp 1.6s " + EASE + " both}", // a weak phone skips the breathing
    ".dkl .vq.vh{animation:dtq 1.5s " + EASE + " 1.3s both}",
    ".dkpz .dock-arrow{animation:dkd 3s ease-in-out infinite}",
    ".dkmv .dock-arrow{animation-play-state:paused}", // the pointer moves only while the page is still
    ".order-dock-btn{position:relative}",
    ".dkw{position:absolute;z-index:-1;right:-6%;bottom:calc(100% - 4px);width:36%;max-width:132px;opacity:0;transform:translate(-30%,75%) scale(.25) rotate(-40deg);transition:opacity .18s,transform .22s ease-in}",
    ".dkon .dkw{animation:dki .95s cubic-bezier(.2,.8,.3,1) both}",
    ".dkm{display:block;width:100%;height:auto;position:relative;z-index:1}",
    ".dkon .dkm{animation:dkb 2.6s ease-in-out 1s infinite}",
    ".dkon .dkt3{transform-box:fill-box;transform-origin:50% 50%;animation:dkq 2.6s ease-in-out 1.1s infinite}",
    ".dks{position:absolute;left:42%;top:42%;width:20px;height:20px;opacity:0;visibility:hidden}",
    ".dks svg{display:block}",
    ".dkon .dks{visibility:visible;animation-timing-function:cubic-bezier(.2,.6,.4,1);animation-iteration-count:infinite}",
    ".dksc .dkm,.dksc .dks,.dksc .dkt3{animation-play-state:paused}", // after 3 s of scrolling the star holds still and the sparks wait, hidden
    ".dksc .dks{visibility:hidden}",
    ".dkl .dks:nth-of-type(n+7){display:none}",
    "@media (prefers-reduced-motion:reduce){.dkon .dkm,.dkon .dks,.dkon .dkt3,.dkpz .dock-arrow{animation:none}.dkon .dks{display:none}.dkon .dkw{animation:none;opacity:1;transform:none}}"
  ];
  SP.forEach(function (p, k) {
    var n = k + 1;
    rules.push("@keyframes dx" + n + "{0%{transform:translate(0,0) scale(.2) rotate(0);opacity:0}12%{opacity:1}100%{transform:translate(" + p[0] + "px," + p[1] + "px) scale(" + p[3] + ") rotate(" + p[2] + "deg);opacity:0}}");
    rules.push(".dkon .dks:nth-of-type(" + n + "){animation-name:dx" + n + ";animation-duration:" + p[5] + "s;animation-delay:" + p[4] + "s}");
  });
  if (!addRules(rules)) return;
  if (lite) dock.classList.add("dkl");

  // ---- the discount star (only when a package really saves something; the number was worked out when the page was built) ----
  if (off) {
    var pts = [], i, n = 11, jit = [0, 3, -2, 4, -3, 2, -4, 3, -2, 4, -3];
    for (i = 0; i < n * 2; i++) {
      var a = (i * Math.PI) / n - Math.PI / 2, r = i % 2 ? 42 : 49 + jit[(i >> 1) % n] * 0.35;
      pts.push((50 + r * Math.cos(a)).toFixed(1) + " " + (50 + r * Math.sin(a)).toFixed(1));
    }
    var burst = "M" + pts.join("L") + "Z";
    var star5 = '<path d="M6 .4l1.6 3.6 3.9.4-2.9 2.7.8 3.9L6 9 2.6 11l.8-3.9L.5 4.4l3.9-.4z" fill="#ffc233"/>';
    var dot = '<circle cx="6" cy="6" r="3.6" fill="#ffd45e"/>';
    var spk = '<path d="M6 0l1.1 4.9L12 6 7.1 7.1 6 12 4.9 7.1 0 6l4.9-1.1z" fill="#fff1a8"/>';
    var puff = '<circle cx="6" cy="6" r="6" fill="url(#dkz)"/>';
    var SHAPES = [star5, spk, dot, puff];
    var spark = function (g) { return '<span class="dks"><svg viewBox="0 0 12 12" width="20" height="20" aria-hidden="true">' + g + "</svg></span>"; };
    var w = D.createElement("span");
    w.className = "dkw";
    w.setAttribute("aria-hidden", "true");
    w.innerHTML =
      SP.map(function (p) { return spark(SHAPES[p[6]]); }).join("") + // the sparks sit behind the star, so they come out from under it
      '<svg class="dkm" viewBox="0 0 100 100" focusable="false"><defs><radialGradient id="dkz"><stop offset="0" stop-color="#ffe9a0" stop-opacity=".75"/><stop offset="1" stop-color="#ffd45e" stop-opacity="0"/></radialGradient><linearGradient id="dkv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a2a00"/><stop offset="1" stop-color="#2e1400"/></linearGradient><linearGradient id="dkh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffdc6b"/><stop offset="1" stop-color="#f59b00"/></linearGradient></defs>' +
      '<path d="' + burst + '" fill="#f7a21b" opacity=".35" transform="translate(50 50) scale(1.1) translate(-50 -50)"/>' +
      '<path d="' + burst + '" fill="url(#dkh)" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/>' +
      '<g fill="url(#dkv)" stroke="#fff" stroke-width=".7" paint-order="stroke" stroke-linejoin="round" text-anchor="middle" font-family="Georgia,\'Times New Roman\',Times,serif">' +
      '<text x="50" y="40" font-size="' + (String(off).length > 2 ? 22 : 27) + '" font-weight="700" font-style="italic">' + off + '%</text>' +
      '<text x="50" y="51" font-size="9.2" font-weight="700" letter-spacing="1.6" stroke-width=".5">DISCOUNT</text>' +
      '<text class="dkt3" x="50" y="62.5" font-size="9.4" font-weight="800" stroke-width=".45" textLength="68" lengthAdjust="spacingAndGlyphs">IF YOU ORDER NOW</text></g></svg>';
    dock.querySelector(".order-dock-btn").appendChild(w);
  }


  // ---- when to play ----
  function rnd(a, b) { return a + Math.random() * (b - a); }
  function visible() { return B.classList.contains("stick-on") && !B.classList.contains("dock-off") && !D.hidden; }
  var moving = false, idleT = 0, holdT = 0, outT = 0, fadeT = 0, starIn = 0, starOut = 0, starOn = false, starSeen = 0, nextStar = 0;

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

  // the star: first time 10-30 s, afterwards 5-15 s, and at least 10 s of rest before it can come back on a pause
  function showStar() {
    if (!off || starOn || Date.now() < nextStar || !visible()) return;
    starOn = true;
    dock.classList.add("dkon");
    clearTimeout(starOut);
    starOut = setTimeout(function () {
      starOn = false;
      dock.classList.remove("dkon");
      starSeen++;
      nextStar = Date.now() + 10000;
    }, starSeen ? rnd(5000, 15000) : rnd(10000, 30000));
  }

  function settled() {
    moving = false;
    clearTimeout(fadeT);
    dock.classList.remove("dkmv", "dksc");
    if (!visible()) return;
    dock.classList.add("dkpz"); // the pointer starts its nudging on the first pause
    if (reduce) { showStar(); return; }
    if (!dock.classList.contains("dkfx") || dock.classList.contains("dkfo")) startLight(); // a light still burning from before is left alone
    clearTimeout(starIn);
    starIn = setTimeout(showStar, 2900); // the star comes once the light has drawn the button
  }
  addEventListener("scroll", function () {
    if (!moving) {
      moving = true;
      dock.classList.add("dkmv"); // the pointer stops at once
      clearTimeout(starIn);
      clearTimeout(fadeT);
      // the light fades and the sparks wait only after GRACE of scrolling, not the moment a finger touches the screen
      fadeT = setTimeout(function () { if (moving) { dock.classList.add("dksc"); stopLight(true); } }, GRACE);
    }
    clearTimeout(idleT);
    idleT = setTimeout(settled, 700);
  }, { passive: true });
  D.addEventListener("visibilitychange", function () { if (D.hidden) { stopLight(false); clearTimeout(starIn); clearTimeout(fadeT); } else { clearTimeout(idleT); idleT = setTimeout(settled, 700); } });
  idleT = setTimeout(settled, 700); // the page may already be showing the button (a reload part-way down)
})();
