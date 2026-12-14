// The cart's money path against a real (local) database, with Paystack stubbed at the network edge. Proves: the server prices the cart,
// ONE provider payment is opened with the cart's reference and total, a replay opens nothing new, a verified success marks every order in
// the cart paid exactly once (webhook, callback and reconcile can all arrive), and a provider answer that does not match is never applied.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import { eq, inArray, like, or } from "drizzle-orm";
import { createDb, registerDbDriver } from "../db";
import { pgDriver, closePools } from "../dbDrivers/pg";
import { products, orders, paymentAttempts, paymentOutbox, paymentAuditEvents, orderStatusHistory, cartCheckouts } from "../schema";
import { cartService, CartError } from "./cartService";
import type { Env } from "../env";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is required");
registerDbDriver(pgDriver);
const db = createDb(databaseUrl);
const env = {
  DATABASE_URL: databaseUrl, MAX_ORDER_QUANTITY: "20", SITE_URL: "https://shop.example", ENVIRONMENT: "sandbox",
  PAYSTACK_SECRET_KEY: "sk_test_x", PAYMENT_ENABLED_PROVIDERS: "paystack", PAYMENT_DEFAULT_PROVIDER: "paystack", PAYSTACK_EXPECTED_DOMAIN: "test",
} as unknown as Env;

// ---- Paystack stub -------------------------------------------------------------------------------------------------------
type Sent = { path: string; body: any };
let sent: Sent[] = [];
let verifyAs: { status: string; amount?: number; reference?: string } = { status: "success" };
let failInitialize = false;
const realFetch = globalThis.fetch;
before(() => {
  globalThis.fetch = (async (url: any, init: any) => {
    const u = String(url);
    if (!u.startsWith("https://api.paystack.co")) return realFetch(url, init);
    const path = u.replace("https://api.paystack.co", "");
    const body = init?.body ? JSON.parse(init.body) : null;
    sent.push({ path, body });
    if (path === "/transaction/initialize") {
      if (failInitialize) return new Response(JSON.stringify({ status: false, message: "no" }), { status: 400 });
      return new Response(JSON.stringify({ status: true, data: { authorization_url: "https://checkout.paystack.com/abc", access_code: "ac_1", reference: body.reference } }), { status: 200 });
    }
    const ref = decodeURIComponent(path.split("/").pop()!);
    const cart = await db.select().from(cartCheckouts).where(eq(cartCheckouts.reference, ref)).limit(1);
    return new Response(JSON.stringify({ status: true, data: {
      id: 987654321, reference: verifyAs.reference ?? ref, amount: verifyAs.amount ?? cart[0]?.amountKobo ?? 0, currency: "NGN", status: verifyAs.status, domain: "test",
    } }), { status: 200 });
  }) as typeof fetch;
});

// ---- fixtures ------------------------------------------------------------------------------------------------------------
const made = { products: [] as number[], carts: [] as number[] };
const tag = randomUUID().slice(0, 8);
async function product(name: string, price: number, packageOptions: unknown[] = []) {
  const slug = `cart-test-${tag}-${name}`;
  const [p] = await db.insert(products).values({ slug, name: `Cart ${name}`, description: "fixture", price, packageOptions: packageOptions as any }).returning();
  made.products.push(p.id);
  return p;
}
const base = (items: any[], extra: Record<string, unknown> = {}) => ({
  idempotencyKey: randomUUID(), turnstileToken: "", checkSignal: "", items, customerName: "Cart Tester", phone: "08031234567",
  address: "12 Test Road, Ikeja", state: "Lagos", deliveryDate: "tomorrow" as const, ...extra,
});
const ctx = { ip: "203.0.113.9", deviceId: null, clientKind: null, botCheck: "verified" as const, riskFlags: [] };

afterEach(async () => {
  sent = []; verifyAs = { status: "success" }; failInitialize = false;
  if (!made.carts.length && !made.products.length) return;
  const kids = await db.select().from(orders).where(inArray(orders.productId, made.products.length ? made.products : [0]));
  const ids = kids.map((k) => k.id);
  if (ids.length) {
    await db.delete(paymentOutbox).where(or(...ids.map((id) => like(paymentOutbox.eventKey, `payment:${id}:%`))) as any);
    await db.delete(paymentAuditEvents).where(inArray(paymentAuditEvents.orderId, ids));
    await db.delete(paymentAttempts).where(inArray(paymentAttempts.orderId, ids));
    await db.delete(orderStatusHistory).where(inArray(orderStatusHistory.orderId, ids));
    await db.delete(orders).where(inArray(orders.id, ids));
  }
  if (made.carts.length) await db.delete(cartCheckouts).where(inArray(cartCheckouts.id, made.carts));
  if (made.products.length) await db.delete(products).where(inArray(products.id, made.products));
  made.carts = []; made.products = [];
});
after(async () => { globalThis.fetch = realFetch; await closePools(); });

async function open(items: any[], extra: Record<string, unknown> = {}) {
  const input = base(items, extra);
  const result = await cartService.checkout(db, env, input as any, ctx);
  const [cart] = await db.select().from(cartCheckouts).where(eq(cartCheckouts.reference, result.reference));
  made.carts.push(cart.id);
  return { input, result, cart };
}

test("quote prices every line on the server and flags what is unavailable", async () => {
  const a = await product("plain", 500000);
  const b = await product("pack", 0, [{ id: "p1", label: "1 bottle", quantity: 1, price: 700000 }, { id: "p2", label: "2 bottles", quantity: 2, price: 1200000 }]);
  const q = await cartService.quote(db, env, [{ slug: a.slug, quantity: 1 }, { slug: b.slug, packageId: "p2", quantity: 1 }, { slug: "no-such-product", quantity: 1 }]);
  assert.equal(q.allAvailable, false);
  assert.equal(q.lines[0].amount, 500000);
  assert.equal(q.lines[1].packageLabel, "2 bottles");
  assert.equal(q.lines[1].amount, 1200000);
  assert.equal(q.lines[2].available, false);
  assert.equal(q.total, 1700000, "an unavailable line adds nothing");
  // a stale package id repairs itself to the product's first package, and says which
  const stale = await cartService.quote(db, env, [{ slug: b.slug, packageId: "gone", quantity: 1 }]);
  assert.equal(stale.lines[0].packageId, "p1");
});

test("checkout opens ONE payment for the whole cart and a replay opens nothing new", async () => {
  const a = await product("plain", 500000);
  const b = await product("pack", 0, [{ id: "p1", label: "1 bottle", quantity: 1, price: 700000 }]);
  const { input, result, cart } = await open([{ slug: a.slug, quantity: 1 }, { slug: b.slug, packageId: "p1", quantity: 1 }]);
  assert.equal(result.amount, 1200000);
  assert.match(result.reference, /^ddmc-[a-f0-9]{15}$/);
  assert.equal(cart.status, "awaiting_payment");
  const inits = sent.filter((s) => s.path === "/transaction/initialize");
  assert.equal(inits.length, 1, "Paystack is asked for exactly one transaction");
  assert.equal(inits[0].body.reference, result.reference);
  assert.equal(inits[0].body.amount, "1200000");
  assert.equal(inits[0].body.callback_url, "https://shop.example/api/cart/paystack-callback");
  const kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id));
  assert.equal(kids.length, 2);
  assert.deepEqual(kids.map((k) => k.amount).sort(), [500000, 700000]);
  assert.ok(kids.every((k) => k.status === "awaiting_payment" && k.paymentMethod === "pay_now"));
  const attempts = await db.select().from(paymentAttempts).where(inArray(paymentAttempts.orderId, kids.map((k) => k.id)));
  assert.equal(attempts.length, 2, "each order keeps its own attempt");
  assert.ok(attempts.every((a2) => kids.some((k) => k.reference === a2.reference)), "no order reference is shared with the provider");

  const again = await cartService.checkout(db, env, input as any, ctx);
  assert.equal(again.reference, result.reference);
  assert.equal(again.checkoutUrl, result.checkoutUrl);
  assert.equal((await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id))).length, 2, "no second set of orders");
  assert.equal(sent.filter((s) => s.path === "/transaction/initialize").length, 1);
});

test("a verified success pays every order once, however many times it is reported", async () => {
  const a = await product("plain", 500000);
  const b = await product("plain2", 250000);
  const { result, cart } = await open([{ slug: a.slug, quantity: 1 }, { slug: b.slug, quantity: 3 }]);
  const results = await Promise.all([cartService.settle(db, env, result.reference, "callback"), cartService.settle(db, env, result.reference, "webhook")]);
  assert.deepEqual(results.sort(), ["paid", "paid"]);
  assert.equal(await cartService.settle(db, env, result.reference, "reconcile"), "paid");
  const kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id));
  assert.ok(kids.every((k) => k.status === "paid"));
  const attempts = await db.select().from(paymentAttempts).where(inArray(paymentAttempts.orderId, kids.map((k) => k.id)));
  assert.ok(attempts.every((x) => x.status === "succeeded"), "no attempt is marked overpaid by a repeat");
  assert.equal(new Set(attempts.map((x) => x.providerTransactionId)).size, 2, "each order carries its own transaction id");
  const history = await db.select().from(orderStatusHistory).where(inArray(orderStatusHistory.orderId, kids.map((k) => k.id)));
  assert.equal(history.filter((h) => h.newStatus === "paid").length, 2, "one paid transition per order");
  const [row] = await db.select().from(cartCheckouts).where(eq(cartCheckouts.id, cart.id));
  assert.equal(row.status, "paid");
  const summary = await cartService.summary(db, result.reference);
  assert.equal(summary?.state, "success");
  assert.equal(summary?.items.length, 2);
});

test("an answer that does not match the cart is never applied", async () => {
  const a = await product("plain", 500000);
  const { result, cart } = await open([{ slug: a.slug, quantity: 1 }]);
  verifyAs = { status: "success", amount: 100 };
  assert.equal(await cartService.settle(db, env, result.reference, "callback"), "pending");
  verifyAs = { status: "success", reference: "ddmc-aaaaaaaaaaaaaaa" };
  assert.equal(await cartService.settle(db, env, result.reference, "callback"), "pending");
  const kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id));
  assert.ok(kids.every((k) => k.status === "awaiting_payment"));
  verifyAs = { status: "ongoing" };
  assert.equal(await cartService.settle(db, env, result.reference, "callback"), "pending");
  assert.equal(await cartService.settle(db, env, "ddmc-bbbbbbbbbbbbbbb", "callback"), "unknown_reference");
});

test("a failed payment fails the orders; a later success still pays them", async () => {
  const a = await product("plain", 500000);
  const { result, cart } = await open([{ slug: a.slug, quantity: 1 }]);
  verifyAs = { status: "abandoned" };
  assert.equal(await cartService.settle(db, env, result.reference, "reconcile"), "failed");
  let kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id));
  assert.ok(kids.every((k) => k.status === "failed"));
  verifyAs = { status: "success" };
  assert.equal(await cartService.settle(db, env, result.reference, "webhook"), "paid");
  kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id));
  assert.ok(kids.every((k) => k.status === "paid"), "money received after a failure is not lost");
});

test("when Paystack cannot start the payment nothing is left open", async () => {
  const a = await product("plain", 500000);
  failInitialize = true;
  const input = base([{ slug: a.slug, quantity: 1 }]);
  await assert.rejects(() => cartService.checkout(db, env, input as any, ctx), (e: any) => e instanceof CartError && e.code === "payment_unavailable");
  const [cart] = await db.select().from(cartCheckouts).where(eq(cartCheckouts.idempotencyKey, input.idempotencyKey));
  made.carts.push(cart.id);
  assert.equal(cart.status, "failed");
  const kids = await db.select().from(orders).where(eq(orders.cartCheckoutId, cart.id));
  assert.ok(kids.length === 1 && kids[0].status === "failed");
});

test("an unavailable item stops the checkout before anything is created", async () => {
  const a = await product("plain", 500000);
  await assert.rejects(
    () => cartService.checkout(db, env, base([{ slug: a.slug, quantity: 1 }, { slug: "gone-forever", quantity: 1 }]) as any, ctx),
    (e: any) => e instanceof CartError && e.code === "cart_changed",
  );
  assert.equal(sent.length, 0);
});
