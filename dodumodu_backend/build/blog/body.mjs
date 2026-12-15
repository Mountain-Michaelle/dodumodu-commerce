// A published article's body (already sanitized twice by the CMS: on save and again on publish) -> the HTML the page serves, plus what the
// page needs to know about it: headings for the contents list, a word count, reading time.
//
// This step only ADDS things to markup that is already known to be safe, and every value it adds is escaped here: heading ids,
// responsive image attributes, and the video blocks (an approved provider's address + OUR OWN thumbnail; no iframe, no third-party
// request, no script: a reader taps through to the video on the provider's site).
import { imageUrl, srcsetFor, DEFAULT_QUALITY } from '../../../dodumodu_site/shared/scripts/imageUrls.js'
import { escapeHtmlAttr, escapeHtml, escapeUrl } from '../render-core.mjs'

const WORDS_PER_MINUTE = 220
const SIZES = '(max-width: 760px) 100vw, 720px'
export const readingMinutes = (words) => Math.max(1, Math.ceil(words / WORDS_PER_MINUTE))

const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const plain = (html) => decode(html.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()

export function headingId(text, used) {
  const base = text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/g, '') || 'section'
  let id = base
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`
  used.add(id)
  return id
}

/** An <img> from the media library -> the same responsive pipeline as the product pages. */
function responsiveImg(attrs, ctx) {
  const src = /\ssrc="([^"]*)"/.exec(attrs)?.[1] ?? ''
  const alt = /\salt="([^"]*)"/.exec(attrs)?.[1] ?? ''
  const w = /\swidth="(\d+)"/.exec(attrs)?.[1]
  const h = /\sheight="(\d+)"/.exec(attrs)?.[1]
  const size = w && h ? ` width="${w}" height="${h}"` : ''
  const key = decode(src).startsWith('/media/') ? decode(src).slice('/media/'.length) : null
  if (!key) return `<img src="${escapeUrl(decode(src))}" alt="${alt}"${size} loading="lazy" decoding="async">`
  const opts = { key, slot: 'gallery', mode: ctx.imageMode, deliveryBase: ctx.deliveryBase }
  const url = imageUrl({ ...opts, width: 720, quality: DEFAULT_QUALITY.gallery })
  if (!url) return ''
  return `<img src="${escapeUrl(url)}" srcset="${escapeHtmlAttr(srcsetFor(opts))}" sizes="${SIZES}" alt="${alt}"${size} loading="lazy" decoding="async">`
}

const PROVIDER = { youtube: 'YouTube', vimeo: 'Vimeo' }
const watchUrl = (v) => (v.provider === 'youtube' ? `https://www.youtube.com/watch?v=${v.videoId}` : `https://vimeo.com/${v.videoId}`)

function videoBlock(v, ctx) {
  if (!v?.thumbKey) return ''
  const opts = { key: v.thumbKey, slot: 'gallery', mode: ctx.imageMode, deliveryBase: ctx.deliveryBase }
  const url = imageUrl({ ...opts, width: 720, quality: DEFAULT_QUALITY.gallery })
  if (!url) return ''
  const size = v.thumbWidth && v.thumbHeight ? ` width="${v.thumbWidth}" height="${v.thumbHeight}"` : ''
  const provider = PROVIDER[v.provider] ?? 'the video site'
  return `<figure class="video"><a class="video-link" href="${escapeUrl(watchUrl(v))}" rel="noopener noreferrer"><img src="${escapeUrl(url)}" srcset="${escapeHtmlAttr(srcsetFor(opts))}" sizes="${SIZES}" alt="${escapeHtmlAttr(v.thumbAlt)}"${size} loading="lazy" decoding="async"><span class="video-play" aria-hidden="true"></span><span class="video-cap">Watch: ${escapeHtml(v.title)} <span class="video-on">(opens ${escapeHtml(provider)})</span></span></a>${v.description ? `<figcaption>${escapeHtml(v.description)}</figcaption>` : ''}</figure>`
}

/**
 * @param snapshot  the published snapshot (bodyHtml, videos, words)
 * @param ctx       { deliveryBase, imageMode }
 */
export function transformBody(snapshot, ctx) {
  const headings = []
  const used = new Set()
  let html = snapshot.bodyHtml

  html = html.replace(/<(h[234])>([\s\S]*?)<\/\1>/g, (all, tag, inner) => {
    const text = plain(inner)
    if (!text) return ''
    const id = headingId(text, used)
    headings.push({ level: Number(tag[1]), id, text })
    return `<${tag} id="${id}">${inner}</${tag}>`
  })
  html = html.replace(/<img\b([^>]*)>/g, (all, attrs) => responsiveImg(attrs, ctx))
  const videos = new Map((snapshot.videos ?? []).map((v) => [`${v.provider}:${v.videoId}`, v]))
  html = html.replace(/<div data-blog-video="([a-z]+:[^"]+)"><\/div>/g, (all, key) => videoBlock(videos.get(key), ctx))

  const words = snapshot.words ?? plain(html).split(' ').filter(Boolean).length
  return { html, headings, words, minutes: readingMinutes(words) }
}
