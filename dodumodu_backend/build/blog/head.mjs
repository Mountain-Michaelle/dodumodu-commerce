// Everything a search engine or a social card reads: the <head>, the structured data, the RSS feed and the sitemap entries.
// All text is escaped; the JSON-LD is serialised with JSON.stringify and "<" is escaped so no post can close the tag.
import { escapeHtml, escapeHtmlAttr, absoluteUrl } from '../render-core.mjs'
import { postPath, categoryPath, pagePath } from './sections.mjs'
import { shareImageTags } from '../share-image.mjs'
import { SITE_NAME } from '../site-name.mjs'

export { SITE_NAME }
export const BLOG_TITLE = `The ${SITE_NAME} journal`
export const BLOG_DESCRIPTION = `Skincare guides, ingredient explainers and advice from the ${SITE_NAME} team.`

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const ldJson = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`
// A full timestamp (what the CMS stores) is used as is; a bare date gets a fixed hour.
const isoMidday = (d) => (String(d).includes('T') ? new Date(d).toISOString() : `${d}T08:00:00+00:00`)

/** The <head> content for one page (the composer puts the page's Content-Security-Policy <meta> in front of it). */
export function pageHead(p) {
  const abs = (path) => absoluteUrl(path, p.siteUrl) || path
  const out = [`<title>${escapeHtml(p.title)}</title>`, `<meta name="description" content="${escapeHtmlAttr(p.description)}">`]
  if (p.noindex) out.push('<meta name="robots" content="noindex, follow">')
  else out.push('<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">')
  out.push(`<link rel="canonical" href="${escapeHtmlAttr(p.canonical || abs(p.path))}">`)
  if (p.prev) out.push(`<link rel="prev" href="${escapeHtmlAttr(abs(p.prev))}">`)
  if (p.next) out.push(`<link rel="next" href="${escapeHtmlAttr(abs(p.next))}">`)
  out.push(`<link rel="alternate" type="application/rss+xml" title="${escapeHtmlAttr(BLOG_TITLE)}" href="${escapeHtmlAttr(abs('/blog/rss.xml'))}">`)
  out.push('<meta name="theme-color" content="#fff8f5">')
  // Open Graph and Twitter: a post is an "article" with its dates, section and tags; every other page is a "website".
  out.push(`<meta property="og:site_name" content="${SITE_NAME}">`, `<meta property="og:locale" content="en_NG">`, `<meta property="og:type" content="${p.article ? 'article' : 'website'}">`,
    `<meta property="og:title" content="${escapeHtmlAttr(p.title)}">`, `<meta property="og:description" content="${escapeHtmlAttr(p.description)}">`, `<meta property="og:url" content="${escapeHtmlAttr(abs(p.path))}">`)
  // p.share = { image: shareImage(...), alt } is the full card (size and type declared); p.image alone is the plain address.
  const card = p.share && p.share.image ? p.share.image : p.image ? { url: p.image, width: 0, height: 0, type: '' } : null
  if (card) out.push(shareImageTags(card, p.share && p.share.alt, escapeHtmlAttr))
  out.push(`<meta name="twitter:card" content="${card ? 'summary_large_image' : 'summary'}">`)
  if (p.article) {
    out.push(`<meta name="author" content="${escapeHtmlAttr(p.article.author)}">`)
    out.push(`<meta property="article:published_time" content="${isoMidday(p.article.date)}">`)
    if (p.article.updated) out.push(`<meta property="article:modified_time" content="${isoMidday(p.article.updated)}">`)
    out.push(`<meta property="article:section" content="${escapeHtmlAttr(p.article.category)}">`)
    for (const t of p.article.tags) out.push(`<meta property="article:tag" content="${escapeHtmlAttr(t)}">`)
    out.push(`<meta property="article:author" content="${escapeHtmlAttr(p.article.author)}">`)
  }
  if (p.jsonld) out.push(ldJson(p.jsonld))
  return out.join('')
}

const crumbList = (items, abs) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map(([name, path], i) => ({ '@type': 'ListItem', position: i + 1, name, item: abs(path) })),
})

export function postJsonLd(post, { siteUrl, image }) {
  const abs = (path) => absoluteUrl(path, siteUrl) || path
  const url = abs(postPath(post.slug))
  const team = /team|dodumo/i.test(post.author)
  const article = {
    '@type': 'BlogPosting',
    '@id': `${url}#article`,
    headline: post.title,
    description: post.description,
    url,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    datePublished: isoMidday(post.publishedIso ?? post.date),
    dateModified: isoMidday(post.updatedIso ?? post.updated ?? post.date),
    author: team ? { '@type': 'Organization', name: post.author } : { '@type': 'Person', name: post.author },
    publisher: { '@type': 'Organization', name: SITE_NAME, url: abs('/') },
    articleSection: post.categoryName ?? post.category,
    wordCount: post.words,
    inLanguage: 'en',
    isAccessibleForFree: true,
    isPartOf: { '@id': `${abs('/blog/')}#blog` },
  }
  if (post.minutes) article.timeRequired = `PT${post.minutes}M`
  if (image) { article.image = [image]; article.thumbnailUrl = image }
  const videos = (post.videos ?? []).map((v) => ({
    '@type': 'VideoObject',
    name: v.title,
    description: v.description || v.title,
    thumbnailUrl: v.thumbUrl || undefined,
    uploadDate: v.uploadDate || post.publishedIso?.slice(0, 10) || post.date,
    ...(v.durationSeconds ? { duration: `PT${Math.floor(v.durationSeconds / 60)}M${v.durationSeconds % 60}S` } : {}),
    contentUrl: v.provider === 'youtube' ? `https://www.youtube.com/watch?v=${v.videoId}` : `https://vimeo.com/${v.videoId}`,
  })).filter((v) => v.thumbnailUrl)
  if (post.tags.length) article.keywords = post.tags.join(', ')
  return {
    '@context': 'https://schema.org',
    '@graph': [article, { '@type': 'Blog', '@id': `${abs('/blog/')}#blog`, name: BLOG_TITLE, url: abs('/blog/'), inLanguage: 'en', publisher: { '@type': 'Organization', name: SITE_NAME, url: abs('/') } }, ...videos, crumbList([['Home', '/'], ['Blog', '/blog/'], [post.categoryName ?? post.category, categoryPath(post.categorySlug)], [post.title, postPath(post.slug)]], abs)],
  }
}

export function listJsonLd(name, description, path, posts, { siteUrl, crumbs }) {
  const abs = (p) => absoluteUrl(p, siteUrl) || p
  return {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'CollectionPage', name, description, url: abs(path), inLanguage: 'en', isPartOf: { '@type': 'Blog', name: BLOG_TITLE, url: abs('/blog/') } },
      { '@type': 'ItemList', itemListElement: posts.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: abs(postPath(p.slug)), name: p.title })) },
      crumbList(crumbs, abs),
    ],
  }
}

/** RSS 2.0 of the newest posts: summaries only (the full text stays on the site). Deterministic: no "now". */
export function rssXml(posts, siteUrl) {
  const abs = (p) => absoluteUrl(p, siteUrl) || p
  const newest = posts.slice(0, 50)
  const items = newest.map((p) => `<item><title>${xml(p.title)}</title><link>${xml(abs(postPath(p.slug)))}</link><guid isPermaLink="true">${xml(abs(postPath(p.slug)))}</guid><pubDate>${new Date(p.publishedIso ?? `${p.date}T08:00:00Z`).toUTCString()}</pubDate><category>${xml(p.categoryName ?? p.category)}</category><description>${xml(p.excerpt ?? p.description)}</description></item>`).join('')
  const built = newest.length ? new Date(newest[0].updatedIso ?? `${(newest[0].updated ?? newest[0].date)}T08:00:00Z`).toUTCString() : new Date(0).toUTCString()
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${xml(BLOG_TITLE)}</title><link>${xml(abs('/blog/'))}</link><description>${xml(BLOG_DESCRIPTION)}</description><language>en</language><lastBuildDate>${built}</lastBuildDate><atom:link href="${xml(abs('/blog/rss.xml'))}" rel="self" type="application/rss+xml"/>${items}</channel></rss>\n`
}

/** Pages that belong in the sitemap: the index, every post and every category. (Numbered index pages stay crawlable but are not listed.) */
export function sitemapEntries(model) {
  const stamp = (p) => p.updatedIso ?? p.updated ?? p.date
  const latest = (posts) => posts.reduce((m, p) => (stamp(p) > m ? stamp(p) : m), '0000-00-00')
  return [
    { path: '/blog/', lastmod: latest(model.listed) },
    // Only canonical articles: one whose canonical points to another address is not offered to search engines as its own page.
    ...model.listed.filter((p) => !p.canonical || p.canonical.replace(/\/+$/, '').endsWith(postPath(p.slug).replace(/\/+$/, ''))).map((p) => ({ path: postPath(p.slug), lastmod: stamp(p) })),
    ...model.categories.map((c) => ({ path: categoryPath(c.slug), lastmod: latest(c.posts) })),
  ]
}

/** The archive's search index: one short record per listed article (title, address, summary, category, tags). Fetched lazily, once. */
export function searchIndexJson(listed) {
  return JSON.stringify({ v: 1, posts: listed.map((p) => ({ t: p.title, u: postPath(p.slug), e: p.excerpt, c: p.categoryName, g: p.tags.join(' '), d: p.date })) })
}

export { pagePath }
