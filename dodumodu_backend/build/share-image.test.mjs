import test from 'node:test'
import assert from 'node:assert/strict'
import { shareImage, shareImageTags } from './share-image.mjs'

const esc = (s) => String(s).replace(/"/g, '&quot;')

test('on a Cloudflare domain the card is a 1200x630 JPEG, absolute, with its size declared', () => {
  const img = shareImage('uploads/hero.webp', { deliveryBase: 'https://media.example.com', imageMode: 'transform', siteUrl: 'https://shop.example.com' })
  assert.equal(img.url, 'https://media.example.com/cdn-cgi/image/width=1200,height=630,fit=cover,gravity=auto,quality=82,format=jpeg/uploads/hero.webp')
  assert.deepEqual([img.width, img.height, img.type], [1200, 630, 'image/jpeg'])
})

test('a same-origin delivery path still gives an absolute address; derivative mode uses the 1200 file', () => {
  assert.equal(shareImage('uploads/a.jpg', { deliveryBase: '/media', imageMode: 'transform', siteUrl: 'https://shop.example.com' }).url, 'https://shop.example.com/media/uploads/a.jpg')
  assert.equal(shareImage('uploads/a.jpg', { deliveryBase: '/media', imageMode: 'derivative', siteUrl: 'https://shop.example.com' }).url, 'https://shop.example.com/media/uploads/a.w1200.jpg')
  assert.equal(shareImage('https://cdn.example.com/x.png', { siteUrl: '' }).type, 'image/png')
})

test('no real origin means no image rather than a relative address a crawler would ignore', () => {
  assert.equal(shareImage('uploads/a.jpg', { deliveryBase: '/media', imageMode: 'transform', siteUrl: '' }), null)
  assert.equal(shareImage('', { siteUrl: 'https://x.com' }), null)
  assert.equal(shareImageTags(null, 'x', esc), '')
})

test('the tags carry url, secure url, type, size, alt and the twitter pair', () => {
  const html = shareImageTags({ url: 'https://a.com/i.jpg', width: 1200, height: 630, type: 'image/jpeg' }, 'A "pic"', esc)
  for (const t of ['og:image" content="https://a.com/i.jpg"', 'og:image:secure_url', 'og:image:type" content="image/jpeg"', 'og:image:width" content="1200"', 'og:image:height" content="630"', 'og:image:alt" content="A &quot;pic&quot;"', 'twitter:image" content', 'twitter:image:alt']) assert.ok(html.includes(t), t)
})
