import { DOCK_ART_TEXT_PATH, DOCK_ART_POINTER_PATH, DOCK_ART_PILL_PATH } from './dock-art-data.mjs'

export const DOCK_DEFAULT_TEXT = 'Place your order now'

/**
 * The bottom order button's picture. With the default wording it shows the brand art exactly (CLICK TO ORDER NOW as drawn letters);
 * when the admin has written their own wording that text is drawn live in the same pill instead, so an edited label is never ignored.
 * `label` is already HTML-escaped. The gold-orange border is 3 CSS px at any width (non-scaling stroke).
 */
export function dockArt(label, isDefaultText) {
  const words = isDefaultText
    ? `<path d="${DOCK_ART_TEXT_PATH}" fill="#fff"/>`
    : `<text x="2710" y="1593" text-anchor="middle" font-size="190" font-weight="700" fill="#fff" textLength="2500" lengthAdjust="spacingAndGlyphs" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif">${label}</text>`
  const stroke = 'stroke="url(#dkg)" stroke-width="3" vector-effect="non-scaling-stroke" fill="#084D02" fill-opacity=".88"'
  return `<svg class="dock-art" viewBox="978 1338 3465 739" aria-hidden="true" focusable="false"><defs><linearGradient id="dkg" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#ffd76a"/><stop offset=".5" stop-color="#f7a21b"/><stop offset="1" stop-color="#e8750a"/></linearGradient></defs><path d="${DOCK_ART_PILL_PATH}" ${stroke}/>${words}<path class="dock-arrow" d="${DOCK_ART_POINTER_PATH}" ${stroke}/></svg>`
}
