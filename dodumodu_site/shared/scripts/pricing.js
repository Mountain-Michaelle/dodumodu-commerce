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

// Whole naira print as before (₦15,000); anything with kobo prints them (₦7,499.25). The order is charged in
// exact kobo, so a display that rounded them away would show a total that is not the amount owed.
export function formatNaira(kobo) {
  const whole = Math.round(kobo) % 100 === 0;
  return `₦${(Math.round(kobo) / 100).toLocaleString("en-NG", whole ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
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
// A package is a bundle: `quantity` units sold for ONE bundle `price` (kobo). The customer may tick
// several and choose how many of each. §8.8 again: this is the same arithmetic as
// discountService.computePackageBreakdown on the backend, in the same order and with the same
// rounding. The tier is chosen by TOTAL UNITS and its percent comes off the whole subtotal, so there is
// no per-package discount to disagree with the order-level one.

// How many units one bundle holds. A package saved before bundles existed has no quantity: one unit.
export function bundleQuantity(pkg) {
  return Number.isInteger(pkg.quantity) && pkg.quantity >= 1 ? pkg.quantity : 1;
}

// The ticked packages as priced lines, in the order the admin listed them (never the order they were
// ticked), so the same selection always reads and totals the same. `selection` is a Map of id -> count.
// A package with no price of its own costs the product price, exactly as the server reads it.
export function packageLines(packages, selection, fallbackPrice = 0) {
  const lines = [];
  for (const pkg of packages) {
    const count = selection.get(pkg.id);
    if (!Number.isInteger(count) || count < 1) continue;
    lines.push({
      id: pkg.id, label: pkg.label, quantity: bundleQuantity(pkg), price: pkg.price ?? fallbackPrice, count,
    });
  }
  return lines;
}

export function computePackageBreakdown(lines, tiers) {
  let units = 0;
  let subtotal = 0;
  for (const line of lines) {
    units += line.quantity * line.count;
    subtotal += line.price * line.count;
  }
  const discountPercent = resolveDiscountPercent(units, tiers);
  const discountAmount = Math.round((subtotal * discountPercent) / 100);
  return { units, subtotal, discountPercent, discountAmount, amount: subtotal - discountAmount };
}

// The nearest better tier above the current units: how many more units unlock it, and the percent.
// Bundles mean "one more" may not be possible, so this names the gap rather than assuming +1.
export function unitsToNextTier(units, tiers) {
  const current = resolveDiscountPercent(units, tiers);
  const better = tiers
    .filter((t) => t.minQuantity > units && t.discountPercent > current)
    .sort((a, b) => a.minQuantity - b.minQuantity)[0];
  return better ? { needed: better.minQuantity - units, percent: better.discountPercent } : null;
}
