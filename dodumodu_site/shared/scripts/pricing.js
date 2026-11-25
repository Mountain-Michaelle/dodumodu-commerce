// Pure functions only. No DOM, no fetch() — render.js and orchestrate.js use
// these; this file never touches window/document. §8.8: this must produce
// IDENTICAL numbers to discountService.ts for the same inputs — if it ever
// disagrees, that's a bug in one of the two formulas, not something to
// reconcile around client-side.

// The one tier a quantity actually lands in (highest minQuantity that is not
// above the quantity). Returns the whole tier, not just the percent, so the UI
// can show the admin-configured label next to the discounted price.
export function resolveDiscountTier(quantity, tiers) {
  const applicable = tiers
    .filter((t) => t.minQuantity <= quantity)
    .sort((a, b) => b.minQuantity - a.minQuantity);
  return applicable[0] ?? null;
}

export function resolveDiscountPercent(quantity, tiers) {
  return resolveDiscountTier(quantity, tiers)?.discountPercent ?? 0;
}

export function computePriceBreakdown(unitPrice, quantity, tiers) {
  const subtotal = unitPrice * quantity;
  const discountPercent = resolveDiscountPercent(quantity, tiers);
  const discountAmount = Math.round((subtotal * discountPercent) / 100);
  const amount = subtotal - discountAmount;
  return { unitPrice, quantity, subtotal, discountPercent, discountAmount, amount };
}

// Grouped by hand, not toLocaleString("en-NG"): the first Intl call loads the device's locale data (measured ~12 ms on a
// laptop, ~70 ms on a 6x-throttled CPU, right in the page's first render), and a WebView without en-NG data would print an
// ungrouped "₦1500000". For whole naira the two produce the same text; this one is identical on every device.
export function formatNaira(kobo) {
  return `₦${String(Math.round(kobo / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
}

// Built from the tiers themselves (labels come straight from admin config),
// so the percentages shown can never drift from what's actually configured.
export function formatTierSummary(tiers) {
  return tiers
    .filter((t) => t.discountPercent > 0 && t.label)
    .sort((a, b) => a.minQuantity - b.minQuantity)
    .map((t) => t.label)
    .join(" · ");
}

// Returns a short nudge string when increasing quantity by exactly one would
// cross into a better tier, or null otherwise.
export function getNextTierNudge(quantity, tiers) {
  const currentPercent = resolveDiscountPercent(quantity, tiers);
  const nextPercent = resolveDiscountPercent(quantity + 1, tiers);
  if (nextPercent <= currentPercent) return null;

  const nextTier = tiers
    .filter((t) => t.minQuantity === quantity + 1)
    .sort((a, b) => b.discountPercent - a.discountPercent)[0];
  if (!nextTier) return null;

  return `Add 1 more to unlock ${nextTier.discountPercent}% off`;
}

// ---- Packages -------------------------------------------------------------
// A package is a bundle sold for ONE `price` (kobo), holding `quantity` items, with its OWN `discountPercent` set by
// the admin when the package was created. The customer chooses one and how many of it. The total is the SUM for the
// whole quantity: price x count, with the package's percent taken off that. Nothing here reads the tier table: the
// same percent applies at any quantity, and choosing another package changes it.
// §8.8: the same arithmetic as discountService.computePackageBreakdown on the server.

// How many items one package holds. A package saved before bundles existed has no quantity: one item.
export function bundleQuantity(pkg) {
  return Number.isInteger(pkg.quantity) && pkg.quantity >= 1 ? pkg.quantity : 1;
}

// A package saved before discounts existed has none. Anything outside 0-100 is treated as none rather than trusted.
export function packageDiscount(pkg) {
  return Number.isInteger(pkg.discountPercent) && pkg.discountPercent >= 0 && pkg.discountPercent <= 100 ? pkg.discountPercent : 0;
}

export function computePackageBreakdown(pkg, count) {
  const subtotal = pkg.price * count;
  const discountPercent = packageDiscount(pkg);
  const discountAmount = Math.round((subtotal * discountPercent) / 100);
  return { count, subtotal, discountPercent, discountAmount, amount: subtotal - discountAmount };
}
