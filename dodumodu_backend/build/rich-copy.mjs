// Formatted copy on a product page (summary, call-to-action descriptions). The text arrives already sanitised (src/validation/copyHtml.ts);
// here its style="..." attributes, which the page's Content-Security-Policy would block, become small classes in ONE extra <style> block whose
// hash is added to that page's policy. Pages without formatted copy get no extra block and are byte-for-byte what they were.
import { sha256Base64 } from './sha256.mjs'

const BLOCKY = /<(p|div|ul|ol|h[2-4]|blockquote)\b/i
const UNSAFE = /[{}<>\\@]|url\s*\(|expression|javascript|behavior/i
const BASE = '.rich-copy>:first-child{margin-top:0}.rich-copy>:last-child{margin-bottom:0}.rich-copy p,.rich-copy ul,.rich-copy ol,.rich-copy blockquote{margin:0 0 .75em}.rich-copy ul,.rich-copy ol{padding-left:1.4em}.rich-copy h2,.rich-copy h3,.rich-copy h4{margin:.8em 0 .4em;line-height:1.25}.rich-copy mark{background:#fff3a8;color:inherit;padding:0 .15em}.rich-copy blockquote{padding-left:.9em;border-left:3px solid currentColor}.rich-copy a{color:inherit;text-decoration:underline}'

export const hasMarkup = (text) => /<\/?[a-z][a-z0-9]*(\s[^>]*)?>/i.test(String(text ?? ''))
export const hasBlocks = (html) => BLOCKY.test(html)

export function createRich() {
  const rules = new Map()
  let used = false
  const classes = (html) => html.replace(/<([a-z][a-z0-9]*)\b([^>]*?)\sstyle="([^"]*)"([^>]*)>/gi, (all, name, pre, css, post) => {
    const text = css.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').trim().replace(/;+\s*$/, '')
    const rest = pre + post
    if (!text || UNSAFE.test(text)) return `<${name}${rest}>`
    let n = 5381
    for (const ch of text) n = ((n * 33) ^ ch.charCodeAt(0)) >>> 0
    const cls = `cp${n.toString(36)}`
    rules.set(cls, text)
    return /\sclass="/.test(rest) ? `<${name}${rest.replace(/\sclass="([^"]*)"/, (m, c) => ` class="${c} ${cls}"`)}>` : `<${name}${rest} class="${cls}">`
  })
  return {
    /** html (sanitised) -> html whose style attributes are classes. */
    apply(html, wrapped = false) { const out = classes(html); if (wrapped || out !== html) used = true; return out },
    get used() { return used },
    css() { return used ? BASE + [...rules].map(([c, t]) => `body .${c}{${t}}`).join('') : '' },
    /** the CSP string with this page's extra style block allowed. */
    csp(csp) {
      const css = this.css()
      return css && csp ? csp.replace(/style-src ([^;]*)/, (m, v) => `style-src ${v} 'sha256-${sha256Base64(css)}'`) : csp
    },
    /** the page with the extra <style> placed just before </head>. */
    inject(html) { const css = this.css(); return css ? html.replace('</head>', () => `<style>${css}</style></head>`) : html },
  }
}
