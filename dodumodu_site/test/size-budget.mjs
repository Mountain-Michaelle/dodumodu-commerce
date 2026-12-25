// Build budget: fails when the page gets heavier than the ceiling below.
//
//   node build/bundle.mjs && node test/size-budget.mjs
//
// Why this file exists: every "it's faster now" change is a change someone can
// quietly undo in a later commit. These numbers are the ceiling - a feature that
// does not fit gets smaller, not the ceiling gets raised.
//
// The budget is measured in GZIPPED bytes, not raw ones, because that is what
// crosses the network: Cloudflare gzips in front of the site, and 40 KB of
// readable HTML is 9 KB of waiting for a customer on a poor connection. Raw
// bytes are printed next to it so a regression is still diagnosable.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const distDir = fileURLToPath(new URL("../dist/", import.meta.url));

if (!existsSync(distDir)) {
  console.error("dist/ not found - run `node build/bundle.mjs` first.");
  process.exit(1);
}

// Wire-byte ceilings, with roughly 15% headroom for the next small feature.
const BUDGETS = {
  page: 10.5 * 1024,   // HTML document, preview script included (CSS is linked)
  // 5.5 (was 5.3): the package radio cards (dot, selected state, narrow-phone layout, focus ring) +0.2 KB gzipped; the old quantity-price box rules left in the same change.
  // 5.6 (was 5.5): the package radio cards and the more visible quantity stepper (~0.25 KB gzipped); the old quantity price box rules left in the same change.
  // 5.7 (was 5.6): each package card now shows its own discount chip (~0.15 KB gzipped)
  // 5.8 (was 5.7): crossed-out original + discounted price on package cards and in the price card (~0.1 KB gzipped)
  // 5.9 (was 5.8): main's own additions on top of the crossed-out original + discounted price styles (~0.1 KB gzipped)
  // 6.3 (was 6.2): the order review now opens with a smooth grow-down animation and reduced-motion rule (~0.1 KB gzipped).
  // 6.2 (was 6.0): the payment explainer, delivery note and order review styles (~0.18 KB gzipped).
  // 6.0 (was 5.9): the modal's backdrop, page lock and round close button (~0.04 KB gzipped)
  // 6.35 (was 6.2): admin-managed CTA alignment and translucent panel, footer copy wrapping, one-column intro (~0.1 KB gzipped).
  // 6.45 (was 6.35): plus the order review's smooth grow-down animation (~0.1 KB gzipped).
  // 6.65 (was 6.45): the phone-only bottom order button (~0.16 KB gzipped): fixed pill, slide-in, safe-area padding, reduced-motion rule.
  // 6.8 (was 6.7): the review card's light-green panel, header strip and one-time flash (~0.1 KB gzipped).
  css: 7.7 * 1024,     // 7.7 (was 7.5): the offer-strip placeholder, so the strip never pops in and moves the form (~0.2 KB); earlier: 7.5 (was 7.2): the admin's package badge, the "Add N more" line and the room reserved so the form never jumps (~0.25 KB); earlier: 7.2 (was 6.9): tap-target sizes for breadcrumb/footer links + hero text that always fits, whatever is typed (~0.2 KB); earlier: 6.9 (was 6.8): CTA description 16px / 20px classes (~0.05 KB); earlier: 6.7 (was 6.65): package card + payment option styled for older Android (~0.05 KB); earlier: 5.3 (was 5.1): picture-card + screenshot testimonial layout (~0.15 KB); the whole stylesheet (includes brand-motion.css keyframes)
  // 9.5 (was 9.0: the bot check restarts itself after an error or a stall, keeps its box visible when a tap failed, and finishes a recorded order by itself when the check returns late; was 8.9: connection warm-up and a safety-net start for the bot check; was 8.7: the order is never blocked by the bot check - sent with or without a token, finished later when it arrives; was 8.4; +error codes so a refusal is never a mystery; before that 7.8): the bot check now renders explicitly, refreshes expired/spent tokens, retries a dropped script load
  // and recovers from a refused token by itself (+0.6 KB gzipped). That is what stops orders failing on slow phones.
  // 10.0 (was 9.5): the bundle is now built for es2015 (Android 5-era WebViews, Chrome 49+; was es2019 = Chrome 73+), which turns async/await
  // into generator helpers, and the order-received flow (finish the SAME order when the check completes) replaced the old tap-again flow.
  // Removed in the same change: the IntersectionObserver / scroll / timer / anchor triggers for the bot check.
  // +0.4 more: the bot check now waits for a pause in typing and hands focus back to the field if Cloudflare's frame steals it (measured on
  // real phones as lost keystrokes / lag). Both are needed to keep typing uninterrupted.
  // +0.2 more: a refused submit now takes the customer to the first field that needs fixing (focusFirstInvalid), and a field's red mark clears as it is corrected.
  // 10.2 (was 10.6): a second build-time terser pass (bundle.mjs, squeeze) recovered ~4%; the ceiling comes down with it so the gain is kept.
  // 10.5 (was 10.2): Batch 1 runtime corrections, +0.3 KB gzipped after the record-first/late-token path was deleted: the order form is only
  // declared "owned" once its submit/retry handlers exist (and init failures are reported, not swallowed); every submission restores the buttons
  // if anything throws and keeps one idempotency key; Place order waits for the human check instead of sending first; the sticky bar is one
  // rAF-coalesced path.
  // 11.0 (was 10.5): the check no longer draws the heavy widget while the customer is typing (form-filled gate), never destroys a visible
  // tap box, rebuilds a failed one from a clean container, and tells the customer what to do (~0.45 KB gzipped for all of it).
  // 11.2 (was 11.0): package radios + the quantity stepper under them, priced by one shared price card (~0.4 KB gzipped).
  // 11.6 (was 11.2 on main): + the human check's one scheduler, parked-order completion on a late token and the success linger (~0.4 KB gzipped).
  // 10.9 (was 11.9): the human check no longer owns a restart policy, a parked-order completion or a verification wait (the order never waits for it).
  // 11.7 (was 11.3): the human check starts at the phone number, draws from an idle slot and gives Place order a bounded (10 s) wait for
  // a token: waitForToken, its release paths and the scroll-to-box (~0.45 KB gzipped). Still under main's 11.9.
  // 12.0 (was 11.7): the check's evidence record (checkSignal: auto / clicked / refused / stalled / failed_click / none / script / error),
  // the second 10 s window with its one-second countdown when Cloudflare shows its box, and failed-click detection with no retry
  // (~0.3 KB gzipped after trimming; the on-page #tsdebug print was kept). This is 0.1 KB ABOVE main's 11.9: a deliberate, reviewed bump.
  // 12.1 (was 12.0): the check script loads at the first selection in the form, or when a form arrives filled (syncTurnstile), and the widget is taken away
  // once the wait is over (abandonCheck) (~0.1 KB gzipped). Now 0.2 KB ABOVE main's 11.9: a deliberate, reviewed bump.
  // 12.6 (was 12.1 on main): per-package quantity tiers in basis points (resolution, exact rounding, repricing every card from
  // one quantity) and the shown-total check that lets the server refuse a changed price (~0.5 KB gzipped)
  // 12.9 (was 12.6): the "Try again" modal's close button, its page lock, the live "try again in" wait for repeated unfinished payments, and the same-details-same-key check (~0.27 KB gzipped).
  // 13.7 (was 13.0): the delivery note and the order review (deliveryNote.js, review.js and their wiring, ~0.66 KB gzipped). Both are plain reads of
  // what the form holds and what the backend published, and they are what lets a customer check the order before placing it.
  // 13.0 (was 12.9): an abandoned bot check now also removes Cloudflare's script and global and is never loaded again by Pay now (~0.1 KB gzipped).
  // 14.3 (was 13.7): the silent client error reporter (errorReport.js: scrubbing, de-duplication, beacon send; ~0.5 KB gzipped), less the
  // on-page #tsdebug trail that was removed. It lets real-phone failures reach the server logs instead of nowhere.
  js: 15.0 * 1024,     // 15.0 (was 14.9): connection warm-up, one tiny GET once the form is complete (~0.1 KB gzipped); earlier: 14.9 (was 14.6): order-timing beacon (Resource Timing numbers, ~0.4 KB gzipped); earlier: 14.6 (was 14.45): default 'Buy N, save X%' teaser on package cards (~0.1 KB gzipped); earlier: 14.45 (was 14.3): quantity guard + older-Android-safe review list on top of the bottom order button (~0.1 KB); earlier: the whole customer bundle
  // Everything the first paint needs, excluding the hero image (which is a
  // separate, cacheable, content-negotiated request). This is the number that
  // decides whether a customer on a poor connection sees the product.
  // 28.0 (was 27.3 on main): the ~0.5 KB of JS above plus the longer labels in the page
  // 28.4 (was 28.0): the modal's close button, page lock and wait countdown (~0.35 KB gzipped across page, CSS and script)
  // 29.9 (was 28.6): the 37-option state list printed in the page (every state can now order), the payment explainer and review block (~0.5 KB
  // of HTML) plus the 0.66 KB of JS and 0.18 KB of CSS above.
  // 28.6 (was 28.4): the same ~0.1 KB, plus the modal work above.
  // 30.05 (was 29.9): the storefront section CSS above (~0.1 KB gzipped).
  // 30.25 (was 30.05): plus the animated order review (CSS ~0.1 KB, JS gate/animation toggle ~0.1 KB).
  // 30.9 (was 30.25): the same +0.55 KB of JavaScript (error reporter).
  // 31.0 (was 30.9): the phone-only bottom order button's CSS (~0.2 KB gzipped, translucent pill + landscape rule) and its ~0.1 KB of markup.
  // 31.3 (was 31.2): the same review-card CSS (~0.1 KB gzipped).
  criticalPath: 32.4 * 1024,  // 32.4 (was 32.2): the offer-strip placeholder CSS (~0.2 KB gzipped); earlier: 32.2 (was 31.9): the admin's package badge, the "Add N more" line and the room reserved so the form never jumps (~0.25 KB gzipped); earlier: 31.9 (was 31.5): the order-timing beacon above (~0.4 KB gzipped); earlier: 31.5 (was 31.3): the package-card teaser JS+CSS (~0.15 KB gzipped); earlier: 31.2 (was 31.0): the CSS and JS above (~0.15 KB); earlier: 27.3 (was 26.9): the bundle above (main allows 27.1); earlier: +0.2: the bundle above, less the inline Turnstile callback that was removed from the page (main allows 27.1);  // +0.5 JS and +0.2 CSS for the shared orange-red message banner;  // 25.2 + 0.4 with the bundle above (Batch 1 runtime corrections);  // 22.8 + 1.0 KB of bot-check logic (self-restart, late completion) + 0.6 KB es2015 lowering / received flow
};

// The built page carries NO inline CSS: the source page's <style> is generated
// from shared/styles for the file:// preview, and dist drops it because the
// <link> serves those exact bytes (see "One stylesheet, one copy" in
// build/bundle.mjs). These selectors must still style the first screen, so the
// check is "present in the linked sheet" - and the page's own copy is allowed
// to satisfy it, never required to.
const CRITICAL_SELECTORS = [
  ".page", ".product-layout", "#carousel", ".site-header", ".breadcrumbs",
  ".order-form", ".field", ".quantity-stepper", ".submit-button",
  ".radio-option", ".site-footer", ".section", "h1", "h2",
];

// Every name the app, the API payload and the UX tests depend on must survive
// the rewrite - a minifier that eats a form field is a lost order.
const CONTRACTS = [
  'id="order-form"', 'name="quantity"', 'id="quantity-stepper"',
  'name="customerName"', 'name="phone"', 'name="whatsapp"', 'name="address"',
  'name="state"', 'name="deliveryDate"', 'name="paymentMethod"', 'name="questionNotes"',
  'name="turnstileToken"', 'id="cod-hint"', 'id="late-warning"', 'id="retry-banner"',
  'id="manual-retry-button"', 'id="carousel"', 'id="testimonials"', 'id="price-breakdown"',
  'data-action="increment"', 'data-action="decrement"', 'value="cod"', 'value="pay_now"',
  '<option value="Enugu">Enugu</option>', "data-sitekey=",
];

let failures = 0;
const kb = (bytes) => (bytes / 1024).toFixed(1).padStart(6) + " KB";

/** The budget applies to the gzip figure; raw is printed for diagnosis. */
function measure(label, file, budget) {
  const raw = readFileSync(file);
  const gz = gzipSync(raw, { level: 9 }).length;
  const pass = gz <= budget;
  if (!pass) failures++;
  console.log(
    `${pass ? "PASS" : "FAIL"}  ${label.padEnd(28)} ${kb(gz)} wire ${kb(raw.length)} raw  budget ${kb(budget).trim()}`,
  );
  return { raw, gz };
}

/** Same measurement, but silent apart from the verdict - for a summed total. */
function sizeOf(file) {
  const raw = readFileSync(file);
  return { raw: raw.length, gz: gzipSync(raw, { level: 9 }).length };
}

console.log("Size budget — the wire (gzip) column is what the budget applies to:\n");

const files = readdirSync(distDir);
const siteCssFile = files.find((f) => /^site\..*\.min\.css$/.test(f));
const siteJsFile = files.find((f) => /^site\..*\.min\.js$/.test(f));

if (!siteCssFile || !siteJsFile) {
  console.error("FAIL  hashed site bundles not found in dist/");
  process.exit(1);
}

const page = measure("products/glow-serum/index.html", join(distDir, "products/glow-serum/index.html"), BUDGETS.page);
const css = measure("site CSS (minified)", join(distDir, siteCssFile), BUDGETS.css);
const js = measure("site JS (minified)", join(distDir, siteJsFile), BUDGETS.js);

// The number that actually decides whether a customer on a poor connection sees
// the product: the document, the stylesheet and the script. The hero image is
// excluded on purpose — it is one separate, cacheable, size-negotiated request,
// and its weight is governed by the srcset candidates on the page.
const critical = page.gz + css.gz + js.gz;
console.log(
  `${critical <= BUDGETS.criticalPath ? "PASS" : "FAIL"}  ${"first paint (no hero image)".padEnd(28)} ${kb(critical)} wire               budget ${kb(BUDGETS.criticalPath).trim()}`,
);
if (critical > BUDGETS.criticalPath) failures++;

/* ---- Correctness of the slimming, not just its size ---- */
const html = page.raw.toString("utf8");
const linkedCss = readFileSync(join(distDir, siteCssFile), "utf8");
const inlineStyle = (html.match(/<style>([\s\S]*?)<\/style>/) || ["", ""])[1];

const styled = CRITICAL_SELECTORS.filter((s) => inlineStyle.includes(s) || linkedCss.includes(s));
for (const missing of CRITICAL_SELECTORS.filter((s) => !styled.includes(s))) {
  console.log(`FAIL  critical selector ${missing} is in neither the page nor its stylesheet`);
  failures++;
}
console.log(`\n${styled.length}/${CRITICAL_SELECTORS.length} critical selectors still style the first screen`);

// The JSON-LD must survive verbatim: it is the product's rich-result data, and
// the preview price reads its offer, so a mangled copy breaks both.
const ld = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
if (!ld) {
  console.log("FAIL  JSON-LD block missing from the built page");
  failures++;
} else {
  try {
    const graph = JSON.parse(ld[1])["@graph"] || [];
    const product = graph.find((n) => n["@type"] === "Product");
    const hasFaq = graph.some((n) => n["@type"] === "FAQPage");
    const ok = Boolean(product?.offers?.price) && hasFaq;
    if (!ok) failures++;
    console.log(`${ok ? "PASS" : "FAIL"}  JSON-LD intact (Product offer ${product?.offers?.price}, ${hasFaq ? "FAQPage present" : "FAQPage MISSING"})`);
  } catch (err) {
    failures++;
    console.log(`FAIL  JSON-LD no longer parses: ${err.message}`);
  }
}

const dropped = CONTRACTS.filter((c) => !html.includes(c));
for (const contract of dropped) {
  console.log(`FAIL  the build dropped a form contract: ${contract}`);
  failures++;
}
console.log(`${CONTRACTS.length - dropped.length}/${CONTRACTS.length} form contracts intact in the built page`);

// No unhashed asset URL may reach production, or the cache headers would pin a
// file for a year under a name the next deploy will change.
const stale = html.match(/(?:src|href)="(?!https?:|#|tel:|mailto:|data:|\/)([^"]*\.(?:css|js))"/g) || [];
const placeholders = html.match(/__(?:SITE|ADMIN)_(?:CSS|JS)__/g) || [];
if (stale.length || placeholders.length) {
  console.log(`FAIL  unhashed/placeholder asset URLs shipped: ${[...stale, ...placeholders].join(", ")}`);
  failures++;
} else {
  console.log("PASS  every shipped asset URL is content-hashed (safe to cache for a year)");
}

// Turnstile must not be back in the critical path: it is loaded on demand by
// shared/scripts/turnstile.js, never by a <script src> in the document.
const eagerTurnstile = /<script[^>]+src="[^"]*challenges\.cloudflare\.com/i.test(html);
if (eagerTurnstile) {
  console.log("FAIL  Turnstile is back in an eager <script src> - it must load on demand");
  failures++;
} else {
  console.log("PASS  Turnstile is not in the critical path (loaded on demand)");
}

/* ------------------------------------------------------------------ admin */

// The admin console has its own ceiling, and a much larger one than a customer's
// because it is not on a customer's critical path: nobody on a 3G connection is
// waiting for an order table, and this sheet ships only to /admin/*.
//
// 300 KB is a generous bound that still fails the build if somebody reaches for a
// framework. The RAW total is the number checked - the strictest reading, since a
// framework that fits gzipped is still a heavy download on a LAN.
// 304 KB (was 300): the watermark drawing for uploads and the "Protect existing images" backfill (~2 KB raw, admin only; no customer file changed).
// 308 KB (was 304): choosing images to protect or leave open on the Media page (checkboxes, padlock badge, bulk actions; ~1.5 KB raw, admin only).
// 312 KB (was 308): support email / phone fields in the page editor and live links on the Media page (~1.5 KB raw, admin only).
// 330 KB (was 322): the "Search & Google" panel (seoPanel.js: Google preview, counters, SEO score; ~3 KB raw, admin only). Earlier: 322 (was 316) for the offer-strip animation picker.
// 316 KB (was 312): the Background jobs settings screen (pause / resume the 5-minute run; ~1.5 KB raw, admin only).
const ADMIN_BUDGET = 330 * 1024;

const adminCss = files.find((f) => /^admin\..*\.min\.css$/.test(f));
const adminJs = files.find((f) => /^admin\..*\.min\.js$/.test(f));
if (!adminCss || !adminJs) {
  console.error("FAIL  hashed admin bundles not found in dist/");
  process.exit(1);
}

const adminParts = [
  sizeOf(join(distDir, adminJs)),
  sizeOf(join(distDir, adminCss)),
  sizeOf(join(distDir, "admin/index.html")),
];
const adminTotal = adminParts.reduce(
  (acc, part) => ({ raw: acc.raw + part.raw, gz: acc.gz + part.gz }),
  { raw: 0, gz: 0 },
);
const adminOk = adminTotal.raw <= ADMIN_BUDGET;
if (!adminOk) failures++;
console.log(
  `${adminOk ? "PASS" : "FAIL"}  ${"admin total (raw)".padEnd(28)} ${kb(adminTotal.gz)} wire ${kb(adminTotal.raw)} raw  budget ${kb(ADMIN_BUDGET).trim()}`,
);
console.log(`      (js ${kb(adminParts[0].raw).trim()}, css ${kb(adminParts[1].raw).trim()}, html ${kb(adminParts[2].raw).trim()})`);

// The customer bundle must not have grown. This is the guard on the whole premise
// that admin work is free for the storefront: if shared code ever leaked from the
// admin entry into the customer one, these hashes would change and every customer
// would pay for it.
//
// Both hashes are produced by the build; the pin is the value the build emits.
// Rebuild the branch with `npm run test:size` whenever the sheet
// (tokens/base/layout/form/pricing/carousel/testimonials/product/brand-motion/brand)
// changes, then re-pin the CSS hash to the new output so the storefront CSS is
// never silently dropped by an admin change.
// js moved 300e2222 -> edbcab61 on purpose: shared/scripts/imageUrls.js now passes an already-resolved
// root-relative path ("/media/x.jpg") through untouched. Building with the previous imageUrls.js
// reproduces 300e2222 exactly, so that one line is the whole difference. css is unchanged.
// Carousel rework: controls moved out of the scrolling track into a fixed bar (grey chevrons), photos built from the
// gallery printed in the page through the image delivery base (resized at the edge), no placeholder fallback photos.
// Re-pinned for the accessibility pass: darker text-amber token, 24px carousel dot targets, keyboard-focusable carousel.
// Packages: the order form's package radios, the quantity stepper under them and one price card (the old quantity
// price box is gone), so both customer bundles moved on purpose.
// js pin moved when gallery image quality went 75 -> 70 (the number is inside the bundle); no code change.
// Both bundles moved again for the phone-only bottom order button (stick.js rest-state + sticky.css rules); no other change.
// css pin moved again: tap-target sizes + hero text that always fits (breadcrumb/footer links, long titles and badges).
// css pin moved again: no underline on the header button (+1 declaration).
// css pin moved again: the phone order button floats 10% of the screen height above the bottom edge (percentage, not a fixed 12px).
const EXPECTED_CUSTOMER = { js: "site.0337b4ba.min.js", css: "site.8ee6fd55.min.css" };
for (const [kind, expected] of Object.entries(EXPECTED_CUSTOMER)) {
  const actual = kind === "js" ? siteJsFile : siteCssFile;
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  customer ${kind} unchanged by admin work  ${actual}`);
}

console.log(failures === 0 ? "\nSIZE BUDGET OK" : `\n${failures} SIZE BUDGET CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);