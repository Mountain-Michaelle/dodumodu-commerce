// @ts-nocheck - Playwright and the build helpers (.mjs) ship no type declarations in this package; this file is a test harness, run by tsx.
// REAL-BROWSER, END-TO-END test of the Pay Now -> Paystack -> back flow, against a FAKE Paystack.
//
// What is real:   the built storefront page and its production CSP, a real Chromium (mobile viewport), the unmodified Worker app
//                 (src/app.ts: guard, order route, orderService, paymentService, Paystack adapter, webhook/callback/status/retry
//                 routes), real Postgres with the full migration chain, real HMAC-SHA512 webhook signatures, real server-side verify.
// What is FAKE:   Paystack itself (fake keys, fake API, fake hosted checkout page, fake signed webhooks) and Turnstile (off).
//                 The ONLY interposition is routing the adapter's outbound `fetch("https://api.paystack.co/...")` and the browser's
//                 navigation to https://checkout.paystack.com/... to the fake server. No adapter or route code is replaced.
// What it proves: that the code path works against a provider that behaves like the documented one. It does NOT prove that real
//                 Paystack accepts these requests: a live/test-mode run with real test keys is still required before launch.
//
// Run: DATABASE_URL=postgres://... npm run test:payment:e2e   (needs `npm run build` in dodumodu_site and a migrated test database)
import { normalizePhone } from "../shared/normalizePhone";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { extractPageParts, buildCsp, inlineScriptHashes } from "../../scripts/build-site.mjs";
import { renderProduct } from "../../build/render-product.mjs";
import { app } from "../app";
import type { Env } from "../env";
import { openTestDb, closePools } from "../auth/mfa-test-kit";
import { products, orders, paymentAttempts, paymentWebhookEvents, paymentAuditEvents, paymentOutbox } from "../schema";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright") as typeof import("playwright");
const here = dirname(fileURLToPath(import.meta.url));
const DIST = join(here, "../../../dodumodu_site/dist");
if (!existsSync(DIST)) throw new Error("build the site first: (cd ../dodumodu_site && npm run build)");
const JS = readdirSync(DIST).find((f) => /^site\..*\.min\.js$/.test(f))!;
const CHECK = readdirSync(DIST).find((f) => /^check\..*\.min\.js$/.test(f));
const CSS = readdirSync(DIST).find((f) => /^site\..*\.min\.css$/.test(f))!;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const SHOTS = process.env.SHOTS_DIR; // optional: save screenshots of the modal states for a person to look at
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, name + ".png") }); };
const db = openTestDb();
const tag = "pfe" + randomBytes(4).toString("hex");
const FAKE_SECRET_KEY = "sk_test_" + randomBytes(20).toString("hex");
const FAKE_WEBHOOK_SECRET = randomBytes(24).toString("hex");
const PRICE_KOBO = 1_500_000; // N15,000 (kobo)

// ------------------------------------------------------------------------------------------------------------------------------
// FAKE PAYSTACK
// ------------------------------------------------------------------------------------------------------------------------------
type Txn = { reference: string; amount: number; currency: string; email: string; callback: string; access: string; status: "abandoned" | "success" | "failed"; id: number; metadata: unknown };
const fake = {
  txns: new Map<string, Txn>(),
  byAccess: new Map<string, Txn>(),
  calls: { initialize: 0, verify: 0, webhooksSent: 0, badAuth: 0 },
  initBodies: [] as Array<Record<string, unknown>>,
  // behaviour switches, reset before every test
  initMode: "ok" as "ok" | "http500" | "reset_after_create",
  initDelayMs: 0,
  verifyDelayMs: 0,
  dropWebhook: false,
  duplicateWebhook: false,
  verifyAmountDelta: 0,
  seq: 1000,
  reset() {
    this.txns.clear(); this.byAccess.clear();
    this.calls = { initialize: 0, verify: 0, webhooksSent: 0, badAuth: 0 };
    this.initBodies = [];
    this.initMode = "ok"; this.initDelayMs = 0; this.verifyDelayMs = 0; this.dropWebhook = false; this.duplicateWebhook = false; this.verifyAmountDelta = 0;
  },
};
let fakeBase = "";
let siteBase = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const readBody = (req: http.IncomingMessage) => new Promise<string>((res) => { const c: Buffer[] = []; req.on("data", (d) => c.push(d)); req.on("end", () => res(Buffer.concat(c).toString())); });
const json = (res: http.ServerResponse, status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

function signWebhook(body: string, secret = FAKE_WEBHOOK_SECRET, ts = Math.floor(Date.now() / 1000)): string {
  return `t=${ts},v1=whk_test_${tag}:${createHmac("sha512", secret).update(`${ts}.${body}`).digest("hex")}`;
}
async function sendWebhook(event: "charge.success" | "charge.failed", t: Txn, opts: { secret?: string; amount?: number } = {}) {
  const body = JSON.stringify({ event, data: { id: t.id, reference: t.reference, amount: opts.amount ?? t.amount, currency: t.currency, status: event === "charge.success" ? "success" : "failed", domain: "test" } });
  fake.calls.webhooksSent += 1;
  return fetch(`${siteBase}/paystack-webhook`, { method: "POST", headers: { "content-type": "application/json", "paystack-signature": signWebhook(body, opts.secret) }, body });
}

const fakePaystack = http.createServer(async (req, res) => {
  const url = new URL(req.url!, "http://fake");
  const auth = req.headers.authorization ?? "";
  if (url.pathname.startsWith("/transaction/") && auth !== `Bearer ${FAKE_SECRET_KEY}`) { fake.calls.badAuth += 1; return json(res, 401, { status: false, message: "Invalid key" }); }

  if (req.method === "POST" && url.pathname === "/transaction/initialize") {
    fake.calls.initialize += 1;
    const body = JSON.parse(await readBody(req)) as Record<string, unknown>;
    fake.initBodies.push(body);
    if (fake.initDelayMs) await sleep(fake.initDelayMs);
    if (fake.initMode === "http500") return json(res, 500, { status: false, message: "boom" });
    const reference = String(body.reference);
    const access = "ac_" + randomBytes(8).toString("hex");
    const t: Txn = { reference, amount: Number(body.amount), currency: String(body.currency), email: String(body.email), callback: String(body.callback_url ?? ""), access, status: "abandoned", id: ++fake.seq, metadata: body.metadata };
    fake.txns.set(reference, t); fake.byAccess.set(access, t);
    if (fake.initMode === "reset_after_create") { req.socket.destroy(); return; } // session exists at Paystack, the answer is lost
    return json(res, 200, { status: true, message: "Authorization URL created", data: { authorization_url: `https://checkout.paystack.com/${access}`, access_code: access, reference } });
  }
  if (req.method === "GET" && url.pathname.startsWith("/transaction/verify/")) {
    fake.calls.verify += 1;
    if (fake.verifyDelayMs) await sleep(fake.verifyDelayMs);
    const t = fake.txns.get(decodeURIComponent(url.pathname.split("/").pop()!));
    if (!t) return json(res, 404, { status: false, message: "Transaction reference not found" });
    return json(res, 200, { status: true, message: "Verification successful", data: { id: t.id, reference: t.reference, amount: t.amount + fake.verifyAmountDelta, currency: t.currency, status: t.status, domain: "test" } });
  }
  // The hosted checkout page (what the customer sees on checkout.paystack.com).
  const m = url.pathname.match(/^\/checkout\/(ac_[a-f0-9]+)(\/(pay|decline))?$/);
  if (m) {
    const t = fake.byAccess.get(m[1]);
    if (!t) return res.writeHead(404).end("unknown session");
    if (!m[2]) return res.writeHead(200, { "content-type": "text/html" }).end(`<!doctype html><title>Fake Paystack</title><h1 id="fake-checkout">FAKE PAYSTACK CHECKOUT</h1><p id="amt">NGN ${(t.amount / 100).toFixed(2)}</p><p id="who">${t.email}</p><form method="POST" action="/checkout/${t.access}/pay"><button id="pay">Pay</button></form><form method="POST" action="/checkout/${t.access}/decline"><button id="decline">Cancel</button></form>`);
    const ok = m[3] === "pay";
    t.status = ok ? "success" : "failed";
    // Real Paystack sends the webhook on its own clock, racing the customer's redirect; do the same (not awaited).
    if (!fake.dropWebhook) {
      void sendWebhook(ok ? "charge.success" : "charge.failed", t).catch(() => undefined);
      if (fake.duplicateWebhook) void sendWebhook(ok ? "charge.success" : "charge.failed", t).catch(() => undefined);
    }
    return res.writeHead(302, { location: `${t.callback}${t.callback.includes("?") ? "&" : "?"}trxref=${t.reference}&reference=${t.reference}` }).end();
  }
  res.writeHead(404).end();
});

// The adapter calls fetch("https://api.paystack.co/...") unchanged; only that host is pointed at the fake.
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (u.startsWith("https://api.paystack.co/")) return realFetch(u.replace("https://api.paystack.co", fakeBase), init);
  return realFetch(input as RequestInfo, init);
}) as typeof fetch;

// ------------------------------------------------------------------------------------------------------------------------------
// THE SITE: real built assets + the real Worker app behind one origin
// ------------------------------------------------------------------------------------------------------------------------------
// Cloudflare KV binding stand-in (production has the real one): the rate limiter reads and writes counters here.
function memoryKv() { const m = new Map<string, string>(); return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } }; }
const env = {} as Env;
const backgroundWork = new Set<Promise<unknown>>();
const execCtx = { waitUntil: (p: Promise<unknown>) => { const t = Promise.resolve(p).catch(() => undefined).finally(() => backgroundWork.delete(t)); backgroundWork.add(t); }, passThroughOnException() {} };
const settleBackground = async () => { while (backgroundWork.size) await Promise.allSettled([...backgroundWork]); };

let productId = 0;
let siteServer: http.Server;
let browser: import("playwright").Browser;
let PRODUCT_HTML = "";
const THANK_YOU = () => readFileSync(join(DIST, "thank-you.html"), "utf8").replace("</head>", '<script>window.API_BASE="";</script></head>');
const created: { orderIds: number[] } = { orderIds: [] };
let ipSeq = 0;
let sessionSeq = 0;
const nextIp = () => `10.77.${Math.floor(ipSeq / 250) + 1}.${(ipSeq++ % 250) + 1}`;
const routeLog: Array<{ method: string; path: string; status: number; ms: number }> = [];

before(async () => {
  await new Promise<void>((r) => fakePaystack.listen(0, "127.0.0.1", r));
  fakeBase = `http://127.0.0.1:${(fakePaystack.address() as { port: number }).port}`;

  const [p] = await db.insert(products).values({ slug: `${tag}-serum`, name: "E2E Serum", description: "disposable", price: PRICE_KOBO }).returning();
  productId = p.id;

  const source = readFileSync(join(DIST, "../products/glow-serum/index.html"), "utf8").replace("</head>", '<script>window.API_BASE="";window.IMAGE_DELIVERY_BASE="/media"</script></head>');
  const parts = extractPageParts(source);
  const snapshot = {
    publishRef: "pub_0123456789abcdef0123", slug: `${tag}-serum`,
    product: { id: productId, slug: `${tag}-serum`, name: "E2E Serum", description: "d", price: PRICE_KOBO, packageOptions: [] },
    page: { benefits: [{ icon: "shield", title: "B1", body: "x" }, { icon: "shield", title: "B2", body: "y" }], faq: [{ q: "q?", a: "a" }], howToUse: [{ title: "t", body: "b" }] },
    images: [{ r2Key: "uploads/p0.png", altText: "hero", width: 640, height: 640 }], testimonials: [], deliveryOptions: [], discountTiers: [], maxOrderQuantity: 20, paymentRules: {}, freeDeliveryStates: [],
  };
  const csp = buildCsp({ scriptHashes: inlineScriptHashes(parts.runtimeConfig + parts.inlineScripts), styleHashes: [], turnstile: false });
  const css = readFileSync(join(DIST, CSS), "utf8");
  const probe = renderProduct(snapshot, { css, jsPath: `/${JS}`, csp: "", buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts } as never);
  const styleHashes = [...probe.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].filter((m) => m[1].trim()).map((m) => `'sha256-${require("node:crypto").createHash("sha256").update(m[1]).digest("base64")}'`);
  const csp2 = buildCsp({ scriptHashes: inlineScriptHashes(parts.runtimeConfig + parts.inlineScripts), styleHashes, turnstile: false });
  PRODUCT_HTML = renderProduct(snapshot, { css, jsPath: `/${JS}`, csp: csp2, buildId: "b", siteUrl: "http://localhost", deliveryBase: "/media", sprite: parts.sprite, runtimeConfig: parts.runtimeConfig, inlineScripts: parts.inlineScripts } as never);

  siteServer = http.createServer(async (req, res) => {
    const u = req.url!.split("?")[0];
    try {
      if (u === "/product") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PRODUCT_HTML);
      if (CHECK && u === `/${CHECK}`) return void res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(DIST, CHECK)));
      if (u === `/${JS}`) return void res.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(join(DIST, JS)));
      if (u.startsWith("/media/")) return void res.writeHead(200, { "content-type": "image/png" }).end(PNG);
      if ((u === "/thank-you" || u === "/thank-you.html")) return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(THANK_YOU());
      // Everything else is the real Worker.
      const body = ["GET", "HEAD"].includes(req.method!) ? undefined : await readBody(req);
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) if (typeof v === "string" && !["host", "connection", "content-length"].includes(k)) headers.set(k, v);
      if (!headers.has("cf-connecting-ip")) headers.set("cf-connecting-ip", "10.77.0.1");
      const t0 = performance.now();
      const out = await app.fetch(new Request(siteBase + req.url, { method: req.method, headers, body, redirect: "manual" }), env, execCtx as never);
      routeLog.push({ method: req.method!, path: u, status: out.status, ms: Math.round(performance.now() - t0) });
      const h: Record<string, string> = {};
      out.headers.forEach((v, k) => { h[k] = v; });
      res.writeHead(out.status, h).end(Buffer.from(await out.arrayBuffer()));
    } catch (e) { res.writeHead(500).end(String(e)); }
  });
  await new Promise<void>((r) => siteServer.listen(0, "127.0.0.1", r));
  siteBase = `http://localhost:${(siteServer.address() as { port: number }).port}`;

  Object.assign(env, {
    DATABASE_URL: process.env.DATABASE_URL!, ENVIRONMENT: "sandbox", MAX_ORDER_QUANTITY: "10", SITE_URL: siteBase, ALLOWED_ORIGINS: siteBase,
    PAYMENT_DEFAULT_PROVIDER: "paystack", PAYMENT_ENABLED_PROVIDERS: "paystack", PAYSTACK_SECRET_KEY: FAKE_SECRET_KEY, PAYSTACK_DEFAULT_EMAIL: "payment@dodumo.com",
    RATE_LIMIT_KV: memoryKv(), PAYSTACK_WEBHOOK_SECRET: FAKE_WEBHOOK_SECRET, PAYSTACK_EXPECTED_DOMAIN: "test", PAYSTACK_CALLBACK_URL: `${siteBase}/paystack/callback`,
  });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  siteServer?.close(); fakePaystack.close();
  globalThis.fetch = realFetch;
  const rows = await db.select({ id: orders.id }).from(orders).where(eq(orders.productId, productId));
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    const atts = await db.select({ ref: paymentAttempts.reference }).from(paymentAttempts).where(inArray(paymentAttempts.orderId, ids));
    const refs = atts.map((a) => a.ref);
    if (refs.length) await db.delete(paymentWebhookEvents).where(inArray(paymentWebhookEvents.paymentReference, refs));
    await db.execute(sql`DELETE FROM payment_outbox WHERE (payload->>'orderId')::int = ANY(${sql.raw(`ARRAY[${ids.join(",")}]::int[]`)})`);
    await db.delete(paymentAuditEvents).where(inArray(paymentAuditEvents.orderId, ids));
    await db.delete(paymentAttempts).where(inArray(paymentAttempts.orderId, ids));
    for (const id of ids) {
      await db.execute(sql`DELETE FROM admin_notifications WHERE dedupe_key LIKE ${"%" + id}`);
      await db.execute(sql`DELETE FROM order_status_history WHERE order_id = ${id}`);
    }
    await db.delete(orders).where(inArray(orders.id, ids));
  }
  await db.delete(products).where(eq(products.id, productId));
  await closePools();
});

// ------------------------------------------------------------------------------------------------------------------------------
// helpers
// ------------------------------------------------------------------------------------------------------------------------------
type Session = Awaited<ReturnType<typeof openSession>>;
async function openSession() {
  fake.reset();
  const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, extraHTTPHeaders: { "cf-connecting-ip": nextIp() } });
  const page = await ctx.newPage();
  // The form has no email field any more: each session is told apart by its own phone number.
  const phone = `0801${String(1000000 + (++sessionSeq) * 7 + Math.floor(Math.random() * 6)).padStart(7, "0")}`.slice(0, 11);
  const log = { console: [] as Array<{ type: string; text: string }>, orderPosts: 0, nav: [] as string[], t: {} as Record<string, number> };
  page.on("console", (m) => log.console.push({ type: m.type(), text: m.text() }));
  page.on("pageerror", (e) => log.console.push({ type: "pageerror", text: e.message }));
  page.on("request", (r) => { if (r.method() === "POST" && /create-order/.test(r.url())) log.orderPosts += 1; });
  page.on("response", async (r) => { if (/create-order/.test(r.url()) && r.status() >= 400) log.console.push({ type: "order-response", text: `${r.status()} ${(await r.text().catch(() => "")).slice(0, 400)}` }); });
  page.on("framenavigated", (f) => { if (f === page.mainFrame()) log.nav.push(f.url().replace(siteBase, "").replace(/\?.*/, (q) => q.replace(/reference=[^&]+/, "reference=<ref>"))); });
  // The browser's trip to Paystack's hosted page goes to the fake (the sandbox cannot reach the real one).
  await page.route("https://checkout.paystack.com/**", async (rt) => {
    const req = rt.request();
    const path = new URL(req.url()).pathname;
    const target = `${fakeBase}${path.startsWith("/checkout/") ? path : "/checkout" + path}`;
    const r = await rt.fetch({ url: target, maxRedirects: 0 });
    await rt.fulfill({ response: r });
  });
  return { ctx, page, log, phone };
}
async function fillAndSubmit(s: Session, opts: { submit?: boolean } = {}) {
  const p = s.page;
  await p.goto(`${siteBase}/product`);
  await p.waitForFunction(() => document.getElementById("order-form")?.dataset.enhanced === "true");
  assert.equal(await p.locator("[name=customerEmail]").count(), 0, "the order form asks for no email");
  await p.fill("[name=customerName]", "Ada Obi");
  await p.fill("[name=phone]", s.phone);
  await p.fill("[name=whatsapp]", s.phone);
  await p.fill("[name=address]", "12 Allen Avenue, Ikeja");
  await p.locator("[name=address]").blur();
  await p.selectOption("[name=state]", { index: 1 });
  await p.selectOption("[name=deliveryDate]", "tomorrow");
  // Pay on delivery is off in this environment, so Pay now is the only option and the form picks it; the customer's own pick is the same click.
  assert.equal(await p.locator("[name=paymentMethod][value=cod]").isDisabled(), true);
  assert.equal(await p.locator("[name=paymentMethod]:checked").getAttribute("value"), "pay_now", "the only option left is chosen for the customer");
  await p.check("[name=paymentMethod][value=pay_now]");
  if (opts.submit === false) return;
  s.log.t.click = Date.now();
  await p.click("button[type=submit]");
}
async function toCheckout(s: Session, ms = 10_000) {
  try { await s.page.waitForURL("https://checkout.paystack.com/**", { timeout: ms }); }
  catch (e) {
    const status = await s.page.evaluate(() => document.querySelector(".form-status, [role=status]")?.textContent ?? "").catch(() => "?");
    throw new Error(`never reached the hosted checkout. url=${s.page.url()} status="${status}" console=${JSON.stringify(s.log.console.slice(-6))} routes=${JSON.stringify(routeLog.slice(-6))} fake=${JSON.stringify(fake.calls)}`, { cause: e });
  }
}
async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 8000, what = "condition"): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error("timed out waiting for " + what); await sleep(60); }
}
const ordersOf = (s: Session) => db.select().from(orders).where(inArray(orders.phone, [s.phone, `+234${s.phone.slice(1)}`]));
const allOrders = () => db.select().from(orders).where(eq(orders.productId, productId));
const attemptsFor = (orderId: number) => db.select().from(paymentAttempts).where(eq(paymentAttempts.orderId, orderId));
const inboxFor = (ref: string) => db.select().from(paymentWebhookEvents).where(eq(paymentWebhookEvents.paymentReference, ref));
const auditFor = (orderId: number) => db.select().from(paymentAuditEvents).where(eq(paymentAuditEvents.orderId, orderId)).orderBy(paymentAuditEvents.id);
const noBrowserErrors = (s: Session) => s.log.console.filter((m) => /error|pageerror/.test(m.type) && !/favicon|Failed to load resource/.test(m.text));

// ------------------------------------------------------------------------------------------------------------------------------
// scenarios
// ------------------------------------------------------------------------------------------------------------------------------
test("HAPPY PATH: Pay now -> hosted checkout -> pay -> back on the site, order is PAID only through server verification", async () => {
  const s = await openSession();
  await fillAndSubmit(s);
  await toCheckout(s);
  s.log.t.atCheckout = Date.now();
  console.log(`  [timing] tap Pay now -> on hosted checkout: ${s.log.t.atCheckout - s.log.t.click} ms (local DB + fake Paystack; real network adds its own latency)`);

  // What the customer sees is the provider's page, carrying the server's amount.
  assert.equal(await s.page.locator("#fake-checkout").count(), 1);
  assert.match(await s.page.locator("#amt").innerText(), /NGN 15000\.00/);
  assert.equal(s.log.orderPosts, 1, "exactly one order request");
  assert.equal(fake.calls.initialize, 1, "exactly one Paystack session");
  const init = fake.initBodies[0];
  assert.equal(init.amount, String(PRICE_KOBO), "amount is the SERVER's price in kobo, not anything the browser sent");
  assert.equal(init.currency, "NGN");
  assert.equal(init.callback_url, `${siteBase}/paystack/callback`);
  assert.match(String(init.reference), /^ddmd-/, "the reference is the order reference");

  // Before the customer pays, nothing is marked paid.
  const [pre] = await ordersOf(s);
  assert.equal(pre.status, "awaiting_payment");
  const [preAttempt] = await attemptsFor(pre.id);
  assert.equal(preAttempt.status, "pending");
  assert.ok(preAttempt.checkoutUrl?.startsWith("https://checkout.paystack.com/"));

  await s.page.click("#pay");
  await s.page.waitForURL("**/thank-you**", { timeout: 10_000 });
  await s.page.waitForFunction(() => /Payment successful/.test(document.body.innerText), null, { timeout: 15_000 });
  console.log(`  [timing] tap Pay (on Paystack) -> "payment confirmed" shown: ${Date.now() - s.log.t.atCheckout} ms`);

  const [order] = await ordersOf(s);
  assert.equal(order.status, "paid");
  const [attempt] = await attemptsFor(order.id);
  assert.equal(attempt.status, "succeeded");
  await settleBackground();
  // webhook (signed, durable inbox) and callback (server verify) both fed the SAME idempotent transition: one order, one attempt.
  assert.equal((await ordersOf(s)).length, 1);
  assert.equal((await attemptsFor(order.id)).length, 1);
  await waitFor(async () => (await inboxFor(attempt.reference)).every((r) => r.processingStatus === "processed") && (await inboxFor(attempt.reference)).length === 1, 6000, "webhook inbox processed");
  assert.ok(fake.calls.verify >= 1, "payment status was confirmed server-to-server with the provider");
  const outbox = await db.select().from(paymentOutbox).where(sql`(payload->>'orderId')::int = ${order.id}`);
  assert.equal(outbox.filter((o) => o.eventType === "payment_succeeded").length, 1, "exactly one 'payment received' notification event");
  // The payment trail: the admin can reconstruct this payment, in order, with ids.
  const trailTypes = async () => (await auditFor(order.id)).map((r) => r.eventType);
  await waitFor(async () => (await trailTypes()).includes("webhook_received") && (await trailTypes()).includes("payment_succeeded"), 6000, "trail has webhook + success");
  const trail = await auditFor(order.id);
  const types = trail.map((r) => r.eventType);
  for (const t of ["checkout_created", "callback_returned", "webhook_received", "payment_succeeded"]) assert.ok(types.includes(t), `trail has ${t}: ${types.join(",")}`);
  assert.equal(types.filter((t) => t === "webhook_received").length, 1);
  assert.ok(types.indexOf("checkout_created") < types.indexOf("payment_succeeded"), "checkout comes before success");
  const created = trail.find((r) => r.eventType === "checkout_created")!;
  assert.equal((created.detail as any).reference, attempt.reference);
  assert.ok((created.detail as any).accessCode, "the access code is in the trail");
  const success = trail.find((r) => r.eventType === "payment_succeeded" && (r.detail as any).applied === true)!;
  assert.equal(success.outcome, "paid");
  assert.equal((success.detail as any).transactionId, attempt.providerTransactionId, "Paystack transaction id recorded");
  assert.ok(trail.every((r) => r.paymentAttemptId === attempt.id), "every line names its attempt");
  assert.equal(JSON.stringify(trail).includes(FAKE_SECRET_KEY), false, "no secret in the trail");
  assert.deepEqual(noBrowserErrors(s), []);
  assert.deepEqual(s.log.nav.filter((n) => n.startsWith("/thank-you")).length, 1);
  await s.ctx.close();
});

test("NO WEBHOOK: the browser callback alone settles the order, via server verification", async () => {
  const s = await openSession();
  fake.dropWebhook = true; // Paystack's webhook never arrives
  await fillAndSubmit(s);
  await toCheckout(s);
  await s.page.click("#pay");
  await s.page.waitForFunction(() => /Payment successful/.test(document.body.innerText), null, { timeout: 15_000 });
  const [order] = await ordersOf(s).then((r) => r.slice(-1));
  assert.equal(order.status, "paid");
  assert.equal(fake.calls.webhooksSent, 0);
  assert.ok(fake.calls.verify >= 1);
  await s.ctx.close();
});

test("FORGERY: a bad-signature webhook and a forged 'success' callback never mark an order paid", async () => {
  const s = await openSession();
  await fillAndSubmit(s);
  await toCheckout(s);
  const order = (await ordersOf(s)).slice(-1)[0];
  const [attempt] = await attemptsFor(order.id);
  const txn = fake.txns.get(attempt.reference)!;

  // (1) wrong signing secret
  const bad = await sendWebhook("charge.success", txn, { secret: "not-the-secret-not-the-secret-0000" });
  assert.equal(bad.status, 401);
  // (2) stale timestamp (replay)
  const body = JSON.stringify({ event: "charge.success", data: { id: txn.id, reference: txn.reference, amount: txn.amount, currency: "NGN" } });
  const stale = await fetch(`${siteBase}/paystack-webhook`, { method: "POST", headers: { "paystack-signature": signWebhook(body, FAKE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600) }, body });
  assert.equal(stale.status, 401);
  // (3) unsigned
  assert.equal((await fetch(`${siteBase}/paystack-webhook`, { method: "POST", body })).status, 401);
  // (4) someone hits the callback with a success-looking query while Paystack says the customer has not paid
  const cb = await fetch(`${siteBase}/paystack/callback?reference=${attempt.reference}&status=success&trxref=${attempt.reference}`, { redirect: "manual" });
  assert.equal(cb.status, 303);
  const [after] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.notEqual(after.status, "paid", "a forged success query string is not payment authority");
  // (5) a validly signed webhook that LIES (says success) while Paystack verify says abandoned: verification is the authority
  const lie = await sendWebhook("charge.success", txn);
  assert.equal(lie.status, 200);
  await settleBackground();
  await waitFor(async () => (await inboxFor(attempt.reference)).length === 1, 4000, "inbox row");
  await sleep(300);
  const [afterLie] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.notEqual(afterLie.status, "paid", "a signed webhook alone is not payment authority");
  await s.ctx.close();
});

test("AMOUNT MISMATCH: provider says a different amount -> NOT paid, flagged for manual review", async () => {
  const s = await openSession();
  await fillAndSubmit(s);
  await toCheckout(s);
  fake.verifyAmountDelta = -100; // Paystack reports N1 less than the order
  await s.page.click("#pay");
  await s.page.waitForURL("**/thank-you**", { timeout: 10_000 });
  await settleBackground();
  const order = (await ordersOf(s)).slice(-1)[0];
  await waitFor(async () => (await auditFor(order.id)).some((e) => /mismatch/.test(e.eventType)), 6000, "mismatch audit event");
  const [fresh] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.notEqual(fresh.status, "paid");
  const events = await auditFor(order.id);
  assert.ok(events.every((e) => e.outcome === "manual_review" || e.outcome !== "paid"));
  await s.ctx.close();
});

test("DUPLICATE WEBHOOK: delivered twice, applied once", async () => {
  const s = await openSession();
  fake.duplicateWebhook = true;
  await fillAndSubmit(s);
  await toCheckout(s);
  await s.page.click("#pay");
  await s.page.waitForFunction(() => /Payment successful/.test(document.body.innerText), null, { timeout: 15_000 });
  await settleBackground();
  const order = (await ordersOf(s)).slice(-1)[0];
  const [attempt] = await attemptsFor(order.id);
  await waitFor(async () => (await inboxFor(attempt.reference)).length >= 1, 4000, "inbox");
  assert.equal((await inboxFor(attempt.reference)).length, 1, "UNIQUE(provider,event_id): the duplicate is acknowledged, not stored twice");
  const outbox = await db.select().from(paymentOutbox).where(sql`(payload->>'orderId')::int = ${order.id}`);
  assert.equal(outbox.filter((o) => o.eventType === "payment_succeeded").length, 1);
  await s.ctx.close();
});

test("FIVE failed payments in 24h from one phone: no new Pay now checkout, the modal counts down, can be closed, and the page behind is locked", async () => {
  const s = await openSession();
  const phoneNorm = normalizePhone(s.phone);
  for (let i = 0; i < 5; i++) {
    const t = crypto.randomUUID().replaceAll("-", "");
    const [seeded] = await db.insert(orders).values({
      productId, idempotencyKey: "rl-" + t, customerName: "Ada Obi", phone: s.phone, phoneNorm, whatsapp: s.phone, address: "12 Allen Avenue, Ikeja", state: "Lagos",
      deliveryFeeType: "free", deliveryDate: "tomorrow", paymentMethod: "pay_now", unitPrice: 1000, subtotal: 1000, amount: 1000, currency: "NGN",
      reference: "ddmd-" + t.slice(0, 15), status: "failed", createdAt: new Date(Date.now() - (i + 1) * 3_600_000),
    }).returning();
    await db.insert(paymentAttempts).values({ orderId: seeded.id, provider: "paystack", reference: "pa-" + t.slice(0, 20), idempotencyKey: "pa-" + t, amountKobo: 100000, currency: "NGN", status: "failed", checkoutUrl: "https://checkout.paystack.com/x" });
  }
  const before = fake.calls.initialize;
  await fillAndSubmit(s);
  await s.page.waitForSelector("#retry-banner[data-visible=true]", { timeout: 15_000 });
  const text = await s.page.innerText("#retry-banner");
  await shot(s.page, "limit-countdown");
  assert.match(text, /Too many unfinished payments\. Try again in 1\d:\d\d:\d\d\./, `a countdown to the oldest of the five leaving the window (19h left): ${text}`);
  assert.equal(await s.page.locator("#manual-retry-button").isDisabled(), true, "Try again is off while waiting: " + await s.page.evaluate(() => document.getElementById("retry-banner")!.outerHTML.slice(0, 700)));
  assert.equal(fake.calls.initialize, before, "Paystack was never called");
  assert.ok(!/thank-you/.test(s.page.url()));
  const first = await s.page.innerText("#retry-banner");
  await s.page.waitForTimeout(1300);
  assert.notEqual(await s.page.innerText("#retry-banner"), first, "the countdown ticks");
  // The form behind is locked: a tap on a field lands on the modal's backdrop, and the page cannot scroll.
  const hit = await s.page.evaluate(() => { const bad = []; for (const [x, y] of [[5, 5], [180, 40], [355, 320], [20, 600], [180, 630]]) { const e = document.elementFromPoint(x, y); if (!e?.closest("#retry-banner")) bad.push(`${x},${y}:${e?.tagName}`); } return bad.join(" ") || "modal"; });
  assert.equal(hit, "modal", "every point of the screen outside the modal is the modal's backdrop: nothing behind it can be tapped");
  assert.equal(await s.page.evaluate(() => getComputedStyle(document.documentElement).overflow), "hidden", "the page does not scroll");
  // The close button sits halfway between the modal's bottom and the bottom of the screen.
  const m = await s.page.evaluate(() => { const b = document.getElementById("retry-banner")!.getBoundingClientRect(), x = document.getElementById("retry-close")!.getBoundingClientRect(); return { bottom: b.bottom, mid: x.top + x.height / 2, vh: innerHeight, w: x.width }; });
  assert.ok(Math.abs(m.mid - (m.bottom + m.vh) / 2) < 3, `close button is centred in the gap below the modal: ${JSON.stringify(m)}`);
  await s.page.click("#retry-close");
  await shot(s.page, "limit-closed");
  assert.equal(await s.page.locator("#retry-banner").getAttribute("data-visible"), "false", "the X closes it");
  assert.equal(await s.page.inputValue("[name=customerName]"), "Ada Obi", "details are still there");
  // Another phone and address is not held up by it (a different person).
  const other = await openSession();
  await fillAndSubmit(other);
  await toCheckout(other);
  await s.ctx.close(); await other.ctx.close();
});

test("CHANGED details after a cancel are a NEW order, and it is labelled as a probable duplicate of the cancelled one (same address and phone)", async () => {
  const s = await openSession();
  await fillAndSubmit(s);
  await toCheckout(s);
  await s.page.click("#decline");
  await s.page.waitForSelector("#retry-banner[data-visible=true]", { timeout: 15_000 });
  await s.page.click("#manual-retry-button");
  await s.page.selectOption("[name=state]", { index: 1 });
  await s.page.selectOption("[name=deliveryDate]", "tomorrow");
  await s.page.fill("[name=address]", "99 Different Road, Yaba");
  await s.page.check("[name=paymentMethod][value=pay_now]");
  await s.page.click("button[type=submit]");
  await toCheckout(s);
  const placed = (await ordersOf(s)).sort((x, y) => x.id - y.id);
  assert.equal(placed.length, 2, "a changed address is a new order");
  assert.equal(placed[0].status, "failed");
  let flags: string[] = [];
  for (let i = 0; i < 40 && !flags.includes("probable_duplicate"); i++) {
    await new Promise((r) => setTimeout(r, 150));
    [flags] = [(await db.select().from(orders).where(eq(orders.id, placed[1].id)))[0].riskFlags ?? []];
  }
  assert.ok(flags.includes("probable_duplicate"), `the cancelled order counts as the one it duplicates: ${flags.join(",")}`);
  assert.ok(flags.includes("same_ip_repeat"), `another order from the same address in 24h is labelled: ${flags.join(",")}`);
  await s.ctx.close();
});

test("failed-payment limit, edge cases: by ADDRESS too, +234 phone format, window edge, only Pay now, 429 shape, a different person is free", async () => {
  const ip = nextIp();
  const mk = async (over: Record<string, unknown>) => { const t = crypto.randomUUID().replaceAll("-", ""); const [seeded] = await db.insert(orders).values({
    productId, idempotencyKey: "rl-" + t, customerName: "Edge Case", phone: "08031112222", whatsapp: "08031112222", address: "1 Edge Road", state: "Lagos", deliveryFeeType: "free", deliveryDate: "tomorrow",
    paymentMethod: "pay_now", unitPrice: 1000, subtotal: 1000, amount: 1000, currency: "NGN", reference: "ddmd-" + t.slice(0, 15), status: "failed", ...over } as never).returning();
    await db.insert(paymentAttempts).values({ orderId: seeded.id, provider: "paystack", reference: "pa-" + t.slice(0, 20), idempotencyKey: "pa-" + t, amountKobo: 100000, currency: "NGN", status: "failed", checkoutUrl: "https://checkout.paystack.com/x" }); };
  const place = (phone: string, extra: Record<string, unknown> = {}) => fetch(`${siteBase}/create-order`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ip }, body: JSON.stringify({
    idempotencyKey: crypto.randomUUID(), productId, quantity: 1, customerName: "Edge Case", phone, whatsapp: phone, address: "1 Edge Road", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "pay_now", ...extra }) });
  const hours = (h: number) => new Date(Date.now() - h * 3_600_000);
  // Four failed from this ADDRESS (other phones), one more from the same phone written +234...: five together.
  for (let i = 0; i < 4; i++) await mk({ createdFromIp: ip, phone: `0804000${i}00${i}`, phoneNorm: null, createdAt: hours(i + 1) });
  assert.equal((await place("08031119999")).status, 200, "four is under the limit");
  await mk({ createdFromIp: ip, createdAt: hours(0.5), status: "awaiting_payment" }); // not a failure
  await mk({ createdFromIp: ip, createdAt: hours(0.5), paymentMethod: "cod", status: "failed" }); // not Pay now
  await mk({ createdFromIp: ip, createdAt: hours(25) }); // outside 24h
  assert.equal((await place("08031119998")).status, 200, "awaiting, COD and older-than-24h rows do not count");
  await mk({ createdFromIp: ip, createdAt: hours(23.5) });
  const res = await place("08031119997");
  assert.equal(res.status, 429, "the fifth failure inside 24h stops the next Pay now");
  const body = await res.json() as { error: string; retryAfterSeconds: number };
  assert.equal(body.error, "PAYMENT_RATE_LIMITED");
  assert.ok(body.retryAfterSeconds > 0 && body.retryAfterSeconds <= 3600, `wait is until the oldest of five (the 4h one... or 23.5h one) leaves: ${body.retryAfterSeconds}`);
  assert.equal(Number(res.headers.get("retry-after")), body.retryAfterSeconds, "Retry-After matches");
  const calls = fake.calls.initialize;
  assert.equal((await place("08031119997")).status, 429);
  assert.equal(fake.calls.initialize, calls, "Paystack is never called while limited");
  // Another address AND another phone is a different person.
  const other = await fetch(`${siteBase}/create-order`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() }, body: JSON.stringify({
    idempotencyKey: crypto.randomUUID(), productId, quantity: 1, customerName: "Someone Else", phone: "08037776666", whatsapp: "08037776666", address: "2 Other Road", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "pay_now" }) });
  assert.equal(other.status, 200);
  // The same phone in +234 form, from another address, is the same person.
  await mk({ createdFromIp: "10.250.1.1", phone: "08035550000", phoneNorm: normalizePhone("08035550000"), createdAt: hours(1) });
  for (let i = 0; i < 4; i++) await mk({ createdFromIp: `10.250.2.${i}`, phone: "+2348035550000", phoneNorm: normalizePhone("08035550000"), createdAt: hours(2 + i) });
  const viaPhone = await fetch(`${siteBase}/create-order`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() }, body: JSON.stringify({
    idempotencyKey: crypto.randomUUID(), productId, quantity: 1, customerName: "Edge Case", phone: "+2348035550000", whatsapp: "+2348035550000", address: "9 New Road", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "pay_now" }) });
  assert.equal(viaPhone.status, 429, "the same number in +234 form is counted together");
  // Failures on OUR side (Paystack not set up, down, refusing initialize) never reached the customer: six of them from one address and phone do not limit anyone.
  const ours = nextIp();
  for (let i = 0; i < 6; i++) { const t = crypto.randomUUID().replaceAll("-", ""); await db.insert(orders).values({ productId, idempotencyKey: "ours-" + t, customerName: "Mike Test", phone: "08039990000", phoneNorm: normalizePhone("08039990000"), whatsapp: "08039990000", address: "1 Test Road", state: "Lagos", deliveryFeeType: "free", deliveryDate: "tomorrow", paymentMethod: "pay_now", unitPrice: 1000, subtotal: 1000, amount: 1000, currency: "NGN", reference: "ddmd-" + t.slice(0, 15), status: "failed", createdFromIp: ours } as never); }
  const mine = await fetch(`${siteBase}/create-order`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": ours }, body: JSON.stringify({
    idempotencyKey: crypto.randomUUID(), productId, quantity: 1, customerName: "Mike Test", phone: "08039990000", whatsapp: "08039990000", address: "1 Test Road", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "pay_now" }) });
  assert.equal(mine.status, 200, "failures on our side are never held against the customer");
});

test("DECLINE returns to the SAME order page with the typed details kept; the customer can place the order again and pay", async () => {
  const s = await openSession();
  await fillAndSubmit(s);
  await toCheckout(s);
  await s.page.click("#decline");
  await s.page.waitForSelector("#retry-banner[data-visible=true]", { timeout: 15_000 });
  assert.ok(!/thank-you/.test(s.page.url()), `a cancel never lands on the thank-you page: ${s.page.url()}`);
  await shot(s.page, "cancel-returned");
  assert.equal(await s.page.inputValue("[name=customerName]"), "Ada Obi");
  assert.equal(await s.page.inputValue("[name=phone]"), s.phone);
  assert.equal(await s.page.inputValue("[name=whatsapp]"), s.phone);
  assert.equal(await s.page.inputValue("[name=address]"), "12 Allen Avenue, Ikeja");
  assert.ok(!/Payment not completed/.test(await s.page.innerText("body")));
  const [order] = (await ordersOf(s)).slice(-1);
  assert.equal(order.status, "failed");
  const first = (await attemptsFor(order.id))[0];
  assert.equal(first.status, "failed");
  const declinedTrail = (await auditFor(order.id)).map((r) => `${r.eventType}:${r.outcome}`);
  assert.ok(declinedTrail.includes("payment_failed:failed"), `a decline is in the trail: ${declinedTrail.join(",")}`);

  // The customer may change package/method, so they choose again and place the order once more.
  await s.page.click("#manual-retry-button");
  await s.page.selectOption("[name=state]", { index: 1 });
  await s.page.selectOption("[name=deliveryDate]", "tomorrow");
  await s.page.check("[name=paymentMethod][value=pay_now]");
  await s.page.click("button[type=submit]");
  await toCheckout(s);
  assert.equal(fake.calls.initialize, 2, "a second Paystack session");
  const same = await ordersOf(s);
  assert.equal(same.length, 1, "the SAME details are the SAME order: no second order was created");
  assert.equal((await attemptsFor(same[0].id)).length, 2, "...with a second payment attempt");
  assert.ok((await auditFor(same[0].id)).some((r) => r.eventType === "retry_checkout_created"), "...recorded in the trail");
  await s.page.click("#pay");
  await s.page.waitForFunction(() => /Payment successful/.test(document.body.innerText), null, { timeout: 15_000 });
  assert.equal(await s.page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("skincare_order_draft:")).length), 0, "the draft is cleared once paid");
  await s.ctx.close();
});

test("DOUBLE TAP: two quick taps on Pay now create ONE order and ONE Paystack session", async () => {
  const s = await openSession();
  fake.initDelayMs = 700; // Paystack is slow: the customer is tempted to tap again
  await fillAndSubmit(s, { submit: false });
  s.log.t.click = Date.now();
  await s.page.dispatchEvent("button[type=submit]", "click");
  await s.page.dispatchEvent("button[type=submit]", "click");
  await s.page.dispatchEvent("button[type=submit]", "click");
  await toCheckout(s, 12_000);
  assert.equal(s.log.orderPosts, 1, "the page sent one order request");
  assert.equal(fake.calls.initialize, 1);
  assert.equal((await ordersOf(s)).length, 1, "one order row");
  await s.ctx.close();
});

test("PAYSTACK DOWN (HTTP 500): the order is SAVED, the customer lands on the status page, and 'Try payment again' resumes the SAME order", async () => {
  const s = await openSession();
  fake.initMode = "http500";
  await fillAndSubmit(s);
  // Saved order, no payment page yet: the customer STAYS on the order page (the thank-you page is for a finished or being-verified payment)
  // and gets a modal with Try again.
  await s.page.waitForSelector("#retry-banner[data-visible=true]", { timeout: 12_000 });
  assert.ok(!s.page.url().includes("thank-you"), "not sent to the thank-you page");
  assert.equal(await s.page.evaluate(() => document.activeElement?.id), "manual-retry-button", "focus is on Try again");
  const rows = await ordersOf(s);
  assert.equal(rows.length, 1, "the order is stored even though payment init failed");
  assert.notEqual(rows[0].status, "paid");
  assert.equal(fake.calls.initialize, 1);
  const [att] = await attemptsFor(rows[0].id);
  assert.equal(att.status, "unknown", "an ambiguous provider error is neither success nor failure");
  assert.equal(att.checkoutUrl, null);

  // Paystack recovers. Try again sends the SAME idempotency key from the same page and resumes the SAME order.
  fake.initMode = "ok";
  await s.page.click("#manual-retry-button");
  await toCheckout(s, 12_000);
  assert.equal((await ordersOf(s)).length, 1, "still ONE order");
  const all = await attemptsFor(rows[0].id);
  assert.equal(all.length, 1, "the SAME attempt and reference were resumed, no second attempt");
  assert.equal(all[0].reference, att.reference);
  assert.equal(fake.calls.initialize, 2, "initialized again only after Paystack confirmed it had never created the session");
  await s.page.click("#pay");
  await s.page.waitForFunction(() => /Payment successful/.test(document.body.innerText), null, { timeout: 15_000 });
  assert.equal((await ordersOf(s))[0].status, "paid");
  await s.ctx.close();
});

test("NEVER-CREATED SESSION + customer left: reconciliation closes the attempt as failed so the retry path opens; nothing is marked paid", async () => {
  const s = await openSession();
  fake.initMode = "http500";
  await fillAndSubmit(s);
  await s.page.waitForSelector("#retry-banner[data-visible=true]", { timeout: 12_000 });
  const [order] = await ordersOf(s);
  await db.execute(sql`UPDATE orders SET created_at = now() - interval '30 minutes' WHERE id = ${order.id}`);
  const { paymentService } = await import("../services/paymentService");
  const out = await paymentService.reconcilePending(db, env);
  assert.ok(out.checked >= 1);
  const [fresh] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(fresh.status, "failed", "Paystack has no such session, so nothing can have been paid; the order is open for the customer's retry");
  const [att] = await attemptsFor(order.id);
  assert.equal(att.status, "failed");
  assert.equal(att.failureCode, "session_never_created");
  // ... and the existing retry endpoint now works for it with a NEW reference.
  fake.initMode = "ok";
  const res = await fetch(`${siteBase}/paystack/retry`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() }, body: JSON.stringify({ reference: order.reference, phone: s.phone }) });
  const body = await res.json() as { checkoutUrl?: string; paymentReference?: string };
  assert.equal(res.status, 200);
  assert.ok(body.checkoutUrl?.startsWith("https://checkout.paystack.com/"));
  assert.notEqual(body.paymentReference, att.reference);
  await s.ctx.close();
});

test("LOST ANSWER: Paystack created the session but the response was lost -> no second session for the same reference; a later verify settles it", async () => {
  const s = await openSession();
  fake.initMode = "reset_after_create";
  await fillAndSubmit(s);
  await waitFor(async () => (await ordersOf(s)).length >= 1, 8000, "order row");
  await waitFor(async () => { const o = (await ordersOf(s)).slice(-1)[0]; return o && (await attemptsFor(o.id))[0]?.status === "unknown"; }, 8000, "attempt marked unknown");
  const order = (await ordersOf(s)).slice(-1)[0];
  assert.equal(fake.calls.initialize, 1);
  assert.equal(order.status, "awaiting_payment", "ambiguous outcome is never treated as failure or success");
  // Paystack actually has the session; the customer pays it out of band, then recovery verifies the SAME reference.
  const [attempt] = await attemptsFor(order.id);
  const txn = fake.txns.get(attempt.reference)!;
  txn.status = "success";
  const res = await fetch(`${siteBase}/paystack/callback?reference=${attempt.reference}`, { redirect: "manual" });
  assert.equal(res.status, 303);
  const [paid] = await db.select().from(orders).where(eq(orders.id, order.id));
  assert.equal(paid.status, "paid");
  assert.equal(fake.calls.initialize, 1, "never re-initialized");
  await s.ctx.close();
});

test("NO EMAIL FIELD: the form asks for none; Paystack gets <env local>+<order reference>@<env domain>, and a missing/invalid env falls back to payment@dodumo.com, never failing the payment", async () => {
  const keep = env.PAYSTACK_DEFAULT_EMAIL;
  try {
    for (const [configured, local, domain] of [["payment@dodumo.com", "payment", "dodumo.com"], ["  Pay+old@Shop.Example ", "pay", "shop.example"]] as const) {
      env.PAYSTACK_DEFAULT_EMAIL = configured;
      fake.reset();
      const s = await openSession();
      await fillAndSubmit(s);
      await toCheckout(s);
      const [order] = await ordersOf(s);
      assert.equal(fake.initBodies[0].email, `${local}+${order.reference.toLowerCase()}@${domain}`, `configured ${JSON.stringify(configured)}`);
      assert.equal(order.customerEmail, null, "no email is stored on the order: the address is for Paystack only");
      assert.equal(order.status, "awaiting_payment");
      if (configured === "payment@dodumo.com") {
        const retry = (body: unknown) => fetch(`${siteBase}/paystack/retry`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() }, body: JSON.stringify(body) });
        assert.equal((await retry({ reference: order.reference, phone: "08099999999" })).status, 404, "someone else's phone does not open the order");
        assert.equal((await retry({ reference: order.reference })).status, 400, "the reference alone is not enough");
      }
      await s.ctx.close();
    }
    // Unset or invalid setting never blocks a payment: the built-in base is used.
    for (const bad of [undefined, "not-an-email"]) {
      env.PAYSTACK_DEFAULT_EMAIL = bad;
      fake.reset();
      const s = await openSession();
      await fillAndSubmit(s);
      await toCheckout(s);
      const [order] = await ordersOf(s);
      assert.equal(fake.initBodies[0].email, `payment+${order.reference.toLowerCase()}@dodumo.com`, `env ${JSON.stringify(bad)}`);
      await s.ctx.close();
    }
  } finally { env.PAYSTACK_DEFAULT_EMAIL = keep; }
});

test("SECRETS: the fake secret key never reaches the browser, pages or responses", async () => {
  const s = await openSession();
  const seen: string[] = [];
  s.page.on("response", async (r) => { try { if (r.url().startsWith(siteBase)) seen.push(await r.text()); } catch { /* binary */ } });
  await fillAndSubmit(s);
  await toCheckout(s);
  await s.page.click("#pay");
  await s.page.waitForFunction(() => /Payment successful/.test(document.body.innerText), null, { timeout: 15_000 });
  for (const body of seen) { assert.ok(!body.includes(FAKE_SECRET_KEY) && !body.includes(FAKE_WEBHOOK_SECRET)); }
  assert.ok(fake.calls.badAuth === 0, "every provider call carried the configured key");
  await s.ctx.close();
});

// Round-trip accounting. Neon's HTTP driver costs one network round trip per query, so on the real service the checkout-creation time is
// roughly (queries x per-query latency) + the Paystack call. Counting queries on the unmodified code and adding a SIMULATED per-query
// latency shows where the time goes; the simulated numbers are a model, not a measurement of Neon.
const pgMod = require("pg") as typeof import("pg");
const origQuery = pgMod.Pool.prototype.query;
const dbMeter = { count: 0, delayMs: 0, statements: [] as string[], t0: 0 };
(pgMod.Pool.prototype as { query: unknown }).query = function (this: unknown, ...args: unknown[]) {
  dbMeter.count += 1;
  const text = typeof args[0] === "string" ? args[0] : (args[0] as { text?: string })?.text ?? "";
  const at = Math.round(performance.now() - dbMeter.t0);
  dbMeter.statements.push(`@${at}ms ` + text.replace(/\s+/g, " ").slice(0, 70));
  const run = () => (origQuery as (...a: unknown[]) => unknown).apply(this, args);
  return dbMeter.delayMs ? new Promise((res, rej) => setTimeout(() => { try { Promise.resolve(run()).then(res, rej); } catch (e) { rej(e); } }, dbMeter.delayMs)) : run();
} as never;
async function timedOrder(delayMs: number) {
  fake.reset(); dbMeter.count = 0; dbMeter.statements = []; dbMeter.delayMs = delayMs;
  const body = { idempotencyKey: crypto.randomUUID(), productId, quantity: 1, customerName: "Ada Obi", phone: `0802${String(2000000 + (++sessionSeq)).padStart(7, "0")}`, whatsapp: "08012345678", address: "12 Allen Avenue, Ikeja", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "pay_now" };
  const t0 = performance.now(); dbMeter.t0 = t0;
  const res = await fetch(`${siteBase}/create-order`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": nextIp() }, body: JSON.stringify(body) });
  const ms = Math.round(performance.now() - t0);
  const out = await res.json() as { checkoutUrl?: string };
  const atResponse = dbMeter.count;
  dbMeter.delayMs = 0;
  assert.equal(res.status, 200); assert.ok(out.checkoutUrl);
  await settleBackground();
  return { ms, queries: dbMeter.count, atResponse, before: dbMeter.statements.slice() };
}

test("TIMING REPORT: database round trips and time to the hosted checkout (pay_now create-order)", async () => {
  await timedOrder(0); // warm-up
  const base = await timedOrder(0);
  const sim = await timedOrder(20); if (process.env.SHOW_QUERIES) console.log(sim.before.map((q, i) => `  sim ${i + 1}. ${q}`).join("\n"));
  console.log(`  [timing] create-order -> checkoutUrl: ${base.atResponse} DB round trips before the answer (${base.queries} in total incl. background), ${base.ms} ms on local Postgres; with a SIMULATED 20 ms per round trip: ${sim.ms} ms (model, not a Neon measurement)`);
  if (process.env.SHOW_QUERIES) console.log(base.before.map((q, i) => `    ${i + 1}. ${q}`).join("\n"));
  assert.ok(base.atResponse <= MAX_CREATE_ORDER_QUERIES, `create-order used ${base.atResponse} DB round trips before answering (budget ${MAX_CREATE_ORDER_QUERIES})`);
});
const MAX_CREATE_ORDER_QUERIES = Number(process.env.MAX_CREATE_ORDER_QUERIES ?? 999);
