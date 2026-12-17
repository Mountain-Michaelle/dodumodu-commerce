// A published article's body (already sanitized twice by the CMS: on save and again on publish) -> the HTML the page serves, plus what the
// page needs to know about it: headings for the contents list, a word count, reading time.
//
// This step only ADDS things to markup that is already known to be safe, and every value it adds is escaped here: heading ids,
// responsive image attributes, and the video blocks (an approved provider's address + OUR OWN thumbnail; no iframe, no third-party
// request, no script: a reader taps through to the video on the provider's site).
import { imageUrl, srcsetFor, DEFAULT_QUALITY } from '../../../dodumodu_site/shared/scripts/imageUrls.js'
import { createHash } from 'node:crypto'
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

function videoBlock(v, ctx, cls = '') {
  if (!v?.thumbKey) return ''
  const opts = { key: v.thumbKey, slot: 'gallery', mode: ctx.imageMode, deliveryBase: ctx.deliveryBase }
  const url = imageUrl({ ...opts, width: 720, quality: DEFAULT_QUALITY.gallery })
  if (!url) return ''
  const size = v.thumbWidth && v.thumbHeight ? ` width="${v.thumbWidth}" height="${v.thumbHeight}"` : ''
  const provider = PROVIDER[v.provider] ?? 'the video site'
  // The thumbnail link is the whole player for a reader without script; blogvideo.js swaps in the real player inside .video-frame
  // (16:9, any width) when it scrolls into view. data-video / data-video-title are what that script reads.
  const caption = `<a class="video-cap" href="${escapeUrl(watchUrl(v))}" rel="noopener noreferrer">Watch: ${escapeHtml(v.title)} <span class="video-on">(opens ${escapeHtml(provider)})</span></a>`
  return `<figure class="video${cls ? ` ${cls}` : ''}" data-video="${v.provider}:${escapeHtmlAttr(v.videoId)}" data-video-title="${escapeHtmlAttr(v.title)}"><div class="video-frame"><a class="video-link" href="${escapeUrl(watchUrl(v))}" rel="noopener noreferrer" aria-label="Play video: ${escapeHtmlAttr(v.title)}"><img src="${escapeUrl(url)}" srcset="${escapeHtmlAttr(srcsetFor(opts))}" sizes="${SIZES}" alt="${escapeHtmlAttr(v.thumbAlt)}"${size} loading="lazy" decoding="async"><span class="video-play" aria-hidden="true"></span></a></div><figcaption class="video-caption">${caption}${v.description ? `<span class="video-desc">${escapeHtml(v.description)}</span>` : ''}</figcaption></figure>`
}

// ---- design layer -------------------------------------------------------------------------------------------------------------------
// The CMS keeps a writer's design as style="" attributes, size/alignment hints (data-w / data-wm / data-al) and one scoped <style> block.
// The pages allow NO inline CSS (their CSP admits one hashed sheet), so here every one of those becomes a class + a rule in that sheet.
// Responsive safety is added here, not left to the writer: nothing is wider than its container, rows wrap, columns stack, floats stop on phones.
const MOBILE = '(max-width: 640px)'
const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag)
  return m ? m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&') : null
}

function ruleFor(tag) {
  const style = attr(tag, 'style')
  const w = attr(tag, 'data-w')
  const wm = attr(tag, 'data-wm')
  const al = attr(tag, 'data-al')
  if (!style && !w && !wm && !al) return null
  const decl = new Map((style ?? '').split(';').map((d) => d.split(/:(.*)/s).slice(0, 2).map((x) => x.trim())).filter(([p, v]) => p && v))
  if (w) decl.set('width', w)
  decl.set('max-width', decl.get('max-width') ?? '100%')
  decl.set('box-sizing', 'border-box')
  if (decl.get('display') === 'flex' || decl.get('display') === 'inline-flex') decl.set('flex-wrap', decl.get('flex-wrap') ?? 'wrap')
  const phone = new Map()
  if (decl.has('grid-template-columns')) phone.set('grid-template-columns', 'minmax(0,1fr)')
  if (decl.has('float')) { phone.set('float', 'none'); phone.set('margin-left', '0'); phone.set('margin-right', '0') }
  if (decl.has('width') && /px$/.test(decl.get('width')) && parseFloat(decl.get('width')) > 320) phone.set('width', '100%')
  if (wm) phone.set('width', wm)
  else if ((al === 'left' || al === 'right') && !decl.has('float')) phone.set('width', '100%')
  const text = (m) => [...m].map(([k, v]) => `${k}:${v}`).join(';')
  return { desktop: text(decl), phone: phone.size ? text(phone) : '', align: al }
}

export function designBody(html) {
  const sheets = []
  html = html.replace(/<style>([\s\S]*?)<\/style>/g, (all, css) => { sheets.push(css); return '' })
  const rules = new Map() // rule text -> class
  const lines = []
  html = html.replace(/<([a-z][a-z0-9]*)\b([^>]*)>/g, (all, name, rest) => {
    // A row of pictures/videos placed side by side: a flex row that wraps (blog.css .fr-row)
    if (name === 'div' && /\sdata-row="1"/.test(rest)) {
      rest = rest.replace(/\sdata-row="1"/, '')
      rest = /\sclass="/.test(rest) ? rest.replace(/\sclass="([^"]*)"/, (m, c) => ` class="${c} fr-row"`) : `${rest} class="fr-row"`
      all = `<${name}${rest}>`
    }
    if (!/\s(?:style|data-w|data-wm|data-al)="/.test(rest)) return all
    const r = ruleFor(rest)
    const key = `${r.desktop}|${r.phone}`
    let cls = rules.get(key)
    if (!cls) {
      cls = `bx${createHash('sha1').update(key).digest('hex').slice(0, 6)}`
      rules.set(key, cls)
      lines.push(`.${cls}{${r.desktop}}`)
      if (r.phone) lines.push(`@media ${MOBILE}{.${cls}{${r.phone}}}`)
    }
    const classes = [cls, r.align ? `fa-${r.align}` : '']
    let out = rest.replace(/\s(?:style|data-w|data-wm|data-al)="[^"]*"/g, '')
    out = /\sclass="/.test(out) ? out.replace(/\sclass="([^"]*)"/, (m, c) => ` class="${c} ${classes.filter(Boolean).join(' ')}"`) : `${out} class="${classes.filter(Boolean).join(' ')}"`
    return `<${name}${out}>`
  })
  return { html, css: [...sheets, ...lines].join('\n') }
}

/**
 * @param snapshot  the published snapshot (bodyHtml, videos, words)
 * @param ctx       { deliveryBase, imageMode }
 */
export function transformBody(snapshot, ctx) {
  const headings = []
  const used = new Set()
  const designed = designBody(snapshot.bodyHtml)
  let html = designed.html

  html = html.replace(/<(h[234])>([\s\S]*?)<\/\1>/g, (all, tag, inner) => {
    const text = plain(inner)
    if (!text) return ''
    const id = headingId(text, used)
    headings.push({ level: Number(tag[1]), id, text })
    return `<${tag} id="${id}">${inner}</${tag}>`
  })
  html = html.replace(/<img\b([^>]*)>/g, (all, attrs) => responsiveImg(attrs, ctx))
  const videos = new Map((snapshot.videos ?? []).map((v) => [`${v.provider}:${v.videoId}`, v]))
  // The marker may already carry the position/size classes designBody gave it: they move onto the video block so it stays where it was put.
  html = html.replace(/<div data-blog-video="([a-z]+:[^"]+)"([^>]*)><\/div>/g, (all, key, rest) => videoBlock(videos.get(key), ctx, /\sclass="([^"]*)"/.exec(rest)?.[1] ?? ''))

  const words = snapshot.words ?? plain(html).split(' ').filter(Boolean).length
  return { html, css: designed.css, headings, words, minutes: readingMinutes(words) }
}
