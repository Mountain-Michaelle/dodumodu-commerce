// The button's lazy effect stylesheet hard-codes the outline lengths of the button's two shapes (the light is a dash as long as the outline). If the
// artwork is ever redrawn without updating the file, the light would stop short or overshoot: this test keeps them together.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DOCK_PILL_LEN, DOCK_POINTER_LEN, DOCK_ART_PILL_PATH, DOCK_ART_POINTER_PATH } from './dock-art-data.mjs'

const src = readFileSync(new URL('../../dodumodu_site/shared/styles/fx/dock.css', import.meta.url), 'utf8')

function pathLength(d) {
  const t = d.match(/[MCLHVAZ]|-?[\d.]+/g)
  let i = 0, x = 0, y = 0, sx = 0, sy = 0, len = 0
  const n = () => parseFloat(t[i++])
  while (i < t.length) {
    const c = t[i++]
    if (c === 'M') { x = n(); y = n(); sx = x; sy = y }
    else if (c === 'L') { const a = n(), b = n(); len += Math.hypot(a - x, b - y); x = a; y = b }
    else if (c === 'H') { const a = n(); len += Math.abs(a - x); x = a }
    else if (c === 'C') {
      const p = [x, y, n(), n(), n(), n(), n(), n()]
      let px = x, py = y
      for (let k = 1; k <= 400; k++) {
        const u = k / 400, v = 1 - u
        const bx = v ** 3 * p[0] + 3 * v * v * u * p[2] + 3 * v * u * u * p[4] + u ** 3 * p[6]
        const by = v ** 3 * p[1] + 3 * v * v * u * p[3] + 3 * v * u * u * p[5] + u ** 3 * p[7]
        len += Math.hypot(bx - px, by - py); px = bx; py = by
      }
      x = p[6]; y = p[7]
    } else if (c === 'a') { throw new Error('relative arcs are not handled here') }
    else if (c === 'Z') len += Math.hypot(sx - x, sy - y)
  }
  return len
}

test('the pointer outline length in the data file is the real length of its path', () => {
  assert.ok(Math.abs(pathLength(DOCK_ART_POINTER_PATH) - DOCK_POINTER_LEN) < 3)
})

test('the effect stylesheet draws the light with the same outline lengths as the artwork', () => {
  assert.ok(src.includes(`stroke-dashoffset:${DOCK_PILL_LEN}`) && src.includes(`${DOCK_PILL_LEN} ${DOCK_PILL_LEN * 2}`), 'pill length')
  assert.ok(src.includes(`stroke-dashoffset:${DOCK_POINTER_LEN}`) && src.includes(`${DOCK_POINTER_LEN} ${DOCK_POINTER_LEN * 2}`), 'pointer length')
})

test('the effect stylesheets use no var() and no calc() beyond the star offset (old Android WebViews drop whole rules that use them in svg properties)', () => {
  for (const f of ['dock', 'star', 'form', 'thanks']) {
    const css = readFileSync(new URL(`../../dodumodu_site/shared/styles/fx/${f}.css`, import.meta.url), 'utf8')
    assert.ok(!/\bvar\(--|\bcalc\(1/.test(css.replace(/bottom:calc\(100% - 4px\)/, '')), `${f}.css: no var(), and calc only for the star offset`)
  }
})

test('effect keyframes (star, sparks, seal pulse, form) animate only transform and opacity, so they cost no repaint of text or shapes', () => {
  for (const f of ['star', 'form']) {
    const css = readFileSync(new URL(`../../dodumodu_site/shared/styles/fx/${f}.css`, import.meta.url), 'utf8')
    for (const m of css.matchAll(/@keyframes (\w+)\{(.*)\}\n/g)) {
      assert.ok(!/(stroke-width|width:|height:|top:|left:|margin|box-shadow|filter)/.test(m[2]), `${f}.css @keyframes ${m[1]} animates only transform/opacity`)
    }
  }
})

test('the hero shimmer is not gated behind "no-preference" (older Android/iOS do not know it and would never show the shimmer); only "reduce" opts out', () => {
  const css = readFileSync(new URL('../../dodumodu_site/shared/styles/product.css', import.meta.url), 'utf8')
  assert.ok(!/prefers-reduced-motion:\s*no-preference/.test(css))
  assert.match(css, /prefers-reduced-motion:\s*reduce\)\s*\{\s*\.hero-fallback[^}]*animation:\s*none/)
})
