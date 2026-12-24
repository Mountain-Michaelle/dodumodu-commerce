// The strip docked on the order form's top edge (styles/fx/form.css). ES2015, no globals.
//
// Before the 3 pm (WAT) cutoff it counts down to it, by the same rule as the form's delivery dates. Nothing is dispatched on Sundays, so
// on a Sunday - and on a Saturday after the cutoff, when "tomorrow" would be a Sunday - it never promises a delivery day: it plays the
// admin's chosen animated effect with the admin's own short messages instead (storefront.effects, baked into the page as #fx-data).
// Only that one effect's stylesheet is ever fetched, and only on a day that needs it.
import { CUTOFF_HOUR, isPastCutoff, isSundayWAT, isSaturdayWAT } from "./deliveryOptions.js";
import { loadCss } from "./fxLoad.js";
import { EFFECTS, DEFAULT_EFFECT_ID, DEFAULT_EFFECT_TEXTS } from "../effects/registry.js";

const BADGE_NUMBER = /(\d+(?:\.\d+)?)\s*%/;

// "promo" on a Sunday and on a Saturday evening, "late" after the cutoff on any other day, "count" before it
export function stripMode(now) {
  if (isSundayWAT(now) || (isSaturdayWAT(now) && isPastCutoff(now))) return "promo";
  return isPastCutoff(now) ? "late" : "count";
}

// What the page says about its effect: the active id and its switched-on messages. A page published before the setting existed has no
// block at all and gets the first effect with its default words, exactly what it showed before.
function readFx(D) {
  const node = D.getElementById("fx-data");
  if (!node) return { id: DEFAULT_EFFECT_ID, texts: DEFAULT_EFFECT_TEXTS };
  try {
    const d = JSON.parse(node.textContent || "{}");
    return { id: typeof d.id === "string" ? d.id : "", texts: Array.isArray(d.texts) ? d.texts : [] };
  } catch (e) { return { id: "", texts: [] }; }
}

// Test mode (opened from the admin's effect picker): ?fxtest=<effect id>&fxday=sun|sat|mon, optionally &fxt=<JSON [[main, sub, when]...]> for
// unpublished words. It changes only what the visitor who opened that link sees: the strip behaves as if it were that day (the clock keeps
// running from it), plays that effect, and shows a small "Test" tag. Nothing is stored and no other visitor is affected.
const TEST_DAYS = { sun: "2026-12-27T11:10:00Z", sat: "2026-12-26T15:30:00Z", mon: "2026-12-28T11:10:00Z" };
function readTest() {
  const q = {};
  const parts = (location.search || "").replace(/^\?/, "").split("&");
  for (let i = 0; i < parts.length; i++) { const kv = parts[i].split("="); try { q[kv[0]] = decodeURIComponent((kv[1] || "").replace(/\+/g, " ")); } catch (e) { /* ignore a bad escape */ } }
  const def = EFFECTS.filter((e) => e.id === q.fxtest)[0], day = TEST_DAYS[q.fxday];
  if (!def || !day) return null;
  let texts = null;
  try {
    const raw = JSON.parse(q.fxt || "null");
    if (Array.isArray(raw)) texts = raw.slice(0, 10).map((t) => ({ main: String(t[0] || "").slice(0, 40), sub: String(t[1] || "").slice(0, 40), when: t[2] === "sunday" ? "sunday" : "any" }));
  } catch (e) { /* use the page's or the default words */ }
  return { id: def.id, day: q.fxday, offset: Date.parse(day) - Date.now(), texts };
}

export function offerStrip(fxUrls, head) {
  const D = document, form = D.getElementById("order-form");
  if (!head || !form || !form.parentNode) return;
  const test = readTest(), clock = () => new Date(Date.now() + (test ? test.offset : 0));
  const fx = readFx(D);
  if (test) { if (fx.id !== test.id) fx.texts = DEFAULT_EFFECT_TEXTS; fx.id = test.id; if (test.texts) fx.texts = test.texts; }
  const def = EFFECTS.filter((e) => e.id === fx.id)[0] || null, cssUrl = def && fxUrls ? fxUrls[def.id] : "";
  // The page ships an empty dark placeholder of the strip's size ("dkpre", see product.css) so the strip is there from the first paint and
  // nothing jumps when this script arrives. It is adopted as the strip; with no strip to show it is simply removed.
  const pre = D.querySelector(".dkpre"), el = pre || D.createElement("div");
  el.className = "dkcut";
  el.innerHTML = '<span class="dkdot" aria-hidden="true"></span><span class="dktxt"></span>';
  const txt = el.lastChild;
  const two = (n) => (n < 10 ? "0" + n : "" + n);
  const still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  let stage = null, shown = -1, cssState = 0, timers = [], placed = false, inView = false, loop = 0; // cssState: 0 not asked, 1 loading, 2 ready, 3 failed

  // the messages that may show now: Sundays-only ones only on a Sunday; "{discount}" is the biggest saving a package earns (a message that
  // uses it is left out when no package earns one, so it never promises what the form will not give)
  const lines = (now) => {
    let best = 0;
    const tags = D.querySelectorAll(".package-badge");
    for (let i = 0; i < tags.length; i++) { const m = BADGE_NUMBER.exec(tags[i].textContent || ""); if (m && parseFloat(m[1]) > best) best = parseFloat(m[1]); }
    const sunday = isSundayWAT(now), out = [];
    for (let i = 0; i < fx.texts.length; i++) {
      const t = fx.texts[i];
      if (!t || !t.main || (t.when === "sunday" && !sunday)) continue;
      const uses = (t.main + " " + (t.sub || "")).indexOf("{discount}") > -1;
      if (uses && best <= 0) continue;
      out.push([String(t.main).split("{discount}").join(best), String(t.sub || "").split("{discount}").join(best)]);
    }
    return out;
  };
  const clearTimers = () => { for (let i = 0; i < timers.length; i++) clearTimeout(timers[i]); timers = []; };
  const buildStage = () => {
    const w = D.createElement("span");
    w.className = "snsun";
    let h = '<span class="snfx" aria-hidden="true">';
    for (let p = 0; p < def.parts.length; p++) for (let i = 0; i < def.parts[p][1]; i++) h += '<i class="' + def.parts[p][0] + '"></i>';
    w.innerHTML = h + '</span><span class="snmsg" aria-hidden="true"><b></b><small></small></span><span class="visually-hidden"></span>';
    el.appendChild(w);
    return { fx: w.firstChild, msg: w.childNodes[1], main: w.childNodes[1].firstChild, sub: w.childNodes[1].lastChild, say: w.lastChild };
  };
  // one message at a time, never the same twice in a row; each pop restarts the CSS animations and re-seats the parts (a flip and a tilt).
  // An effect with "strikes" also gets random extra moments during the message (a class held for half a second).
  const pop = (all) => {
    clearTimers();
    let i = Math.floor(Math.random() * all.length);
    if (all.length > 1 && i === shown) i = (i + 1) % all.length;
    shown = i;
    stage.main.textContent = all[i][0];
    stage.sub.textContent = all[i][1];
    stage.say.textContent = all.map((l) => l[0] + (l[1] ? " " + l[1] : "")).join(". ") + ".";
    stage.fx.className = "snfx snf" + Math.floor(Math.random() * 4) + " snt" + Math.floor(Math.random() * 3);
    stage.msg.className = "snmsg";
    void stage.msg.offsetWidth; // restart the animations
    stage.msg.className = "snmsg sngo";
    stage.fx.className += " sngo snz" + (1 + Math.floor(Math.random() * 3)); // the message itself arrives with a moment
    for (let k = 0; k < def.strikes; k++) {
      timers.push(setTimeout(() => {
        stage.fx.className = "snfx sngo";
        void stage.fx.offsetWidth; // so a strike on the same bolt plays again
        stage.fx.className = "snfx sngo snz" + (1 + Math.floor(Math.random() * 3)) + " snw" + k;
        timers.push(setTimeout(() => { stage.fx.className = "snfx sngo"; }, 520));
      }, 700 + Math.random() * (def.hold - 1700)));
    }
  };
  const wantCss = () => {
    if (cssState || !cssUrl) return;
    cssState = 1;
    loadCss(cssUrl, (ok) => { cssState = ok ? 2 : 3; if (placed) run(); else place(); });
  };
  const dock = (on) => { el.classList.toggle("dkoff", !on); form.classList.toggle("dkdock", on); };

  // returns what the timer should do next: "promo" (a message every hold ms), "count" (every second) or "" (nothing moves)
  const paint = () => {
    const now = clock(), mode = stripMode(now);
    if (mode === "promo") {
      const all = def ? lines(now) : [];
      if (!def || !all.length || cssState === 3) { dock(false); return ""; } // no effect chosen, nothing to say, or its sheet never came: no strip
      if (cssState !== 2) { wantCss(); dock(false); return ""; }
      if (!stage) stage = buildStage();
      el.classList.add("dkcut--sun");
      el.className = "dkcut dkcut--sun snx-" + def.id;
      dock(true);
      pop(all);
      return still ? "" : "promo";
    }
    el.className = "dkcut";
    dock(true);
    if (mode === "late") { txt.textContent = "Order now for delivery tomorrow"; return ""; }
    const w = new Date(now.getTime() + 3600000); // Africa/Lagos is UTC+1 all year
    const left = Math.max(0, (CUTOFF_HOUR * 60 - (w.getUTCHours() * 60 + w.getUTCMinutes())) * 60 - w.getUTCSeconds());
    const h = Math.floor(left / 3600), m = Math.floor((left % 3600) / 60), s = left % 60;
    txt.innerHTML = "Order within <b>" + (h ? h + "h " : "") + two(m) + "m " + two(s) + "s</b> for delivery today";
    return "count";
  };
  function run() {
    clearTimeout(loop);
    if (!placed) return;
    if (!inView || D.hidden) { el.classList.remove("snrun"); return; }
    const mode = paint();
    if (!mode) return;
    el.classList.add("snrun");
    loop = setTimeout(run, mode === "promo" ? def.hold : 1000); // a tick a second; a message every hold ms; only while the strip is on screen
  }
  function place() {
    if (placed) return true;
    const r = form.getBoundingClientRect();
    if (!pre && !test && r.top >= 0 && r.top < innerHeight) return false; // never push the form around while its top is in front of the customer
    if (stripMode(clock()) === "promo") { // the effect's own stylesheet first; with no effect, or none that loads, there is no strip at all
      if (!def || !cssUrl || cssState === 3) { if (pre) pre.remove(); return true; }
      if (cssState !== 2) { wantCss(); return false; }
    }
    paint();
    if (!pre) {
      form.parentNode.insertBefore(el, form); // docked on the form's top edge
      if (r.top < 0 && !el.classList.contains("dkoff")) scrollBy(0, el.offsetHeight); // the form began above the screen: keep what they read where it was
    } else el.removeAttribute("aria-hidden");
    placed = true;
    if (test) { const tag = D.createElement("div"); tag.className = "sntest"; tag.textContent = "Test: " + def.id + " \u00b7 " + ({ sun: "Sunday", sat: "Saturday evening", mon: "Monday" })[test.day]; D.body.appendChild(tag); }
    if (window.IntersectionObserver) new IntersectionObserver((es) => { inView = es[0].isIntersecting; run(); }).observe(el);
    else { inView = true; run(); }
    D.addEventListener("visibilitychange", run);
    return true;
  }
  if (!place()) {
    const once = () => { if (place()) removeEventListener("scroll", once); };
    addEventListener("scroll", once, { passive: true });
  }
}
