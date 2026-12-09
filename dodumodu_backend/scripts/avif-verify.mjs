// IMAGE_AVIF: a page that names an AVIF must name files that are really served, as image/avif; the control page of off/ab must not name any.
export async function avifProblems(SITE_URL, label, html, { expectAvif, variant }) {
  const has = /<source type="image\/avif"/.test(html)
  if (!expectAvif) return has ? [`${label} names AVIF files but this build's IMAGE_AVIF mode does not put them on this page`] : []
  if (!has) return [`${label} has no AVIF <source> although this build made AVIF twins for it`]
  const out = []
  if (variant && !/<meta name="robots" content="noindex/.test(html)) out.push(`${label} (AVIF copy) is not marked noindex`)
  const urls = [...new Set([...html.matchAll(/(?:srcset|data-srcset|imagesrcset)="([^"]*\.avif[^"]*)"/g)].flatMap((m) => m[1].split(/,\s+/).map((e) => e.trim().split(/\s+/)[0])).filter((u) => /\.avif$/.test(u)))]
  for (const u of urls.slice(0, 4)) {
    try {
      const r = await fetch(/^https?:/.test(u) ? u : `${SITE_URL}${u}`, { signal: AbortSignal.timeout(20_000) })
      if (!r.ok || !/^image\/avif/i.test(r.headers.get('content-type') ?? '')) out.push(`${label} names ${u.slice(-40)} but it is not served as image/avif (HTTP ${r.status}, ${r.headers.get('content-type')})`)
    } catch (err) { out.push(`${label} names ${u.slice(-40)} which could not be fetched: ${err.message}`) }
  }
  return out
}
