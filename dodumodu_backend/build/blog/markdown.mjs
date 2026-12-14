// Markdown -> the HTML of one article body, plus what the page needs to know about it (headings for the contents list, word count).
//
// Safety: raw HTML in a post is NOT rendered (it is shown as text), so a post can never carry a script, an iframe or a style
// attribute; that is what lets every blog page run under a CSP with no script and one hashed stylesheet. Links keep only safe schemes
// (markdown-it already refuses javascript:, vbscript:, data: and file:). Images must come from the media library (media:KEY) or an
// https:// address, and must say what they show.
//
// Writer conveniences that need no HTML:
//   [text](product:glow-serum)              a link to a product page (checked against the published products)
//   ![alt](media:uploads/abc.jpg)           an uploaded image, served through the same responsive image pipeline as the product pages
//   ![alt](media:uploads/abc.jpg "1200x800") its size, so the page does not jump while it loads
//   ![alt](media:uploads/abc.jpg "1200x800 | A caption")   the same, with a visible caption
import MarkdownIt from 'markdown-it'
import { imageUrl, srcsetFor, DEFAULT_QUALITY } from '../../../dodumodu_site/shared/scripts/imageUrls.js'
import { escapeHtmlAttr, escapeHtml, escapeUrl } from '../render-core.mjs'
import { slugify } from './frontmatter.mjs'

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const MEDIA_KEY = /^[A-Za-z0-9][A-Za-z0-9/_.\-]*$/
const SIZES = '(max-width: 760px) 100vw, 720px'
const WORDS_PER_MINUTE = 220

const RAW_HTML = /<\/?(?:p|div|span|br|img|a|h[1-6]|ul|ol|li|table|tr|td|th|strong|em|b|i|script|style|iframe|figure|center|font)\b[^>]*>/i

/** Text of the article for counting and for the lint that spots pasted HTML: code is removed first. */
const withoutCode = (md) => md.replace(/```[\s\S]*?```/g, ' ').replace(/~~~[\s\S]*?~~~/g, ' ').replace(/`[^`\n]*`/g, ' ')

export const readingMinutes = (words) => Math.max(1, Math.ceil(words / WORDS_PER_MINUTE))

/**
 * @param body  the markdown
 * @param ctx   { file, deliveryBase, imageMode, productSlugs?: Set<string>, postSlugs?: Set<string> }
 */
export function renderMarkdown(body, ctx) {
  const errors = []
  const warnings = []
  const headings = []
  const err = (m) => errors.push(`${ctx.file}: ${m}`)
  const warn = (m) => warnings.push(`${ctx.file}: ${m}`)

  if (RAW_HTML.test(withoutCode(body))) warn('body: raw HTML tags are not rendered (they are shown as text). Use markdown: **bold**, [link](url), ## heading. Pasting from Word or WordPress? Paste as plain text first.')

  const md = new MarkdownIt({ html: false, linkify: true, typographer: false, breaks: false })

  // ---- headings: ids for the contents list and for deep links; no H1 (the post title is the page's H1) ----
  md.core.ruler.push('blog_headings', (state) => {
    const used = new Map()
    const tokens = state.tokens
    for (let i = 0; i < tokens.length; i += 1) {
      const t = tokens[i]
      if (t.type === 'heading_open') {
        const level = Number(t.tag.slice(1))
        const text = (tokens[i + 1].children ?? []).filter((c) => c.type === 'text' || c.type === 'code_inline').map((c) => c.content).join('').trim()
        if (level === 1) err(`body: "# ${text}" is a level-1 heading. The title is already the page's H1: start sections at "## ".`)
        let id = slugify(text) || 'section'
        const n = used.get(id) ?? 0
        used.set(id, n + 1)
        if (n) id = `${id}-${n + 1}`
        t.attrSet('id', id)
        headings.push({ level, id, text })
      }
      // A paragraph that holds nothing but one image is that image (a <figure> cannot sit inside a <p>).
      if (t.type === 'paragraph_open' && tokens[i + 1]?.children?.length === 1 && tokens[i + 1].children[0].type === 'image') {
        t.hidden = true
        tokens[i + 2].hidden = true
      }
    }
  })

  // ---- links ----
  const renderLinkOpen = md.renderer.rules.link_open ?? ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options))
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const t = tokens[idx]
    let href = t.attrGet('href') ?? ''
    if (/^product:/i.test(href)) {
      const slug = href.slice(href.indexOf(':') + 1).replace(/\/+$/, '')
      if (!SLUG.test(slug)) err(`link "${href}": a product link is product:<slug>, for example product:glow-serum.`)
      else {
        if (ctx.productSlugs && ctx.productSlugs.size && !ctx.productSlugs.has(slug)) warn(`link to product "${slug}": no published product has that slug (it will be a dead link until one does).`)
        href = `/${slug}/`
      }
      t.attrSet('href', href)
    } else if (/^media:/i.test(href)) {
      err(`link "${href}": media: is for images ( ![alt](media:...) ), not for links.`)
    } else if (/^https?:\/\//i.test(href)) {
      t.attrSet('rel', 'noopener')
    } else if (ctx.postSlugs && /^\/blog\/[a-z0-9-]+\/?(?:#.*)?$/.test(href)) {
      const slug = href.split('/')[2]
      if (!ctx.postSlugs.has(slug)) warn(`link to ${href}: there is no published post with that address.`)
    }
    return renderLinkOpen(tokens, idx, options, env, self)
  }

  // ---- images ----
  md.renderer.rules.image = (tokens, idx) => {
    const t = tokens[idx]
    const src = t.attrGet('src') ?? ''
    const alt = (t.content ?? '').trim()
    const title = (t.attrGet('title') ?? '').trim()
    if (!alt) err(`image ${src}: write alt text, ![what the picture shows](...). It is read aloud and indexed.`)

    let width = 0
    let height = 0
    let caption = ''
    const m = title.match(/^(\d{2,5})x(\d{2,5})(?:\s*\|\s*([\s\S]+))?$/)
    if (m) { width = Number(m[1]); height = Number(m[2]); caption = (m[3] ?? '').trim() } else caption = title

    let tag = ''
    if (/^media:/i.test(src)) {
      const key = src.slice(src.indexOf(':') + 1)
      if (!MEDIA_KEY.test(key)) { err(`image ${src}: not a valid media key.`); return '' }
      const opts = { key, slot: 'gallery', mode: ctx.imageMode, deliveryBase: ctx.deliveryBase }
      const url = imageUrl({ ...opts, width: 960, quality: DEFAULT_QUALITY.gallery })
      if (!url) { err(`image ${src}: could not build an address for it.`); return '' }
      const set = srcsetFor(opts)
      tag = `<img src="${escapeUrl(url)}"${set ? ` srcset="${escapeHtmlAttr(set)}" sizes="${SIZES}"` : ''}${width ? ` width="${width}" height="${height}"` : ''} alt="${escapeHtmlAttr(alt)}" loading="lazy" decoding="async">`
    } else if (/^https:\/\//i.test(src)) {
      tag = `<img src="${escapeUrl(src)}"${width ? ` width="${width}" height="${height}"` : ''} alt="${escapeHtmlAttr(alt)}" loading="lazy" decoding="async">`
    } else {
      err(`image ${src}: use an uploaded image (media:uploads/your-image.jpg) or a full https:// address.`)
      return ''
    }
    if (!width) warn(`image ${src}: add its size so the page does not jump while it loads, e.g. ![${alt}](${src} "1200x800").`)
    return caption ? `<figure>${tag}<figcaption>${escapeHtml(caption)}</figcaption></figure>` : tag
  }

  // ---- tables scroll sideways instead of widening the page ----
  md.renderer.rules.table_open = () => '<div class="table-wrap"><table>\n'
  md.renderer.rules.table_close = () => '</table></div>\n'

  const html = md.render(body)
  const words = html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length
  return { html, headings, words, minutes: readingMinutes(words), errors, warnings }
}
