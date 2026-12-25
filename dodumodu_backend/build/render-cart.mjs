// The cart page (/cart/) and the thank-you page (/cart/thank-you/): static shells filled at build time from the cart frame
// (dodumodu_site/cart/index.html). They hold no product data: the screens are drawn in the browser from the visitor's cart
// and the server's quote. What IS built in: the header and footer (the homepage's own components, so both stay identical),
// the address of the API, the image delivery settings and the bot-check site key.
import { createHash } from 'node:crypto'
import { buildHomeModel } from './home/model.mjs'
import { renderHeader, renderFooter } from './home/sections.mjs'
import { escapeHtmlAttr } from './render-core.mjs'
import { SITE_NAME } from './site-name.mjs'

const sha256b64 = (s) => createHash('sha256').update(s).digest('base64')
const CHALLENGES = 'https://challenges.cloudflare.com'
const originOf = (url) => { try { return /^https?:\/\//i.test(url) ? new URL(url).origin : null } catch { return null } }

/** Same shape as the homepage's policy, plus what the cart really does: call the API, load thumbnails, and (with a site key) run the bot check. */
export function cartCsp({ styleHash, imageOrigins = [], connectOrigins = [], turnstile = false }) {
  return [
    "default-src 'none'",
    `script-src 'self'${turnstile ? ' ' + CHALLENGES : ''}`,
    `style-src 'sha256-${styleHash}'`,
    `img-src 'self' data:${imageOrigins.length ? ' ' + imageOrigins.join(' ') : ''}`,
    `connect-src 'self'${connectOrigins.length ? ' ' + connectOrigins.join(' ') : ''}`,
    ...(turnstile ? [`frame-src ${CHALLENGES}`] : []),
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "object-src 'none'",
  ].join('; ')
}

// Icons only the cart screens use (the add button and header icon come with the shared header).
const ICONS = '<svg class="hd-icons" aria-hidden="true" focusable="false"><symbol id="cart-trash" viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></symbol><symbol id="cart-bag" viewBox="0 0 24 24"><path d="M5 8h14l-1 12H6zM9 8V6a3 3 0 0 1 6 0v2"/></symbol><symbol id="cart-check" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10"/><path d="m7.5 12.5 3 3 6-6.5"/></symbol></svg>'

const VIEWS = {
  cart: { title: `Your cart | ${SITE_NAME}`, main: '<h1>Shopping cart</h1><div id="cart-root" aria-live="polite"><noscript><p class="note">The cart needs JavaScript. You can still order any product from its own page.</p></noscript></div>' },
  done: { title: `Thank you | ${SITE_NAME}`, main: '<div id="cart-root" aria-live="polite"><noscript><p class="note">Your payment is being confirmed. We will contact you on the phone number you gave.</p></noscript></div>' },
}

function assertCartPage(html, sheet) {
  const scripts = html.match(/<script\b[^>]*>/gi) ?? []
  if (scripts.length !== 1 || !/\ssrc=/.test(scripts[0])) throw new Error('cart page must carry exactly one external script and nothing inline')
  const body = html.replace(sheet, '').replace(/<style>[\s\S]*?<\/style>/, '')
  for (const tag of body.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*)>/gi)) {
    for (const a of tag[2].matchAll(/([^\s"'=<>\/]+)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/g)) {
      const attr = a[1].toLowerCase()
      if (attr === 'style') throw new Error('cart page must not carry a style="" attribute (the CSP allows only the hashed sheet)')
      if (/^on[a-z]/.test(attr)) throw new Error('cart page must not carry an inline event handler')
    }
  }
}

/**
 * @param frame  dist/cart/frame.html (tokens still in place)
 * @param rows   the published snapshots (only the footer's wording is read from them)
 * @param opts   { css, sprite, deliveryBase, imageMode, siteUrl, apiBase, turnstileSiteKey, flagshipSlug }
 * @returns { cart: {html, csp}, done: {html, csp} }
 */
export function renderCartPages(frame, rows, opts) {
  const { css, sprite = '', deliveryBase = '/media', imageMode = 'transform', apiBase = '', turnstileSiteKey = '', flagshipSlug = 'glow-serum' } = opts
  const model = buildHomeModel(rows, { flagshipSlug })
  // A header and footer with no search, menu or offers: the cart page has only the logo and the cart link.
  const bare = { items: [], offer: null, reviews: [], footer: model.footer, featured: null }
  const key = /^[A-Za-z0-9_-]{8,80}$/.test(turnstileSiteKey) ? turnstileSiteKey : ''
  const head = [
    `<meta name="dm-api" content="${escapeHtmlAttr(apiBase)}">`,
    `<meta name="dm-img-base" content="${escapeHtmlAttr(deliveryBase)}">`,
    `<meta name="dm-img-mode" content="${escapeHtmlAttr(imageMode)}">`,
    `<meta id="cf-turnstile-key" name="dm-check" content="${escapeHtmlAttr(key)}">`,
  ].join('')
  const styleHash = sha256b64(css)
  const csp = cartCsp({
    styleHash,
    imageOrigins: [originOf(deliveryBase)].filter(Boolean),
    connectOrigins: [originOf(apiBase)].filter(Boolean),
    turnstile: Boolean(key),
  })
  const build = (view) => {
    const v = VIEWS[view]
    const tokens = {
      '{{CART_TITLE}}': v.title, '{{CART_HEAD}}': head, '{{CART_VIEW}}': view, '{{SPRITE}}': sprite, '{{CART_ICONS}}': ICONS,
      '{{HOME_HEADER}}': renderHeader(bare), '{{CART_MAIN}}': v.main, '{{HOME_FOOTER}}': renderFooter(bare),
    }
    let html = frame.replace(/<link rel="stylesheet" href="[^"]+">/, () => `<style>${css}</style>`)
    for (const [token, value] of Object.entries(tokens)) {
      if (!html.includes(token)) throw new Error(`cart frame is missing ${token}`)
      html = html.replace(token, () => value)
    }
    if (/\{\{[A-Z_]+\}\}/.test(html)) throw new Error('cart page still has an unfilled {{TOKEN}}')
    assertCartPage(html.replace(sprite, ''), ICONS)
    return { html, csp }
  }
  return { cart: build('cart'), done: build('done') }
}
