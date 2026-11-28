import { z } from "zod";

// NOTE: deliberately no `subtotal`/`discountPercent`/`discountAmount`/`amount`
// fields — the backend computes all pricing from productId + packageId +
// quantity. §8.1: the client's numbers are never trusted, even if sent.

/**
 * Text that PostgreSQL can actually store.
 *
 * A NUL byte (\u0000) is legal in a JSON string and legal in JavaScript, but
 * PostgreSQL text columns reject it with error 22021 ("invalid byte sequence for
 * encoding UTF8"). Without this check the request passed the whole schema, reached
 * the INSERT, and came back as an unhandled 500 - a server error where the correct
 * answer was a 400, thrown by the database rather than by validation.
 *
 * Found by the edge-case sweep, not by review: nothing in the schema looks like it
 * should care, and no unit test sent a control character.
 *
 * C0 control characters are stripped rather than rejected. A pasted name carrying
 * an invisible control code is still a real customer with a real order to place, and
 * failing them at the door is a lost sale to fix something they cannot see. The NUL
 * is dropped and the order proceeds - the alternative is a 500.
 */
const printable = (max: number) => z.string()
  .transform((value) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ""))
  .pipe(z.string().trim().min(1).max(max));

export const orderSchema = z.object({
  idempotencyKey: z.string().uuid(),
  // Deliberately allowed to be empty, and deliberately NOT a `.min(1)`. Whether a
  // token is required is a deployment question, not a shape question, and
  // verifyTurnstile in routes/orders.ts is the only thing that can answer it:
  // with no secret outside production it skips, and in production a missing token
  // is verified against Cloudflare and fails closed. A `.min(1)` here ran first
  // and rejected the local-dev build — where an empty TURNSTILE_SITE_KEY
  // disables the widget, so turnstile.js resolves without one — with a 400 the
  // customer could do nothing about, and never reached the check that matters.
  // The cap stays: it is a real token, not a free-text field.
  turnstileToken: z.string().trim().max(2048).default(""),
  // What the browser says happened with the check (auto, clicked, refused, ...). A note for the evidence tab only: it is never
  // trusted as proof, never rejects an order (an unknown or over-long value is simply ignored in routes/orders.ts); it is cut to 24 characters.
  checkSignal: z.string().default("").transform((v) => v.trim().slice(0, 24)),
  // Honeypot: rendered off-screen, never filled by a person. Anything in it marks the request as automated.
  website: z.string().max(200).optional(),
  productId: z.number().int().positive(),
  // A product WITH packages is ordered by choosing ONE of them (`packageId`) and how many of it (`quantity`); what the
  // package holds and costs comes from the product row. Without packages, `quantity` is the number of units.
  // The total the customer was SHOWN, in kobo. Never used to price anything: the server computes its own figure and only
  // COMPARES. If they differ (an admin changed a price after the page was built) the order is refused with the current
  // price instead of silently charging something other than what was displayed.
  expectedAmount: z.number().int().min(0).max(1_000_000_000_000).optional(),
  packageId: z.string().min(1).optional(),
  quantity: z.number().int(), // Upper bound (MAX_ORDER_QUANTITY) is checked in orderService — it's env-driven, not a static schema constant
  customerName: printable(120).pipe(z.string().trim().min(2)),
  // Required only for online checkout. COD orders and existing admin-created orders remain compatible.
  customerEmail: z.string().trim().email().max(254).optional(),
  phone: z.string().trim().regex(/^\+?[0-9]{10,14}$/, "Enter a valid phone number"),
  whatsapp: z.string().trim().regex(/^\+?[0-9]{10,14}$/, "Enter a valid WhatsApp number"),
  address: printable(500).pipe(z.string().trim().min(5)),
  state: printable(60).pipe(z.string().trim().min(2)),
  deliveryDate: z.enum(["today", "tomorrow", "next_tomorrow"]),
  paymentMethod: z.enum(["pay_now", "cod"]),
  questionNotes: printable(500).optional(),
});

export const orderCreateSchema = orderSchema.superRefine((value, context) => {
  if (value.paymentMethod === "pay_now" && !value.customerEmail) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["customerEmail"], message: "Enter a valid email address for online payment." });
  }
});

export type OrderInput = z.infer<typeof orderSchema>;
