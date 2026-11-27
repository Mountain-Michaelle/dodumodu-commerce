import { getPageData, createOrder } from "./apiClient.js";
import {
  renderCarousel, renderTestimonials, renderDeliveryOptions,
  renderPackageSelector, syncPackagePrices, renderQuantityStepper, renderPriceBreakdown, setFieldError,
} from "./render.js";
import { validateOrderForm, collectOrderPayload } from "./validate.js";
import { bundleQuantity, computePackageBreakdown, computePriceBreakdown } from "./pricing.js";
import { parsePaymentRules, decideCod, codHint } from "./codRules.js";
import { deliveryChoices } from "./deliveryOptions.js";
import { saveDraft, loadDraft, applyDraft, clearDraft } from "./draftStore.js";
import { armTurnstile, checkConfigured, verifiedToken, resetTurnstile, checkFailed, endUrgent, onNeedsTap, needsTap, onToken, hasFreshToken } from "./turnstile.js";
import { say } from "./notice.js";

import "./stick.js";

const IDEMPOTENCY_KEY_STORAGE = "skincare_order_idempotency_key";
// Draft writes are debounced: localStorage is synchronous and the customer
// types one character at a time.

// sessionStorage, not localStorage: must not survive the tab closing, and
// must not get reused on a genuinely new visit days later. Not a plain JS
// variable either: must survive an accidental refresh — if the server-side
// insert succeeds but the response never reaches the browser and the
// customer refreshes, a plain variable would generate a *new* key and
// create a second order. sessionStorage means the retry after refresh
// reuses the same key and lands on the same order.
// sessionStorage can throw (private mode, storage disabled), so the key is also kept in memory: a retry in the same page
// load still reuses it even when storage is unavailable.
let memoryKey = null;
function newKey() {
  try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) { /* fall through */ }
  // Older Android WebViews have no randomUUID: build a v4 UUID from getRandomValues, or Math.random as a last resort.
  const bytes = new Uint8Array(16);
  try { crypto.getRandomValues(bytes); } catch (e) { for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256); }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = [];
  for (let i = 0; i < 16; i++) h.push((bytes[i] + 256).toString(16).slice(1));
  return `${h.slice(0, 4).join("")}-${h.slice(4, 6).join("")}-${h.slice(6, 8).join("")}-${h.slice(8, 10).join("")}-${h.slice(10).join("")}`;
}
function getOrCreateIdempotencyKey(known) {
  let key = known || null;
  if (!key) try { key = sessionStorage.getItem(IDEMPOTENCY_KEY_STORAGE); } catch (e) { /* storage unavailable */ }
  key = key || memoryKey;
  if (!key) key = newKey();
  memoryKey = key;
  try { sessionStorage.setItem(IDEMPOTENCY_KEY_STORAGE, key); } catch (e) { /* kept in memory */ }
  return key;
}

// One line per failing stage, never more: a broken page must not flood a customer's console. Only the error's name and message
// (our own code's, never the form's contents or the order) are written.
const reported = new Set();
function report(stage, err, critical) {
  if (reported.has(stage)) return;
  reported.add(stage);
  console.warn(`[storefront] ${critical ? "critical" : "optional"} ${stage}: ${err && err.message}`.slice(0, 120));
}

function clearIdempotencyKey() {
  memoryKey = null;
  try { sessionStorage.removeItem(IDEMPOTENCY_KEY_STORAGE); } catch (e) { /* nothing to clear */ }
}

export function initProductPage({ slug, productId }) {
  let owned = false;
  try{
  const form = document.getElementById("order-form");
  if (!form) return;
  // form.dataset.enhanced ("the bundled app owns this form") is set further down, only once the submit and retry handlers
  // exist. Until then the page's own guard / preview fallback stays in charge, so a failed start never leaves a form that
  // looks ready and cannot submit. Optional features (turnstile arming, option lists, page data) fail on their own, noisily
  // once, without taking the order form with them.
  const optional = (stage, fn) => { try { fn(); } catch (e) { report(stage, e, false); } };
  let verifying = false; // the customer is waiting on the human check (so "tap the box" can replace the wait message)
  let busy = false; // a submit is in flight: a late token must not start a second one beside it
  let slowTimer = null; // after a while of honest waiting the message says it is slow (never "failed")
  let parked = null; // { payload, key }: an order stored quietly whose check gave up waiting; a late token completes it

  const submitButton = form.querySelector(".submit-button");
  const statusEl = form.querySelector(".form-status");
  const retryBanner = document.getElementById("retry-banner");
  const manualRetryButton = document.getElementById("manual-retry-button");
  const lateWarning = document.getElementById("late-warning");
  const deliverySelect = form.elements["deliveryDate"];
  const carouselContainer = document.getElementById("carousel");
  const testimonialsContainer = document.getElementById("testimonials");
  const packageField = document.getElementById("package-field");
  const packageList = document.getElementById("package-list");
  const quantityStepper = document.getElementById("quantity-stepper");
  const priceBreakdownEl = document.getElementById("price-breakdown");
  const stateSelect = form.elements["state"];
  const paymentField = form.querySelector('[data-field="paymentMethod"]');
  const codHintEl = document.getElementById("cod-hint");
  if (!submitButton || !statusEl || !retryBanner || !manualRetryButton) throw new Error("order form is missing a required element");

  // COD rules exactly as page-data published them. `null` until the API
  // answers, in which case the form stays neutral — the HTML's checked
  // "Pay now" is already the safe default, and orderService.ts is the only
  // voice. An empty rule set from the server is NOT null: that is COD being
  // switched off, and the option goes grey.
  let paymentRules = null;

  let lastAttemptPayload = null;

  // Pricing state — filled in once page data arrives, then updated purely
  // client-side on every quantity/package change (no network request).
  const pricing = {
    product: null,
    packageOptions: [],
    discountTiers: [],
    maxOrderQuantity: 20, // safe default until page-data arrives
    quantity: 1, // units: the quantity box without packages, the chosen package's quantity with them
    packageId: null, // none chosen until the customer chooses: a product with packages is ordered by exactly one
  };

  const hasPackages = () => pricing.packageOptions.length > 0;
  const chosenPackage = () => pricing.packageOptions.find((o) => o.id === pricing.packageId) || null;

  // Items in the order: the quantity, or (items in the chosen package x how many of it). The pay-on-delivery
  // ceiling counts these, since they are what is physically delivered.
  const currentUnits = () => {
    const pkg = hasPackages() ? chosenPackage() : null;
    return pkg ? bundleQuantity(pkg) * pricing.quantity : pricing.quantity;
  };

  // The total on screen, computed by the same functions that paint it. It is sent with the order ONLY so the server can
  // refuse (not trust) an order whose price changed after this page was built; the server prices everything itself.
  const currentAmount = () => {
    const pkg = hasPackages() ? chosenPackage() : null;
    return pkg
      ? computePackageBreakdown({ ...pkg, price: pkg.price ?? pricing.product.price }, pricing.quantity).amount
      : computePriceBreakdown(pricing.product.price, pricing.quantity, pricing.discountTiers).amount;
  };
  const collectPayload = () => ({ ...collectOrderPayload(form, productId), expectedAmount: currentAmount() });

  function rerenderPricing() {
    const pkg = hasPackages() ? chosenPackage() : null;
    // The ceiling counts items and a package holds several, so the most of THIS package that fits is lower.
    const maxQuantity = pkg ? Math.max(1, Math.floor(pricing.maxOrderQuantity / bundleQuantity(pkg))) : pricing.maxOrderQuantity;
    if (pricing.quantity > maxQuantity) pricing.quantity = maxQuantity;

    if (hasPackages() && !pkg) {
      priceBreakdownEl.innerHTML = ""; // nothing chosen, nothing to price
    } else {
      renderPriceBreakdown(priceBreakdownEl, pkg ? null : pricing.product.price, pricing.quantity, pricing.discountTiers,
        pkg ? { ...pkg, price: pkg.price ?? pricing.product.price } : null);
    }
    // Every card shows what one of ITS package costs at this quantity, from the same number the price card uses.
    if (hasPackages()) syncPackagePrices(packageList, pricing.packageOptions, pricing.quantity, pricing.product.price);
    renderQuantityStepper(quantityStepper, pricing.quantity, maxQuantity, (newQuantity) => {
      // A different quantity is a different order: an earlier attempt's idempotency key must not travel with it.
      if (newQuantity !== pricing.quantity) clearIdempotencyKey();
      pricing.quantity = newQuantity;
      rerenderPricing();
    });
    // Pay-on-delivery has a quantity ceiling as well as a state list, so every
    // quantity change re-runs that gate.
    refreshPaymentOptions();
  }

  // The anti-spam check is armed here but does NOTHING until the customer first types in or changes a field of this form
  // (see turnstile.js): no request, no script, no timer at load, reload, scroll or idle.
  // The message always follows the real state of the check: it never says "failed" while the check is loading or verified.
  optional("turnstile", () => onNeedsTap((needed) => { if (verifying) say(statusEl, needed ? TAP_BOX : VERIFYING, "wait"); }));
  // A token that arrives after the wait gave up completes the SAME order (same key), if nothing was changed in the meantime.
  optional("turnstile", () => onToken(() => {
    if (!parked || busy) return;
    const { payload, key } = parked;
    if (JSON.stringify(collectPayload()) !== JSON.stringify(payload)) return; // they edited the order: leave it to them
    parked = null;
    busy = true;
    submitButton.disabled = true;
    submitButton.dataset.loading = "true";
    say(statusEl, "Placing your order...", "wait");
    attempt(async () => {
      const token = (document.querySelector('input[name="turnstileToken"]') || {}).value || "";
      const next = { ...payload, turnstileToken: token };
      lastAttemptPayload = next;
      await submitWithRetry(next, key, { statusEl, retryBanner, submitButton });
    });
  }));
  optional("turnstile", () => armTurnstile(form, () => validateOrderForm(form, {
    maxOrderQuantity: pricing.maxOrderQuantity, requirePackage: hasPackages(),
  }).valid));

  // The gallery, testimonials, prices and delivery options are all printed into a published page, so rendering needs no
  // backend request. Only a page built without them (local dev, the source page) falls back to the API.
  try {
    const gallery = JSON.parse(carouselContainer?.dataset.gallery || "null");
    if (carouselContainer?.querySelector(".carousel")) {
      renderCarousel(carouselContainer, [], imageOptions()); // the track is already in the page: wire it up, do not rebuild it
    } else if (Array.isArray(gallery)) {
      renderCarousel(carouselContainer, gallery.map((g) => ({ key: g.key, altText: g.alt })), imageOptions());
    }
  } catch (e) { /* malformed attribute: keep the static first photo */ }

  function readEmbeddedPageData() {
    try {
      const el = document.getElementById("page-data");
      const data = el ? JSON.parse(el.textContent) : null;
      return data && data.product ? data : null;
    } catch (e) { return null; }
  }

  function applyPageData(data) {
    pricing.product = data.product;
    pricing.packageOptions = data.product.packageOptions || [];
    pricing.discountTiers = data.discountTiers || [];
    // Only a real ceiling replaces the default: a missing or garbled value must not turn the stepper into NaN.
    if (Number.isInteger(data.maxOrderQuantity) && data.maxOrderQuantity >= 1) pricing.maxOrderQuantity = data.maxOrderQuantity;
    pricing.packageId = null;
    paymentRules = parsePaymentRules(data.paymentRules);

    // A product with packages is ordered by choosing one (the list comes first) and then how many (the stepper below it).
    renderPackageSelector(packageList, packageField, pricing.packageOptions, pricing.product.price, pricing.quantity);
    rerenderPricing();

    // A published page already drew its gallery and testimonials. Only a page without them builds them from data.
    if (!carouselContainer?.dataset.gallery && !carouselContainer?.querySelector(".carousel")) {
      renderCarousel(carouselContainer, (data.images || []).map((img) => ({ key: img.r2Key, altText: img.altText })), imageOptions());
    }
    if (testimonialsContainer && !testimonialsContainer.querySelector(".testimonial-card")) {
      renderTestimonials(testimonialsContainer, (data.testimonials || []).map((t) => ({ url: mediaUrl(t.r2Key), ...t })));
    }
    hydrateDeliveryDates(data.deliveryOptions);
    restoreDraft();
    refreshPaymentOptions();
  }

  async function loadPageDataFromApi() {
    try {
      applyPageData(await getPageData(slug));
    } catch (err) {
      // No backend: the page's static content stays as it is.
      priceBreakdownEl.innerHTML = "";
    }
  }

  // Scheduled at the end of init (after every handler below is defined).
  const startPageData = () => {
    const embedded = readEmbeddedPageData();
    if (embedded) {
      try { applyPageData(embedded); } catch (err) { priceBreakdownEl.innerHTML = ""; }
      return;
    }
    if ("requestIdleCallback" in window) window.requestIdleCallback(loadPageDataFromApi); else setTimeout(loadPageDataFromApi, 1);
  };

  optional("option-lists", () => {
    packageList.addEventListener("change", (event) => {
      if (!event.target || event.target.name !== "packageId") return;
      pricing.packageId = event.target.value;
      // A different choice is a different intent. The idempotency key of an earlier attempt must not travel with it:
      // replayed, it would hand back the OLD order while the screen shows the new choice.
      clearIdempotencyKey();
      rerenderPricing();
    });
    deliverySelect.addEventListener("change", () => {
      const options = offeredDeliveryChoices().map((o) => o.value);
      lateWarning.dataset.visible = deliverySelect.value === "today" && !options.includes("today")
        ? "true" : "false";
    });
  });

  // ---- Delivery dates -----------------------------------------------------
  // page-data's list is the authority (the server drops "today" once it is past
  // the 3pm WAT cutoff). The device clock can only ever remove an option — for
  // the page that has been sitting open across the cutoff — never invent one,
  // because a slow or wrong device clock must not promise same-day dispatch.
  function allowedDeliveryOptions(serverOptions) {
    const clockAllows = new Set(deliveryChoices());
    const fromServer = (serverOptions && serverOptions.length ? serverOptions : ["tomorrow", "next_tomorrow"]);
    const filtered = fromServer.filter((opt) => clockAllows.has(opt));
    return filtered.length ? filtered : fromServer.filter((opt) => opt !== "today");
  }

  function offeredDeliveryChoices() {
    return [...deliverySelect.options].filter((o) => o.value);
  }

  // Rebuilds the select, keeping a choice that is still orderable and dropping
  // one that has aged out (e.g. "today" restored from a draft saved at 11am and
  // reopened at 6pm). An empty option is added so nothing is silently
  // pre-selected: validateOrderForm then asks for a date rather than the page
  // assuming one.
  function hydrateDeliveryDates(serverOptions) {
    const choices = allowedDeliveryOptions(serverOptions);
    const previous = deliverySelect.value;
    renderDeliveryOptions(deliverySelect, choices);
    deliverySelect.insertAdjacentHTML("afterbegin", '<option value="">Select a date</option>');
    deliverySelect.value = choices.includes(previous) ? previous : "";
    lateWarning.dataset.visible = "false";
  }

  // ---- Pay on delivery ----------------------------------------------------
  /**
   * Presents the COD gate the server already decided. The decision itself lives
   * in codRules.js (a mirror of codPolicyService.ts), so the greyed-out option
   * and the sentence beside it can never disagree with the 400 the API would
   * return. The option stays *visible* when unavailable — hiding it leaves the
   * customer wondering whether they missed a checkbox, and the reason is the
   * thing that converts them to "Pay now".
   */
  function refreshPaymentOptions() {
    const chosenState = stateSelect?.value || "";
    const decision = decideCod(chosenState, currentUnits(), paymentRules);
    const unavailable = decision.allowed === false;

    for (const input of form.querySelectorAll('input[name="paymentMethod"]')) {
      if (input.value !== "cod") continue;
      input.disabled = unavailable;
      input.closest(".radio-option")?.setAttribute("data-unavailable", unavailable ? "true" : "false");
    }

    // Never leave a disabled radio checked: that would submit a payment method
    // the customer can no longer see as chosen.
    if (unavailable && form.elements["paymentMethod"].value === "cod") {
      form.elements["paymentMethod"].value = "pay_now";
    }

    if (codHintEl) {
      codHintEl.textContent = chosenState && paymentRules ? codHint(chosenState, currentUnits(), paymentRules) : "";
    }

    if (paymentField?.dataset.invalid === "true" && !unavailable) setFieldError(paymentField, "");
  }

  stateSelect?.addEventListener("change", refreshPaymentOptions);

  // Switching payment method is a different intent, so the key minted for the
  // previous one must not travel with it — a key from a failed Pay-now attempt
  // replayed against a COD submit (or the reverse) is refused server-side, and
  // paying for that rejected round trip teaches the customer nothing. Only a
  // genuine user click fires `change` on a radio: the gate's programmatic
  // fall-back above assigns `.value` directly and never lands here.
  for (const radio of form.querySelectorAll('input[name="paymentMethod"]')) {
    radio.addEventListener("change", clearIdempotencyKey);
  }

  // ---- Validation: take the customer to what needs fixing ------------------------
  /**
   * After a refused submit, scroll to the FIRST field that needs attention (page order, so a blank form lands on the
   * first field and a nearly complete one lands on the one thing left) and put the cursor in it. Lightweight on purpose:
   * one querySelector, one scroll, one focus; smooth only when the device allows motion. The focus uses preventScroll so
   * the browser's own scroll (e.g. when the keyboard opens) does not fight ours.
   */
  const INVALID_NOTE = "Please check the highlighted field.";
  function focusFirstInvalid() {
    const field = form.querySelector('.field[data-invalid="true"]');
    if (!field) return;
    const control = field.querySelector("input:not([type=hidden]), select, textarea");
    const calm = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    try { field.scrollIntoView({ block: "center", behavior: calm ? "auto" : "smooth" }); } catch (e) { field.scrollIntoView(); }
    if (control) { try { control.focus({ preventScroll: true }); } catch (e) { control.focus(); } }
  }

  // A field's red mark goes as soon as the customer starts correcting it, not only at the next submit.
  const unmark = (event) => {
    const field = event.target && event.target.closest ? event.target.closest(".field") : null;
    if (field && field.dataset.invalid === "true") setFieldError(field, "");
    if (statusEl.textContent === INVALID_NOTE && !form.querySelector('.field[data-invalid="true"]')) say(statusEl, "");
  };
  form.addEventListener("input", unmark);
  form.addEventListener("change", unmark);

  // ---- Draft --------------------------------------------------------------
  let draftTimer = null;
  form.addEventListener("input", (event) => {
    if (event.target?.name === "turnstileToken") return;
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => saveDraft(form, slug), 800);
  });

  function restoreDraft() {
    const draft = loadDraft(slug);
    if (!draft) return;
    const restored = applyDraft(form, draft);
    if (!restored) return;
    // A saved date can stop being orderable while the tab was closed.
    if (deliverySelect.value && !offeredDeliveryChoices().some((o) => o.value === deliverySelect.value)) {
      deliverySelect.value = "";
    }
  }

  /**
   * Puts the form back exactly where a first-time visitor would find it, so the
   * page being left behind is one that can still take another order.
   *
   * This has to run BEFORE the navigation, not after it. The browser snapshots
   * the document as it unloads, for the back/forward cache — so navigating with
   * the button still disabled and the fields still full means the customer's own
   * Back button hands back that mid-flight page: spinner still turning, the
   * details of an order that has already been placed still on screen. Resetting
   * after the fact would be too late, because the snapshot has been taken.
   */
  function restForm() {
    submitButton.disabled = false;
    submitButton.dataset.loading = "false";
    form.reset();
    // The quantity input and the price live in two different places: the input
    // is DOM, so reset() puts it back to 1, but `pricing` is module state the
    // reset cannot reach. Left alone, the stepper would read 1 next to a total
    // still priced for the quantity that was just ordered.
    pricing.quantity = 1;
    // reset() also unticks the package radios; the state follows, so the next order starts with nothing chosen.
    pricing.packageId = null;
    for (const field of form.querySelectorAll(".field")) setFieldError(field, "");
    if (retryBanner) retryBanner.dataset.visible = "false";
    if (lateWarning) lateWarning.dataset.visible = "false";
    if (statusEl) say(statusEl, "");
    // Re-renders the breakdown at one unit and re-runs the COD gate against the
    // now-empty state, which makes this the page's genuine first-paint state.
    rerenderPricing();
  }

  // A page restored from the back/forward cache keeps its module state. The DOM
  // is already clean — restForm() ran before the navigation that created the
  // snapshot — but the Turnstile token in it was spent on the order that has
  // just been placed, so drop it before the customer can try again.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) resetTurnstile();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const requirePackage = hasPackages();
    const { valid, errors } = validateOrderForm(form, {
      maxOrderQuantity: pricing.maxOrderQuantity, requirePackage,
    });
    for (const field of form.querySelectorAll(".field")) {
      const name = field.dataset.field;
      setFieldError(field, errors[name]);
    }
    if (!valid) {
      say(statusEl, INVALID_NOTE);
      focusFirstInvalid();
      return;
    }

    // Re-run the COD gate at submit time. Only a courtesy — orderService.ts
    // makes this exact decision again before it prices anything, so a customer
    // on an old tab that never loaded the rules still gets refused server-side.
    // `paymentRules` being null means "page-data never answered": stay silent
    // and let the server be the only voice.
    if (paymentRules && form.elements["paymentMethod"].value === "cod") {
      const decision = decideCod(stateSelect?.value || "", currentUnits(), paymentRules);
      if (!decision.allowed) {
        setFieldError(paymentField, decision.message);
        say(statusEl, decision.message);
        focusFirstInvalid();
        return;
      }
    }

    submitButton.disabled = true;
    submitButton.dataset.loading = "true";
    retryBanner.dataset.visible = "false";
    say(statusEl, "Placing your order...", "wait");
    busy = true;

    // RECORD QUIETLY, THEN VERIFY. A token that is already there (the normal case) sends the order at once, verified. If the
    // human check has not produced one yet, the order is stored right away under the idempotency key (so it is never lost,
    // whatever the connection or the check does) while the check is started with urgency; the customer is only told to wait for
    // the verification and is never shown that the order is stored. When the token arrives the SAME order is sent again with it
    // and the server upgrades it to verified, then the thank-you page opens. A reload, a second tap or a second tab cannot
    // create a second order: one key per tab, and the server treats an identical order from the same address within two
    // minutes as the same order.
    await attempt(async () => {
      const idempotencyKey = getOrCreateIdempotencyKey();
      let token = "";
      let payload = collectPayload();
      let quiet = null;
      parked = null;
      if (checkConfigured()) {
        const pending = verifiedToken(); // starts (or continues) the check, urgently
        const now = await Promise.race([pending, new Promise((r) => setTimeout(() => r(null), 0))]);
        let check = now;
        if (!check || !check.token) {
          say(statusEl, needsTap() ? TAP_BOX : VERIFYING, "wait"); verifying = true; // a box that is already up says so at once
          clearTimeout(slowTimer); // honest about a slow link: still waiting, never "failed" while the check is working
          slowTimer = setTimeout(() => { if (verifying && !needsTap()) say(statusEl, SLOW, "wait"); }, 15_000);
          lastAttemptPayload = payload;
          quiet = recordQuietly(payload, idempotencyKey); // in parallel with the check: it never slows the verification down
          check = await pending;
          verifying = false;
          clearTimeout(slowTimer);
          // The mismatch guard: a token that is in the form wins over any "gave up" that raced it.
          if (!check.token && hasFreshToken()) check = await verifiedToken(0);
        }
        token = check.token;
        if (!token && !check.config) {
          await quiet;
          parked = { payload: { ...payload }, key: idempotencyKey }; // a token that still arrives completes this order by itself
          checkFailed(); // start over quietly, so a fresh solve is already running while they read this
          say(statusEl, VERIFY_FAILED);
          submitButton.disabled = false;
          submitButton.dataset.loading = "false";
          return;
        }
        // check.config: the site key itself is wrong, so nobody can ever pass. Taking no orders at all would be worse than
        // taking them flagged for review (the server stores them as unverified), so this one case goes through without a token.
        if (!token) report("turnstile-config", new Error("human check is not set up for this site"), false);
        await quiet; // never two creates racing under one key
      }
      say(statusEl, "Placing your order...", "wait");
      payload.turnstileToken = token;
      lastAttemptPayload = payload;
      await submitWithRetry(payload, idempotencyKey, { statusEl, retryBanner, submitButton });
    });
  });

  manualRetryButton.addEventListener("click", async () => {
    if (!lastAttemptPayload) return;
    manualRetryButton.disabled = true;
    retryBanner.dataset.visible = "false";
    submitButton.disabled = true;
    submitButton.dataset.loading = "true";
    busy = true;
    await attempt(() => submitWithRetry(lastAttemptPayload, getOrCreateIdempotencyKey(), { statusEl, retryBanner, submitButton }));
  });

  /**
   * Runs one submission (a tap on Place order, or on Retry) and guarantees the page is usable afterwards, whatever throws:
   * token acquisition, payload preparation, the retry loop or the response handling. The buttons come back, the customer's
   * details stay where they are, lastAttemptPayload and the idempotency key are left alone (so the next tap is the SAME order,
   * never a second one), and the bot check stops being urgent once nothing is waiting on it.
   */
  async function attempt(work) {
    try {
      await work();
    } catch (err) {
      report("submit", err, true);
      submitButton.disabled = false;
      submitButton.dataset.loading = "false";
      say(statusEl, "Something went wrong. Your details are kept: tap Place order again.");
    } finally {
      busy = false; verifying = false;
      manualRetryButton.disabled = false;
      endUrgent();
    }
  }

  // The submit and retry handlers exist: the bundled app now owns the form (the page's guard and preview fallback stand down).
  form.dataset.enhanced = "true";
  owned = true;

  const VERIFYING = "Please wait: completing the human verification. If a box appears above, tap it.";
  const SLOW = "Still verifying. This can take a little longer on some phones. Please keep this page open; if a box appears above, tap it.";
  const TAP_BOX = "Please tap the box above to finish the human verification.";
  const VERIFY_FAILED = "The human verification has not finished yet. Your details are kept. It keeps trying, and your order completes by itself when it does, or tap Place order to try again.";
  const CONFIRMED = "Thanks! We have your order and will confirm on WhatsApp shortly.";

  /** The order is recorded and nothing more is needed: leave for the thank-you page. */
  function finishOrder(result) {
    clearIdempotencyKey();
    // The order exists: the draft of the same details must not come back on the next visit and fill a second order.
    clearTimeout(draftTimer);
    clearDraft(slug);
    // Rest the page BEFORE leaving it (see restForm): the browser snapshots the document for the Back button.
    restForm();
    // The thank-you page shows this verbatim - it is the server's breakdown, never recomputed in the browser.
    try { sessionStorage.setItem("skincare_last_order", JSON.stringify(result)); } catch (e) { /* thank-you falls back */ }
    window.location.href = "/thank-you.html";
  }

  /** Stores the order without a token while the check runs. Best effort and silent: the token send that follows is authoritative. */
  async function recordQuietly(payload, idempotencyKey) {
    try { await createOrder({ ...payload, turnstileToken: "" }, idempotencyKey); } catch (e) { /* the token send reports any real problem */ }
  }

  async function submitWithRetry(payload, idempotencyKey, ui) {
    busy = true;
    try {
      await runSubmit(payload, idempotencyKey, ui);
    } finally {
      busy = false;
    }
  }

  async function runSubmit(payload, idempotencyKey, ui) {
    let lastErr = null; // why the last attempt failed, so the final message is the true one
    for (let attempt = 0; attempt < 3; attempt++) {
      let result;
      try {
        result = await createOrder(payload, idempotencyKey);
      } catch (err) {
        lastErr = err;
        // 429 and 503 are the server asking for a retry (rate limit; verifier or database briefly unavailable).
        if (err.status && err.status !== 429 && err.status !== 503) {
          if (payload.turnstileToken) resetTurnstile();
          // A real validation/business error - retrying won't help. The attempt is over, so the key goes too: the next
          // submit is a new intent. The customer's input is untouched.
          clearIdempotencyKey();
          if (err.fields) {
            for (const field of form.querySelectorAll(".field")) {
              const name = field.dataset.field;
              const message = err.fields[name]?.[0];
              if (message) setFieldError(field, message);
            }
          }
          say(ui.statusEl, err.message || "Something went wrong.");
          ui.submitButton.disabled = false;
          ui.submitButton.dataset.loading = "false";
          focusFirstInvalid(); // the server named a field: take the customer to it too
          return;
        }
        if (attempt < 2) {
          say(ui.statusEl, "Still trying...", "wait");
          await new Promise((resolve) => setTimeout(resolve, [800, 1600, 3200][attempt]));
        }
        continue;
      }
      // The order IS recorded. Whatever the page does next must never send it again or leave the customer stuck: a failure in
      // the code below is not a failed order, so it is kept out of the retry loop above.
      try {
        finishOrder(result);
      } catch (err) {
        report("response", err, true);
        getOrCreateIdempotencyKey(idempotencyKey); // a second tap, if it ever comes, is the SAME order
        say(ui.statusEl, CONFIRMED, "ok");
        ui.submitButton.disabled = false;
        ui.submitButton.dataset.loading = "false";
        try { sessionStorage.setItem("skincare_last_order", JSON.stringify(result)); } catch (e2) { /* thank-you falls back */ }
        window.location.href = "/thank-you.html";
      }
      return;
    }
    // Idempotency makes retries safe, but we still don't hammer a dead connection forever. NOTHING was recorded, so the
    // customer's input stays exactly as it is and the same key is kept for the next try.
    say(ui.statusEl, lastErr?.status
      ? `${lastErr.message}${lastErr.detail ? ` (${lastErr.detail})` : ""}`
      : lastErr ? `Could not send (${lastErr.name}).` : "");
    ui.retryBanner.dataset.visible = "true";
    ui.submitButton.disabled = false;
    ui.submitButton.dataset.loading = "false";
  }

  optional("page-data", startPageData);
} catch (e) { report("init", e, !owned); }
}

// Images live in object storage; IMAGE_DELIVERY_BASE (injected at build time)
// is the public origin or path in front of it. A value that is already an
// absolute http(s) URL is used as-is, which is how a database row can point at
// a real CDN asset instead of a storage key.
function imageOptions() {
  return { mode: window.IMAGE_MODE || "transform", deliveryBase: window.IMAGE_DELIVERY_BASE || "/media" };
}

function mediaUrl(r2Key) {
  if (/^https?:\/\//i.test(r2Key)) return r2Key;
  const base = window.IMAGE_DELIVERY_BASE || "/media";
  return `${base}/${r2Key}`;
}

// Auto-run: product pages set data-slug/data-product-id on <body>. Bundled as
// a plain (non-module) IIFE and loaded with `defer`, so the DOM already exists
// by the time this runs.
const body = document.body;
if (body?.dataset.slug && body?.dataset.productId) {
  initProductPage({ slug: body.dataset.slug, productId: Number(body.dataset.productId) });
}
