// The order form's extras (see fxDock.js): the best package is marked and pulses once when the form first comes into view, and a live
// countdown runs to the same 3 pm (WAT) cutoff the delivery dates use. Its styles are the chunk's own stylesheet (styles/fx/form.css).
import { CUTOFF_HOUR, isPastCutoff, isSundayWAT } from "./deliveryOptions.js";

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
  // It is the top strip of the order form (docked to it, same width, same top corners). Nothing is dispatched on Sundays, so on a Sunday
  // there is no countdown: the strip plays a few embers and sparks and pops short messages in and out instead (styles/fx/form.css).
  const form = D.getElementById("order-form");
  if (head && form && form.parentNode) {
    const el = D.createElement("div");
    el.className = "dkcut";
    el.innerHTML = '<span class="dkdot" aria-hidden="true"></span><span class="dktxt"></span>';
    const txt = el.lastChild;
    const two = (n) => (n < 10 ? "0" + n : "" + n);
    const still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    let sun = null, shown = -1, round = 0; // the Sunday stage is built the first time a Sunday needs it
    // what the Sunday strip can say: the biggest saving a package earns and free delivery are read from the page itself, so it never claims more
    const lines = () => {
      const out = [["Sunday blessings", ""]];
      const b = D.querySelector(".badge");
      if (b && /free delivery/i.test(b.textContent || "")) out.push(["Free delivery", "if you order now"]);
      let best = 0;
      const tags = D.querySelectorAll(".package-badge");
      for (let i = 0; i < tags.length; i++) { const m = BADGE_NUMBER.exec(tags[i].textContent || ""); if (m && parseFloat(m[1]) > best) best = parseFloat(m[1]); }
      if (best > 0) out.push([best + "% discount", "if you order now"]);
      return out;
    };
    const buildSun = () => {
      const w = D.createElement("span");
      w.className = "snsun";
      let h = '<span class="snfx" aria-hidden="true">';
      for (let i = 0; i < 9; i++) h += "<i class=\"sns\"></i>";
      for (let i = 0; i < 7; i++) h += "<i class=\"sne\"></i>";
      w.innerHTML = h + '</span><span class="snmsg" aria-hidden="true"><b></b><small></small></span><span class="visually-hidden"></span>';
      el.appendChild(w);
      return { fx: w.firstChild, msg: w.childNodes[1], main: w.childNodes[1].firstChild, sub: w.childNodes[1].lastChild, say: w.lastChild };
    };
    // one message at a time, never the same twice in a row; each pop re-triggers the CSS animations and re-seats the sparks (a flip and a tilt)
    const popSun = () => {
      const all = lines();
      let i = Math.floor(Math.random() * all.length);
      if (all.length > 1 && i === shown) i = (i + 1) % all.length;
      shown = i;
      round++;
      sun.main.textContent = all[i][0];
      sun.sub.textContent = all[i][1];
      sun.say.textContent = all.map((l) => l[0] + (l[1] ? " " + l[1] : "")).join(". ") + ".";
      const flip = Math.floor(Math.random() * 4), tilt = Math.floor(Math.random() * 3);
      sun.fx.className = "snfx dkf" + flip + " dkt" + tilt;
      sun.msg.className = "snmsg";
      void sun.msg.offsetWidth; // restart the pop
      sun.msg.className = "snmsg sngo";
      sun.fx.className += " sngo";
    };
    // "sun" on a Sunday, "count" before the cutoff, "late" after it; true while something moves and so needs the timer
    const paint = () => {
      const now = new Date();
      if (isSundayWAT(now)) {
        if (!sun) sun = buildSun();
        el.classList.add("dkcut--sun");
        popSun();
        return still ? false : "sun";
      }
      el.classList.remove("dkcut--sun");
      if (isPastCutoff(now)) { txt.textContent = "Order now for delivery tomorrow"; return false; }
      const w = new Date(now.getTime() + 3600000); // Africa/Lagos is UTC+1 all year
      const left = Math.max(0, (CUTOFF_HOUR * 60 - (w.getUTCHours() * 60 + w.getUTCMinutes())) * 60 - w.getUTCSeconds());
      const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
      txt.innerHTML = "Order within <b>" + (h ? h + "h " : "") + two(m) + "m " + two(s) + "s</b> for delivery today";
      return "count";
    };
    let timer = 0, inView = false, placed = false;
    const run = () => {
      clearTimeout(timer);
      if (!inView || D.hidden) { el.classList.remove("snrun"); return; }
      const mode = paint();
      if (!mode) return;
      el.classList.add("snrun");
      timer = setTimeout(run, mode === "sun" ? 2700 : 1000); // a tick a second (a pop every 2.7 s on Sundays), only while it is on screen
    };
    const place = () => {
      if (placed) return true;
      const r = form.getBoundingClientRect();
      if (r.top >= 0 && r.top < innerHeight) return false; // never push the form around while its top is in front of the customer
      paint();
      form.parentNode.insertBefore(el, form); // docked on the form's top edge
      form.classList.add("dkdock");
      if (r.top < 0) scrollBy(0, el.offsetHeight); // the form began above the screen: keep what they are reading where it was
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
