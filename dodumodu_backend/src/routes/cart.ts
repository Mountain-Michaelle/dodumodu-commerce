import { Hono } from "hono";
import type { Env } from "../env";
import { createDb } from "../db";
import { cartQuoteSchema, cartCheckoutSchema } from "../validation/cartSchema";
import { alertRateLimited } from "../services/rateLimitAlerts";
import { cartService, CartError, isCartReference } from "../services/cartService";
import { verifyTurnstileOutcome } from "./orders";
import { logError } from "../shared/logger";

export const cartRoute = new Hono<{ Bindings: Env }>();

async function readJson(c: { req: { header(n: string): string | undefined; text(): Promise<string> } }, max: number): Promise<unknown | "too_large" | "bad"> {
  if (Number(c.req.header("content-length") ?? "0") > max) return "too_large";
  const text = await c.req.text();
  if (text.length > max) return "too_large";
  try { return JSON.parse(text); } catch { return "bad"; }
}

// What the cart page shows: names, pictures, prices - all computed here. Read-only; nothing is stored.
cartRoute.post("/api/cart/quote", async (c) => {
  const body = await readJson(c, 8 * 1024);
  if (body === "too_large") return c.json({ error: "Request too large" }, 413);
  const parsed = body === "bad" ? null : cartQuoteSchema.safeParse(body);
  if (!parsed?.success) return c.json({ error: "Invalid request" }, 400);
  const quote = await cartService.quote(createDb(c.env.DATABASE_URL), c.env, parsed.data.items);
  return c.json(quote, 200, { "Cache-Control": "no-store" });
});

// One payment for the whole cart. Off until CART_CHECKOUT=on, so the route can be deployed and tested in Paystack test mode first.
cartRoute.post("/api/cart/checkout", async (c) => {
  if ((c.env.CART_CHECKOUT ?? "").trim().toLowerCase() !== "on") {
    return c.json({ error: "cart_checkout_off", message: "Paying for a whole cart is not switched on yet. You can still order each product from its own page." }, 503);
  }
  const body = await readJson(c, 16 * 1024);
  if (body === "too_large") return c.json({ error: "Request too large" }, 413);
  const parsed = body === "bad" ? null : cartCheckoutSchema.safeParse(body);
  if (!parsed?.success) return c.json({ error: "Invalid request", fields: parsed ? parsed.error.flatten().fieldErrors : undefined }, 400);
  const input = parsed.data;

  // Honeypot: a field no person can see. A bot that fills it gets a plausible refusal and nothing is stored.
  if ((input.website ?? "").trim() !== "") return c.json({ error: "payment_unavailable", message: "Payment could not be started. Please try again shortly." }, 502);

  const ip = c.req.header("cf-connecting-ip") ?? "";
  let botCheck: "verified" | "unverified" | "missing" | "failed" = "missing";
  const riskFlags: string[] = [];
  if (input.turnstileToken) {
    const outcome = await verifyTurnstileOutcome(c.env, input.turnstileToken, ip, input.idempotencyKey);
    botCheck = outcome === "ok" ? "verified" : outcome === "failed" ? "failed" : "unverified";
  }
  if (botCheck === "failed") riskFlags.push("bot_check_failed");
  if (botCheck === "missing") riskFlags.push("check_none");

  const db = createDb(c.env.DATABASE_URL);
  try {
    const result = await cartService.checkout(db, c.env, input, { ip: ip || null, deviceId: null, clientKind: null, botCheck, riskFlags });
    return c.json(result, 200, { "Cache-Control": "no-store" });
  } catch (err) {
    if (err instanceof CartError) {
      if (err.status === 429) alertRateLimited(c, "cart_open", err.message);
      return c.json({ error: err.code, message: err.message, ...(err.code === "cart_changed" ? { quote: err.detail } : {}) }, err.status as 400);
    }
    logError("cart_checkout_unhandled", err, {});
    return c.json({ error: "payment_unavailable", message: "Something went wrong. Nothing was charged. Please try again." }, 500);
  }
});

// Paystack sends the customer's browser here. The query string is only a prompt: the payment is verified with Paystack
// server-to-server and applied to every order in the cart before the customer lands on the thank-you page.
cartRoute.get("/api/cart/paystack-callback", async (c) => {
  const reference = c.req.query("reference") ?? c.req.query("trxref") ?? "";
  const site = (c.env.SITE_URL ?? "").replace(/\/+$/, "") || new URL(c.req.url).origin;
  if (!isCartReference(reference)) return c.redirect(`${site}/cart/`, 303);
  const db = createDb(c.env.DATABASE_URL);
  try { await cartService.settle(db, c.env, reference, "callback"); } catch (err) { logError("cart_callback_settle_failed", err, { reference }); }
  return c.redirect(`${site}/cart/thank-you/?reference=${encodeURIComponent(reference.toLowerCase())}`, 303);
});

// Read-only: a reference can reveal only its own payment state and what was bought, never customer details.
cartRoute.get("/api/cart/status/:reference", async (c) => {
  const reference = c.req.param("reference") ?? "";
  if (!isCartReference(reference)) return c.json({ error: "Invalid reference" }, 400);
  const summary = await cartService.summary(createDb(c.env.DATABASE_URL), reference);
  if (!summary) return c.json({ error: "Not found" }, 404);
  return c.json(summary, 200, { "Cache-Control": "no-store" });
});
