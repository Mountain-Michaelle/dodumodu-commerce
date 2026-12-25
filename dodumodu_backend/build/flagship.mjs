/**
 * Which product is "the flagship": its page is also served at "/" and the homepage, cart and blog link to it.
 * Never a hard-coded slug: renaming a product's slug must not break the build.
 *   1. FLAGSHIP_SLUG (an environment setting), when that product is among the baked pages
 *   2. "glow-serum", the historical default, when baked
 *   3. otherwise the first baked product (the rows come ordered by product id, so this is the oldest)
 * `null` only when there are no products at all (the empty-catalog page is rendered then).
 */
export function pickFlagshipSlug(slugs, preferred = '') {
  const have = slugs.filter(Boolean)
  const want = String(preferred ?? '').trim()
  if (want && have.includes(want)) return want
  if (have.includes('glow-serum')) return 'glow-serum'
  return have[0] ?? null
}

/**
 * Permanent redirects for product addresses that changed: `/<old>/ /<new>/ 301`, from each product's earlier published slugs.
 * An old slug that is now another live product's slug is never redirected (that page exists), and a slug is redirected once.
 */
export function productRedirects(rows) {
  const live = new Set(rows.map((r) => r.slug))
  const seen = new Set()
  const out = []
  for (const r of rows) {
    for (const from of r.previousSlugs ?? []) {
      if (!/^[a-z0-9][a-z0-9-]{0,80}$/.test(from) || live.has(from) || seen.has(from) || from === r.slug) continue
      seen.add(from)
      out.push({ from, to: r.slug })
    }
  }
  return out
}
