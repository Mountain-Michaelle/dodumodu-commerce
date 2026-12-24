// Shared product-storefront defaults and normalization. A stored {} means the
// existing storefront; partial saves are merged without resetting other groups.
import { EFFECT_IDS, EFFECT_LIMITS, EFFECT_WHEN, DEFAULT_EFFECT_ID, DEFAULT_EFFECT_TEXTS } from '../effects/registry.js';

export const ORDERABLE_SECTION_IDS = [
  'gallery', 'summary', 'benefits', 'testimonials', 'middleCta',
  'whatsapp', 'howToUse', 'order', 'faq', 'finalCta',
];
export const SECTION_IDS = [...ORDERABLE_SECTION_IDS, 'footer'];
export const SECTION_LABELS = {
  gallery: 'Product gallery', summary: 'Product summary', benefits: 'Benefits',
  testimonials: 'Customer reviews', middleCta: 'Middle call-to-action',
  whatsapp: 'WhatsApp screenshots', howToUse: 'How to use', order: 'Order form',
  faq: 'FAQ', finalCta: 'Final call-to-action', footer: 'Footer',
};
export const CTA_ALIGNMENTS = /** @type {const} */ (['left', 'center', 'right', 'justify']);
export const CTA_BACKGROUNDS = /** @type {const} */ (['none', 'subtle']);
// Description text size of a call-to-action: the site's own size (about 14.7px), or 16px or 20px.
export const CTA_FONT_SIZES = /** @type {const} */ (['default', '16', '20']);
export const DEFAULT_TRUST_BADGES = [
  { icon: 'shield', text: 'Dermatologist tested' },
  { icon: 'truck', text: 'Pay on delivery available' },
  { icon: 'check', text: '10,000+ happy customers' },
];

const section = (order) => ({ enabled: true, order });
const cta = (description, buttonText, note) => ({
  showHeading: true, showDescription: true, description,
  showButton: true, buttonText, showNote: true, note,
  alignment: 'center', background: 'none', fontSize: 'default',
});

/** Where customer questions go. The footer's old "Home" link (which on a funnel page only reloaded the same page) is shown as this email link. */
export const SUPPORT_EMAIL = 'support@dodumo.com';
export const SUPPORT_EMAIL_LABEL = 'Email us';

export const DEFAULT_STOREFRONT = {
  sections: {
    gallery: section(10), summary: section(20), benefits: section(30),
    testimonials: section(40), middleCta: section(50), whatsapp: section(60),
    howToUse: section(70), order: section(80), faq: section(90),
    finalCta: section(100), footer: section(110),
  },
  nav: { orderText: 'Order Now', homeText: 'Home', categoryText: 'Serums' },
  // Phone-only bottom order button. A stored {} keeps it ON, reading 'Place your order now'.
  dock: { enabled: true, text: 'Place your order now' },
  summary: {
    showRating: true, showDeliveryBadge: true, showSummary: true,
    showTrustBadges: true, showButton: true,
    buttonText: 'Order Now · Pay on Delivery',
  },
  middleCta: cta(
    'Free delivery in Lagos & Ogun. Pay on delivery in Lagos, Ogun, Enugu & Abuja.',
    'Order Now', 'Open and check your package before you pay.',
  ),
  finalCta: cta(
    'Free delivery in Lagos & Ogun, and you pay on delivery in Lagos, Ogun, Enugu & Abuja.',
    'Order Now ↑', 'Questions? Call Customer Support from the footer below.',
  ),
  order: {
    intro: 'Complete the form below with your delivery details, review your order and choose how you would like to pay.',
    submitNote: '',
    labels: {
      package: 'Choose a package', quantity: 'Choose quantity',
      customerName: 'Full name', phone: 'Phone number', whatsapp: 'WhatsApp number (if different)',
      address: 'Delivery address', state: 'State', deliveryDate: 'Delivery Day',
      paymentMethod: 'Payment method', questionNotes: 'Anything we should know? (optional)',
      submit: 'Place order',
    },
  },
  footer: {
    copyright: '© 2026 DODUMODU Skincare. All rights reserved.',
    text: 'Pay on delivery in Lagos, Ogun, Enugu & Abuja.',
    links: [
      { label: SUPPORT_EMAIL_LABEL, href: `mailto:${SUPPORT_EMAIL}` },
      { label: 'Order', href: '#order-form' },
      { label: 'Customer Support', href: 'tel:+2348000000000' },
    ],
  },
};

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const copy = (value) => Array.isArray(value)
  ? value.map(copy)
  : record(value)
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]))
    : value;

const effectTexts = (value) => value.slice(0, EFFECT_LIMITS.texts).filter(record).map((t) => ({
  main: typeof t.main === 'string' ? t.main.replace(/\s+/g, ' ').trim().slice(0, EFFECT_LIMITS.main) : '',
  sub: typeof t.sub === 'string' ? t.sub.replace(/\s+/g, ' ').trim().slice(0, EFFECT_LIMITS.sub) : '',
  when: EFFECT_WHEN.includes(t.when) ? t.when : 'any',
  on: typeof t.on === 'boolean' ? t.on : true,
})).filter((t) => t.main);

/**
 * The offer strip's animation: which effect is active ('' = none; only ONE ships at a time) and each effect's own messages.
 * Nothing stored means the first effect with its default words, which is what every page showed before this was editable.
 */
export function normalizeEffects(raw) {
  const source = record(raw) ? raw : {};
  const items = record(source.items) ? source.items : {};
  return {
    active: source.active === '' || EFFECT_IDS.includes(source.active) ? source.active : DEFAULT_EFFECT_ID,
    items: Object.fromEntries(EFFECT_IDS.map((id) => [id, {
      texts: record(items[id]) && Array.isArray(items[id].texts) ? effectTexts(items[id].texts) : copy(DEFAULT_EFFECT_TEXTS),
    }])),
  };
}

/** Fill omitted or malformed settings from the legacy defaults; unknown keys are dropped. */
export function normalizeStorefront(raw) {
  function normalize(defaultValue, value) {
    if (Array.isArray(defaultValue)) {
      if (!Array.isArray(value)) return copy(defaultValue);
      return value.slice(0, 10).filter(record).map((item) => ({
        label: typeof item.label === 'string' ? item.label : '',
        href: typeof item.href === 'string' ? item.href : '',
      }));
    }
    if (record(defaultValue)) {
      const source = record(value) ? value : {};
      return Object.fromEntries(Object.entries(defaultValue).map(([key, fallback]) => [
        key, normalize(fallback, source[key]),
      ]));
    }
    if (typeof defaultValue === 'boolean') return typeof value === 'boolean' ? value : defaultValue;
    if (typeof defaultValue === 'number') {
      return Number.isInteger(value) && value >= 0 && value <= 10000 ? value : defaultValue;
    }
    return typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : defaultValue;
  }
  return { ...normalize(DEFAULT_STOREFRONT, raw), effects: normalizeEffects(record(raw) ? raw.effects : undefined) };
}

function merged(existing, patch) {
  if (!record(patch)) return copy(patch);
  const result = record(existing) ? copy(existing) : {};
  for (const [key, value] of Object.entries(patch)) {
    result[key] = record(value) ? merged(result[key], value) : copy(value);
  }
  return result;
}

export function mergeStorefront(existing, patch) {
  return normalizeStorefront(merged(existing, patch));
}

/** A funnel page links nowhere else: #anchors, telephone and email only, plus "/" (rendered as THIS product page, never the homepage). */
export function isSafeFooterHref(href) {
  if (typeof href !== 'string') return false;
  const value = href.trim();
  if (!value || value.length > 300 || /[\u0000-\u0020\\]/.test(value) || /%0[0-9a-f]|%1[0-9a-f]|%7f/i.test(value)) return false;
  if (value.startsWith('#')) return /^#[A-Za-z][A-Za-z0-9_-]*$/.test(value);
  if (value.startsWith('/')) return value === '/';
  if (/^tel:/i.test(value)) return /^tel:\+?[0-9(). -]{3,40}$/i.test(value);
  if (/^mailto:/i.test(value)) return /^mailto:[^\s@?<>]+@[^\s@?<>]+\.[^\s@?<>]+(?:\?[^\s<>]*)?$/i.test(value);
  return false;
}
