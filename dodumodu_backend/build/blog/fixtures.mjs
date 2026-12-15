// Published-snapshot fixtures shared by the blog tests and scripts/static-assets.check.mjs (same shape as GET /ci/blog).
const WORDS = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ')
export const snap = (over = {}) => {
  const n = over.id ?? 1
  const slug = over.slug ?? `post-${n}`
  return {
    v: 1, id: n, slug,
    title: `Post number ${n}: a perfectly good headline`,
    excerpt: `Excerpt ${n}: a summary that is comfortably long enough to be a real sentence for search results.`,
    bodyHtml: `<p>${WORDS}</p><h2>First part</h2><p>${WORDS}</p><h2>Second part</h2><p>${WORDS}</p><h2>Third part</h2><p>${WORDS}</p>`,
    category: { slug: 'skincare-tips', name: 'Skincare Tips' }, tags: ['harmattan'],
    author: { name: 'Dodumodu Team', role: 'Skincare editors' },
    seoTitle: `SEO title ${n} for the post`, seoDescription: `Meta description ${n}: unique text that is long enough to be useful in a result.`,
    canonicalUrl: '', indexable: true, featured: false, featuredOrder: 0, cover: null, videos: [], relatedProducts: [], cta: null,
    words: 360, dates: { published: '2026-12-01T09:00:00.000Z', updated: '2026-12-05T09:00:00.000Z' },
    ...over,
  }
}
export const fixtureSet = () => ({
  posts: [
    snap({ id: 1, slug: 'harmattan-skin-care-tips', featured: true, featuredOrder: 1 }),
    snap({ id: 2, slug: 'vitamin-c-guide', category: { slug: 'ingredients', name: 'Ingredients' }, dates: { published: '2026-12-03T09:00:00.000Z', updated: '2026-12-03T09:00:00.000Z' } }),
    snap({ id: 3, slug: 'hidden-note', indexable: false }),
  ],
  redirects: [{ from: 'old-harmattan-tips', to: 'harmattan-skin-care-tips' }],
})
