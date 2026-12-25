import { sanitizeCopyHtml, looksLikeHtml } from "./copyHtml";
import { z } from "zod";
// displayState ("enugu" -> "Enugu") now lives in services/nigeriaStates alongside
// normalizeState, so there is one definition of what a state looks like rather
// than one here and one there. Matching still never depends on the display form:
// normalizeState is applied to both sides first.
import { normalizeState, displayState } from "../services/nigeriaStates";
import { CTA_ALIGNMENTS, CTA_BACKGROUNDS, CTA_FONT_SIZES, isSafeFooterHref } from "../../../dodumodu_site/shared/scripts/storefrontSections.js";
import { EFFECT_IDS, EFFECT_LIMITS, EFFECT_WHEN } from "../../../dodumodu_site/shared/effects/registry.js";

// Addresses a product may not take, because a page of the site already lives there. "/blog/" is the blog; a product called "blog" would
// write its page over the blog index.
export const RESERVED_PRODUCT_SLUGS = new Set(["blog"]);

export const statusUpdateSchema = z.object({
  toStatus: z.enum(["awaiting_payment", "paid", "failed", "confirmed_cod", "delivered"]),
  reason: z.string().trim().max(300).optional(),
});

// One package of a product: a bundle of `quantity` units sold for ONE bundle `price` (kobo). The same shape is
// used by the admin product route, so there is a single definition of what a package may be.
export const packageOptionSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(120),
  quantity: z.coerce.number().int().min(1).max(1000).default(1),
  price: z.coerce.number().int().positive(),
  // THIS package's own quantity discounts: from `minQuantity` of it, `discountBps` off (100 = 1%, so 27.5% is 2750).
  // Strict numbers, not coerced: a blank field must be an error, never silently 0. Duplicate quantities, ordering and the
  // rest are enforced where packages are normalised (productService.normalizePackages), the one place that saves them.
  discountTiers: z.array(z.object({
    minQuantity: z.number({ error: "Quantity is required" }).int("Quantity must be a whole number").min(1, "Quantity must be 1 or more").max(1000, "Quantity can be at most 1000"),
    discountBps: z.number({ error: "Discount is required" }).int("Discount allows two decimal places at most").min(0, "Discount cannot be negative").max(9000, "Discount can be at most 90%"),
  })).max(20, "A package can have at most 20 discount tiers").default([]),
  // Optional highlight chosen by the admin ("Best for faces"): the storefront draws this package with the ember border and
  // this text as its ribbon. Text only; blank means no highlight. It never takes part in pricing.
  badge: z.string().trim().max(24, "Badge can be at most 24 characters").optional(),
  // Legacy input only (a client from before tiers): one whole percent, read as a single quantity-1 tier. Never stored.
  discountPercent: z.number().int().min(0).max(90).optional(),
});

export const productUpsertSchema = z.object({
  slug: z.string().trim().min(1).max(80).regex(/^[a-z0-9-]+$/).refine((s) => !RESERVED_PRODUCT_SLUGS.has(s), { message: "That address is reserved for the blog (/blog/). Pick another." }),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1),
  price: z.number().int().positive(), // kobo, used to order only when the product has no packages
  packageOptions: z.array(packageOptionSchema).default([]),
  seoTitle: z.string().trim().max(200).optional(),
  seoDescription: z.string().trim().max(300).optional(),
  active: z.boolean().default(true),
});

// Two kinds of proof, one table: a written review card and a WhatsApp
// screenshot. They share ordering and visibility and differ in one thing the
// renderer cares about — whether there is an image at all — so r2_key may be
// empty for a review, while a screenshot without one would render a broken
// frame. That rule spans two fields, which is why it is a refine rather than a
// field rule.
export const testimonialUpsertSchema = z.object({
  // null = "no product chosen" (the panel's empty dropdown); it means the same as leaving the field out.
  productId: z.number().int().positive().nullish().transform((v) => v ?? undefined),
  kind: z.enum(["review", "whatsapp"]).default("review"),
  r2Key: z.string().trim().max(300).default(""),
  title: z.string().trim().min(1).max(200),
  // A screenshot has no written text; a written review needs its quote (checked below).
  description: z.string().trim().default(""),
  displayOrder: z.number().int().default(0),
  width: z.number().int().min(0).max(20000).optional().nullable(),
  height: z.number().int().min(0).max(20000).optional().nullable(),
  variants: z.array(z.object({
    width: z.number().int().positive(),
    key: z.string().min(1).max(300),
  })).max(8).default([]),
  active: z.boolean().default(true),
}).refine((t) => t.kind !== "whatsapp" || t.r2Key.length > 0, {
  message: "A WhatsApp screenshot needs an uploaded image",
  path: ["r2Key"],
}).refine((t) => t.kind === "whatsapp" || t.description.length > 0, {
  message: "A written review needs its quote",
  path: ["description"],
});

// Order list FILTERS only. The page size, the page number, the search term and
// the sort all belong to the shared parser in shared/listQuery.ts, because those
// four are identical for every admin table and re-deciding them per resource is
// how one of them eventually stops being bounded.
//
// The filters own their own keys and ignore everything else in the query string,
// so adding one is a schema edit and nothing else. Absence means "no filter",
// never a default that silently hides rows.
//
// from/to are ISO dates, not timestamps: an operator picking "the 3rd" means a
// whole day. `to` is pushed to the END of its own day, because a naive
// `created_at <= 2026-01-03` excludes almost all of the 3rd and is the kind of
// bug that makes a date filter look broken and get abandoned.
const orderStatusFilter = z.enum([
  "awaiting_payment", "paid", "failed", "confirmed_cod", "delivered", "cancelled", "not_picking",
]);

export const orderListFiltersSchema = z.object({
  status: orderStatusFilter.optional(),
  availableAction: z.enum([
    "today", "yesterday", "this-week", "last-week", "this-month", "last-month",
  ]).optional(),
  paymentMethod: z.enum(["pay_now", "cod"]).optional(),
  productId: z.coerce.number().int().positive().optional(),
  categoryId: z.coerce.number().int().positive().optional(),
  from: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional(),
  to: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional(),
  // Assignment (fulfilment routing). assignedTo is an operator email; unassigned
  // is the assignment-mode view of orders with no owner. They are independent
  // keys with "absence means no filter": if both are sent the two conditions
  // AND together and simply match nothing, which is the truthful answer rather
  // than a guess. The schema stays a plain object so orderListQuerySchema can
  // still .extend() it.
  assignedTo: z.string().trim().toLowerCase().max(320).optional(),
  unassigned: z.enum(["true", "false"]).optional(),
  // Soft-delete visibility. Absent = hide deleted (the normal list). "true"
  // shows ONLY soft-deleted orders; "false" is the explicit default. The list
  // query owns the rule so a deleted order is invisible unless asked for.
  deleted: z.enum(["true", "false"]).optional(),
  // Orders that belong to an open rotating-phone-flood alert ("RPF Suspect"). Absent = no filter.
  abuseTag: z.enum(["rpf_suspect"]).optional(),
  // Pay Now money state (reads payment attempts + audit). Implies Pay Now: COD orders never match.
  paymentState: z.enum(["awaiting", "paid", "failed", "cancelled", "needs_review"]).optional(),
});

export type OrderListFiltersInput = z.infer<typeof orderListFiltersSchema>;

// Kept because the panel and the existing tests reference it, and because a
// status-only listing is genuinely the common case. It is now just the filters
// plus the shared page size ceiling rather than a second, parallel parser.
export const orderListQuerySchema = orderListFiltersSchema.extend({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(1000).default(50),
});

// §5.12 — the whole tier set is replaced together and validated together:
// at least one tier anchored at min_quantity 1 (so an un-tiered quantity
// always resolves to a defined percent, even if it's 0%), no duplicate
// min_quantity values, every percent in 0..100. A bad set is rejected whole,
// never partially applied.
const discountTierSchema = z.object({
  minQuantity: z.number().int().min(1),
  discountPercent: z.number().int().min(0).max(100),
  label: z.string().trim().max(120).optional().nullable(),
  active: z.boolean().default(true),
});

export const discountTiersReplaceSchema = z.array(discountTierSchema)
  .min(1, "At least one discount tier is required")
  .superRefine((tiers, ctx) => {
    const quantities = tiers.map((t) => t.minQuantity);
    if (!quantities.includes(1)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "A tier with min_quantity = 1 is required so every quantity resolves to a defined percent",
      });
    }
    const duplicates = quantities.filter((q, i) => quantities.indexOf(q) !== i);
    if (duplicates.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate min_quantity values: ${[...new Set(duplicates)].join(", ")}`,
      });
    }
  });

// §5.13 — the COD rules (eligible states + the bulk-quantity ceiling).
//
// The state list is normalised on the way IN, not just compared that way at
// read time: the admin types "abuja, lagos,  Lagos ", and the page advertises
// exactly what is stored. Doing it here means the two never disagree, and
// duplicate spellings of one state collapse to the first spelling entered.
//
// An empty list is VALID and means "no COD anywhere" — that's the whole point of
// making it editable; only a malformed payload is rejected.
const stateInput = z.string().trim().min(2).max(60);

export const paymentRulesUpdateSchema = z.object({
  codStates: z.array(stateInput).max(60, "Too many states in the list")
    .transform((states) => {
      const seen = new Map<string, string>();
      for (const state of states) {
        const key = normalizeState(state);
        if (!key) continue;
        if (!seen.has(key)) seen.set(key, displayState(state));
      }
      return [...seen.values()];
    }),
  // 0 is allowed: it turns COD off everywhere without touching the state list,
  // which is the quickest thing to do when a logistics partner lets you down.
  codBulkThreshold: z.number().int("Enter a whole number of items").min(0).max(1000),
});

export type PaymentRulesUpdate = z.infer<typeof paymentRulesUpdateSchema>;


// ---------------------------------------------------------------------------
// Product page content (the CMS fields an admin edits before publishing).
//
// These shapes are the contract between the admin form and the page the
// customer reads: a field that is not here cannot reach the page, and a field
// that is here without a bound is a way for one save to grow past what the
// renderer can hold. So every list is capped and every string is capped.
// ---------------------------------------------------------------------------

const benefitSchema = z.object({
  icon: z.string().trim().max(40).optional().nullable(), // emoji, or an icon name the build knows
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(600),
});

const stepSchema = z.object({
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(600),
});

const faqSchema = z.object({
  q: z.string().trim().min(1).max(200),
  a: z.string().trim().min(1).max(1200),
});

const badgeSchema = z.object({
  icon: z.string().trim().max(40).optional().nullable(),
  text: z.string().trim().min(1).max(80),
});

// The summary is rich text on purpose: it carries inline emphasis today, and
// forcing an admin to give up emphasis to satisfy a schema is how they end up
// typing "very" twice. What it must not carry is markup that executes or reaches
// the network, so every tag is dropped except this short list — and a surviving
// tag is rebuilt from its own name, never from the submitted bytes, so an
// attribute (<a href=...>, onmouseover=..., style=...) cannot ride through in the
// text of a tag we decided to keep.
const ALLOWED_SUMMARY_TAGS = ["strong", "em", "b", "i", "br"];

export function sanitizeSummaryHtml(value: string): string {
  const withoutBlockedBlocks = value.replace(
    /<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi,
    "",
  );
  // Splitting keeps every complete tag as a piece of its own. A piece that is
  // not a tag is text, and text gives up any "<" it still holds - which is what
  // neutralises a fragment like "<strong" without taking the sentence around it
  // down with it. Blanketing the whole field for one stray bracket reads as a
  // save that silently deletes an admin's copy, so it is the fragment that goes.
  const clean = withoutBlockedBlocks
    .split(/(<[^>]+>)/g)
    .map((piece) => {
      if (!piece.startsWith("<")) return piece.replace(/</g, "");
      const name = /<\/?\s*([a-z][a-z0-9]*)/i.exec(piece)?.[1]?.toLowerCase();
      if (!name || !ALLOWED_SUMMARY_TAGS.includes(name)) return "";
      return piece.startsWith("</") ? `</${name}>` : `<${name}>`;
    })
    .join("");
  return clean.trim().slice(0, 4000);
}

// Every field is optional on the way in, because the form saves the section an
// admin is working on rather than a re-serialisation of the whole page: absent
// means "leave that column exactly as it is", and the insert path falls back to
// the column defaults. What is present must still be well-formed — a partial
// save is not a licence to save junk.
//
// The array fields replace wholesale. There is no id to reconcile against and a
// page always shows the whole list, so a merge would have to invent an identity
// for items that never had one.
// ---- Storefront sections (product_pages.storefront) ----
// Closed shapes, bounded copy and optional keys for partial saves. Presentation is
// a closed set of predefined classes; no HTML or CSS is accepted here.
const plainText = (max: number) => z.string().max(max).transform((value) => value.replace(/\r\n?/g, "\n"));
const labelText = (max: number) => z.string().trim().min(1).max(max);
const sectionStateSchema = z.object({
  enabled: z.boolean().optional(),
  order: z.number().int().min(0).max(10000).optional(),
}).strict();
const ctaSchema = z.object({
  showHeading: z.boolean().optional(), showDescription: z.boolean().optional(),
  // Plain text keeps its paragraphs; text that carries HTML formatting is sanitised the same way as the summary.
  description: z.string().max(12000)
    .refine((value) => looksLikeHtml(value) || value.length <= 3000, "Plain text is limited to 3000 characters")
    .transform((value) => (looksLikeHtml(value) ? sanitizeCopyHtml(value, 6000) : value.replace(/\r\n?/g, "\n"))).optional(), showButton: z.boolean().optional(),
  buttonText: plainText(120).optional(), showNote: z.boolean().optional(),
  note: plainText(300).optional(), alignment: z.enum(CTA_ALIGNMENTS).optional(),
  background: z.enum(CTA_BACKGROUNDS).optional(), fontSize: z.enum(CTA_FONT_SIZES).optional(),
}).strict();
const SECTION_KEYS = ["gallery", "summary", "benefits", "testimonials", "middleCta", "whatsapp", "howToUse", "order", "faq", "finalCta", "footer"] as const;
const LABEL_KEYS = ["package", "quantity", "customerName", "phone", "whatsapp", "address", "state", "deliveryDate", "paymentMethod", "questionNotes", "submit"] as const;
const effectTextSchema = z.object({
  main: z.string().trim().min(1).max(EFFECT_LIMITS.main), sub: z.string().trim().max(EFFECT_LIMITS.sub),
  when: z.enum(EFFECT_WHEN), on: z.boolean(),
}).strict();
const effectsSchema = z.object({
  active: z.enum(["", ...EFFECT_IDS] as [string, ...string[]]).optional(),
  items: z.object(Object.fromEntries(EFFECT_IDS.map((id) => [id, z.object({ texts: z.array(effectTextSchema).max(EFFECT_LIMITS.texts).optional() }).strict().optional()]))).strict().optional(),
}).strict();
const seoSchema = z.object({
  focusKeyword: z.string().trim().max(80).optional(),
  brand: z.string().trim().max(60).optional(),
  gtin: z.string().trim().regex(/^\d{0,14}$/, "GTIN is digits only (8, 12, 13 or 14)").optional(),
  mpn: z.string().trim().max(60).optional(),
  availability: z.enum(["InStock", "OutOfStock", "PreOrder", "LimitedAvailability"]).optional(),
  noindex: z.boolean().optional(),
}).strict();
export const storefrontSchema = z.object({
  effects: effectsSchema.optional(),
  seo: seoSchema.optional(),
  sections: z.object(Object.fromEntries(SECTION_KEYS.map((key) => [key, sectionStateSchema.optional()]))).strict().optional(),
  nav: z.object({
    orderText: labelText(120).optional(), homeText: labelText(80).optional(), categoryText: labelText(80).optional(),
  }).strict().optional(),
  dock: z.object({ enabled: z.boolean().optional(), text: labelText(40).optional() }).strict().optional(),
  summary: z.object({
    showRating: z.boolean().optional(), showDeliveryBadge: z.boolean().optional(),
    showSummary: z.boolean().optional(), showTrustBadges: z.boolean().optional(),
    showButton: z.boolean().optional(), buttonText: plainText(120).optional(),
  }).strict().optional(),
  middleCta: ctaSchema.optional(),
  finalCta: ctaSchema.optional(),
  order: z.object({
    intro: plainText(600).optional(), submitNote: plainText(300).optional(),
    labels: z.object(Object.fromEntries(LABEL_KEYS.map((key) => [key, labelText(160).optional()]))).strict().optional(),
  }).strict().optional(),
  footer: z.object({
    copyright: plainText(300).optional(), text: plainText(2000).optional(),
    links: z.array(z.object({
      label: labelText(80),
      href: z.string().trim().min(1).max(300).refine(isSafeFooterHref, "Use a #anchor, tel: or mailto: link (this page is a lead funnel, so links cannot leave it)"),
    }).strict()).max(10).optional(),
  }).strict().optional(),
}).strict();

export const productPageUpsertSchema = z.object({
  // Formatted copy: bold, italic, underline, colour, size, alignment, lists, headings (see copyHtml.ts for what is kept and why).
  summaryHtml: z.string().max(20000).optional()
    .transform((v) => (v === undefined ? undefined : sanitizeCopyHtml(v, 6000))),
  benefits: z.array(benefitSchema).max(12).optional(),
  howToUse: z.array(stepSchema).max(12).optional(),
  faq: z.array(faqSchema).max(20).optional(),
  // One object: the headings for all eight product-page H2 sections. Stable keys
  // (not display text). Optional for partial saves — an omitted key leaves the
  // previously saved value untouched. Unexpected keys are rejected rather than
  // silently stored.
  sectionTitles: z
    .object({
      benefits: z.string().trim().min(1).max(160),
      testimonials: z.string().trim().min(1).max(160),
      whatsapp: z.string().trim().min(1).max(160),
      howToUse: z.string().trim().min(1).max(160),
      faq: z.string().trim().min(1).max(160),
      middleCta: z.string().trim().min(1).max(160),
      order: z.string().trim().min(1).max(160),
      finalCta: z.string().trim().min(1).max(160),
    })
    .strict()
    .optional(),
  ratingValue: z.string().trim().min(1).max(10).optional(),
  ratingCount: z.string().trim().min(1).max(20).optional(),
  trustBadges: z.array(badgeSchema).max(8).optional(),
  deliveryBadge: z.string().trim().max(160).optional(),
  ctaText: z.string().trim().min(1).max(120).optional(),
  heroAlt: z.string().trim().max(200).optional(),
  storefront: storefrontSchema.optional(),
});

export type ProductPageUpdate = z.infer<typeof productPageUpsertSchema>;

// A publish takes no body at all. The snapshot is assembled from what the rows
// already hold, so a body would only be a second, divergent way of saying what
// the page contains — and the two would eventually disagree.
export const publishRequestSchema = z.object({}).strict();
