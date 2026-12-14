// The one customer-message system: say() in notice.js + the [data-tone] rules in form.css.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

const dom = new JSDOM('<div id="s" role="status" aria-live="polite" aria-atomic="true"></div>');
globalThis.document = dom.window.document;
globalThis.URL = dom.window.URL;
const { say } = await import("../shared/scripts/notice.js");
const el = dom.window.document.getElementById("s");
const css = readFileSync(new URL("../shared/styles/form.css", import.meta.url), "utf8");
const motion = readFileSync(new URL("../shared/styles/brand-motion.css", import.meta.url), "utf8");

// 1 + 2. every tone, and the legacy aliases
for (const [given, want] of [["success", "success"], ["warning", "warning"], ["error", "error"], ["info", "info"], ["loading", "loading"], ["ok", "success"], ["alert", "error"], ["wait", "loading"]]) {
  say(el, "Text", given);
  assert.equal(el.dataset.tone, want, `${given} -> ${want}`);
  assert.equal(el.textContent, "Text");
}
// 3. an unspecified or unknown tone is an error: never good news, never a silent style
for (const t of [undefined, "", "nonsense", "SUCCESS", null]) { say(el, "x", t); assert.equal(el.dataset.tone, "error", String(t)); }
// 4 + 5. clearing removes the tone and the text, so nothing visible is left (the CSS shows a message only while data-tone is set)
say(el, "Something", "success"); say(el, "");
assert.equal(el.hasAttribute("data-tone"), false);
assert.equal(el.textContent, "");
say(el, "", "error"); assert.equal(el.hasAttribute("data-tone"), false, "empty text never leaves a banner");
assert.doesNotMatch(css, /\.form-status:not\(:empty\)/, "no selector styles every non-empty status as an error");
assert.match(css, /\[data-tone\]\s*\{\s*display: flex/, "a message exists only where a tone is set");
// 6. success and warning carry their own colours, not the error ones
const rule = (tone) => css.match(new RegExp(`\\[data-tone="${tone}"\\]\\s*\\{([^}]*)\\}`))[1];
const col = (tone) => rule(tone).match(/--f:\s*(#[0-9a-f]{6})/i)[1].toLowerCase();
const tones = ["success", "error", "info", "loading"].map(col).concat(css.match(/\[data-tone\], \.late-warning, \.retry-banner \{\s*--f:\s*(#[0-9a-f]{6})/i)[1].toLowerCase());
assert.equal(new Set(tones).size, 5, "five different text colours (warning is the base)");
assert.notEqual(col("success"), col("error"));
assert.match(css, /\.late-warning, \.retry-banner/, "the retry banner and late warning share the same look");
// contrast: every text colour on its own 14% tint over the page background, WCAG AA (4.5) and then some
const lum = (rgb) => { const c = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
for (const [tone, text] of [["success", col("success")], ["error", col("error")], ["info", col("info")], ["loading", col("loading")], ["warning", tones[4]]]) {
  const m = tone === "warning" ? css.match(/--c:\s*([\d, ]+);\s*--m: "!"/) : rule(tone).match(/--c:\s*([\d, ]+);/);
  const rgb = m[1].split(",").map(Number);
  for (const page of [[255, 248, 245], [255, 255, 255]]) {
    const surface = rgb.map((v, i) => 0.14 * v + 0.86 * page[i]);
    assert.ok(ratio(hex(text), surface) >= 6, `${tone} text contrast ${ratio(hex(text), surface).toFixed(1)}:1 on ${page}`);
  }
}
// 7. loading: the existing leaf wheel (not a new spinner), animated, and still under reduced motion
assert.match(motion, /\[data-tone=loading\]:before/, "the loading message uses the order button's leaf wheel");
assert.match(motion, /\.submit-button\[data-loading=true\]:after,\[data-tone=loading\]:before\{[^}]*var\(--dm-wheel-dark\)/);
assert.match(motion, /prefers-reduced-motion:reduce\)\{\[data-tone=loading\]:before\{animation:none/, "reduced motion stops the wheel (after the rule that animates it)");
assert.doesNotMatch(css, /notice-spin/, "no second spinner");
// 8. accessibility: only a failure is assertive; the markup supplies role/atomic; the words carry the state, not the spinner alone
say(el, "Placing your order...", "loading"); assert.equal(el.getAttribute("aria-live"), "polite");
say(el, "Done", "success"); assert.equal(el.getAttribute("aria-live"), "polite");
say(el, "Careful", "warning"); assert.equal(el.getAttribute("aria-live"), "polite");
say(el, "Broken", "error"); assert.equal(el.getAttribute("aria-live"), "assertive");
assert.equal(el.getAttribute("role"), "status");
assert.equal(el.getAttribute("aria-atomic"), "true");
assert.match(css, /content: var\(--m\)/, "a marker, so colour is never the only signal");
// 9. links: https only, real anchors, never HTML
say(el, "Help:", "warning", { href: "https://wa.me/234800", label: "Chat" });
const a = el.querySelector("a");
assert.equal(a.href, "https://wa.me/234800"); assert.equal(a.textContent, "Chat"); assert.equal(a.target, "_blank"); assert.equal(a.rel, "noopener noreferrer");
for (const href of ["http://insecure.example", "javascript:alert(1)", "data:text/html,x", "not a url", "", undefined]) {
  say(el, "Help", "warning", { href });
  assert.equal(el.querySelector("a"), null, `no link for ${href}`);
}
say(el, "<b>bold</b>", "info");
assert.equal(el.querySelector("b"), null); assert.equal(el.textContent, "<b>bold</b>");
say(el, "again", "warning"); assert.equal(el.querySelector("a"), null, "a previous link does not linger");
say(el, "x", "info", null); say(null, "x", "info"); // never throws
console.log("PASS  message system: 5 tones + aliases, error default, clearing, no empty banner, AA contrast, existing leaf wheel, reduced motion, a11y, safe links");
