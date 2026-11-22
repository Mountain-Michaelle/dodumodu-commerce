// One look for every message the customer reads: a clean orange-red banner (see `.notice` / `.form-status` in form.css).
// tone: "alert" (default, something to act on), "wait" (something is in progress: adds a small spinner), "ok" (done).
// Empty text clears it. Reusable for any element: `say(el, "text", "wait")`.
export function say(el, text, tone) {
  if (!el) return;
  el.textContent = text || "";
  if (text && tone && tone !== "alert") el.dataset.tone = tone; else el.removeAttribute("data-tone");
}
