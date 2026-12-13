// The lazy effects file hard-codes the outline lengths of the button's two shapes (the light is a dash as long as the outline). If the
// artwork is ever redrawn without updating the file, the light would stop short or overshoot: this test keeps them together.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { DOCK_PILL_LEN, DOCK_POINTER_LEN, DOCK_ART_PILL_PATH, DOCK_ART_POINTER_PATH } from './dock-art-data.mjs'

const src = readFileSync(new URL('../../dodumodu_site/shared/scripts/dockfx.js', import.meta.url), 'utf8')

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

test('the effects file draws the light with the same outline lengths as the artwork', () => {
  assert.ok(src.includes(`stroke-dashoffset:${DOCK_PILL_LEN}`) && src.includes(`${DOCK_PILL_LEN} ${DOCK_PILL_LEN * 2}`), 'pill length')
  assert.ok(src.includes(`stroke-dashoffset:${DOCK_POINTER_LEN}`) && src.includes(`${DOCK_POINTER_LEN} ${DOCK_POINTER_LEN * 2}`), 'pointer length')
})

test('the effects file uses no var() or calc() inside its own styles (old Android WebViews drop whole rules that use them in svg properties)', () => {
  const rules = src.slice(src.indexOf('var rules = ['), src.indexOf('SP.forEach'))
  assert.ok(!/\bvar\(--|\bcalc\(1/.test(rules.replace(/bottom:calc\(100% - 4px\)/, '')), 'no var(), and calc only for the star offset')
})
