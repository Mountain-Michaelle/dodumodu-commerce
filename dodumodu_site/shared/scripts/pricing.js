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
// A package is a bundle sold for ONE `price` (kobo), holding `quantity` items, with its OWN quantity discounts:
// `discountTiers`, a list of { minQuantity, discountBps } ("from N of this package, so many basis points off";
// 100 bps = 1%, so 27.5% is 2750). The customer chooses one package and how many of it. The total is the SUM for the
// whole quantity: price x count, less the discount of the highest tier not above `count`. Nothing here reads the shared
// tier table, and another package's tiers can never affect this one.
// §8.8: the same arithmetic, in the same order, as discountService on the server (a parity test pins them together).

// How many items one package holds. A package saved before bundles existed has no quantity: one item.
export function bundleQuantity(pkg) {
  return Number.isInteger(pkg.quantity) && pkg.quantity >= 1 ? pkg.quantity : 1;
}

// The valid tiers of a stored package, by quantity. Read defensively and IDENTICALLY to the server: an entry that is not a
// whole quantity of 1..1000 with whole basis points of 0..9000 is ignored, and two entries for one quantity resolve to
// the SMALLER discount. A package saved with one whole `discountPercent` (before tiers) is a single quantity-1 tier.
export function packageTiers(pkg) {
  const byQuantity = new Map();
  const consider = (q, bps) => {
    if (typeof q !== "number" || typeof bps !== "number" || !Number.isInteger(q) || !Number.isInteger(bps)) return;
    if (q < 1 || q > 1000 || bps < 0 || bps > 9000) return;
    byQuantity.set(q, byQuantity.has(q) ? Math.min(byQuantity.get(q), bps) : bps);
  };
  const raw = Array.isArray(pkg.discountTiers) ? pkg.discountTiers : [];
  for (const t of raw) consider(t && t.minQuantity, t && t.discountBps);
  if (!Array.isArray(pkg.discountTiers) && typeof pkg.discountPercent === "number" && Number.isInteger(pkg.discountPercent)) {
    consider(1, pkg.discountPercent * 100);
  }
  return [...byQuantity].map(([minQuantity, discountBps]) => ({ minQuantity, discountBps })).sort((x, y) => x.minQuantity - y.minQuantity);
}

// The discount for `count` of a package: the HIGHEST threshold not above `count`; 0 below the lowest threshold.
export function resolvePackageBps(tiers, count) {
  let bps = 0;
  let at = 0;
  for (const t of tiers) if (t.minQuantity <= count && t.minQuantity >= at) { bps = t.discountBps; at = t.minQuantity; }
  return bps;
}

// subtotal x bps / 10,000, rounded HALF UP to a whole kobo, in integer arithmetic (the server's discountAmountFor).
export function discountAmountFor(subtotal, bps) {
  return Math.floor((subtotal * bps + 5000) / 10000);
}

export function computePackageBreakdown(pkg, count) {
  const subtotal = pkg.price * count;
  const discountBps = resolvePackageBps(packageTiers(pkg), count);
  const discountAmount = discountAmountFor(subtotal, discountBps);
  return { count, subtotal, discountBps, discountAmount, amount: subtotal - discountAmount };
}

// Basis points as a percentage for people: 2000 -> "20", 2750 -> "27.5", 2709 -> "27.09", 2580 -> "25.8".
export function formatBps(bps) {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  // No padStart: it is ES2017, past this site's ES2015 floor, and an older browser would throw here and lose the whole card.
  return frac === 0 ? String(whole) : `${whole}.${(frac < 10 ? "0" : "") + frac}`.replace(/0$/, "");
}
