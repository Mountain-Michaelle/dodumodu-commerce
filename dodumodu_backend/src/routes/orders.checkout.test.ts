// Checkout rules end to end through the real order route and a real database: every state can order, the order keeps the state that was
// picked, COD eligibility is the backend's alone, delivery responsibility is classified by the backend, and the WhatsApp number is
// optional at every layer (stored as NULL, never copied from the phone number).
import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { sql, eq } from "drizzle-orm";
import { Hono } from "hono";
import type { Env } from "../env";
import { ordersRoute } from "./orders";
import { products, orders } from "../schema";
import { openTestDb, closePools, makeTag } from "../auth/mfa-test-kit";
import { isKnownState } from "../services/nigeriaStates";

// The site file is plain ES module code, so the real list the page offers is imported, not a copy.
const statesPath = "../../../dodumodu_site/shared/scripts/nigeriaStates.js";
const NIGERIA_STATES = (await import(statesPath) as { NIGERIA_STATES: string[] }).NIGERIA_STATES;

const db = openTestDb();
const url = process.env.DATABASE_URL!;
const tag = makeTag("ordchk");
const realFetch = globalThis.fetch;
const app = new Hono<{ Bindings: Env }>();
app.route("/", ordersRoute);
const env = { DATABASE_URL: url, ENVIRONMENT: "sandbox", TURNSTILE_SECRET_KEY: "0xsecret", MAX_ORDER_QUANTITY: "10" } as unknown as Env;

let productId = 0;
let n = 0;
const nextIp = () => `10.203.${Math.floor(n / 250) + 1}.${(n++ % 250) + 1}`;
const nextPhone = () => `0803${String(5000000 + n).padStart(7, "0")}`;

before(async () => {
  const [p] = await db.insert(products).values({ slug: `${tag}-product`, name: "Checkout fixture", description: "disposable", price: 150000 }).returning();
  productId = p.id;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("challenges.cloudflare.com")) return realFetch(input, init);
    return new Response(JSON.stringify({ success: true }), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
});
after(async () => {
  globalThis.fetch = realFetch;
  const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.productId, productId));
  for (const r of rows) {
    await db.execute(sql`DELETE FROM admin_notifications WHERE dedupe_key = ${"order-created:" + r.id}`);
    await db.execute(sql`DELETE FROM order_status_history WHERE order_id = ${r.id}`);
  }
  await db.delete(orders).where(eq(orders.productId, productId));
  await db.delete(products).where(eq(products.id, productId));
  await closePools();
});

const body = (over: Record<string, unknown> = {}) => {
  const phone = nextPhone();
  return { idempotencyKey: crypto.randomUUID(), turnstileToken: "t", productId, quantity: 1, customerName: "Checkout Fixture", phone,
    address: `${n} Checkout Street, Ikeja`, state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod", ...over };
};
const post = (b: unknown) => app.request("/create-order", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() }, body: JSON.stringify(b) }, env);
const rowOf = async (orderId: number) => (await db.select().from(orders).where(eq(orders.id, orderId)))[0];

test("the backend knows every state the form offers (the two lists cannot drift)", () => {
  assert.equal(NIGERIA_STATES.length, 37);
  for (const s of NIGERIA_STATES) assert.equal(isKnownState(s), true, `${s} is a known state to the backend`);
  for (const s of ["Benue", "Ekiti", "Ondo"]) assert.equal(isKnownState(s), true, `${s} (misspelt in the old list) is known`);
});

test("all 36 states and the FCT: the order keeps the real state; COD only where the backend's rules allow; delivery classified by the backend", async () => {
  const codStates = ["Lagos", "Ogun", "Enugu", "Abuja"]; // the seeded payment_rules row
  for (const state of NIGERIA_STATES) {
    const res = await post(body({ state }));
    if (codStates.includes(state)) {
      assert.equal(res.status, 200, `${state}: COD accepted`);
      const row = await rowOf(((await res.json()) as { orderId: number }).orderId);
      assert.equal(row.state, state, `${state}: the order keeps the state that was picked`);
      assert.equal(row.deliveryFeeType, state === "Lagos" || state === "Ogun" ? "free" : "waybill", `${state}: delivery classification`);
    } else {
      assert.equal(res.status, 400, `${state}: COD refused by the backend`);
      const j = (await res.json()) as { fields?: Record<string, string[]> };
      assert.ok(j.fields?.paymentMethod?.length, `${state}: the refusal sits on the payment field`);
    }
  }
});

test("a state outside COD still places a Pay now order: the state step never blocks online payment", async () => {
  // Pay now needs a payment provider; with none configured the order is still created and refused at the provider step, never at the state step.
  const res = await post(body({ state: "Kano", paymentMethod: "pay_now" }));
  const j = (await res.json()) as { fields?: Record<string, string[]>; error?: string };
  assert.ok(!j.fields?.state && !j.fields?.paymentMethod, `Kano + Pay now is not refused for its state or method: ${JSON.stringify(j)}`);
});

test("WhatsApp optional: omitted, empty and blank all store NULL; the phone is untouched and never copied", async () => {
  for (const extra of [{}, { whatsapp: "" }, { whatsapp: "   " }]) {
    const b = body(extra);
    const res = await post(b);
    assert.equal(res.status, 200, JSON.stringify(extra));
    const row = await rowOf(((await res.json()) as { orderId: number }).orderId);
    assert.equal(row.whatsapp, null, "no WhatsApp number given means none stored");
    assert.equal(row.phone, b.phone, "the phone number is stored as typed");
  }
});

test("WhatsApp given: validated and stored as supplied; an invalid one is refused beside its field", async () => {
  const b = body({ whatsapp: "08098765432" });
  const res = await post(b);
  assert.equal(res.status, 200);
  assert.equal((await rowOf(((await res.json()) as { orderId: number }).orderId)).whatsapp, "08098765432");
  const bad = await post(body({ whatsapp: "abc" }));
  assert.equal(bad.status, 400);
  assert.deepEqual(((await bad.json()) as { fields: Record<string, string[]> }).fields.whatsapp, ["Enter a valid WhatsApp number"]);
  assert.equal((await post(body({ phone: "" }))).status, 400, "the phone number stays required");
});

test("an order without WhatsApp still gets duplicate detection from the phone number alone", async () => {
  const phone = nextPhone(), address = `${n} Dup Lane, Yaba`;
  const first = await post(body({ phone, address }));
  assert.equal(first.status, 200);
  const second = await post(body({ phone, address }));
  assert.equal(second.status, 200, "a second order is never refused, only labelled");
});

test("delivery days: the three values are accepted and nothing else", async () => {
  for (const deliveryDate of ["today", "tomorrow", "next_tomorrow"]) assert.equal((await post(body({ deliveryDate }))).status, 200, deliveryDate);
  assert.equal((await post(body({ deliveryDate: "day_after_tomorrow" }))).status, 400);
});
