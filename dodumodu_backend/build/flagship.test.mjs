import test from 'node:test'
import assert from 'node:assert/strict'
import { pickFlagshipSlug, productRedirects } from './flagship.mjs'

test('flagship: env choice, then glow-serum, then the first product, never a missing slug', () => {
  assert.equal(pickFlagshipSlug(['a', 'glow-serum', 'b'], 'b'), 'b')
  assert.equal(pickFlagshipSlug(['a', 'glow-serum'], 'gone'), 'glow-serum')
  assert.equal(pickFlagshipSlug(['sadoer-set', 'other']), 'sadoer-set')
  assert.equal(pickFlagshipSlug([]), null)
})

test('product redirects: old slugs to the current one, once, never over a live page or a bad slug', () => {
  const rows = [{ slug: 'new', previousSlugs: ['old', 'old', 'live2', 'Bad Slug'] }, { slug: 'live2', previousSlugs: ['new'] }]
  assert.deepEqual(productRedirects(rows), [{ from: 'old', to: 'new' }])
})
