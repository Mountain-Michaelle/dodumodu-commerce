// The picture a link preview shows (WhatsApp, Facebook, X, Telegram, iMessage, Slack). One place decides it, so the homepage, the blog
// pages and the product pages cannot disagree about what a crawler can read:
//   * an absolute https:// address (crawlers ignore relative ones)
//   * a JPEG or PNG of the usual 1200x630 card shape when the edge can make one (WhatsApp and Facebook are unreliable with WebP/AVIF and
//     skip very large files, which is why the on-page "auto format" URL is not reused here)
//   * its size and type declared, so the app does not have to download it first to lay the card out
import { canTransform } from '../../dodumodu_site/shared/scripts/imageUrls.js'
import { absoluteUrl } from './render-core.mjs'

export const SHARE_WIDTH = 1200
export const SHARE_HEIGHT = 630
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' }
const typeOf = (url) => TYPES[(String(url).split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase()] || ''

/** { url, width, height, type } for one stored image key (or full address), or null when there is nothing usable. */
export function shareImage(key, { deliveryBase = '/media', imageMode = 'transform', siteUrl = '' } = {}) {
  if (typeof key !== 'string' || !key) return null
  const base = String(deliveryBase).replace(/\/+$/, '')
  let url
  let made = false // true when we ask the edge for exactly the card size
  if (/^https?:\/\//i.test(key)) url = key
  else if (key.startsWith('/')) url = key // already resolved against the delivery base
  else if (imageMode === 'derivative') url = `${base}/${key.replace(/\.[^./]+$/, '')}.w${SHARE_WIDTH}${(key.match(/\.[^./]+$/) || [''])[0]}`
  else if (canTransform(deliveryBase)) { url = `${base}/cdn-cgi/image/width=${SHARE_WIDTH},height=${SHARE_HEIGHT},fit=cover,gravity=auto,quality=82,format=jpeg/${key}`; made = true }
  else url = `${base}/${key}`
  url = absoluteUrl(url, siteUrl)
  if (!/^https?:\/\//i.test(url)) return null // no real origin to build an address from: better no image than a broken one
  return { url, width: made ? SHARE_WIDTH : 0, height: made ? SHARE_HEIGHT : 0, type: made ? 'image/jpeg' : typeOf(url) }
}

/** The og:/twitter: image tags for one share image (empty string when there is none). `alt` is escaped by the caller's escape function. */
export function shareImageTags(img, alt, esc) {
  if (!img) return ''
  const out = [`<meta property="og:image" content="${esc(img.url)}">`]
  if (img.url.startsWith('https://')) out.push(`<meta property="og:image:secure_url" content="${esc(img.url)}">`)
  if (img.type) out.push(`<meta property="og:image:type" content="${img.type}">`)
  if (img.width && img.height) out.push(`<meta property="og:image:width" content="${img.width}">`, `<meta property="og:image:height" content="${img.height}">`)
  if (alt) out.push(`<meta property="og:image:alt" content="${esc(alt)}">`)
  out.push(`<meta name="twitter:image" content="${esc(img.url)}">`)
  if (alt) out.push(`<meta name="twitter:image:alt" content="${esc(alt)}">`)
  return out.join('')
}
