import {
  DOCK_ART_TEXT_PATH, DOCK_ART_PILL_PATH, DOCK_ART_POINTER_PATH, DOCK_PILL_LEN, DOCK_POINTER_LEN, DOCK_PILL_H,
} from './dock-art-data.mjs'

export const DOCK_DEFAULT_TEXT = 'Place your order now'

const POINTER_DROP = DOCK_PILL_H - 418 // the pointer sits under the taller pill (the original pill was 418 units high)

/**
 * The bottom order button's picture (brand file Frame_46.svg). Static look only: a translucent green pill with the words and the curved
 * pointer under it. The moving light along its border (the "vein") is drawn here as hidden strokes; the lazily loaded
 * dockfx script gives them their motion, so nothing animates, and nothing extra is parsed, until that file has arrived.
 * With the default wording the letters are the brand art; a wording written in the admin is drawn live in the same pill.
 * `label` is already HTML-escaped.
 */
export function dockArt(label, isDefaultText) {
  const cy = 1346 + DOCK_PILL_H / 2
  const words = isDefaultText
    ? `<path d="${DOCK_ART_TEXT_PATH}" fill="#fff"/>`
    : `<text x="2710" y="${cy + 66}" text-anchor="middle" font-size="190" font-weight="700" letter-spacing="8" fill="#fff" textLength="2500" lengthAdjust="spacingAndGlyphs" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif">${label}</text>`
  // Two strokes per outline: a hairline neon border that is always there (about 0.5 px, plus a faint wide halo, so the button reads on any
  // background), and two hidden strokes (a bright core and a wide soft glow) that the lazy dockfx file draws round the outline.
  // The hidden ones are visibility:hidden, so without that file nothing but the hairline is ever painted.
  const edge = (id) =>
    `<use href="#${id}" class="bd" fill="none" stroke="url(#dkg)" stroke-width="30" stroke-opacity=".26"/><use href="#${id}" class="bd" fill="none" stroke="url(#dkg)" stroke-width="6"/>`
  const vein = (id, cls, total, w, o) =>
    `<use href="#${id}" class="${cls}" fill="none" stroke="url(#dkg)" stroke-width="${w}" stroke-dasharray="${total} ${total * 2}" stroke-dashoffset="${total}" visibility="hidden" opacity="0" stroke-opacity="${o}"/>`
  const bottom = 1346 + DOCK_PILL_H + POINTER_DROP + 2236 - 1764 + 60 + 24 // pointer tip + its 60-unit nudge + margin
  const vbH = bottom - 1338
  return `<svg class="dock-art" viewBox="978 1338 3465 ${vbH}" aria-hidden="true" focusable="false"><defs><linearGradient id="dkg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff0a0"/><stop offset=".5" stop-color="#ffc83a"/><stop offset="1" stop-color="#f29a00"/></linearGradient><path id="dkp" d="${DOCK_ART_PILL_PATH}"/><path id="dkq" d="${DOCK_ART_POINTER_PATH}"/></defs>`
    + `<g transform="translate(0 ${POINTER_DROP})"><g class="dock-arrow"><use href="#dkq" fill="#084D02" fill-opacity=".88"/>${edge('dkq')}${vein('dkq', 'vq vh', DOCK_POINTER_LEN, 80, '.3')}${vein('dkq', 'vq vt', DOCK_POINTER_LEN, 26, '1')}</g></g>`
    + `<use href="#dkp" fill="#084D02" fill-opacity=".88"/>${edge('dkp')}${vein('dkp', 'vp vh', DOCK_PILL_LEN, 80, '.3')}${vein('dkp', 'vp vt', DOCK_PILL_LEN, 26, '1')}${words}</svg>`
}

/**
 * The biggest percentage off among the product's packages, worked out when the page is built: a bundle of `quantity` units priced below
 * quantity x the single-unit price. Rounded DOWN, so the badge never promises more than the price list gives; 0 when no package saves anything.
 */
export function bestPackageOff(product, productTiers = []) {
  const unit = Number(product?.price)
  let bestBps = 0
  // 0. the product's own quantity discounts ("Buy 2, save 10%" ... "Buy 5+, save 25%"), which the package badges show too. Pages whose savings
  //    live only here (every package one unit, no bundle price cut) used to get no star at all.
  // Only when the product has NO packages: a package prices from its OWN tiers, so product-level ones never reach a packaged order.
  const hasPackages = Array.isArray(product?.packageOptions) && product.packageOptions.length > 0
  if (!hasPackages && Array.isArray(productTiers)) for (const t of productTiers) {
    const bps = Number.isInteger(t?.discountBps) ? t.discountBps : Math.round(Number(t?.discountPercent) * 100)
    if (Number.isInteger(bps) && bps > bestBps && bps <= 9000) bestBps = bps
  }
  if (!Array.isArray(product?.packageOptions)) return Math.floor(bestBps / 10) / 10
  for (const p of product.packageOptions) {
    // 1. the package's own quantity discounts (what the package badges show): whole basis points of 0..9000, as the order form reads them
    const tiers = Array.isArray(p?.discountTiers) ? p.discountTiers : []
    for (const t of tiers) if (Number.isInteger(t?.discountBps) && t.discountBps > bestBps && t.discountBps <= 9000) bestBps = t.discountBps
    if (!Array.isArray(p?.discountTiers) && Number.isInteger(p?.discountPercent) && p.discountPercent * 100 > bestBps && p.discountPercent <= 90) bestBps = p.discountPercent * 100
    // 2. a bundle priced under its items' single-unit price
    const q = Number(p?.quantity), price = Number(p?.price)
    if (unit > 0 && q >= 1 && price > 0) {
      const full = q * unit, bps = Math.min(9000, Math.floor(((full - price) * 10000) / full)) // whole numbers, so 45% is never 44.999...
      if (bps > bestBps) bestBps = bps
    }
  }
  const tenths = Math.floor(bestBps / 10) // rounded DOWN to a tenth of a percent: the badge never promises more than the price list gives
  return tenths / 10 // 27.5 stays 27.5, 45 stays 45
}
