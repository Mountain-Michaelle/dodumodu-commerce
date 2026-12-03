// The page-data the form reads to word "who pays for delivery". A missing list must stay missing (no claim), never become an empty
// list that would call every state "waybill".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { renderProduct } from './render-product.mjs'

const base = { publishRef: 'pub_0123456789abcdef0123', slug: 'glow-serum', product: { id: 1, slug: 'glow-serum', name: 'Glow', description: 'd', price: 1500000, packageOptions: [] }, page: {}, images: [], testimonials: [], maxOrderQuantity: 20 }
const OPEN = '<script type="application/json" id="page-data">'
const pageData = (snapshot) => {
  const html = renderProduct(snapshot, { siteUrl: 'https://shop.example.com' })
  const from = html.indexOf(OPEN) + OPEN.length
  return JSON.parse(html.slice(from, html.indexOf('</script>', from)))
}

test('a snapshot without the list makes no delivery claim (the key is absent, not [])', () => {
  assert.equal('freeDeliveryStates' in pageData(base), false)
})
test('the list a snapshot carries is printed as it is, for every free state (not only Lagos)', () => {
  assert.deepEqual(pageData({ ...base, freeDeliveryStates: ['Lagos', 'Ogun'] }).freeDeliveryStates, ['Lagos', 'Ogun'])
})
