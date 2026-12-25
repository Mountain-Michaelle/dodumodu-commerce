// build/render-core.mjs — pure product-page renderer (no file access, so it also runs inside the Worker).
// Reads build/product.template.html and fills {{SLOT}} placeholders from a
// publish snapshot. Every untrusted value is escaped for its output context:
// HTML text, HTML attributes, URLs, or JSON-LD strings. The snapshot's
// summaryHtml (already-sanitised rich text from product_pages) is inserted
// as-is; nothing else is trusted.
//
// No network, no database, no framework: pure string transformation.
// Exported as a single renderProduct(snapshot, {css, js, csp, buildId}) => html.
// One URL builder for build time and browser time, so the page can never advertise a width the browser's carousel
// would not also request (the browser then reuses the already-downloaded first photo).
import { imageUrl, srcsetFor, DEFAULT_SIZES, DEFAULT_QUALITY, DEFAULT_WIDTHS } from '../../dodumodu_site/shared/scripts/imageUrls.js'
import { DEFAULT_SECTION_TITLES } from '../../dodumodu_site/shared/scripts/sectionTitles.js'
import { normalizeStorefront, isSafeFooterHref, SUPPORT_EMAIL, SUPPORT_EMAIL_LABEL } from '../../dodumodu_site/shared/scripts/storefrontSections.js'
import { arrangeSections } from './section-registry.mjs'
import { SITE_NAME } from './site-name.mjs'
import { NIGERIA_STATES, stateLabel } from '../../dodumodu_site/shared/scripts/nigeriaStates.js'
import { dockArt, DOCK_DEFAULT_TEXT, bestPackageOff } from './dock-art.mjs'
import { isStateInList } from '../../dodumodu_site/shared/scripts/codRules.js'
import { createRich, hasMarkup, hasBlocks } from './rich-copy.mjs'


// ---- HTML text escaping (for element content) ----
const HTML_ESCAPE = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
/** `<script type="application/json" id="fx-data">` for the active effect; `<` is escaped so the data can never close the tag. */
function fxData(effects) {
  const id = effects.active
  const texts = id ? (effects.items[id]?.texts || []).filter((t) => t.on).map((t) => ({ main: t.main, sub: t.sub, when: t.when })) : []
  return `<script type="application/json" id="fx-data">${JSON.stringify({ id, texts }).replace(/</g, '\\u003c')}</script>`
}

export function escapeHtml(text) {
  if (text == null) return ''
  return String(text).replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch])
}

// ---- HTML attribute escaping (for attribute values) ----
export function escapeHtmlAttr(text) {
  if (text == null) return ''
  return String(text).replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch])
}

// Escapes < and > as the six characters \u003c / \u003e so JSON-LD inside <script> cannot be
// terminated early by a value containing </script>. (The replacement strings must be written
// '\\u003c': a bare '\u003c' in JS source is just the character "<", which escaped nothing.)
// ---- JSON string escaping (for JSON-LD string values) ----
export function escapeJsonString(text) {
  if (text == null) return ''
  return String(text)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/[\b]/g, '\\b')
    .replace(/\f/g, '\\f')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
}

// ---- URL escaping (for href/src attribute values) ----
export function escapeUrl(text) {
  if (text == null) return ''
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/\s/g, '%20')
}

// A slug is trusted: it comes from our own stable collision-safe slug column.
// We still validate its shape to never render an unexpected path segment.
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export function validateSlug(slug) {
  return typeof slug === 'string' && SLUG_RE.test(slug) && slug.length > 0 && slug.length <= 80
}

// Price in minor units (kobo) -> naira display string, e.g. 1500000 -> "&#8358;15,000"
export function formatPrice(minorUnits) {
  const naira = (Number(minorUnits) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 })
  return '&#8358;' + naira
}

// ---- URLs -----------------------------------------------------------------
// The same rule the browser uses (orchestrate.js mediaUrl): an absolute URL is used as-is,
// anything else is an R2 key under the image delivery base. Using the identical URL for the
// static hero and for the carousel's first slide means the browser fetches the image once.
export function mediaUrl(key, deliveryBase = '/media') {
  if (typeof key !== 'string' || key === '') return ''
  if (/^https?:\/\//i.test(key)) return key
  return `${String(deliveryBase).replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}`
}
// Crawlers (WhatsApp, Facebook, X) need absolute URLs; a path is resolved against the site origin.
export function absoluteUrl(url, siteUrl = '') {
  if (!url || /^https?:\/\//i.test(url) || !siteUrl) return url
  return `${siteUrl}${url.startsWith('/') ? '' : '/'}${url}`
}
const originOf = (url) => { try { return new URL(url).origin } catch { return '' } }
const IMAGE_TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif' }
const imageTypeOf = (url) => IMAGE_TYPES[(String(url).split(/[?#]/)[0].match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase()] ?? ''

// Build the JSON-LD Product block from snapshot data, escaping every string.
function jsonLd(snapshot, canonicalUrl, imageUrls) {
  const p = snapshot.product
  const rating = snapshot.page?.ratingValue ?? '4.9'
  const count = snapshot.page?.ratingCount ?? '0'
  const price = String(Number(p.price ?? 0) / 100)
  const images = imageUrls.slice(0, 5).map((u) => `"${escapeJsonString(u)}"`).join(',')
  return [
    '{',
    '"@context": "https://schema.org",',
    '"@graph": [',
    '{',
    '"@type": "Product",',
    `"@id": "${escapeJsonString(canonicalUrl)}#product",`,
    `"name": "${escapeJsonString(p.name)}",`,
    `"image": [${images}],`,
    `"description": "${escapeJsonString(p.description ?? '')}",`,
    `"sku": "${escapeJsonString(p.slug)}",`,
    `"brand": {"@type": "Brand", "name": "${escapeJsonString(SITE_NAME)}"},`,
    '"aggregateRating": {',
    '"@type": "AggregateRating",',
    `"ratingValue": "${escapeJsonString(rating)}",`,
    `"reviewCount": "${escapeJsonString(count)}",`,
    '"bestRating": "5",',
    '"worstRating": "1"',
    '},',
    '"offers": {',
    '"@type": "Offer",',
    `"url": "${escapeJsonString(canonicalUrl)}",`,
    '"priceCurrency": "NGN",',
    `"price": "${escapeJsonString(price)}",`,
    '"priceValidUntil": "2027-12-31",',
    '"itemCondition": "https://schema.org/NewCondition"',
    '}',
    '}',
    ']',
    '}',
  ].join('')
}

// ---- Page content blocks ----------------------------------------------------
// product_pages stores benefits / how-to / FAQ / trust badges as arrays of objects (see
// validation/adminSchema.ts). They used to be pasted into the page as if they were HTML,
// which printed "[object Object]". Every field is escaped; empty lists drop their section.
const SPRITE_ICONS = new Set(['check', 'truck', 'shield', 'phone', 'clock', 'warning'])
function iconHtml(icon, cls = 'icon') {
  const name = String(icon ?? '').trim()
  if (SPRITE_ICONS.has(name)) return `<svg class="${cls}" aria-hidden="true"><use href="#icon-${name}"></use></svg>`
  // The admin allows an emoji as well as a sprite name; anything else falls back to the check mark.
  if (name && name.length <= 8 && !/^[a-z0-9_-]+$/i.test(name)) return `<span aria-hidden="true">${escapeHtml(name)}</span>`
  return `<svg class="${cls}" aria-hidden="true"><use href="#icon-check"></use></svg>`
}
const list = (v) => (Array.isArray(v) ? v : [])

// Resolve a section heading from the admin-managed sectionTitles object, falling
// back to the default wording when the key is missing, null, or blank. One
// clearly defined default configuration rather than scattered fallback strings.
function sectionTitle(page, key, fallback) {
  const titles = page && page.sectionTitles ? page.sectionTitles : {}
  const v = titles[key]
  return v && String(v).trim() ? String(v) : fallback
}

const DEFAULT_TRUST = [
  { icon: 'shield', text: 'Dermatologist tested' },
  { icon: 'truck', text: 'Pay on delivery available' },
  { icon: 'check', text: '10,000+ happy customers' },
]

function benefitsSection(page) {
  const items = list(page.benefits)
  if (!items.length) return ''
  const lis = items.map((b) =>
    `<li class="benefit-card">${iconHtml(b.icon, 'icon icon--orange')}<div><strong>${escapeHtml(b.title)}</strong><span>${escapeHtml(b.body)}</span></div></li>`).join('')
  return `<section id="benefits" class="section lazy-section" aria-labelledby="benefits-title"><h2 id="benefits-title">${escapeHtml(sectionTitle(page, 'benefits', DEFAULT_SECTION_TITLES.benefits))}</h2><ul class="benefits-grid">${lis}</ul></section>`
}
function howToSection(page) {
  const items = list(page.howToUse)
  if (!items.length) return ''
  const lis = items.map((s) => `<li><strong>${escapeHtml(String(s.title).replace(/:+$/, ''))}:</strong> ${escapeHtml(s.body)}</li>`).join('')
  return `<section class="section lazy-section" aria-labelledby="how-to-use-title"><h2 id="how-to-use-title">${escapeHtml(sectionTitle(page, 'howToUse', DEFAULT_SECTION_TITLES.howToUse))}</h2><ol class="steps-list">${lis}</ol></section>`
}
// The State list: all 36 states and the FCT, so a customer anywhere in Nigeria can order and the order keeps their real state. Which of
// them may pay on delivery is NOT decided here: the backend's rules (codPolicyService) travel in the page data, the form greys out the
// option for a state that is not on them, and the order route re-checks. Every state can pay online. Built once per publish: no script.
// "Other" is no longer offered, but the backend still accepts it from a page cached before this change.
function stateOptions(rules) {
  const opt = (n) => `<option value="${escapeHtml(n)}">${escapeHtml(stateLabel(n))}</option>`
  const cod = list(rules?.codStates)
  const first = NIGERIA_STATES.filter((n) => isStateInList(n, cod))
  // No pay-on-delivery state (or rules missing): the plain alphabetical list, exactly as before. Otherwise the states that can pay on
  // delivery come first, in their own group, and every other state follows: all of them stay in the page (autofill and a restored
  // value need them), and the server still decides each order. Baked at publish time, so the browser does no extra work.
  if (!first.length || first.length === NIGERIA_STATES.length) return NIGERIA_STATES.map(opt).join('\n')
  const rest = NIGERIA_STATES.filter((n) => !first.includes(n))
  return `<optgroup label="Pay on delivery available">${first.map(opt).join('')}</optgroup><optgroup label="Other states (pay online)">${rest.map(opt).join('')}</optgroup>`
}

function faqSection(page) {
  const items = list(page.faq)
  if (!items.length) return ''
  const ds = items.map((f, i) => `<details class="faq-item"${i === 0 ? ' open' : ''}><summary>${escapeHtml(f.q)}</summary><p>${escapeHtml(f.a)}</p></details>`).join('')
  return `<section class="section lazy-section" aria-labelledby="faq-title"><h2 id="faq-title">${escapeHtml(sectionTitle(page, 'faq', DEFAULT_SECTION_TITLES.faq))}</h2>${ds}</section>`
}
/**
 * Everything the order form needs to price and validate an order, printed into the page as inert JSON (type=application/json
 * is never executed, so it needs no CSP allowance). The storefront reads this instead of calling GET /page-data/<slug>, so a
 * published page makes NO backend request to render or become interactive. It comes from the same verified snapshot as the rest
 * of the page, which is what makes "admin changes regenerate the page" the whole update mechanism.
 *
 * Delivery options are the full set on purpose: the page works out the 3pm WAT cutoff from the visitor's own clock
 * (shared/scripts/deliveryOptions.js), and a list frozen at publish time would hide "today" from everyone published after 3pm.
 */
function pageDataScript(snapshot) {
  const data = {
    product: snapshot.product,
    discountTiers: list(snapshot.discountTiers),
    maxOrderQuantity: snapshot.maxOrderQuantity,
    paymentRules: snapshot.paymentRules ?? null,
    // Which states get free delivery: the server's own list (deliveryService), so the form's delivery note never carries a rule of its own.
    // Absent (a page published before the list existed) stays absent: the form then makes NO delivery claim, rather than an empty list that would call every state "waybill".
    ...(Array.isArray(snapshot.freeDeliveryStates) ? { freeDeliveryStates: snapshot.freeDeliveryStates } : {}),
    deliveryOptions: ['today', 'tomorrow', 'next_tomorrow'],
    images: list(snapshot.images).map((i) => ({ r2Key: i.r2Key, altText: i.altText ?? '' })),
    testimonials: list(snapshot.testimonials).map((t) => ({ r2Key: t.r2Key ?? null, title: t.title ?? '', description: t.description ?? '', kind: t.kind === 'whatsapp' ? 'whatsapp' : 'review' })),
  }
  // "<" and the two JS line separators are escaped so no value can close the tag or break a parser.
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
  return `<script type="application/json" id="page-data">${json}</script>`
}
// A review photo is shown ~300px wide on desktop and about the card width on a phone; a screenshot the same. The default
// testimonial `sizes` (480px) would make a phone download more than it draws.
const TESTIMONIAL_SIZES = '(max-width: 768px) 92vw, 300px'

// One lazily-loaded, responsive testimonial image: the browser picks the smallest candidate that fits, fetches it only when it
// nears the viewport (loading=lazy), decodes it off the main thread (decoding=async) and ranks it below everything else.
function lazyTestimonialImg(cls, t, deliveryBase, mode, alt, size) {
  const o = { key: t.r2Key, slot: 'testimonial', mode, deliveryBase }
  const widths = DEFAULT_WIDTHS.testimonial
  const src = imageUrl({ ...o, width: widths[widths.length - 1], quality: DEFAULT_QUALITY.testimonial })
  if (!src) return ''
  const set = srcsetFor(o)
  // held like the carousel's later photos (data-src, released once the hero has loaded): they sit far below the first screen
  return `<img class="${cls}" data-src="${escapeUrl(src)}"${set ? ` data-srcset="${escapeHtmlAttr(set)}" sizes="${TESTIMONIAL_SIZES}"` : ''} alt="${escapeHtmlAttr(alt)}" loading="lazy" decoding="async" fetchpriority="low"${size}>`
}

function testimonialsSection(snapshot, deliveryBase, mode = 'transform') {
  const items = list(snapshot.testimonials)
  const reviews = items.filter((t) => t.kind !== 'whatsapp').map((t) => {
    const title = String(t.title ?? '')
    const text = `<div class="testimonial-body"><p class="testimonial-title">${escapeHtml(title)}</p><p class="testimonial-description">${escapeHtml(t.description ?? '')}</p></div>`
    const photo = t.r2Key ? lazyTestimonialImg('testimonial-image', t, deliveryBase, mode, '', ' width="480" height="600"') : ''
    if (photo) return `<div class="testimonial-card has-photo">${photo}${text}</div>`
    return `<div class="testimonial-card"><span class="testimonial-avatar" aria-hidden="true">${escapeHtml((title || '?').trim().charAt(0).toUpperCase())}</span>${text}</div>`
  }).join('')
  return reviews
    ? `<section class="section" aria-labelledby="testimonials-title"><h2 id="testimonials-title">${escapeHtml(sectionTitle(snapshot.page, 'testimonials', DEFAULT_SECTION_TITLES.testimonials))}</h2><div id="testimonials"><div class="testimonials-list">${reviews}</div></div></section>`
    : ''
}

function whatsappSection(snapshot, deliveryBase, mode = 'transform') {
  // WhatsApp screenshots are not part of a review card: they are their own section with their own H2 and carry no text,
  // only the screenshots.
  const items = list(snapshot.testimonials)
  const dim = (n) => (Number.isInteger(n) && n > 0 ? n : 0)
  const shots = items.filter((t) => t.kind === 'whatsapp').map((t) => {
    const w = dim(t.width), h = dim(t.height) // the real size when the admin recorded it (no layout shift while loading)
    return lazyTestimonialImg('testimonial-screenshot', t, deliveryBase, mode, `WhatsApp message from ${String(t.title ?? 'a customer')}`, w && h ? ` width="${w}" height="${h}"` : '')
  }).filter(Boolean).join('')
  return shots
    ? `<section class="section" aria-labelledby="whatsapp-title"><h2 id="whatsapp-title">${escapeHtml(sectionTitle(snapshot.page, 'whatsapp', DEFAULT_SECTION_TITLES.whatsapp))}</h2><div class="screenshot-grid">${shots}</div></section>`
    : ''
}

function trustRow(page) {
  const badges = list(page.trustBadges).length ? list(page.trustBadges) : DEFAULT_TRUST
  return `<div class="trust-row" role="list">${badges.map((b) => `<div class="trust-item" role="listitem">${iconHtml(b.icon)} ${escapeHtml(b.text)}</div>`).join('')}</div>`
}

// Plain admin copy becomes escaped paragraphs: blank lines separate paragraphs and
// single line breaks become <br>. No submitted HTML or inline CSS is accepted.
export function textParagraphs(text, className, hyphenate) {
  // hyphenate (optional): inserts soft hyphens (U+00AD) so justified lines can break inside long words. They are invisible unless a
  // line actually breaks there, and escapeHtml leaves them alone. Supplied by the node-side entry (render-product.mjs) only.
  const prepare = typeof hyphenate === 'function' ? (line) => hyphenate(line) : (line) => line
  return String(text ?? '').replace(/\r\n?/g, '\n').split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim()).filter(Boolean)
    .map((paragraph) => `<p class="${className}">${paragraph.split('\n').map((line) => escapeHtml(prepare(line.trim()))).join('<br>')}</p>`)
    .join('')
}

const CTA_IDS = {
  middleCta: { section: 'cta-middle', title: 'cta-mid-title' },
  finalCta: { section: 'cta-final', title: 'cta-end-title' },
}
function ctaSection(key, page, storefront, orderEnabled, hyphenate, rich) {
  const config = storefront[key]
  const ids = CTA_IDS[key]
  const title = sectionTitle(page, key, DEFAULT_SECTION_TITLES[key])
  const heading = config.showHeading ? `<h2 id="${ids.title}">${escapeHtml(title)}</h2>` : ''
  const copyClass = `cta-line cta-copy cta-copy--${config.alignment}${config.background === 'subtle' ? ' cta-copy--panel' : ''}${config.fontSize === '16' || config.fontSize === '20' ? ` cta-copy--fs${config.fontSize}` : ''}`
  const description = config.showDescription && rich && hasMarkup(config.description)
    ? `<div class="${copyClass} rich-copy">${rich.apply(String(config.description), true, true)}</div>` // formatted copy (already sanitised)
    : config.showDescription
    ? textParagraphs(config.description, `cta-line cta-copy cta-copy--${config.alignment}${config.background === 'subtle' ? ' cta-copy--panel' : ''}${config.fontSize === '16' || config.fontSize === '20' ? ` cta-copy--fs${config.fontSize}` : ''}`, config.alignment === 'justify' ? hyphenate : undefined)
    : ''
  // A button only points at the order form while that form is on the page.
  const button = config.showButton && orderEnabled && config.buttonText.trim()
    ? `<div class="cta-stack"><a class="cta-btn" href="#order-form">${escapeHtml(config.buttonText.trim())}</a></div>` : ''
  const note = config.showNote && config.note.trim() ? `<p class="cta-note">${escapeHtml(config.note.trim())}</p>` : ''
  if (!heading && !description && !button && !note) return ''
  const label = heading ? `aria-labelledby="${ids.title}"` : `aria-label="${escapeHtmlAttr(title)}"`
  return `<section class="section cta-band" id="${ids.section}" ${label}>${heading}${description}${button}${note}</section>`
}

// This page is a lead funnel: nothing on it may lead away from it. A footer link is kept only if it stays on the page (#anchor), is
// customer care (tel:, mailto:), or is a site path, which is sent to THIS product page (so a saved "/" Home link cannot reach the homepage).
// Any other destination (https://, another path) is dropped, even if an older save still holds it.
// One small shared icon per kind of link (the sprite is already in the page): a bigger, clearer thing to tap than a bare word.
function footerIcon(target, label) {
  if (target.startsWith('#order-form')) return 'icon-cart'
  if (/^tel:/i.test(target)) return 'icon-phone'
  if (/^mailto:/i.test(target)) return 'icon-mail'
  if (/^\/[^/]*\/?$/.test(target)) return 'icon-home'
  return /support|help|contact|whatsapp|chat/i.test(label) ? 'icon-chat' : 'icon-chevron-right'
}

function footerLinks(storefront, orderEnabled, home) {
  const supportHref = `mailto:${SUPPORT_EMAIL}`
  const saved = storefront.footer.links.map((link) => ({ label: link.label.trim(), href: String(link.href ?? '').trim() }))
  // A saved "Home" link ("/") only reloads this same page on a funnel page, so it is shown as the support email link instead (once:
  // not at all if the footer already has that email link). Pages saved before this change are fixed on their next build.
  const hasSupport = saved.some((link) => link.href.toLowerCase() === supportHref)
  let supportShown = hasSupport
  return saved.map((link) => {
    if (link.href !== '/') return link
    if (supportShown) return { label: '', href: '' }
    supportShown = true
    return { label: SUPPORT_EMAIL_LABEL, href: supportHref }
  }).flatMap((link) => {
    const label = link.label
    const href = link.href
    if (!label || !isSafeFooterHref(href)) return []
    if (href === '#order-form' && !orderEnabled) return []
    const target = href.startsWith('/') ? (href === '/' ? home : '') : /^(#|tel:|mailto:)/i.test(href) ? href : ''
    return target ? [`<li><a href="${escapeUrl(target)}"><svg class="icon" aria-hidden="true"><use href="#${footerIcon(target, label)}"></use></svg>${escapeHtml(label)}</a></li>`] : []
  }).join('')
}

/**
 * renderProduct(snapshot, opts) => html
 *
 * opts (all optional so the function stays pure and testable):
 *   css, jsPath, csp, buildId, maxOrderQuantity
 *   siteUrl          real https origin, no trailing slash. Makes canonical, og:url and og:image absolute.
 *   deliveryBase     where uploaded images are served from (default /media), same as the browser's.
 *   sprite, runtimeConfig, inlineScripts, turnstileSiteKey
 *                    taken by scripts/build-site.mjs from the built product page the CSP hashes were
 *                    computed from, so a published page carries byte-identical copies.
 */
export function renderProductWith(template, snapshot, opts = {}) {
  const { css = '', jsPath = '/site.js', csp = '', buildId = '', siteUrl = '', deliveryBase = '/media' } = opts

  if (!validateSlug(snapshot.slug)) {
    throw new Error(`refusing to render product with invalid slug: ${JSON.stringify(snapshot.slug)}`)
  }

  const p = snapshot.product
  const page = snapshot.page ?? {}
  const rich = createRich({ slug: p.slug }) // formatted copy turns its style attributes into one hashed <style> block (only when the page has any)
  const storefront = normalizeStorefront(page.storefront)
  const orderEnabled = storefront.sections.order.enabled
  const galleryEnabled = storefront.sections.gallery.enabled
  // The public marker of this publish (pub_ + 20 hex). It must be passed in: a page without one could never be
  // verified as live, so rendering without it is an error rather than a silent "pub_0".
  const publishId = snapshot.publishRef
  if (!/^pub_[0-9a-f]{20}$/.test(publishId ?? '')) {
    throw new Error(`refusing to render ${snapshot.slug}: missing or malformed publishRef`)
  }

  // The Worker serves each page at /<slug>/ (and /<slug>); crawlers need the absolute form.
  const canonicalUrl = `${siteUrl}/${snapshot.slug}/`

  const images = list(snapshot.images)
  const hero = images[0]
  const heroSrc = hero ? mediaUrl(hero.r2Key, deliveryBase) : ''
  const heroAlt = page.heroAlt || p.name
  const ogImage = absoluteUrl(heroSrc, siteUrl)
  // The admin's SEO fields were saved and published but never used. Fall back to the old derived values when they are empty.
  const title = (p.seoTitle && String(p.seoTitle).trim()) || `${p.name} - ${SITE_NAME}`
  const description = (p.seoDescription && String(p.seoDescription).trim()) || (p.description ?? '')

  const ogImageTags = ogImage
    ? [
        `<meta property="og:image" content="${escapeUrl(ogImage)}">`,
        ...(ogImage.startsWith('https://') ? [`<meta property="og:image:secure_url" content="${escapeUrl(ogImage)}">`] : []),
        ...(imageTypeOf(ogImage) ? [`<meta property="og:image:type" content="${imageTypeOf(ogImage)}">`] : []),
        ...(hero.width && hero.height ? [`<meta property="og:image:width" content="${Number(hero.width)}">`, `<meta property="og:image:height" content="${Number(hero.height)}">`] : []),
        `<meta property="og:image:alt" content="${escapeHtmlAttr(heroAlt)}">`,
      ].join('\n')
    : ''
  const twitterImageTags = ogImage
    ? `<meta name="twitter:image" content="${escapeUrl(ogImage)}">\n<meta name="twitter:image:alt" content="${escapeHtmlAttr(heroAlt)}">`
    : ''

  // Static first photo: byte-for-byte what the carousel requests first (same src, srcset and sizes), so the
  // script taking over later costs no second download. It is also preloaded with the same srcset.
  const imageMode = opts.imageMode === 'derivative' ? 'derivative' : 'transform'
  const imgOpts = { key: hero?.r2Key, slot: 'gallery', mode: imageMode, deliveryBase }
  const widths = DEFAULT_WIDTHS.gallery
  const midWidth = widths[Math.min(1, widths.length - 1)]
  const heroSrcOpt = hero ? imageUrl({ ...imgOpts, width: midWidth, quality: DEFAULT_QUALITY.gallery }) : ''
  const heroSrcset = hero ? srcsetFor(imgOpts) : ''
  // The WHOLE gallery is printed as the finished carousel track (slides only; arrows and dots are an absolutely-placed
  // overlay the script adds, so adding them moves nothing). The script then only wires it up. Before, the script deleted
  // the painted hero and built a new one, which showed a blank box on slow phones and was HTML generated after delivery.
  // The first slide is byte-for-byte the old hero image (same src, srcset, sizes), so the preload below still matches.
  const slideHtml = (img, i) => {
    const src = i === 0 ? heroSrcOpt : imageUrl({ key: img.r2Key, slot: 'gallery', mode: imageMode, deliveryBase, width: midWidth, quality: DEFAULT_QUALITY.gallery })
    if (!src) return ''
    const set = i === 0 ? heroSrcset : srcsetFor({ key: img.r2Key, slot: 'gallery', mode: imageMode, deliveryBase })
    const alt = i === 0 ? heroAlt : (img.altText ?? '')
    const dim = widths[widths.length - 1]
    // Photos after the first are HELD (data-src): printed as ordinary src they were fetched at the same moment as the hero and shared a slow
    // connection with it. releaseHeldImages() (site bundle) turns them into real src/srcset as soon as the hero has loaded.
    const held = i === 0 ? ['src', 'srcset'] : ['data-src', 'data-srcset']
    return `<div class="carousel-slide"><img ${held[0]}="${escapeUrl(src)}"${set ? ` ${held[1]}="${escapeHtmlAttr(set)}" sizes="${escapeHtmlAttr(DEFAULT_SIZES.gallery)}"` : ''} alt="${escapeHtmlAttr(alt)}" width="${dim}" height="${dim}"${i === 0 ? ' fetchpriority="high"' : ' loading="lazy"'} decoding="async"></div>`
  }
  const slides = heroSrcOpt ? images.map(slideHtml).join('') : ''
  const heroHtml = slides
    ? `<div class="carousel-wrap"><div class="carousel" role="region" aria-roledescription="carousel" aria-label="Product photos" tabindex="0">${slides}</div></div>`
    : ''
  const heroOrigin = originOf(heroSrcOpt)
  const sameOrigin = heroOrigin && heroOrigin === originOf(siteUrl)
  const preconnect = galleryEnabled && heroOrigin && !sameOrigin ? `<link rel="preconnect" href="${escapeUrl(heroOrigin)}">` : ''
  const preload = galleryEnabled && heroSrcOpt
    ? `<link rel="preload" as="image" href="${escapeUrl(heroSrcOpt)}"${heroSrcset ? ` imagesrcset="${escapeHtmlAttr(heroSrcset)}" imagesizes="${escapeHtmlAttr(DEFAULT_SIZES.gallery)}"` : ''} fetchpriority="high">`
    : ''
  const carouselAttrs = ''

  const ldImages = images.map((i) => absoluteUrl(mediaUrl(i.r2Key, deliveryBase), siteUrl)).filter(Boolean)

  const orderLabelSlots = Object.fromEntries(Object.entries(storefront.order.labels).map(([key, value]) => [
    `LABEL_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`, escapeHtml(value),
  ]))
  const footerCopy = [storefront.footer.copyright.trim(), storefront.footer.text.trim()].filter(Boolean).join(' ')
  const stickTarget = orderEnabled ? '#order-form' : (storefront.sections.footer.enabled ? '.site-footer' : '#main-content')

  // Slots: key -> escaped replacement value.
  const slots = {
    PAGE_TITLE: escapeHtmlAttr(title),
    META_DESCRIPTION: escapeHtmlAttr(description),
    STOREFRONT_PUBLISH_ID: publishId,
    STOREFRONT_BUILD_ID: escapeHtmlAttr(buildId),
    CANONICAL_URL: escapeUrl(canonicalUrl),
    OG_TITLE: escapeHtmlAttr(title),
    OG_DESCRIPTION: escapeHtmlAttr(description),
    OG_URL: escapeUrl(canonicalUrl),
    OG_IMAGE_TAGS: ogImageTags,
    PRODUCT_PRICE_AMOUNT: String(Math.round(Number(p.price ?? 0) / 100)),
    TWITTER_TITLE: escapeHtmlAttr(title),
    TWITTER_DESCRIPTION: escapeHtmlAttr(description),
    TWITTER_IMAGE_TAGS: twitterImageTags,
    HERO_PRECONNECT: preconnect,
    HERO_PRELOAD: preload,
    HERO_HTML: heroHtml,
    CAROUSEL_ATTRS: carouselAttrs,
    BODY_DATA_SLUG: escapeHtmlAttr(snapshot.slug),
    BODY_DATA_PRODUCT_ID: String(p.id ?? 0),
    SKIP_LINK: orderEnabled
      ? '<a href="#order-form" class="skip-link">Skip to order form</a>'
      : '<a href="#main-content" class="skip-link">Skip to main content</a>',
    HEADER_STICK_ATTRS: ` data-stick data-stick-show="100" data-stick-hide="${stickTarget}" data-stick-hide-px="50"`,
    // Phone-only bottom order button, managed per product in the admin (storefront.dock). Shown by the same stick.js state
    // as the header (body.stick-on) and tucked away by CSS while the order form is on screen or already passed.
    ORDER_DOCK: orderEnabled && storefront.dock.enabled
      ? (() => { const t = storefront.dock.text.trim() || DOCK_DEFAULT_TEXT; const off = bestPackageOff(snapshot.product, snapshot.discountTiers); return `<div class="order-dock"${off ? ` data-off="${off}"` : ''}><a class="order-dock-btn" href="#order-form" tabindex="-1" aria-label="${escapeHtml(t)}">${dockArt(escapeHtml(t), t === DOCK_DEFAULT_TEXT)}</a></div>` })() : '',
    // The offer strip's animation (storefront.effects): the ACTIVE effect's id and its switched-on messages, as inert data the storefront
    // reads when the strip needs it. Only that effect's stylesheet is ever fetched. An empty id means "no animation"; no block at all
    // (a page published before this existed) means the default effect with its default words.
    FX_DATA: orderEnabled ? fxData(storefront.effects) : '',
    // An empty dark strip of the offer strip's exact size, so the strip never pops in and pushes the form down (offerStrip.js adopts it).
    FX_PRE: orderEnabled ? '<div class="dkpre" aria-hidden="true"></div>' : '',
    NAV_CTA: orderEnabled ? `<a class="nav-cta" href="#order-form">${escapeHtml(storefront.nav.orderText)}</a>` : '',
    PRODUCT_HOME: escapeUrl(`/${snapshot.slug}/`), // logo, breadcrumbs: back to this same page, never the site homepage
    HOME_TEXT: escapeHtml(storefront.nav.homeText),
    CATEGORY_TEXT: escapeHtml(storefront.nav.categoryText),
    BREADCRUMB_NAME: escapeHtml(p.name),
    PRODUCT_NAME: escapeHtml(p.name),
    RATING_VALUE: escapeHtml(page.ratingValue ?? '4.9'),
    RATING_COUNT: escapeHtml(page.ratingCount ?? '0'),
    DELIVERY_BADGE: escapeHtml(page.deliveryBadge || 'Free delivery in Lagos & Ogun'),
    SUMMARY_BLOCK: page.summaryHtml ? (hasBlocks(page.summaryHtml) ? `<div class="rich-copy">${rich.apply(page.summaryHtml, true)}</div>` : `<p>${rich.apply(page.summaryHtml)}</p>`) : '', // sanitised formatted text (adminSchema/copyHtml)
    SUMMARY_BUTTON: storefront.summary.showButton && orderEnabled && storefront.summary.buttonText.trim()
      ? `<a class="cta-btn cta-summary" href="#order-form">${escapeHtml(storefront.summary.buttonText.trim())}</a>` : '',
    TRUST_ROW: trustRow(page),
    BENEFITS_SECTION: benefitsSection(page),
    TESTIMONIALS_SECTION: testimonialsSection(snapshot, deliveryBase, imageMode),
    WHATSAPP_SECTION: whatsappSection(snapshot, deliveryBase, imageMode),
    HOW_TO_SECTION: howToSection(page),
    FAQ_SECTION: faqSection(page),
    CTA_TEXT: escapeHtml(sectionTitle(page, 'order', DEFAULT_SECTION_TITLES.order)),
    ORDER_INTRO: textParagraphs(storefront.order.intro, 'order-intro'),
    ORDER_SUBMIT_NOTE: storefront.order.submitNote.trim()
      ? `<p class="submit-note">${escapeHtml(storefront.order.submitNote.trim())}</p>` : '',
    ...orderLabelSlots,
    MIDDLE_CTA_SECTION: ctaSection('middleCta', page, storefront, orderEnabled, opts.hyphenate, rich),
    FINAL_CTA_SECTION: ctaSection('finalCta', page, storefront, orderEnabled, opts.hyphenate, rich),
    FOOTER_LINKS: footerLinks(storefront, orderEnabled, `/${snapshot.slug}/`),
    FOOTER_COPY: footerCopy ? `<p class="footer-copyright">${escapeHtml(footerCopy)}</p>` : '',
    MAX_ORDER_QUANTITY: String(Number(opts.maxOrderQuantity ?? 20)),
    STATE_OPTIONS: stateOptions(snapshot.paymentRules),
    TURNSTILE_SITE_KEY: escapeHtmlAttr(opts.turnstileSiteKey ?? ''),
    CSS_INLINE: css,
    APP_JS_PATH: jsPath.replace(/^\//, ''),
    CSP_META: csp ? `<meta http-equiv="Content-Security-Policy" content="${escapeHtmlAttr(rich.csp(csp))}">` : '',
    RUNTIME_CONFIG: opts.runtimeConfig ?? '',
    PAGE_DATA: pageDataScript(snapshot),
    INLINE_SCRIPTS: opts.inlineScripts ?? '',
    SVG_SPRITE: opts.sprite ?? '',
    JSON_LD: `<script type="application/ld+json">${jsonLd(snapshot, canonicalUrl, ldImages)}</script>`,
  }

  // One pass over the TEMPLATE: a value that happens to contain "{{SOMETHING}}" (a product
  // description, say) is data and is never re-scanned. An unknown slot in the template is a
  // template/renderer mismatch, and shipping literal {{SLOT}} text would be a bug, so fail hard.
  const unknown = []
  const html = template.replace(/\{\{([A-Z_]+)\}\}/g, (match, key) => {
    if (Object.hasOwn(slots, key)) return slots[key]
    unknown.push(match)
    return match
  })
  if (unknown.length) throw new Error(`unreplaced template slots: ${unknown.join(', ')}`)
  if (opts.out) opts.out.lazyCss = rich.lazyCss() // for whoever serves the page: the file its <link data-rc> points to
  return rich.inject(arrangeSections(html, page, escapeHtml, { productName: p.name }))
}
