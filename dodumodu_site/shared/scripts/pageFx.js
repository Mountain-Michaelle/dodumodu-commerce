// The order form's extras (see dockfx.js): the best package is marked and pulses once when the form first comes into view, and a live
// countdown runs to the same 3 pm (WAT) cutoff the delivery dates use. Styles go in as one constructed sheet; nothing is inline.
import { CUTOFF_HOUR, isPastCutoff } from "./deliveryOptions.js";

const BADGE_NUMBER = /(\d+(?:\.\d+)?)\s*%/;

export function pageFx(addRules) {
  const D = document, list = D.getElementById("package-list"), head = D.querySelector("#order-section .order-head");
  if (!list && !head) return;
  const ok = addRules([
    "@keyframes dkring{0%{opacity:.95;transform:scale(1)}100%{opacity:0;transform:scale(1.07)}}",
    "@keyframes dkblink{0%,100%{opacity:1}50%{opacity:.35}}",
    ".package-list .package-option.dkbest{position:relative;border-color:#f7a21b;box-shadow:0 0 0 1px rgba(247,162,27,.4),0 0 14px rgba(247,162,27,.28)}",
    ".package-list .package-option.dkbest::after{content:\"BEST VALUE\";position:absolute;top:-10px;right:14px;padding:4px 9px;border-radius:999px;background:linear-gradient(90deg,#ffe08a,#f7a21b);color:#2e1400;font:800 10px/1 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;letter-spacing:.08em;box-shadow:0 0 10px rgba(247,162,27,.6)}",
    ".package-list .package-option.dkbest::before{content:\"\";position:absolute;top:-3px;left:-3px;right:-3px;bottom:-3px;border:2px solid #f7a21b;border-radius:inherit;opacity:0;pointer-events:none}",
    ".dkpulse .package-option.dkbest::before{animation:dkring 1.1s ease-out 3}",
    "#order-section p.dkcut{display:flex;align-items:center;justify-content:center;gap:9px;margin:14px 0 0;padding:9px 12px;text-align:center;border-radius:12px;background:#10200d;border:1px solid rgba(247,162,27,.7);box-shadow:0 0 14px rgba(247,162,27,.28),inset 0 0 12px rgba(247,162,27,.08);color:#ffd45e;font-weight:700;font-size:.86rem;line-height:1.3;font-variant-numeric:tabular-nums}",
    "#order-section p.dkcut b{color:#fff3c4;font-weight:800}",
    ".dkdot{flex:none;width:8px;height:8px;border-radius:50%;background:#ff9d1a;box-shadow:0 0 8px #ff9d1a;animation:dkblink 1.2s ease-in-out infinite}",
    "@media (prefers-reduced-motion:reduce){.dkdot{animation:none}.dkpulse .package-option.dkbest::before{animation:none}}",
  ]);
  if (!ok) return;

  // ---- the best package: the one whose badge shows the biggest saving; the badges change with the quantity, so it is re-read then ----
  if (list) {
    const mark = () => {
      let best = null, top = 0;
      const cards = list.querySelectorAll(".package-option");
      for (let i = 0; i < cards.length; i++) {
        const b = cards[i].querySelector(".package-badge");
        const m = b && BADGE_NUMBER.exec(b.textContent || "");
        // the biggest saving wins; at the same size a package that already has it beats one that only promises it ("Buy 3, save 10%")
        const n = m ? parseFloat(m[1]) * 2 + (b.className.indexOf("--next") < 0 ? 1 : 0) : 0;
        if (n > top) { top = n; best = cards[i]; }
      }
      for (let i = 0; i < cards.length; i++) cards[i].classList.toggle("dkbest", cards[i] === best);
    };
    mark();
    if (window.MutationObserver) new MutationObserver(mark).observe(list, { childList: true, subtree: true });
    const field = D.getElementById("package-field") || list;
    if (window.IntersectionObserver) {
      const io = new IntersectionObserver((es) => {
        if (!es[0].isIntersecting) return;
        io.disconnect();
        list.classList.add("dkpulse"); // the ring pulses three times, once per visit
      }, { threshold: 0.4 });
      io.observe(field);
    }
  }

  // ---- the countdown to the 3 pm cutoff: the same rule as the form's delivery dates, so it can never promise what the form will not offer ----
  if (head) {
    const el = D.createElement("p");
    el.className = "dkcut";
    el.innerHTML = '<span class="dkdot" aria-hidden="true"></span><span></span>';
    const txt = el.lastChild;
    const two = (n) => (n < 10 ? "0" + n : "" + n);
    const paint = () => {
      const now = new Date();
      if (isPastCutoff(now)) { txt.textContent = "Order now for delivery tomorrow"; return false; }
      const w = new Date(now.getTime() + 3600000); // Africa/Lagos is UTC+1 all year
      const left = Math.max(0, (CUTOFF_HOUR * 60 - (w.getUTCHours() * 60 + w.getUTCMinutes())) * 60 - w.getUTCSeconds());
      const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
      txt.innerHTML = "Order within <b>" + (h ? h + "h " : "") + two(m) + "m " + two(s) + "s</b> for delivery today";
      return true;
    };
    let timer = 0, inView = false, placed = false;
    const run = () => {
      clearInterval(timer);
      if (!inView || D.hidden || !paint()) return;
      timer = setInterval(() => { if (!paint()) clearInterval(timer); }, 1000); // one tick a second, only while it is on screen
    };
    const place = () => {
      if (placed) return true;
      const r = head.getBoundingClientRect();
      if (r.bottom > 0 && r.top < innerHeight) return false; // never push the form around while the customer is looking at it
      paint();
      head.parentNode.insertBefore(el, head.nextSibling); // after the heading block, not inside it: the heading keeps exactly its own paragraphs
      placed = true;
      if (window.IntersectionObserver) {
        new IntersectionObserver((es) => { inView = es[0].isIntersecting; run(); }).observe(el);
      } else { inView = true; run(); }
      D.addEventListener("visibilitychange", run);
      return true;
    };
    if (!place()) {
      const once = () => { if (place()) removeEventListener("scroll", once); };
      addEventListener("scroll", once, { passive: true });
    }
  }
}
