// The order form's extras (see fxDock.js): the best package is marked and pulses once when the form first comes into view, and a live
// countdown runs to the same 3 pm (WAT) cutoff the delivery dates use. Its styles are the chunk's own stylesheet (styles/fx/form.css).
import { offerStrip } from "./offerStrip.js";

// Everything that animates forever on the form stops while it is off screen (class dkpause, see form.css) and resumes when it is seen again.
function pauseOffscreen() {
  if (!window.IntersectionObserver) return;
  const io = new IntersectionObserver((es) => { for (let i = 0; i < es.length; i++) es[i].target.classList.toggle("dkpause", !es[i].isIntersecting); });
  const marked = document.querySelectorAll(".package-option--marked");
  for (let i = 0; i < marked.length; i++) io.observe(marked[i]);
}

const BADGE_NUMBER = /(\d+(?:\.\d+)?)\s*%/;

export function pageFx(fxUrls) {
  const D = document, list = D.getElementById("package-list"), head = D.querySelector("#order-section .order-head");
  if (!list && !head) return;
  pauseOffscreen();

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

  // ---- the strip on top of the form: the countdown, or the animated offers (offerStrip.js) ----
  offerStrip(fxUrls, head);
}
