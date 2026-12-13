/* The bottom order button's effects, in a file of their own (dockfx.<hash>.min.js). The page works fully without it: it only adds
   (1) a gold light that travels round the button's border, (2) a discount star. Both appear only while the page is NOT scrolling,
   so scrolling never competes with them, and the file is fetched after the page has loaded and the browser is idle (dockLoad.js).
   Everything animated is a transform or opacity, except the light, which moves a stroke dash on one small svg. ES2015, no globals. */
(function () {
  var D = document, B = D.body, dock = D.querySelector(".order-dock");
  if (!dock || dock.getAttribute("data-fx")) return;
  dock.setAttribute("data-fx", "1");
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var lite = (navigator.deviceMemory && navigator.deviceMemory <= 2) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 2);
  var off = parseInt(dock.getAttribute("data-off"), 10) || 0;

  // ---- styles, written through the CSS object model (constructed stylesheet: the page's CSP stays strict) ----
  // A constructed stylesheet is not an inline style, so the CSP leaves it alone; a browser without it simply shows no effects.
  if (!window.CSSStyleSheet || !("adoptedStyleSheets" in D)) return;
  var sh;
  try { sh = new CSSStyleSheet(); } catch (e) { return; }
  [
    // the light: a gold trail that FILLS the whole outline (dasharray = the full length, the offset runs to 0), a bright head in front
    // of it, then the finished ring glows and radiates (its stroke swells) and fades. --L is the outline length in svg units.
    "@keyframes dkt{from{stroke-dashoffset:var(--L)}to{stroke-dashoffset:0}}",
    "@keyframes dkh{from{stroke-dashoffset:1100}to{stroke-dashoffset:calc(1100 - var(--L))}}",
    "@keyframes dkj{0%{opacity:0}8%{opacity:1}88%{opacity:1}100%{opacity:0}}",
    "@keyframes dkg{0%{opacity:0}5%{opacity:1}68%{opacity:1}100%{opacity:0}}",
    "@keyframes dkr{0%,64%{stroke-width:36}80%{stroke-width:86}100%{stroke-width:36}}",
    "@keyframes dkn{0%,60%{opacity:0}74%{opacity:.5}100%{opacity:0}}",
    "@keyframes dkb{0%,100%{transform:scale(1) rotate(0)}50%{transform:scale(1.07) rotate(-3deg)}}",
    // the star slips out from behind the button, overshoots and settles
    "@keyframes dki{0%{opacity:0;transform:translate(-30%,75%) scale(.25) rotate(-40deg)}45%{opacity:1;transform:translate(2%,-16%) scale(1.14) rotate(9deg)}68%{transform:translate(0,4%) scale(.96) rotate(-4deg)}85%{transform:translate(0,-2%) scale(1.02) rotate(1deg)}100%{opacity:1;transform:none}}",
    // sparks and puffs rise from behind the star and dissolve like smoke: they grow while they fade
    "@keyframes dkx{0%{transform:translate(0,0) scale(.2) rotate(0);opacity:0}14%{opacity:1}100%{transform:translate(var(--x),var(--y)) scale(var(--s)) rotate(var(--r));opacity:0}}",
    ".dkfx .vp{--L:7492;animation-duration:2.4s}",
    ".dkfx .vq{--L:6516;animation-duration:2.2s;animation-delay:2.2s}",
    ".dkfx .vt{stroke-dasharray:var(--L) var(--L);stroke-width:36;stroke-opacity:.95;animation-name:dkt,dkg,dkr;animation-timing-function:cubic-bezier(.45,.05,.3,1),linear,ease-in-out;animation-fill-mode:both}",
    ".dkfx .vp.vt{animation-duration:1.55s,2.4s,2.4s}",
    ".dkfx .vq.vt{animation-duration:1.4s,2.2s,2.2s}",
    ".dkfx .vh{stroke:#fffbe0;stroke-dasharray:1100 var(--L);stroke-width:64;stroke-opacity:.9;animation-name:dkh,dkj;animation-timing-function:cubic-bezier(.45,.05,.3,1),linear;animation-fill-mode:both}",
    ".dkfx .vp.vh{animation-duration:1.55s}",
    ".dkfx .vq.vh{animation-duration:1.4s}",
    ".dkl .vt{animation-name:dkt,dkg}", // a weak phone skips the swelling glow
    ".order-dock-btn{position:relative;isolation:isolate}",
    ".dkw{position:absolute;z-index:-1;right:-5%;bottom:calc(100% - 14px);width:32%;max-width:120px;opacity:0;transform:translate(-30%,75%) scale(.25) rotate(-40deg);transition:opacity .18s,transform .22s ease-in}",
    ".dkon .dkw{animation:dki .95s cubic-bezier(.2,.8,.3,1) both}",
    ".dkm{display:block;width:100%;height:auto}",
    ".dkon .dkm{animation:dkb 2.4s ease-in-out 1s infinite}",
    ".dks{position:absolute;left:42%;top:42%;width:16px;height:16px;opacity:0;--s:1.1;--r:0deg}",
    ".dks svg{display:block}",
    ".dkon .dks{animation:dkx 2.4s cubic-bezier(.2,.6,.4,1) infinite}",
    ".dkon .dks:nth-of-type(1){--x:-34px;--y:-30px;--r:110deg}",
    ".dkon .dks:nth-of-type(2){--x:-6px;--y:-44px;--s:1.3;animation-delay:.4s;animation-duration:2.1s}",
    ".dkon .dks:nth-of-type(3){--x:32px;--y:-34px;--r:-100deg;animation-delay:1s;animation-duration:2.7s}",
    ".dkon .dks:nth-of-type(4){--x:44px;--y:2px;--s:1.2;animation-delay:.25s}",
    ".dkon .dks:nth-of-type(5){--x:-42px;--y:10px;--r:90deg;animation-delay:.8s;animation-duration:2.6s}",
    ".dkon .dks:nth-of-type(6){--x:18px;--y:-52px;--s:2.4;--r:30deg;animation-delay:.6s;animation-duration:3s}",
    ".dkon .dks:nth-of-type(7){--x:-24px;--y:-50px;--s:2.2;--r:-30deg;animation-delay:1.5s;animation-duration:3.1s}",
    ".dkl .dks:nth-of-type(n+5){display:none}",
    "@media (prefers-reduced-motion:reduce){.dkon .dkm,.dkon .dks{animation:none}.dkon .dks{display:none}.dkon .dkw{animation:none;opacity:1;transform:none}}"
  ].forEach(function (r) { try { sh.insertRule(r, sh.cssRules.length); } catch (e) { /* an unsupported rule only loses its own effect */ } });
  try { D.adoptedStyleSheets = D.adoptedStyleSheets.concat([sh]); } catch (e) { return; }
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
    var spark = function (g) { return '<span class="dks"><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">' + g + "</svg></span>"; };
    var w = D.createElement("span");
    w.className = "dkw";
    w.setAttribute("aria-hidden", "true");
    w.innerHTML =
      '<svg class="dkm" viewBox="0 0 100 100" focusable="false"><defs><radialGradient id="dkz"><stop offset="0" stop-color="#ffe9a0" stop-opacity=".75"/><stop offset="1" stop-color="#ffd45e" stop-opacity="0"/></radialGradient><linearGradient id="dkv" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5a2a00"/><stop offset="1" stop-color="#2e1400"/></linearGradient><linearGradient id="dkh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffdc6b"/><stop offset="1" stop-color="#f59b00"/></linearGradient></defs>' +
      '<path d="' + burst + '" fill="#f7a21b" opacity=".35" transform="translate(50 50) scale(1.1) translate(-50 -50)"/>' +
      '<path d="' + burst + '" fill="url(#dkh)" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/>' +
      '<g fill="url(#dkv)" stroke="#fff" stroke-width=".7" paint-order="stroke" stroke-linejoin="round" text-anchor="middle" font-family="Georgia,\'Times New Roman\',Times,serif">' +
      '<text x="50" y="50" font-size="' + (String(off).length > 2 ? 25 : 30) + '" font-weight="700" font-style="italic">' + off + '%</text>' +
      '<text x="50" y="61" font-size="10" font-weight="700" letter-spacing="2.2" stroke-width=".5">DISCOUNT</text>' +
      '<text x="50" y="71" font-size="8.6" font-style="italic" stroke="none" fill="#5a2a00">if you order now</text></g></svg>' +
      spark(star5) + spark(spk) + spark(dot) + spark(spk) + spark(star5) + spark(puff) + spark(puff);
    dock.querySelector(".order-dock-btn").appendChild(w);
  }

  // ---- when to play: only after the page has been still for a moment ----
  var moving = false, idleT = 0, cycT = 0;
  function visible() { return B.classList.contains("stick-on") && !B.classList.contains("dock-off") && !D.hidden; }
  function calm() { clearTimeout(cycT); dock.classList.remove("dkfx", "dkon"); }
  function cycle() {
    if (!visible()) return;
    if (reduce) return after();
    dock.classList.remove("dkfx");
    void dock.offsetWidth; // restart the animation
    dock.classList.add("dkfx");
    cycT = setTimeout(after, 4500); // pill 2.4 s, then the pointer from 2.2 s to 4.4 s
  }
  function after() {
    dock.classList.remove("dkfx");
    if (off) dock.classList.add("dkon"); // the star comes in once the light has finished
    cycT = setTimeout(cycle, 5000); // and the light returns after 5 seconds
  }
  function settled() { moving = false; if (visible()) cycle(); }
  addEventListener("scroll", function () {
    if (!moving) { moving = true; calm(); }
    clearTimeout(idleT);
    idleT = setTimeout(settled, 700);
  }, { passive: true });
  D.addEventListener("visibilitychange", function () { if (D.hidden) calm(); else { clearTimeout(idleT); idleT = setTimeout(settled, 700); } });
  idleT = setTimeout(settled, 700); // the page may already be showing the button (a reload part-way down)
})();
