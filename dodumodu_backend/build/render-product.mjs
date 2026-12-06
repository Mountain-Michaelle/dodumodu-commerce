// build/render-product.mjs — the node-side entry: reads build/product.template.html and renders with it.
// All rendering lives in render-core.mjs (no file access) so the Worker can render a stored snapshot at request time.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { renderProductWith } from './render-core.mjs'
export * from './render-core.mjs'

const TEMPLATE = readFileSync(new URL('./product.template.html', import.meta.url), 'utf8')

// English hyphenation for justified text (build time only: the Worker's own copy of the renderer never loads this, so the bundle stays small).
const require = createRequire(import.meta.url)
const Hypher = require('hypher')
const hyphenator = new Hypher(require('hyphenation.en-us'))
export const hyphenateEnglish = (text) => hyphenator.hyphenateText(String(text), 6)

export const productTemplate = () => TEMPLATE
export function renderProduct(snapshot, opts = {}) {
  return renderProductWith(TEMPLATE, snapshot, { hyphenate: hyphenateEnglish, ...opts })
}
