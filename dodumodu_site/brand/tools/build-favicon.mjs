// Builds the favicon family from brand/source/dodumo-favicon.svg (the single source of truth).
// Run from dodumodu_site/brand:   node tools/build-favicon.mjs        (needs `sharp`, installed in dodumodu_backend)
import { createRequire } from 'node:module'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const here = dirname(fileURLToPath(import.meta.url))
const sharp = createRequire(join(here, '../../../dodumodu_backend/package.json'))('sharp')
const OUT = join(here, '..', 'favicon')
mkdirSync(OUT, { recursive: true })
const svg = readFileSync(join(here, '..', 'source', 'dodumo-favicon.svg'))
const AMBER = { r: 245, g: 158, b: 11, alpha: 1 }
const png = (size) => sharp(svg, { density: 384 }).resize(size, size).png({ compressionLevel: 9, palette: true }).toBuffer()

// Google wants a multiple of 48px; browsers pick 32/48/96 for tabs, Android 192/512.
for (const n of [32, 48, 96, 192, 512]) writeFileSync(join(OUT, `favicon-${n}.png`), await png(n))

// iOS: an opaque square (it rounds the corners itself); the badge is the same amber as the tile, so there is no visible seam.
const badge = await sharp(svg, { density: 384 }).resize(156, 156).png().toBuffer()
writeFileSync(join(OUT, 'apple-touch-icon.png'), await sharp({ create: { width: 180, height: 180, channels: 4, background: AMBER } })
  .composite([{ input: badge, left: 12, top: 12 }]).png({ compressionLevel: 9, palette: true }).toBuffer())

// favicon.ico: PNG-in-ICO (16, 32, 48), which every current browser reads; crawlers that ask for /favicon.ico get the same art.
const sizes = [16, 32, 48]
const imgs = await Promise.all(sizes.map((n) => png(n)))
const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(sizes.length, 4)
let offset = 6 + 16 * sizes.length
const dir = imgs.map((b, i) => { const e = Buffer.alloc(16); e[0] = sizes[i]; e[1] = sizes[i]; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(b.length, 8); e.writeUInt32LE(offset, 12); offset += b.length; return e })
writeFileSync(join(OUT, 'favicon.ico'), Buffer.concat([head, ...dir, ...imgs]))

console.log('favicon family written to', OUT)
