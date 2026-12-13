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
    "@keyframes dkd{to{stroke-dashoffset:var(--e)}}",
    "@keyframes dkf{0%{opacity:0}7%{opacity:1}82%{opacity:1}100%{opacity:0}}",
    "@keyframes dkb{0%,100%{transform:scale(1) rotate(0)}50%{transform:scale(1.07) rotate(-3deg)}}",
    "@keyframes dk1{0%{transform:translate(0,0) scale(.2) rotate(0);opacity:0}16%{opacity:1}100%{transform:translate(-30px,-24px) scale(1.1) rotate(110deg);opacity:0}}",
    "@keyframes dk2{0%{transform:translate(0,0) scale(.2);opacity:0}16%{opacity:1}100%{transform:translate(-4px,-38px) scale(1.2);opacity:0}}",
    "@keyframes dk3{0%{transform:translate(0,0) scale(.2) rotate(0);opacity:0}16%{opacity:1}100%{transform:translate(28px,-28px) scale(1) rotate(-100deg);opacity:0}}",
    "@keyframes dk4{0%{transform:translate(0,0) scale(.2);opacity:0}16%{opacity:1}100%{transform:translate(38px,4px) scale(1.15);opacity:0}}",
    "@keyframes dk5{0%{transform:translate(0,0) scale(.2) rotate(0);opacity:0}16%{opacity:1}100%{transform:translate(-36px,12px) scale(.9) rotate(90deg);opacity:0}}",
    ".dkfx .vp{animation:dkd 2.1s cubic-bezier(.4,.1,.3,1) both,dkf 2.1s linear both}",
    ".dkfx .vq{animation:dkd 1.5s cubic-bezier(.4,.1,.3,1) 2.1s both,dkf 1.5s linear 2.1s both}",
    ".vp.vh{--e:-8992}.vp.vt{--e:-7492}.vq.vh{--e:-7816}.vq.vt{--e:-6516}",
    ".order-dock-btn{position:relative}",
    ".dkw{position:absolute;right:-5%;bottom:calc(100% - 14px);width:32%;max-width:120px;opacity:0;transform:scale(.2) rotate(-18deg);transition:opacity .2s,transform .25s}",
    ".dkon .dkw{opacity:1;transform:none;transition:opacity .2s,transform .6s cubic-bezier(.34,1.56,.64,1)}",
    ".dkm{display:block;width:100%;height:auto}",
    ".dkon .dkm{animation:dkb 2.4s ease-in-out .7s infinite}",
    ".dks{position:absolute;left:46%;top:46%;width:12px;height:12px;opacity:0}.dks svg{display:block}",
    ".dkon .dks:nth-of-type(1){animation:dk1 2.2s ease-out infinite}",
    ".dkon .dks:nth-of-type(2){animation:dk2 1.9s ease-out .5s infinite}",
    ".dkon .dks:nth-of-type(3){animation:dk3 2.6s ease-out 1.1s infinite}",
    ".dkon .dks:nth-of-type(4){animation:dk4 2.1s ease-out .3s infinite}",
    ".dkon .dks:nth-of-type(5){animation:dk5 2.4s ease-out .8s infinite}",
    ".dkl .dks:nth-of-type(n+3){display:none}",
    "@media (prefers-reduced-motion:reduce){.dkon .dkm,.dkon .dks{animation:none}.dkon .dks{display:none}.dkw{transition:none}}"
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
    var star5 = '<path d="M6 .4l1.6 3.6 3.9.4-2.9 2.7.8 3.9L6 9 2.6 11l.8-3.9L.5 4.4l3.9-.4z" fill="#f7a21b"/>';
    var dot = '<circle cx="6" cy="6" r="4.2" fill="#ffc233"/>';
    var spark = function (g) { return '<span class="dks"><svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">' + g + "</svg></span>"; };
    var w = D.createElement("span");
    w.className = "dkw";
    w.setAttribute("aria-hidden", "true");
    w.innerHTML =
      '<svg class="dkm" viewBox="0 0 100 100" focusable="false"><defs><linearGradient id="dkh" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffdc6b"/><stop offset="1" stop-color="#f59b00"/></linearGradient></defs>' +
      '<path d="' + burst + '" fill="#f7a21b" opacity=".35" transform="translate(50 50) scale(1.1) translate(-50 -50)"/>' +
      '<path d="' + burst + '" fill="url(#dkh)" stroke="#fff" stroke-width="2.6" stroke-linejoin="round"/>' +
      '<g fill="#4a2400" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-weight="800">' +
      '<text x="50" y="49" font-size="' + (String(off).length > 2 ? 23 : 28) + '" font-weight="900">' + off + '%</text>' +
      '<text x="50" y="60.5" font-size="10.5" letter-spacing=".5">DISCOUNT</text>' +
      '<text x="50" y="71" font-size="8" font-weight="700">if you order now</text></g></svg>' +
      spark(star5) + spark(dot) + spark(star5) + spark(dot) + spark(star5);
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
    cycT = setTimeout(after, 3700); // pill 2.1 s + pointer 1.5 s + a moment to fade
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
