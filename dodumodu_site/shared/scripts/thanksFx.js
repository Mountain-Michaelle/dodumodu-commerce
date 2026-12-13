// The thank-you page (see dockfx.js): once the order is confirmed (the state pill says so, never before), the green tick is replaced by
// a gold ring and tick that draw themselves with a ring of light and a few sparks, and a line says what happens next.
export function thanksFx(addRules) {
  const D = document, icon = D.querySelector(".confirm-icon"), status = D.getElementById("confirm-status"), msg = D.getElementById("confirm-message");
  if (!icon || !status || !msg) return;
  const DOTS = 8, rules = [
    "@keyframes dkrd{from{stroke-dashoffset:151}to{stroke-dashoffset:0}}",
    "@keyframes dktk{from{stroke-dashoffset:40}to{stroke-dashoffset:0}}",
    "@keyframes dkpl{0%{transform:scale(.7);opacity:.8}100%{transform:scale(1.9);opacity:0}}",
    "@keyframes dkfi{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}",
    "@keyframes dkrg{0%,70%,100%{transform:rotate(0)}76%{transform:rotate(-14deg)}84%{transform:rotate(12deg)}92%{transform:rotate(-8deg)}}",
    ".dkgone{display:none}",
    ".dkseal{display:block;width:56px;height:56px;margin:0 auto 16px;overflow:visible}",
    ".dkseal .rg,.dkseal .rh{fill:none;stroke-linecap:round;stroke-dasharray:151 151;stroke-dashoffset:151;animation:dkrd .8s cubic-bezier(.45,.05,.3,1) .05s forwards}",
    ".dkseal .rh{stroke:#f7a21b;stroke-width:9;stroke-opacity:.28}",
    ".dkseal .rg{stroke:#ffc83a;stroke-width:3.4}",
    ".dkseal .tk{fill:none;stroke:#f29a00;stroke-width:4.2;stroke-linecap:round;stroke-linejoin:round;stroke-dasharray:40 40;stroke-dashoffset:40;animation:dktk .45s ease-out .7s forwards}",
    ".dkseal .pl{fill:none;stroke:#f7a21b;stroke-width:2;transform-box:fill-box;transform-origin:50% 50%;opacity:0;animation:dkpl .9s ease-out .85s 1 both}",
    ".dkseal .sp{fill:#ffc83a;opacity:0;transform-box:fill-box;transform-origin:50% 50%}",
    ".dkcall{display:inline-flex;align-items:center;gap:9px;margin:2px auto 14px;padding:9px 15px;border-radius:999px;background:#10200d;border:1px solid rgba(247,162,27,.75);box-shadow:0 0 14px rgba(247,162,27,.3);color:#ffd45e;font-weight:700;font-size:.95rem;animation:dkfi .5s ease-out 1.1s both}",
    ".dkcall svg{flex:none;width:18px;height:18px;transform-origin:50% 50%;animation:dkrg 2.4s ease-in-out 1.8s infinite}",
    "@media (prefers-reduced-motion:reduce){.dkseal .rg,.dkseal .rh,.dkseal .tk{animation:none;stroke-dashoffset:0}.dkseal .pl{display:none}.dkcall,.dkcall svg{animation:none}}",
  ];
  const dots = [];
  for (let i = 0; i < DOTS; i++) {
    const a = (i / DOTS) * Math.PI * 2 + 0.3, x = Math.round(Math.cos(a) * 38), y = Math.round(Math.sin(a) * 38);
    rules.push("@keyframes dks" + i + "{0%{transform:translate(0,0) scale(.3);opacity:0}25%{opacity:1}100%{transform:translate(" + x + "px," + y + "px) scale(.9);opacity:0}}");
    rules.push(".dkseal .sp" + i + "{animation:dks" + i + " .9s ease-out " + (0.85 + (i % 3) * 0.06) + "s 1 both}");
    dots.push('<circle class="sp sp' + i + '" cx="28" cy="28" r="' + (i % 2 ? 2 : 2.8) + '"/>');
  }
  if (!addRules(rules)) return;
  let done = false, mo = null;
  const seal = () => {
    if (done || status.getAttribute("data-tone") !== "ok") return;
    done = true;
    if (mo) mo.disconnect();
    const s = D.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("class", "dkseal");
    s.setAttribute("viewBox", "0 0 56 56");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = '<circle class="pl" cx="28" cy="28" r="24"/><circle class="rh" cx="28" cy="28" r="24" transform="rotate(-90 28 28)"/><circle class="rg" cx="28" cy="28" r="24" transform="rotate(-90 28 28)"/><path class="tk" d="M17 29l8 8 15-17"/>' + dots.join("");
    icon.parentNode.insertBefore(s, icon);
    icon.classList.add("dkgone");
    const p = D.createElement("p");
    p.className = "dkcall";
    p.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#ffc83a" d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/></svg><span>Our team will call you shortly</span>';
    msg.parentNode.insertBefore(p, msg.nextSibling);
  };
  seal();
  if (!done && window.MutationObserver) { mo = new MutationObserver(seal); mo.observe(status, { attributes: true, attributeFilter: ["data-tone"] }); }
}
