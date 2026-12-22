// The order form's extras (see fxDock.js): the best package is marked and pulses once when the form first comes into view, and a live
// countdown runs to the same 3 pm (WAT) cutoff the delivery dates use. Its styles are the chunk's own stylesheet (styles/fx/form.css).
import { CUTOFF_HOUR, isPastCutoff } from "./deliveryOptions.js";

const BADGE_NUMBER = /(\d+(?:\.\d+)?)\s*%/;

export function pageFx() {
  const D = document, list = D.getElementById("package-list"), head = D.querySelector("#order-section .order-head");
  if (!list && !head) return;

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
      // a package the admin highlighted already wears its own ribbon: the automatic one never sits on it, or beside it
      if (best && best.classList.contains("package-option--marked")) best = null;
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
