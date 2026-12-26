import { getPageData, createOrder, sendOrderTiming, warmConnection, markPageReady } from "./apiClient.js";
import {
  renderCarousel, releaseHeldImages, renderTestimonials, renderDeliveryOptions,
  renderPackageSelector, syncPackagePrices, packageNudge, packagesHaveOffers, renderQuantityStepper, renderPriceBreakdown, setFieldError,
} from "./render.js";
import { validateOrderForm, collectOrderPayload } from "./validate.js";
import { bundleQuantity } from "./pricing.js";
import { parsePaymentRules, decideCod } from "./codRules.js";
import { deliveryChoices } from "./deliveryOptions.js";
import { deliveryNote } from "./deliveryNote.js";
import { reviewRows, renderReview } from "./review.js";
import { saveDraft, loadDraft, applyDraft, clearDraft } from "./draftStore.js";
import { armTurnstile, freshToken, checkSignal, abandonCheck, syncTurnstile, resetTurnstile, disposeTurnstile, trace, traceTail } from "./turnstileLazy.js";
import { installErrorReporter, reportClientError } from "./errorReport.js";
import { say } from "./notice.js";

import "./stick.js";
import "./dockLoad.js";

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

// A failing stage is reported ONCE, silently, to the server (errorReport.js). Nothing is written to the customer's console or page:
// a visitor must learn nothing about how the page works from a failure.
const reported = new Set();
function report(stage, err, critical) {
  if (reported.has(stage)) return;
  reported.add(stage);
  reportClientError("stage", err, { stage, critical });
}

function clearIdempotencyKey() {
  memoryKey = null;
  try { sessionStorage.removeItem(IDEMPOTENCY_KEY_STORAGE); } catch (e) { /* nothing to clear */ }
}

export function initProductPage({ slug, productId }) {
  let owned = false;
  installErrorReporter(traceTail); // first, so a failure anywhere below can be reported (silently)
  try{
  const form = document.getElementById("order-form");
  if (!form) return;
  // form.dataset.enhanced ("the bundled app owns this form") is set further down, only once the submit and retry handlers
  // exist. Until then the page's own guard / preview fallback stays in charge, so a failed start never leaves a form that
  // looks ready and cannot submit. Optional features (turnstile arming, option lists, page data) fail on their own, noisily
  // once, without taking the order form with them.
  const optional = (stage, fn) => { try { fn(); } catch (e) { report(stage, e, false); } };
  let leaving = false; // the order was accepted and the page is on its way to the thank-you page: no further submit
  let busy = false; // a submit is in flight: a second tap must not start a second one beside it

  const submitButton = form.querySelector(".submit-button");
  const statusEl = form.querySelector(".form-status");
  const retryBanner = document.getElementById("retry-banner");
  const manualRetryButton = document.getElementById("manual-retry-button");
  const [retryText, , retryClose] = retryBanner.children, retryDefault = retryText.textContent;
  let tick, until = 0;
  const lateWarning = document.getElementById("late-warning");
  const deliverySelect = form.elements["deliveryDate"];
  const carouselContainer = document.getElementById("carousel");
  const testimonialsContainer = document.getElementById("testimonials");
  const packageField = document.getElementById("package-field");
  const packageList = document.getElementById("package-list");
  const quantityStepper = document.getElementById("quantity-stepper");
  const packageNudgeEl = document.getElementById("package-nudge"); // absent on a page built before it existed: then nothing is shown
  const priceBreakdownEl = document.getElementById("price-breakdown");
  const stateSelect = form.elements["state"];
  const paymentField = form.querySelector('[data-field="paymentMethod"]');
  const codHintEl = document.getElementById("cod-hint");
  const codQtyNote = document.getElementById("cod-qty-note");
  const deliveryNoteEl = document.getElementById("delivery-note");
  const reviewSection = document.getElementById("order-review");
  const reviewList = document.getElementById("order-review-list");
  if (!submitButton || !statusEl || !retryBanner || !manualRetryButton) throw new Error("order form is missing a required element");

  // COD rules exactly as page-data published them. `null` until the API
  // answers, in which case the form stays neutral — the customer simply
  // picks a method, and orderService.ts is the only voice. An empty rule set from the server is NOT null: that is COD being
  // switched off, and the option goes grey.
  let paymentRules = null;
  // The backend's list of free-delivery states, as the page data carries it; null when the page has none (then no delivery claim is made).
  let freeDeliveryStates = null;
  let lastBreakdown = null; // the price card's own numbers, reused by the order review so nothing is priced twice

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

  const collectPayload = () => collectOrderPayload(form, productId);

  const quantityFieldEl = form.querySelector('[data-field="quantity"]');
  // Deferred one tick: typing into the box also fires the form's own "clear the mark on input", which would wipe this message
  // at the same instant. The package list is marked too, so the customer sees WHERE to go.
  function askForPackage() {
    setTimeout(() => {
      setFieldError(quantityFieldEl, "Choose a package first.");
      setFieldError(packageField, "Choose a package");
    }, 0);
  }

  function rerenderPricing() {
    const pkg = hasPackages() ? chosenPackage() : null;
    // The ceiling counts items and a package holds several, so the most of THIS package that fits is lower.
    const maxQuantity = pkg ? Math.max(1, Math.floor(pricing.maxOrderQuantity / bundleQuantity(pkg))) : pricing.maxOrderQuantity;
    if (pricing.quantity > maxQuantity) pricing.quantity = maxQuantity;

    if (hasPackages() && !pkg) {
      priceBreakdownEl.innerHTML = ""; // nothing chosen, nothing to price
      lastBreakdown = null;
    } else {
      lastBreakdown = renderPriceBreakdown(priceBreakdownEl, pkg ? null : pricing.product.price, pricing.quantity, pricing.discountTiers,
        pkg ? { ...pkg, price: pkg.price ?? pricing.product.price } : null,
        packagesHaveOffers(pricing.packageOptions, pricing.product.price));
    }
    // Every card shows what one of ITS package costs at this quantity, from the same number the price card uses.
    if (hasPackages()) syncPackagePrices(packageList, pricing.packageOptions, pricing.quantity, pricing.product.price);
    // "Add 1 more for 39% off", for the chosen package only; empty (and, with no discounts anywhere, not even reserved) otherwise.
    if (packageNudgeEl) {
      packageNudgeEl.textContent = hasPackages() ? packageNudge(pkg, pricing.quantity, pricing.product.price) : "";
      packageNudgeEl.dataset.room = hasPackages() && packagesHaveOffers(pricing.packageOptions, pricing.product.price) ? "true" : "false";
    }
    // Until a package is chosen there is nothing to count: the stepper is dimmed (not disabled: a dead button explains nothing)
    // and any attempt to use it is answered below.
    quantityStepper.dataset.idle = hasPackages() && !pkg ? "true" : "false";
    renderQuantityStepper(quantityStepper, pricing.quantity, maxQuantity, (newQuantity) => {
      // A quantity set before choosing a package is a quantity for nothing, and would silently carry over to whichever package
      // is chosen next. So it is refused: the box goes back to 1 and the customer is told what to do first.
      if (hasPackages() && !chosenPackage()) {
        pricing.quantity = 1;
        rerenderPricing();
        askForPackage();
        return;
      }
      // A different quantity is a different order: an earlier attempt's idempotency key must not travel with it.
      if (newQuantity !== pricing.quantity) clearIdempotencyKey();
      pricing.quantity = newQuantity;
      rerenderPricing();
    });
    // Pay-on-delivery has a quantity ceiling as well as a state list, so every
    // quantity change re-runs that gate.
    refreshPaymentOptions();
  }

  // The anti-spam check is armed here but does NOTHING until the customer first selects a field of this form (or the form arrives filled)
  // (see turnstile.js): no request, no script, no timer at load, reload, scroll or idle. The order never waits for it.
  optional("turnstile", () => armTurnstile(form, () => validateOrderForm(form, {
    maxOrderQuantity: pricing.maxOrderQuantity, requirePackage: hasPackages(),
  }).valid));

  // Connection warm-up: the first time the form is complete (typing paused, or a restored draft), open the connection to the site now
  // so Place order does not pay for it. One tiny request, once (see warmConnection).
  optional("warmup", () => {
    let t = 0, done = false;
    const look = () => {
      clearTimeout(t);
      t = setTimeout(() => {
        if (done || !validateOrderForm(form, { maxOrderQuantity: pricing.maxOrderQuantity, requirePackage: hasPackages() }).valid) return;
        done = true;
        form.removeEventListener("input", look); form.removeEventListener("change", look);
        warmConnection();
      }, 500);
    };
    form.addEventListener("input", look, { passive: true });
    form.addEventListener("change", look, { passive: true });
    look(); // a form restored from a saved draft is already complete
  });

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
  releaseHeldImages(); // the later photos start loading once the first one is in (see render.js)

  /** @returns {import("./pageData").PageData | null} */
  function readEmbeddedPageData() {
    try {
      const el = document.getElementById("page-data");
      const data = el ? JSON.parse(el.textContent) : null;
      return data && data.product ? data : null;
    } catch (e) { return null; }
  }

  /** @param {import("./pageData").PageData} data */
  function applyPageData(data) {
    pricing.product = data.product;
    pricing.packageOptions = data.product.packageOptions || [];
    pricing.discountTiers = data.discountTiers || [];
    // Only a real ceiling replaces the default: a missing or garbled value must not turn the stepper into NaN.
    if (Number.isInteger(data.maxOrderQuantity) && data.maxOrderQuantity >= 1) pricing.maxOrderQuantity = data.maxOrderQuantity;
    pricing.packageId = null;
    paymentRules = parsePaymentRules(data.paymentRules);
    freeDeliveryStates = Array.isArray(data.freeDeliveryStates) ? data.freeDeliveryStates : null;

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
    optional("turnstile-sync", () => syncTurnstile(form));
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
      // Every choice starts at ONE. A quantity left over from the previous choice (or typed before choosing) was never decided
      // for THIS package, so the customer raises it deliberately, from 1, for the package they actually picked.
      pricing.quantity = 1;
      setFieldError(quantityFieldEl, "");
      setFieldError(packageField, "");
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
    deliverySelect.insertAdjacentHTML("afterbegin", '<option value="">Choose a delivery day</option>');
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
  let autoPicked = false; // Pay now was chosen by the form (COD became unavailable), not by the customer
  function refreshPaymentOptions() {
    const chosenState = stateSelect?.value || "";
    // No state chosen yet: only the quantity can rule COD out (the state rule waits for a state).
    const decision = decideCod(chosenState || (paymentRules?.codStates[0] ?? ""), currentUnits(), paymentRules);
    const unavailable = decision.allowed === false;
    const pay = form.elements["paymentMethod"];

    const cod = form.querySelector('input[name="paymentMethod"][value="cod"]');
    cod.disabled = unavailable;
    // @ts-ignore -- a boolean becomes "true"/"false", which is what the CSS attribute selector matches
    cod.closest(".radio-option").setAttribute("data-unavailable", unavailable);

    // Pay now is the only option left: choose it for the customer (never leave a disabled radio checked).
    if (unavailable && pay.value !== "pay_now") {
      if (pay.value) clearIdempotencyKey(); // a method the customer had already used; choosing one from nothing is not a change of intent
      pay.value = "pay_now";
      autoPicked = true;
    } else if (!unavailable && autoPicked) {
      // Both options are back and the customer never chose Pay now themselves: hand the choice back (nothing selected).
      autoPicked = false;
      form.querySelector('input[name="paymentMethod"][value="pay_now"]').checked = false;
      clearIdempotencyKey();
    }

    // The friendly explanation sits under the quantity (where the customer acts) for a big order, and under the payment options.
    const bulk = unavailable && decision.reason === "bulk";
    say(codQtyNote, bulk ? decision.message : "", "info");
    say(codHintEl, !bulk && unavailable && chosenState ? decision.message : "", "info");

    if (paymentField?.dataset.invalid === "true" && !unavailable && pay.value) setFieldError(paymentField, "");
    markCheckedPayment(); // after the fall-back above, which changes the value without firing `change`
    refreshReview(); // the payment method may just have been chosen for the customer
  }

  // Mirror which payment option is chosen onto its label, so the CSS can tint the whole card without :has().
  function markCheckedPayment() {
    for (const input of form.querySelectorAll('input[name="paymentMethod"]')) {
      input.closest(".radio-option")?.setAttribute("data-checked", input.checked ? "true" : "false");
    }
  }

  // ---- Delivery note and order review --------------------------------------------
  // Both are only a reading of what the form holds and what the backend published (see deliveryNote.js, review.js): they decide nothing,
  // add nothing to the amount, and a failure here never touches the order form.
  function refreshReview() {
    optional("review", () => {
      const state = stateSelect?.value || "";
      if (deliveryNoteEl) deliveryNoteEl.textContent = deliveryNote(state, freeDeliveryStates);
      const day = deliverySelect?.value ? deliverySelect.selectedOptions[0]?.textContent || "" : "";
      // Only a form that would pass the submit check opens the review: the check is pure, so nothing is flagged on the way.
      const ready = validateOrderForm(form, { maxOrderQuantity: pricing.maxOrderQuantity, requirePackage: hasPackages() }).valid;
      renderReview(reviewSection, reviewList, ready && pricing.product ? reviewRows({
        productName: pricing.product.name, packageLabel: chosenPackage()?.label || "", quantity: pricing.quantity, breakdown: lastBreakdown,
        deliveryDay: day, paymentMethod: form.elements["paymentMethod"].value,
      }) : []);
    });
  }
  form.addEventListener("change", refreshReview);
  form.addEventListener("input", refreshReview);

  stateSelect?.addEventListener("change", refreshPaymentOptions);

  // Switching payment method is a different intent, so the key minted for the
  // previous one must not travel with it — a key from a failed Pay-now attempt
  // replayed against a COD submit (or the reverse) is refused server-side, and
  // paying for that rejected round trip teaches the customer nothing. Only a
  // genuine user click fires `change` on a radio: the gate's programmatic
  // fall-back above assigns `.value` directly and never lands here.
  for (const radio of form.querySelectorAll('input[name="paymentMethod"]')) {
    radio.addEventListener("change", () => {
      autoPicked = false; // the customer chose: it stays chosen
      if (paymentField?.dataset.invalid === "true") setFieldError(paymentField, "");
      markCheckedPayment();
    });
  }
  markCheckedPayment();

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
    if (event.persisted) {
      // back to the page from the thank-you page: it can take another order, so the previous order's "received" note (and its link to
      // that order's confirmation) is cleared, never left under the button while the next order is filled in
      leaving = false; resetTurnstile();
      if (statusEl.querySelector('a[href="/thank-you"]') || /received/i.test(statusEl.textContent || "")) say(statusEl, "");
    }
    else {
      // Reloaded right after an order was accepted (the customer saw a slow page and pulled to refresh): say so, with the way to the
      // confirmation, so the same details are not typed in and sent again as a second order. ONLY for a reload: a page opened afresh,
      // or reached some other way, starts clean, and the note goes the moment the customer starts typing another order, so it can
      // never sit under the button claiming "received" while a new order is being filled in (and its link can never lead to the old one).
      optional("recent-order", () => {
        const nav = /** @type {any} */ (performance.getEntriesByType && performance.getEntriesByType("navigation")[0]);
        if (!nav || nav.type !== "reload") return;
        const last = JSON.parse(sessionStorage.getItem("skincare_last_order") || "null");
        if (last && last.slug === slug && !last.checkoutUrl && Date.now() - (last.at || 0) < 180000) {
          sayWithLink("Your order was already received.", "/thank-you", "View your confirmation");
          const clear = () => {
            if (statusEl.querySelector('a[href="/thank-you"]')) say(statusEl, "");
            form.removeEventListener("input", clear);
            form.removeEventListener("change", clear);
          };
          form.addEventListener("input", clear);
          form.addEventListener("change", clear);
        }
      });
      optional("turnstile-sync", () => syncTurnstile(form)); // a form that arrived filled in (draft, browser restore, autofill) starts the check too
    }
  });

  // notice.js only links absolute https addresses in a new tab; this one is a same-page-flow link to our own thank-you page (or the payment page).
  function sayWithLink(text, href, label) {
    say(statusEl, text, "success");
    const a = document.createElement("a");
    a.href = href; a.textContent = label;
    statusEl.appendChild(document.createTextNode(" "));
    statusEl.appendChild(a);
  }

  /** Resolves after the next frame has been drawn (or after 120 ms, for a hidden tab where frames never come). */
  const nextPaint = () => new Promise((resolve) => {
    const t = setTimeout(resolve, 120);
    requestAnimationFrame(() => setTimeout(() => { clearTimeout(t); resolve(); }, 0));
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy || leaving) return; // an order is already on its way: a second tap or Enter must not send another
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

    // The COD gate is not re-run here: every quantity, package and state change already ran it (refreshPaymentOptions), which
    // disables the option and picks Pay now, and orderService.ts decides again before pricing and answers with the same sentence.

    // NOT disabled yet: while the human check is still being waited for the button stays live (a second tap is ignored by `busy`).
    // It is disabled only once the order request itself is on its way.
    submitButton.dataset.loading = "true";
    retryBanner.dataset.visible = "false";
    say(statusEl, "Placing your order...", "loading");
    busy = true;
    // Let the browser draw the spinner BEFORE the rest of the tap's work (draft write, signature, check teardown). On a slow phone that
    // work used to run first, so the button looked dead for as long as it took.
    await nextPaint();
    clearTimeout(draftTimer); saveDraft(form, slug);

    // Checkout is conversion-sensitive: no payment method ever waits for the bot check. The order goes out in this tap with a fresh
    // token if the form already holds one (the check ran while the form was filled) and without one otherwise; a token that arrives
    // after the request started is never replayed.
    await attempt(async () => {
      // The same details keep the same key (so Place order again after a cancel resumes the SAME order); any change is a new order.
      // @ts-ignore -- the form here is the order form element looked up by id
      const sig = [...new FormData(form)].filter((f) => !/^(turn|cf-)/.test(f[0])).join("|");
      try { if (sessionStorage.getItem("dds") !== sig) { clearIdempotencyKey(); sessionStorage.setItem("dds", sig); } } catch { /* storage unavailable */ }
      const idempotencyKey = getOrCreateIdempotencyKey();
      const paymentMethod = form.elements["paymentMethod"].value;
      const payload = collectPayload();
      payload.turnstileToken = freshToken();
      payload.checkSignal = checkSignal(); // what really happened with the check, for the evidence tab (a note; the server never trusts it)
      if (!payload.turnstileToken) abandonCheck(); // no token yet: the widget and its timers go before the request, nothing competes with it
      lastAttemptPayload = payload;
      trace("submit-start", payload.turnstileToken ? "token" : "no-token");
      submitButton.disabled = true; // the order is on its way
      await submitWithRetry(payload, idempotencyKey, { statusEl, retryBanner, submitButton });
      // Sent without a token and the order did not go through: the check was taken away (abandonCheck), so the next tap starts a fresh one
      // instead of finding it dead and recording a false "error". (A held token is left alone: it may still be valid for the next try.)
      if (!payload.turnstileToken && !leaving && paymentMethod !== "pay_now") resetTurnstile(); // Pay now never starts the check again
    });
  });

  manualRetryButton.addEventListener("click", async () => {
    if (!lastAttemptPayload) return void retryClose.click(); // back from a payment that was not completed: just close
    manualRetryButton.disabled = true;
    retryBanner.dataset.visible = "false";
    submitButton.disabled = true;
    submitButton.dataset.loading = "true";
    busy = true;
    // The SAME order (same key). Its token may have expired while the customer waited: send a fresh one if there is one, else none.
    await attempt(() => {
      lastAttemptPayload = { ...lastAttemptPayload, turnstileToken: freshToken() };
      trace("submit-start", lastAttemptPayload.turnstileToken ? "retry token" : "retry no-token");
      return submitWithRetry(lastAttemptPayload, getOrCreateIdempotencyKey(), { statusEl, retryBanner, submitButton });
    });
  });

  // Back from a payment that was not completed (cancelled or declined): the form is as it was left, and the modal says so.
  try {
    if (sessionStorage.getItem("dmr")) { sessionStorage.removeItem("dmr"); offerRetry(); }
  } catch { /* storage unavailable: the form is still there */ }

  /**
   * Runs one submission (a tap on Place order, or on Retry) and guarantees the page is usable afterwards, whatever throws:
   * payload preparation, the retry loop or the response handling. The buttons come back, the customer's details stay where
   * they are, lastAttemptPayload and the idempotency key are left alone (so the next tap is the SAME order, never a second one).
   */
  async function attempt(work) {
    try {
      await work();
    } catch (err) {
      report("submit", err, true);
      submitButton.disabled = false;
      submitButton.dataset.loading = "false";
      say(statusEl, "Something went wrong. Your details are kept: tap Place order again.", "error");
    } finally {
      busy = false;
      manualRetryButton.disabled = Date.now() < until;
    }
  }

  // The submit and retry handlers exist: the bundled app now owns the form (the page's guard and preview fallback stand down).
  form.dataset.enhanced = "true";
  markPageReady();
  owned = true;

  function navigateAfterOrder(result) {
    window.location.href = result.checkoutUrl || "/thank-you";
  }

  /** The order is already recorded; never send it again during response handling. */
  function finishOrder(result) {
    leaving = true;
    if (!result.checkoutUrl) clearIdempotencyKey(); // going to pay: the key stays, so a cancel and the same details resume this order (cleared once paid)
    clearTimeout(draftTimer);
    if (!result.checkoutUrl) clearDraft(slug); // going to pay: what was typed stays until the payment is confirmed (a cancel comes back here)
    try { sessionStorage.setItem("skincare_last_order", JSON.stringify({ ...result, page: location.pathname, slug, at: Date.now() })); } catch (e) { /* callback reference remains sufficient */ }
    disposeTurnstile();
    // The next page can take seconds on a weak connection. Until then the customer must SEE that the order is in: the details stay on
    // screen (an emptied form looks like a failed order and gets typed in again, which is a second order), the button says so, and a
    // link is offered if the page is slow. The form is put back to its first-visit state only when the page is really leaving
    // (pagehide runs before the browser snapshots the page for Back), so Back still never returns a mid-flight page.
    submitButton.disabled = true;
    submitButton.dataset.loading = "false";
    submitButton.dataset.placed = "true";
    say(statusEl, "Order received. Opening your confirmation. Please do not reload.", "success");
    const url = result.checkoutUrl || "/thank-you";
    setTimeout(() => { if (leaving) sayWithLink("Order received.", url, "Tap here if the next page does not open"); }, 3500);
    window.addEventListener("pagehide", () => { delete submitButton.dataset.placed; restForm(); }, { once: true });
    navigateAfterOrder(result);
  }

  async function submitWithRetry(payload, idempotencyKey, ui) {
    busy = true;
    try {
      await runSubmit(payload, idempotencyKey, ui);
    } finally {
      busy = false;
    }
  }

  const SLOW_DOWN = "You are sending requests very quickly. Please wait a moment, then tap Try again. Your details are safe and nothing was charged.";
  const inWords = (s) => (s < 90 ? "a minute" : `${Math.ceil(s / 60)} minutes`);

  /** Worth sending again: a dropped connection, a busy service, a plain rate limit. An intentional refusal (ORDER_NOT_ACCEPTED)
   *  and every validation or business-rule answer are final. */
  // Gateway/timeout answers from a weak network or Cloudflare's edge (408, 502, 504, 52x) are as transient as a dropped connection; the
  // same key makes every retry the SAME order. A plain 500 is a server fault: not retried here (the retry button still offers it).
  const isTransient = (err) => !err.status || err.status === 503 || err.status === 408 || err.status === 502 || err.status === 504 || (err.status >= 520 && err.status <= 524)
    || (err.status === 429 && err.code && err.code !== "ORDER_NOT_ACCEPTED" && err.code !== "PAYMENT_RATE_LIMITED");
  // Each try gets a little longer than the one before: a slow 2G reply is allowed to finish, a dead connection is not waited on forever.
  const ATTEMPT_MS = [12000, 16000, 22000];
  /** Resolves when the browser is back online, or after ms (whichever is first). Only used when the browser says it is offline. */
  const backOnline = (ms) => new Promise((resolve) => {
    let t; const done = () => { clearTimeout(t); window.removeEventListener("online", done); resolve(); };
    window.addEventListener("online", done); t = setTimeout(done, ms);
  });

  async function runSubmit(payload, idempotencyKey, ui) {
    let lastErr = null; // why the last attempt failed, so the final message is the true one
    // The browser knows it has no connection at all: say so and send the moment it is back, instead of spending a try on a certain failure.
    if (navigator.onLine === false) {
      say(ui.statusEl, "You are offline. Your order will be sent as soon as you are back online.", "loading");
      await backOnline(30000);
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      let result;
      try {
        result = await createOrder(payload, idempotencyKey, { timeoutMs: ATTEMPT_MS[attempt] });
      } catch (err) {
        lastErr = err;
        if (err.code === "PAYMENT_RATE_LIMITED") return say(ui.statusEl, ""), offerRetry(err.retryAfterSeconds);
        // Cloudflare's own speed limit answers 429 with no code (the request never reached us). Retrying at once would only extend it, so
        // the SAME retry modal says so kindly and counts down. The idempotency key is kept: Try again is the same order.
        if (err.status === 429 && !err.code) return say(ui.statusEl, ""), offerRetry(err.retryAfterSeconds || 10, SLOW_DOWN);
        if (!isTransient(err)) {
          if (payload.turnstileToken || payload.checkSignal === "failed_click") resetTurnstile();
          // A final answer - retrying will not change it. The attempt is over, so the key goes too: the next submit is a new
          // intent. The customer's input is untouched.
          clearIdempotencyKey();
          if (err.fields) {
            for (const field of form.querySelectorAll(".field")) {
              const name = field.dataset.field;
              const message = err.fields[name]?.[0];
              if (message) setFieldError(field, message);
            }
          }
          if (err.code === "ORDER_NOT_ACCEPTED") {
            // The server decided, on purpose. Its own words, how long to wait if it said, and a real link to reach us.
            const wait = err.retryAfterSeconds ? ` Please wait about ${inWords(err.retryAfterSeconds)}.` : "";
            say(ui.statusEl, err.message + wait, "warning", { href: err.contactUrl, label: "Contact us" });
          } else {
            say(ui.statusEl, err.fields && err.message === "Invalid request" ? INVALID_NOTE : (err.message || "Something went wrong."), "error");
          }
          ui.submitButton.disabled = false;
          ui.submitButton.dataset.loading = "false";
          focusFirstInvalid(); // the server named a field: take the customer to it too
          return;
        }
        // Transient: same payload, same key. A server-given wait is respected; a long one is not waited out here.
        if (err.retryAfterSeconds && err.retryAfterSeconds > 10) break; // a wait longer than 10 s is not waited out here
        if (attempt < 2) {
          say(ui.statusEl, "Connection problem. Trying again...", "loading");
          const backoff = [800, 1600, 3200][attempt];
          const pause = Math.max(backoff, (err.retryAfterSeconds || 0) * 1000);
          if (navigator.onLine === false) await backOnline(8000); // no point retrying into nothing: go as soon as the connection is back
          else await new Promise((resolve) => setTimeout(resolve, pause));
        }
        continue;
      }
      sendOrderTiming(result && result.reference, attempt + 1, payload.paymentMethod); // numbers only, silent, once per accepted order
      // A Pay now order that is saved but has no payment page yet: the thank-you page is for a finished (or being-verified) payment,
      // so the customer stays here. Same key kept: Try again can only ever be the SAME order, and the server resumes its checkout.
      if (result.paymentMethod === "pay_now" && !result.checkoutUrl) {
        say(ui.statusEl, "");
        return offerRetry();
      }
      // The order IS recorded. Whatever the page does next must never send it again or leave the customer stuck: a failure in
      // the code below is not a failed order, so it is kept out of the retry loop above.
      try {
        finishOrder(result);
      } catch (err) {
        report("response", err, true);
        leaving = true;
        getOrCreateIdempotencyKey(idempotencyKey); // a second tap, if it ever comes, is the SAME order
        say(ui.statusEl, "Order saved.", "success");
        ui.submitButton.disabled = false;
        ui.submitButton.dataset.loading = "false";
        try { sessionStorage.setItem("skincare_last_order", JSON.stringify(result)); } catch (e2) { /* thank-you falls back */ }
        navigateAfterOrder(result);
      }
      return;
    }
    // Out of automatic tries. The order may or may not have reached the server (the reply could be what was lost), which is why
    // the same key is kept: sending it again can only ever be the SAME order. The customer's input stays exactly as it is.
    say(ui.statusEl, lastErr?.status ? "Our service is busy right now." : "We could not reach the server.", "warning");
    offerRetry();
  }

  /** The "try again" modal: shown over the form, focused so Enter works, and the submit button is free again. */
  function offerRetry(wait = 0, message = "") {
    retryBanner.dataset.visible = "true";
    submitButton.disabled = false;
    submitButton.dataset.loading = "false";
    clearInterval(tick);
    until = Date.now() + wait * 1000;
    const show = () => {
      const s = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      manualRetryButton.disabled = s > 0;
      retryText.textContent = s ? (message ? message + " (" + s + "s)" : "Too many unfinished payments. Try again in " + new Date(s * 1000).toISOString().slice(11, 19) + ".") : retryDefault;
      if (!s) clearInterval(tick);
    };
    show();
    tick = setInterval(show, 1000);
    (manualRetryButton.disabled ? retryClose : manualRetryButton).focus();
  }
  retryBanner.addEventListener("keydown", (e) => { if (e.key === "Escape") retryClose.click(); }); // a dialog closes with Escape
  retryClose.addEventListener("click", () => { clearInterval(tick); retryBanner.dataset.visible = "false"; form.scrollIntoView({ block: "center" }); });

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
