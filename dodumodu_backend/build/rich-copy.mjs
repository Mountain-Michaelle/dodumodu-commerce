// Formatted copy on a product page (summary, call-to-action descriptions). The text arrives already sanitised (src/validation/copyHtml.ts);
// here its style="..." attributes, which the page's Content-Security-Policy would block, become small classes in ONE extra <style> block whose
// hash is added to that page's policy. Pages without formatted copy get no extra block and are byte-for-byte what they were.
import { sha256Base64 } from './sha256.mjs'

const BLOCKY = /<(p|div|ul|ol|h[2-4]|blockquote)\b/i
const UNSAFE = /[{}<>\\@]|url\s*\(|expression|javascript|behavior/i
const BASE = '.rich-copy>:first-child{margin-top:0}.rich-copy>:last-child{margin-bottom:0}.rich-copy p,.rich-copy ul,.rich-copy ol,.rich-copy blockquote{margin:0 0 .75em}.rich-copy ul,.rich-copy ol{padding-left:1.4em}.rich-copy h2,.rich-copy h3,.rich-copy h4{margin:.8em 0 .4em;line-height:1.25}.rich-copy mark{background:#fff3a8;color:inherit;padding:0 .15em}.rich-copy blockquote{padding-left:.9em;border-left:3px solid currentColor}.rich-copy a{color:inherit;text-decoration:underline}'

export const hasMarkup = (text) => /<\/?[a-z][a-z0-9]*(\s[^>]*)?>/i.test(String(text ?? ''))
export const hasBlocks = (html) => BLOCKY.test(html)

const BLOCK_TAGS = /^(p|div|li|h[2-4])$/i
const INLINE_TAGS = /^(span|strong|b|em|i|u|s|del|ins|mark|small|sub|sup|a|code)$/i
const hex = (n) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')
const shortHex = (h) => (h[1] === h[2] && h[3] === h[4] && h[5] === h[6] ? `#${h[1]}${h[3]}${h[5]}` : h)

/** One declaration, written as short as it can be without changing what it means; null when it changes nothing on this tag. */
function tidyDeclaration(tag, prop, value) {
  let v = value.trim().replace(/\s*,\s*/g, ',').replace(/\s{2,}/g, ' ')
  v = v.replace(/rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)/gi, (m, r, g, b) => shortHex(`#${hex(r)}${hex(g)}${hex(b)}`))
  v = v.replace(/(^|[\s,(])0\.(\d)/g, '$1.$2').replace(/(^|\s)0(px|em|rem|%)(?=\s|$)/g, '$10')
  const block = BLOCK_TAGS.test(tag)
  if (prop === 'text-align' && INLINE_TAGS.test(tag)) return null // alignment only works on a whole paragraph, never on a piece of text inside one
  if (prop === 'font-family' && /^-apple-system/i.test(v)) return null // the admin editor's own default font leaking in: the page already uses it
  if (block && ((prop === 'display' && v === 'block') || (prop === 'width' && v === '100%') || (prop === 'max-width' && v === 'none') || (prop === 'padding' && /^0( 0){0,3}$/.test(v)))) return null
  return `${prop}:${v}`
}

/** The editor repeats a lot of settings that change nothing (a full-width block that is already full width, the default font on every
 *  piece, spans that hold no setting at all). Removing them keeps the page light: only what the writer really chose is sent. */
function tidy(html) {
  const out = []
  const stack = []
  let last = 0
  const re = /<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/gi
  const text = (t) => t.replace(/\s{2,}/g, ' ')
  for (let m = re.exec(html); m; m = re.exec(html)) {
    out.push(text(html.slice(last, m.index)))
    last = re.lastIndex
    const [all, close, name, attrs] = m
    if (close) {
      const top = stack.pop()
      if (!top || top.drop) continue
      out.push(all)
      continue
    }
    let a = attrs
    const sm = /\sstyle="([^"]*)"/.exec(a)
    if (sm) {
      const decls = sm[1].replace(/&quot;/g, '"').split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
        const i = d.indexOf(':')
        return i < 0 ? null : tidyDeclaration(name, d.slice(0, i).trim().toLowerCase(), d.slice(i + 1))
      }).filter(Boolean)
      a = a.replace(sm[0], decls.length ? ` style="${decls.join(';').replace(/"/g, '&quot;')}"` : '')
    }
    const selfClosing = /\/\s*$/.test(a) || /^(br|hr|img|input)$/i.test(name)
    const drop = /^span$/i.test(name) && !a.trim() // a span holding no setting is just noise
    if (!selfClosing) stack.push({ drop })
    if (!drop) out.push(`<${name}${a}>`)
  }
  out.push(text(html.slice(last)))
  return out.join('')
}

/** file name for a lazy stylesheet: a short fingerprint of its text */
export const lazyName = (css) => sha256Base64(css).replace(/[^A-Za-z0-9]/g, '').slice(0, 12)

/** Rules for text below the first screen go to their own file, loaded after the page is up; text on the first screen stays in the page. */
export function createRich({ slug = '' } = {}) {
  const rules = new Map()
  const lazyRules = new Map()
  let used = false
  let usedLazy = false
  const classes = (source, into) => tidy(source).replace(/<([a-z][a-z0-9]*)\b([^>]*?)\sstyle="([^"]*)"([^>]*)>/gi, (all, name, pre, css, post) => {
    const text = css.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim().replace(/;+\s*$/, '')
    const rest = pre + post
    if (!text || UNSAFE.test(text)) return `<${name}${rest}>`
    let n = 5381
    for (const ch of text) n = ((n * 33) ^ ch.charCodeAt(0)) >>> 0
    const cls = `cp${n.toString(36)}`
    into.set(cls, text)
    return /\sclass="/.test(rest) ? `<${name}${rest.replace(/\sclass="([^"]*)"/, (m, c) => ` class="${c} ${cls}"`)}>` : `<${name}${rest} class="${cls}">`
  })
  return {
    /** html (sanitised) -> html whose style attributes are classes. */
    apply(html, wrapped = false, lazy = false) {
      const out = classes(html, lazy ? lazyRules : rules)
      if (wrapped || out !== html) { if (lazy) usedLazy = true; else used = true }
      return out
    },
    get used() { return used },
    /** what stays in the page itself: the base look plus the rules for the first screen */
    css() { return used ? BASE + [...rules].map(([c, t]) => `body .${c}{${t}}`).join('') : '' },
    /** the rules for text below the first screen (the base look comes along only when the page itself did not already carry it) */
    lazyCss() { return usedLazy ? (used ? '' : BASE) + [...lazyRules].map(([c, t]) => `body .${c}{${t}}`).join('') : '' },
    /** the address of that file; the name is its content, so it can be cached for good */
    lazyHref() { const css = this.lazyCss(); return css && slug ? `/rc/${encodeURIComponent(slug)}/${lazyName(css)}.css` : '' },
    /** the CSP string with this page's extra style block allowed. */
    csp(csp) {
      const css = this.css()
      return css && csp ? csp.replace(/style-src ([^;]*)/, (m, v) => `style-src ${v} 'sha256-${sha256Base64(css)}'`) : csp
    },
    /** the page with the extra <style> placed just before </head>, and a link to the lazy file (idle code in the page switches it on). */
    inject(html) {
      const css = this.css()
      const href = this.lazyHref()
      const tags = (css ? `<style>${css}</style>` : '') + (href ? `<link rel="stylesheet" media="print" data-rc href="${href}">` : '')
      return tags ? html.replace('</head>', () => `${tags}</head>`) : html
    },
  }
}
