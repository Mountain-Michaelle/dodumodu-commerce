import { z } from "zod";
import { orderSchema } from "./orderSchema";

export const MAX_CART_LINES = 12;

/** One line of a cart: which product (its public slug), which package, how many. Never a price. */
export const cartItemSchema = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  packageId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(),
  quantity: z.number().int().min(1).max(100), // the real ceiling (MAX_ORDER_QUANTITY) is applied by the order service
});

export const cartQuoteSchema = z.object({
  items: z.array(cartItemSchema).min(1).max(MAX_CART_LINES),
});

// Reuses the order form's own field rules (name, phone, address, state, delivery day, honeypot, bot-check token), so a cart can
// never accept what a single order would refuse. Payment is always "pay now" for a cart, so that field does not exist here.
export const cartCheckoutSchema = cartQuoteSchema.extend({
  idempotencyKey: orderSchema.shape.idempotencyKey,
  turnstileToken: orderSchema.shape.turnstileToken,
  checkSignal: orderSchema.shape.checkSignal,
  website: orderSchema.shape.website,
  customerName: orderSchema.shape.customerName,
  customerEmail: orderSchema.shape.customerEmail,
  phone: orderSchema.shape.phone,
  address: orderSchema.shape.address,
  state: orderSchema.shape.state,
  deliveryDate: orderSchema.shape.deliveryDate,
});

export type CartItemInput = z.infer<typeof cartItemSchema>;
export type CartCheckoutInput = z.infer<typeof cartCheckoutSchema>;
