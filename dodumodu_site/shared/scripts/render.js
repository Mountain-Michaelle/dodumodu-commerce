// DOM building only. No fetch() here — orchestrate.js hands this file data,
// this file turns it into elements. pricing.js supplies the numbers; this
// file only lays them out.
import {
  computePriceBreakdown, computePackageBreakdown, packageTiers, resolvePackageBps, discountAmountFor, formatBps, formatNaira, getNextTierNudge, resolveDiscountTier,
} from "./pricing.js";
import { deliveryLabel } from "./deliveryOptions.js";
import { srcsetFor, imageUrl, DEFAULT_SIZES, DEFAULT_QUALITY, DEFAULT_WIDTHS, intrinsicWidthFor } from "./imageUrls.js";

/**
 * The product carousel.
 *
 * Fast: the server prints the first photo as a real <img> (src + srcset + preload) and puts the
 * whole gallery in data-gallery on #carousel, so this runs immediately with no API round trip.
 * Every photo is requested through the image delivery base at the widths in `srcset`, so the
 * browser only downloads what it will display; photos after the first load natively (lazy).
 *
 * Layout: the track scrolls, the controls do not. Arrows used to live inside the scrolling track,
 * so they slid away with the first swipe. They now sit in a fixed bar below it: < dots >.
 *
 * images: [{ key, altText }] where key is an R2 key or an absolute URL. No images: the markup the
 * server printed is left alone.
 */
const ARROW = {
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M9 5l7 7-7 7"/></svg>',
};

// Photos other than the first are printed HELD (data-src / data-srcset): fetched with the hero they shared a slow connection with it and
// delayed the largest paint, with no benefit (none is on screen). They are released as soon as the hero has loaded, or on the first
// touch / scroll / key, or after 4 s whichever comes first, so a slow hero never leaves the rest blank for long.
export function releaseHeldImages(doc) {
  doc = doc || document;
  const held = Array.prototype.slice.call(doc.querySelectorAll("img[data-src]"));
  if (!held.length) return;
  let done = false;
  const go = () => {
    if (done) return;
    done = true;
    for (const im of held) {
      // An AVIF <source> printed beside a held photo is held too (data-srcset); it is released first, so the browser picks once.
      const pic = im.parentNode;
      if (pic && pic.tagName === "PICTURE") {
        for (const so of Array.prototype.slice.call(pic.querySelectorAll("source[data-srcset]"))) {
          so.srcset = so.getAttribute("data-srcset");
          so.removeAttribute("data-srcset");
        }
      }
      const set = im.getAttribute("data-srcset");
      if (set) im.srcset = set;
      im.src = im.getAttribute("data-src");
      im.removeAttribute("data-src");
      im.removeAttribute("data-srcset");
    }
  };
  const hero = doc.querySelector(".carousel img");
  if (!hero || hero.complete) setTimeout(go, 0);
  else { hero.addEventListener("load", go, { once: true }); hero.addEventListener("error", go, { once: true }); }
  setTimeout(go, 4000);
  for (const ev of ["pointerdown", "touchstart", "scroll", "keydown"]) window.addEventListener(ev, go, { once: true, passive: true });
}

export function renderCarousel(container, images, options = {}) {
  const list = (images || []).filter((img) => img && (img.key || img.url));
  // A published page already printed the finished track (build/render-core.mjs): the slides in the page are the ones that
  // are painted and decoded, so they are KEPT and only wired up. Rebuilding them is what blanked the hero on slow phones.
  const printed = container.querySelector(".carousel");
  if (!printed && !list.length) return;
  if (!printed) container.innerHTML = "";

  const { widths, mode, deliveryBase } = options;
  const quality = options.quality || DEFAULT_QUALITY;
  const slot = "gallery";
  const srcWidth = (widths && widths[slot] ? widths[slot] : DEFAULT_WIDTHS[slot]);
  const mid = srcWidth[Math.min(1, srcWidth.length - 1)];
  const side = intrinsicWidthFor(slot, widths);

  const wrap = printed ? printed.parentNode : document.createElement("div");
  wrap.className = "carousel-wrap";
  const track = printed || document.createElement("div");
  if (!printed) {
    track.className = "carousel";
    track.setAttribute("role", "region");
    track.setAttribute("aria-roledescription", "carousel");
    track.setAttribute("aria-label", "Product photos");
    track.tabIndex = 0; // a sideways-scrolling region must be reachable and scrollable from the keyboard
  }

  const nav = document.createElement("div");
  nav.className = "carousel-nav";
  const dotsWrap = document.createElement("div");
  dotsWrap.className = "carousel-dots";

  const mkArrow = (dir, label) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `carousel-arrow carousel-arrow--${dir}`;
    b.setAttribute("aria-label", label);
    b.innerHTML = ARROW[dir];
    return b;
  };
  const prevBtn = mkArrow("prev", "Previous photo");
  const nextBtn = mkArrow("next", "Next photo");

  let currentIndex = 0;
  let timer = null;
  const AUTOPLAY_MS = 5000;

  const slides = printed ? [...track.children] : list.map((img) => {
    const key = img.key || img.url;
    const slide = document.createElement("div");
    slide.className = "carousel-slide";
    const el = document.createElement("img");
    el.alt = img.altText || "";
    el.width = side;
    el.height = side;
    el.decoding = "async";
    el.src = imageUrl({ key, width: mid, quality: quality[slot], mode, deliveryBase });
    const srcset = srcsetFor({ key, slot, widths, quality, mode, deliveryBase });
    if (srcset) { el.srcset = srcset; el.sizes = DEFAULT_SIZES[slot]; }
    if (track.children.length === 0) { el.fetchPriority = "high"; el.loading = "eager"; } else { el.loading = "lazy"; }
    slide.append(el);
    track.append(slide);
    return slide;
  });
  slides.forEach((_, i) => {
    const dot = document.createElement("button");
    dot.type = "button";
    dot.className = "carousel-dot";
    dot.setAttribute("aria-label", `Go to photo ${i + 1}`);
    dot.addEventListener("click", () => goTo(i, true));
    dotsWrap.append(dot);
  });
  list.length = slides.length; // one count for everything below, whether the slides were printed or built

  nav.append(prevBtn, dotsWrap, nextBtn);
  if (!printed) wrap.append(track);
  if (slides.length > 1) wrap.append(nav);
  if (!printed) container.append(wrap);

  function paint() {
    [...dotsWrap.children].forEach((d, i) => { d.dataset.active = i === currentIndex ? "true" : "false"; });
    prevBtn.disabled = currentIndex === 0;
    nextBtn.disabled = currentIndex === list.length - 1;
  }

  function goTo(i, byUser) {
    if (byUser) stopAutoplay(true);
    const target = Math.min(Math.max(i, 0), list.length - 1);
    track.scrollTo({ left: slides[target].offsetLeft, behavior: "smooth" });
    currentIndex = target;
    paint();
  }

  prevBtn.addEventListener("click", () => goTo(currentIndex - 1, true));
  nextBtn.addEventListener("click", () => goTo(currentIndex + 1, true));

  // The nearest slide to the scroll position wins, so swipes, arrows and dots all agree.
  track.addEventListener("scroll", () => {
    // One division, not a layout read per slide on every scroll frame.
    const stride = slides.length > 1 ? slides[1].offsetLeft - slides[0].offsetLeft : 1;
    const best = Math.min(slides.length - 1, Math.max(0, Math.round(track.scrollLeft / (stride || 1))));
    if (best !== currentIndex) { currentIndex = best; paint(); }
  }, { passive: true });

  // Autoplay is a courtesy, not a trap: it stops for good on the first touch, click or hover.
  // A visitor who asked their device for less motion never gets slides that move by themselves.
  const calmDevice = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  let autoplayOn = list.length > 1 && !calmDevice;
  function stopAutoplay(forever) {
    if (timer) { clearTimeout(timer); timer = null; }
    if (forever) autoplayOn = false;
  }
  function startAutoplay() {
    if (!autoplayOn || timer) return;
    timer = setTimeout(() => {
      timer = null;
      goTo(currentIndex === list.length - 1 ? 0 : currentIndex + 1, false);
      startAutoplay();
    }, AUTOPLAY_MS);
  }
  for (const ev of ["pointerdown", "touchstart", "mouseenter", "focusin"]) {
    track.addEventListener(ev, () => stopAutoplay(true), { passive: true });
  }
  document.addEventListener("visibilitychange", () => (document.hidden ? stopAutoplay(false) : startAutoplay()));

  // The slides only auto-advance while the carousel is on screen. Left running while the customer reads further down, the
  // timer kept scrolling, decoding and repainting an invisible track every few seconds - on a small Android phone that
  // is what left the hero stale or blank when they scrolled back up.
  if (typeof IntersectionObserver === "function") {
    new IntersectionObserver((entries) => {
      for (const e of entries) (e.isIntersecting ? startAutoplay() : stopAutoplay(false));
    }).observe(track);
  } else {
    startAutoplay();
  }
  paint();
}

export function renderTestimonials(container, testimonials) {
  if (!testimonials.length) return;
  container.innerHTML = "";
  const list = document.createElement("div");
  list.className = "testimonials-list";

  for (const t of testimonials) {
    const card = document.createElement("div");
    const title = escapeHtml(t.title);
    const text = `<div class="testimonial-body"><p class="testimonial-title">${title}</p><p class="testimonial-description">${escapeHtml(t.description)}</p></div>`;
    // Same shapes build-time rendering prints (build/render-core.mjs): big photo or initial tile. (WhatsApp screenshots are
    // their own section there; this runtime fallback is for pages built without testimonials, so it skips them.)
    if (t.kind === "whatsapp") continue;
    if (t.url) {
      card.className = "testimonial-card has-photo";
      card.innerHTML = `<img class="testimonial-image" src="${t.url}" alt="" loading="lazy" decoding="async" width="480" height="600">${text}`;
    } else {
      card.className = "testimonial-card";
      card.innerHTML = `<span class="testimonial-avatar" aria-hidden="true">${escapeHtml((t.title || "?").trim().charAt(0).toUpperCase())}</span>${text}`;
    }
    list.appendChild(card);
  }
  container.appendChild(list);
}

export function renderDeliveryOptions(selectEl, options) {
  selectEl.innerHTML = options.map((opt) => `<option value="${opt}">${deliveryLabel(opt)}</option>`).join("");
}

// ---- Package list -----------------------------------------------------------
// One radio per package: the dot, the name (with the discount it earns), and the price LAST. Nothing is chosen until the
// customer chooses, so the form's own "Choose a package" check and its focus-the-first-problem behaviour apply
// unchanged. The input is a real radio (keyboard, screen reader, form value); the dot beside it is what is drawn. Names
// are free text from the admin, so they are escaped here and wrap in CSS instead of pushing the price off the card.
//
// Each card shows what ONE of that package costs at the quantity currently chosen: the original price crossed out beside
// the discounted one, but ONLY when that package's tier for that quantity actually takes something off. syncPackagePrices
// repaints every card from the one quantity, in place, so the cards can never disagree with the price card below.
function packageOffer(pkg, count, fallbackPrice) {
  const price = pkg.price ?? fallbackPrice;
  const bps = resolvePackageBps(packageTiers(pkg), count);
  const off = discountAmountFor(price, bps);
  return { price, bps, now: price - off, discounted: bps > 0 && off > 0 };
}

// The nearest tier ABOVE the current quantity that really takes something off this package's price (same rounding as the
// charge: a discount of under one kobo is no discount), or null. Drawn from the same tiers the server prices an order from.
function nextDiscount(pkg, count, price) {
  for (const t of packageTiers(pkg)) {
    if (t.minQuantity > count && t.discountBps > 0 && discountAmountFor(price, t.discountBps) > 0) return t;
  }
  return null;
}

// Does any package of this product take something off at some quantity? Decides whether the cards (and the line under the
// quantity box) reserve room for a badge and a crossed-out price: reserved up front, so choosing a package or raising the
// quantity fills space that is already there and nothing below the cards moves. A product with no discounts reserves nothing.
export function packagesHaveOffers(packages, fallbackPrice = 0) {
  return packages.some((pkg) => nextDiscount(pkg, 0, pkg.price ?? fallbackPrice) !== null);
}

// One short line about money, from the chosen package's OWN tiers and the same arithmetic the server charges:
//   saving now + a higher tier   "You saved ₦5,000 · add 1 more to save ₦12,000"
//   saving now, top tier         "You saved ₦12,000"
//   nothing yet, a tier above    "Add 1 more to save ₦5,000"
// Both amounts are the TOTAL saving on the whole order at that quantity. "" when there is nothing to say.
export function packageNudge(pkg, count, fallbackPrice = 0) {
  if (!pkg) return "";
  const base = { price: pkg.price ?? fallbackPrice, discountTiers: pkg.discountTiers, discountPercent: pkg.discountPercent };
  const saved = computePackageBreakdown(base, count).discountAmount;
  const next = nextDiscount(pkg, count, base.price);
  const more = next ? `add ${next.minQuantity - count} more to save ${formatNaira(computePackageBreakdown(base, next.minQuantity).discountAmount)}` : "";
  if (saved > 0) return `You saved ${formatNaira(saved)}${more ? ` · ${more}` : ""}`;
  return more ? more.charAt(0).toUpperCase() + more.slice(1) : "";
}

export function syncPackagePrices(container, packages, count, fallbackPrice = 0) {
  const cards = container ? container.querySelectorAll(".package-option") : [];
  packages.forEach((pkg, i) => {
    const card = cards[i];
    if (!card) return;
    const offer = packageOffer(pkg, count, fallbackPrice);
    card.querySelector(".package-price").innerHTML = offer.discounted
      ? `<s class="package-was">${formatNaira(offer.price)}</s><span class="package-now">${formatNaira(offer.now)}</span>`
      : formatNaira(offer.price);
    // Always say what this package earns: the discount it has NOW, or, when it has none yet, the next one it unlocks
    // ("Buy 2, save 25%"), so the saving is visible at first glance instead of only after the quantity is changed.
    const next = offer.discounted ? null : nextDiscount(pkg, count, offer.price);
    card.querySelector(".package-badge-slot").innerHTML = offer.discounted
      ? `<span class="package-badge">${formatBps(offer.bps)}% off</span>`
      : next ? `<span class="package-badge package-badge--next">Buy ${next.minQuantity}, save ${formatBps(next.discountBps)}%</span>` : "";
  });
}

export function renderPackageSelector(container, fieldEl, packages, fallbackPrice = 0, count = 1) {
  if (!container || !fieldEl) return;
  fieldEl.classList.toggle("field--hidden", packages.length === 0);
  container.classList.toggle("has-offers", packagesHaveOffers(packages, fallbackPrice));
  // The radio comes BEFORE its label (a sibling, tied by id), not inside it: "the chosen card" is then `input:checked + label`,
  // a selector every browser has had for fifteen years. Styling the card from the radio inside it needs :has(), which an
  // older Android browser ignores, so the dot would light up but the card around it would not.
  container.innerHTML = packages.map((pkg, i) => `
    <input class="package-radio" type="radio" name="packageId" id="package-${i}" value="${escapeHtml(pkg.id)}">
    <label class="package-option${pkg.badge ? " package-option--marked" : ""}" for="package-${i}">${pkg.badge ? `<span class="package-ribbon">${escapeHtml(pkg.badge)}</span>` : ""}
      <span class="package-dot" aria-hidden="true"></span>
      <span class="package-text">
        <span class="package-name">${escapeHtml(pkg.label)}</span>
        <span class="package-badge-slot"></span>
      </span>
      <span class="package-price"></span>
    </label>`).join("");
  syncPackagePrices(container, packages, count, fallbackPrice);
}

export function renderQuantityStepper(container, quantity, maxOrderQuantity, onChange) {
  container.dataset.enhanced = "true";
  const minusBtn = container.querySelector(".quantity-stepper-btn[data-action='decrement']");
  const plusBtn = container.querySelector(".quantity-stepper-btn[data-action='increment']");
  const input = container.querySelector("input[name='quantity']");

  input.max = maxOrderQuantity;
  input.value = quantity;
  minusBtn.disabled = quantity <= 1;
  plusBtn.disabled = quantity >= maxOrderQuantity;

  minusBtn.onclick = () => onChange(Math.max(1, quantity - 1));
  plusBtn.onclick = () => onChange(Math.min(maxOrderQuantity, quantity + 1));
  input.oninput = () => {
    const parsed = parseInt(input.value, 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= maxOrderQuantity) onChange(parsed);
  };
  input.onblur = () => {
    const parsed = parseInt(input.value, 10);
    const clamped = Number.isInteger(parsed) ? Math.min(maxOrderQuantity, Math.max(1, parsed)) : 1;
    if (clamped !== quantity) onChange(clamped);
  };
}

// The card the customer reads their price in. Its Total is the sum for the WHOLE quantity, after the discount: the
// rows above it show how that sum is reached. For a package (`pkg`: label, price, discountPercent): the package and
// what the quantity comes to, the quantity, THAT PACKAGE'S discount, then the unit price as a calculation, then the
// saving as a badge. Without packages: unit price x quantity with the quantity ladder (every discount, the one in
// force marked, and what one more would unlock), as before.
export function renderPriceBreakdown(container, unitPrice, quantity, tiers, pkg = null, reserve = false) {
  if (!container) return null;
  const breakdown = pkg ? computePackageBreakdown(pkg, quantity) : computePriceBreakdown(unitPrice, quantity, tiers);
  // A discount counts only if it takes at least one kobo off: no crossed-out price, row or badge for a discount of nothing.
  const discounted = pkg ? breakdown.discountAmount > 0 : breakdown.discountPercent > 0;
  const percentText = pkg ? formatBps(breakdown.discountBps) : String(breakdown.discountPercent);
  const units = quantity;
  const row = (label, value) => `<div class="price-breakdown-row"><span>${label}</span><span>${value}</span></div>`;

  const rows = pkg
    ? [
      `<div class="price-breakdown-row"><span class="package-line-name">${escapeHtml(pkg.label)}${quantity > 1 ? ` &times; ${quantity}` : ""}</span>` +
        `<span class="package-line-amount">${formatNaira(breakdown.subtotal)}</span></div>`,
      row("Quantity", units),
    ]
    : [row("Unit price", formatNaira(breakdown.unitPrice)), row("Quantity", units), row("Subtotal", formatNaira(breakdown.subtotal))];

  if (discounted) {
    rows.push(`
      <div class="price-breakdown-row price-breakdown-discount">
        <span>Discount (${percentText}%)</span>
        <span>&minus;${formatNaira(breakdown.discountAmount)}</span>
      </div>`);
  }

  if (pkg) rows.push(row("Unit price", `${formatNaira(pkg.price)} &times; ${quantity}`));

  // A package's Total shows what it would have been beside what it is, whenever a discount applies at this quantity.
  const totalText = pkg && discounted
    ? `<span class="price-total"><s class="price-was">${formatNaira(breakdown.subtotal)}</s><span class="price-now">${formatNaira(breakdown.amount)}</span></span>`
    : `<span>${formatNaira(breakdown.amount)}</span>`;
  rows.push(`
    <div class="price-breakdown-row" data-emphasis="true">
      <span>Total</span>${totalText}
    </div>`);

  // Appears the moment a discount tier applies.
  if (discounted) {
    rows.push(`<span class="price-breakdown-badge">${percentText}% off &middot; save ${formatNaira(breakdown.discountAmount)}</span>`);
  }

  // The two lines a discount adds (its row above and the savings badge) are held in place, empty and hidden, while a package's
  // product has discounts but this quantity has none yet: the card keeps its height, so the form under it does not jump
  // when the quantity reaches a tier and does not jump back when it drops.
  if (pkg && reserve && !discounted) {
    rows.push(`<div class="price-breakdown-row price-breakdown-hold" aria-hidden="true"><span>&nbsp;</span><span>&nbsp;</span></div>`);
    rows.push(`<span class="price-breakdown-hold price-breakdown-hold--badge" aria-hidden="true">&nbsp;</span>`);
  }

  // A package carries its own discount, so there is no quantity ladder to climb or to list.
  const nudge = pkg ? null : getNextTierNudge(units, tiers);
  if (nudge) {
    rows.push(`<div class="tier-nudge"><svg class="icon"><use href="#icon-check"></use></svg> ${escapeHtml(nudge)}</div>`);
  }

  const labelledTiers = (pkg ? [] : tiers)
    .filter((t) => t.discountPercent > 0 && t.label)
    .sort((a, b) => a.minQuantity - b.minQuantity);
  if (labelledTiers.length) {
    const activeTier = breakdown.discountPercent > 0 ? resolveDiscountTier(units, tiers) : null;
    rows.push(`<span class="price-breakdown-ladder-title">Every discount</span>`);
    rows.push(`
      <ul class="price-breakdown-ladder">
        ${labelledTiers.map((t) => {
          const isActive = t === activeTier;
          return `<li class="price-breakdown-tier" data-active="${isActive}"${isActive ? ' aria-current="true"' : ""}>` +
            `<span>${escapeHtml(t.label)}</span><span>${t.discountPercent}%</span></li>`;
        }).join("")}
      </ul>`);
  }

  container.innerHTML = rows.join("");
  return breakdown;
}

let errorIds = 0;
/**
 * Marks a field as needing attention, for everyone: the red mark and the message (sighted), and aria-invalid plus aria-describedby
 * pointing at the message (screen readers read the problem when focus lands on the field, which focusFirstInvalid does).
 */
export function setFieldError(fieldEl, message) {
  fieldEl.dataset.invalid = message ? "true" : "false";
  const errorEl = fieldEl.querySelector(".field-error");
  if (errorEl) errorEl.textContent = message || "";
  if (!errorEl) return;
  if (!errorEl.id) errorEl.id = `err-${fieldEl.dataset.field || "f"}-${++errorIds}`;
  const controls = fieldEl.querySelectorAll('input:not([type=hidden]), select, textarea, fieldset, [role="radiogroup"]');
  for (const c of controls) {
    const ids = (c.getAttribute("aria-describedby") || "").split(/\s+/).filter((x) => x && x !== errorEl.id);
    if (message) ids.push(errorEl.id);
    if (ids.length) c.setAttribute("aria-describedby", ids.join(" ")); else c.removeAttribute("aria-describedby");
    // aria-invalid belongs on the controls that support it, not on a fieldset.
    if (c.tagName !== "FIELDSET") { if (message) c.setAttribute("aria-invalid", "true"); else c.removeAttribute("aria-invalid"); }
  }
}

export function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}