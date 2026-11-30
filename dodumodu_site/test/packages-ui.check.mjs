import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

/* The package radios, their own quantity discounts, and the quantity stepper under them, on the built product page.
 *
 * A customer chooses ONE package, then how many of it, and trusts the price card's Total: it must be the SUM for the whole
 * quantity, with THAT PACKAGE'S discount for THAT quantity. Most of this file is about that number: right at every tier
 * threshold, right after a long run of random choices and taps, and in agreement with what is sent to the server. */

const DIST = new URL("../dist/", import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Each package owns its tiers: "from N of this package, so many basis points off" (100 bps = 1%).
const PACKAGES = [
  { id: "single", label: "1 bottle", quantity: 1, price: 1500000, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 3, discountBps: 1000 }] },
  { id: "duo", label: "2 bottles", quantity: 2, price: 2700000, discountTiers: [{ minQuantity: 1, discountBps: 2750 }, { minQuantity: 2, discountBps: 3000 }, { minQuantity: 4, discountBps: 4000 }] },
  { id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000, discountTiers: [{ minQuantity: 1, discountBps: 2709 }] },
  { id: "family", label: "Family pack (6 bottles)", quantity: 6, price: 7000000, discountTiers: [{ minQuantity: 1, discountBps: 0 }, { minQuantity: 2, discountBps: 2580 }] },
  { id: "long", label: "Supercalifragilisticexpialidocious-family-value-pack-with-an-unbreakable-name-that-goes-on", quantity: 4, price: 9999900, discountTiers: [{ minQuantity: 1, discountBps: 1000 }] },
  { id: "evil", label: "<img src=x onerror=alert(1)>", quantity: 1, price: 100000, discountTiers: [] },
];
const pageData = (over = {}) => ({
  product: { id: 1, slug: "glow-serum", name: "Radiance Glow Serum", price: 1500000, packageOptions: PACKAGES },
  images: [{ r2Key: "img1.jpg", altText: "Bottle" }], testimonials: [],
  deliveryOptions: ["tomorrow", "next_tomorrow"],
  paymentRules: { codStates: ["Lagos", "Ogun", "Enugu", "Abuja"], codBulkThreshold: 5 },
  // The shared tiers must play no part for a package: these would give EVERY quantity 50% off.
  discountTiers: [{ minQuantity: 1, discountPercent: 50, label: "Everything half price" }], maxOrderQuantity: 20, ...over,
});

// Written out here on purpose, with arbitrary-precision integers, rather than imported from the page: a test that reuses the
// code it checks cannot catch a mistake in it.
function expected(pkg, count) {
  const tier = [...pkg.discountTiers].filter((t) => t.minQuantity <= count).sort((a, b) => b.minQuantity - a.minQuantity)[0];
  const bps = tier ? tier.discountBps : 0;
  const subtotal = pkg.price * count;
  const saved = Number((BigInt(subtotal) * BigInt(bps) + 5000n) / 10000n);
  return { bps, subtotal, saved, amount: subtotal - saved, maxCount: Math.max(1, Math.floor(20 / pkg.quantity)) };
}
// The storefront prints whole naira (main's formatter rounds kobo), grouped with commas.
const naira = (kobo) => `₦${Math.round(kobo / 100).toLocaleString("en-NG")}`;
const pct = (bps) => String(bps / 100); // 2750 -> "27.5", 2709 -> "27.09", 2580 -> "25.8", 3000 -> "30"

async function boot(data, createOrderResponse = { ok: true, status: 200, json: async () => ({ reference: "ddmd-1", status: "confirmed_cod", quantity: 1, amount: 1 }) }) {
  const html = readFileSync(new URL("products/glow-serum/index.html", DIST), "utf8");
  const js = readFileSync(new URL(html.match(/site\.[a-f0-9]+\.min\.js/)[0], DIST), "utf8");
  const virtualConsole = new VirtualConsole();
  const errors = [];
  virtualConsole.on("jsdomError", (e) => { if (!/Not implemented: navigation/.test(e.message)) { errors.push(e); console.error(e); } });
  const dom = new JSDOM(html, { url: "https://yoursite.com/products/glow-serum/", runScripts: "dangerously", pretendToBeVisual: true, virtualConsole });
  const { window } = dom;
  let n = 0;
  window.crypto = Object.assign(window.crypto ?? {}, { randomUUID: () => `key-${++n}` });
  const posted = [];
  window.fetch = async (url, options) => {
    if (String(url).includes("/page-data/")) return { ok: true, json: async () => data };
    if (String(url).includes("/create-order")) { posted.push(JSON.parse(options.body)); return createOrderResponse; }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  window.requestIdleCallback = (fn) => fn();
  window.Element.prototype.scrollIntoView = () => {}; // jsdom has no layout; a browser scrolls here
  window.eval(js);
  await sleep(60);
  return { window, doc: window.document, posted, errors };
}

const radios = (doc) => [...doc.querySelectorAll(".package-radio")];
const choose = (doc, id) => doc.querySelector(`.package-radio[value="${id}"]`).click();
const checked = (doc) => radios(doc).filter((r) => r.checked).map((r) => r.value);
const card = (doc) => doc.getElementById("price-breakdown");
const qtyInput = (doc) => doc.querySelector("input[name='quantity']");
const plus = (doc) => doc.querySelector(".quantity-stepper-btn[data-action='increment']");
const minus = (doc) => doc.querySelector(".quantity-stepper-btn[data-action='decrement']");
const setQty = (doc, n) => { qtyInput(doc).value = String(n); qtyInput(doc).dispatchEvent(new doc.defaultView.Event("input", { bubbles: true })); };
// The Total: the discounted figure, whether or not the crossed-out original sits beside it.
const totalRow = (doc) => card(doc).querySelector('[data-emphasis="true"]');
const total = (doc) => { const r = totalRow(doc); return (r.querySelector(".price-now") || r.lastElementChild).textContent; };
const wasInTotal = (doc) => totalRow(doc).querySelector("s.price-was");
const optionOf = (doc, id) => doc.querySelector(`.package-radio[value="${id}"]`).closest(".package-option");
const cardPrice = (doc, id) => optionOf(doc, id).querySelector(".package-price");
function setField(doc, name, value) {
  const el = doc.querySelector(`[name='${name}']`);
  el.value = value; el.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
}
function fill(doc) {
  setField(doc, "customerName", "Chioma Adeyemi"); setField(doc, "phone", "08012345678"); setField(doc, "whatsapp", "08012345678");
  setField(doc, "address", "12 Allen Avenue, Ikeja"); setField(doc, "state", "Lagos"); setField(doc, "deliveryDate", "tomorrow");
  doc.querySelector("input[name='paymentMethod'][value='cod']").click(); // nothing is pre-selected: the customer chooses
}
const submit = (doc) => doc.getElementById("order-form").dispatchEvent(new doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));

/* ---------- 1. Layout and the exact labels ---------- */
{
  const { doc } = await boot(pageData());
  assert.equal(doc.getElementById("package-legend").textContent, "Choose a package", "package selector label, exactly");
  assert.equal(doc.querySelector('[data-field="quantity"] label').textContent, "Choose quantity", "quantity selector label, exactly");
  assert.equal(doc.querySelector(".price-row .price"), null, "the hero shows no price");
  assert.equal(doc.getElementById("quantity-price"), null, "the old price box is gone");
  assert.equal(radios(doc).length, PACKAGES.length, "one radio per package");
  assert.deepEqual(checked(doc), [], "NOTHING is chosen by default: the customer must choose");
  const pkgField = doc.getElementById("package-field");
  const qtyField = doc.querySelector('[data-field="quantity"]');
  assert.ok(pkgField.compareDocumentPosition(qtyField) & 4, "the stepper comes AFTER the package list, never above it");
  assert.deepEqual([...doc.querySelectorAll("#order-form [data-field]")].map((f) => f.dataset.field).slice(0, 2), ["packageId", "quantity"]);
  assert.equal(card(doc).innerHTML.trim(), "", "no package, no price to show");
  assert.equal(optionOf(doc, "duo").lastElementChild.className, "package-price", "the price is the LAST thing on each row");
  console.log("PASS  exact labels 'Choose a package' / 'Choose quantity'; list first, stepper below, nothing chosen");
}

/* ---------- 2. Text safety ---------- */
{
  const { doc } = await boot(pageData());
  assert.equal(doc.querySelector("img[src='x']"), null, "a package name is text, never markup");
  assert.equal(optionOf(doc, "evil").querySelector(".package-name").textContent, "<img src=x onerror=alert(1)>");
  const long = optionOf(doc, "long").querySelector(".package-name").textContent;
  assert.ok(long.startsWith("Supercalifragilistic") && long.endsWith("goes-on"));
  choose(doc, "evil");
  assert.equal(doc.querySelector("#price-breakdown img"), null, "the price card escapes the name too");
  console.log("PASS  names are escaped everywhere, long names are kept whole");
}

/* ---------- 3. Quantity 1: the crossed-out original appears ONLY where quantity 1 has a discount ---------- */
{
  const { doc } = await boot(pageData());
  for (const pkg of PACKAGES) {
    const e = expected(pkg, 1);
    const price = cardPrice(doc, pkg.id);
    if (e.bps > 0) {
      assert.equal(price.querySelector("s.package-was").textContent, naira(pkg.price), `${pkg.id}: the original price is crossed out on its card`);
      assert.equal(price.querySelector(".package-now").textContent, naira(pkg.price - e.saved), `${pkg.id}: beside the discounted price`);
      assert.equal(optionOf(doc, pkg.id).querySelector(".package-badge").textContent, `${pct(e.bps)}% off`, `${pkg.id}: and the discount, exactly`);
    } else {
      assert.equal(price.querySelector("s"), null, `${pkg.id}: NO crossed-out price when quantity 1 has no discount`);
      assert.equal(price.textContent, naira(pkg.price));
      assert.equal(optionOf(doc, pkg.id).querySelector(".package-badge"), null, `${pkg.id}: and no badge`);
    }
  }
  for (const pkg of PACKAGES) {
    choose(doc, pkg.id);
    const e = expected(pkg, 1);
    assert.equal(total(doc), naira(e.amount), `${pkg.id}: total`);
    assert.equal(!!wasInTotal(doc), e.bps > 0, `${pkg.id}: the Total shows the original struck through only when a discount applies`);
    if (e.bps > 0) assert.equal(wasInTotal(doc).textContent, naira(e.subtotal));
    assert.equal((card(doc).innerHTML.match(/price-breakdown-tier"/g) || []).length, 0, "no shared quantity ladder for a package");
  }
  console.log("PASS  quantity 1: strikethrough original + discounted price only when that package discounts quantity 1");
}

/* ---------- 4. Every threshold of every package, via the stepper ---------- */
{
  const { doc } = await boot(pageData());
  for (const pkg of PACKAGES) {
    choose(doc, pkg.id);
    setQty(doc, 1);
    for (let n = 1; n <= expected(pkg, 1).maxCount; n++) {
      if (n > 1) plus(doc).click();
      assert.equal(qtyInput(doc).value, String(n));
      const e = expected(pkg, n);
      assert.equal(total(doc), naira(e.amount), `${pkg.id} x ${n}: Total is the sum for the whole quantity`);
      assert.equal(!!wasInTotal(doc), e.saved > 0, `${pkg.id} x ${n}: crossed-out original iff a discount applies at this quantity`);
      if (e.saved > 0) {
        assert.ok(card(doc).innerHTML.includes(`Discount (${pct(e.bps)}%)`), `${pkg.id} x ${n}: the exact percent`);
        assert.ok(card(doc).innerHTML.includes(`${pct(e.bps)}% off`) && card(doc).innerHTML.includes(`save ${naira(e.saved)}`));
      } else {
        assert.ok(!card(doc).innerHTML.includes("price-breakdown-badge") && !card(doc).innerHTML.includes("Discount ("), `${pkg.id} x ${n}: no discount shown`);
      }
      // every card is repriced from the same quantity, so the cards agree with the price card
      for (const other of PACKAGES) {
        const oe = expected(other, n);
        assert.equal(!!cardPrice(doc, other.id).querySelector("s"), oe.bps > 0 && Math.round(other.price * oe.bps / 10000) > 0, `${other.id} card at quantity ${n}`);
      }
    }
  }
  console.log("PASS  every quantity threshold of every package: Total, exact percent, strikethrough and every card agree");
}

/* ---------- 5. Decimal percentages display exactly ---------- */
{
  const { doc } = await boot(pageData());
  choose(doc, "trio"); // 27.09% from 1
  assert.ok(card(doc).innerHTML.includes("27.09% off") && card(doc).innerHTML.includes("Discount (27.09%)"));
  assert.equal(total(doc), naira(3000000 - Math.round(3000000 * 2709 / 10000)));
  choose(doc, "duo"); // 27.5% at 1, 30% at 2
  assert.ok(card(doc).innerHTML.includes("27.5% off"));
  plus(doc).click();
  assert.ok(card(doc).innerHTML.includes("30% off"), "a whole percent has no trailing zeros");
  choose(doc, "family"); setQty(doc, 2);
  assert.ok(card(doc).innerHTML.includes("25.8% off"), "25.80 prints as 25.8");
  console.log("PASS  decimal percentages (27.5, 27.09, 25.8) display exactly");
}

/* ---------- 6. Switching packages: each has its own tiers, the quantity is kept ---------- */
{
  const { doc } = await boot(pageData());
  choose(doc, "duo"); setQty(doc, 2);
  assert.ok(card(doc).innerHTML.includes("30% off"));
  choose(doc, "single");
  assert.equal(qtyInput(doc).value, "2", "the quantity is kept when switching");
  assert.equal(total(doc), naira(2 * 1500000), "single has no discount at 2");
  assert.ok(!card(doc).innerHTML.includes("price-breakdown-badge") && !wasInTotal(doc), "and shows no crossed-out price");
  plus(doc).click(); // 3 singles -> 10%
  assert.ok(card(doc).innerHTML.includes("10% off"));
  choose(doc, "duo"); // 3 duos -> 30%
  assert.equal(total(doc), naira(expected(PACKAGES[1], 3).amount));
  assert.ok(card(doc).innerHTML.includes("30% off") && !card(doc).innerHTML.includes("10% off"), "the previous package's tier is gone");
  console.log("PASS  switching packages applies the new package's own tiers at the same quantity");
}

/* ---------- 7. Maximum quantity counts items, and the top tier applies there ---------- */
{
  const { doc } = await boot(pageData());
  choose(doc, "single");
  for (let i = 0; i < 25; i++) plus(doc).click();
  assert.equal(qtyInput(doc).value, "20"); assert.equal(plus(doc).disabled, true);
  assert.equal(total(doc), naira(expected(PACKAGES[0], 20).amount));
  choose(doc, "family"); // 6 items each: at most 3
  assert.equal(qtyInput(doc).value, "3", "switching to a 6-item package clamps the quantity");
  assert.equal(total(doc), naira(expected(PACKAGES[3], 3).amount));
  choose(doc, "single"); // the clamped quantity (3) stays
  assert.equal(qtyInput(doc).value, "3");
  console.log("PASS  the quantity ceiling counts items; the clamp keeps the right tier");
}

/* ---------- 8. Random choices and taps never drift from the right total ---------- */
{
  const { doc } = await boot(pageData());
  let seed = 20260315;
  const rand = (n) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  let priced = 0;
  for (let i = 0; i < 800; i++) {
    const roll = rand(4);
    if (roll === 0) choose(doc, PACKAGES[rand(PACKAGES.length)].id);
    else if (roll === 1) plus(doc).click();
    else if (roll === 2) minus(doc).click();
    else setQty(doc, 1 + rand(25));
    const id = checked(doc)[0];
    if (!id) continue;
    const pkg = PACKAGES.find((p) => p.id === id);
    const count = Number(qtyInput(doc).value);
    const e = expected(pkg, count);
    assert.ok(count >= 1 && count <= e.maxCount, `step ${i}: ${count} of ${id} is within ${e.maxCount}`);
    assert.equal(total(doc), naira(e.amount), `step ${i}: ${count} x ${id}`);
    assert.equal(!!wasInTotal(doc), e.saved > 0, `step ${i}: strikethrough iff discounted`);
    priced++;
  }
  assert.ok(priced > 500);
  console.log(`PASS  800 random choices and taps: Total and strikethrough matched an independent calculation on all ${priced} priced states`);
}

/* ---------- 9. Nothing chosen: the form's own empty-field behaviour applies ---------- */
{
  const { doc, posted } = await boot(pageData());
  fill(doc); submit(doc); await sleep(80);
  assert.equal(posted.length, 0, "nothing is sent");
  const field = doc.querySelector('[data-field="packageId"]');
  assert.equal(field.dataset.invalid, "true");
  assert.equal(field.querySelector(".field-error").textContent, "Choose a package");
  assert.equal(doc.activeElement, radios(doc)[0], "focus goes to the first radio");
  choose(doc, "duo");
  assert.equal(field.dataset.invalid, "false");
  console.log("PASS  an empty choice is refused with the existing message, mark and focus, and clears on choosing");
}

/* ---------- 10. What is sent: the package, the quantity, and the total that was SHOWN (never a price) ---------- */
{
  const { doc, posted } = await boot(pageData());
  fill(doc);
  choose(doc, "duo"); plus(doc).click(); // 2 duos = 4 items, within the pay-on-delivery limit
  const shown = expected(PACKAGES[1], 2).amount;
  submit(doc); await sleep(80);
  assert.equal(posted.length, 1);
  const body = posted[0];
  assert.equal(body.packageId, "duo"); assert.equal(body.quantity, 2); assert.equal(body.items, undefined);
  assert.equal(body.expectedAmount, shown, "the total on screen travels with the order so the server can refuse a changed price");
  for (const k of ["amount", "subtotal", "unitPrice", "discountPercent", "discountBps", "price"]) assert.ok(!(k in body), `${k} is never sent: the server prices the order`);
  console.log("PASS  payload: packageId, quantity and the shown total; no prices or discounts");
}

/* ---------- 11. A price that changed after the page was built is refused, with a clear message, once ---------- */
{
  const refused = { ok: false, status: 409, json: async () => ({ error: "PRICE_CHANGED", message: "The price changed while you were ordering. Please refresh the page to see the current price.", amount: 123 }) };
  const { doc, posted } = await boot(pageData(), refused);
  fill(doc); choose(doc, "duo"); submit(doc); await sleep(120);
  assert.equal(posted.length >= 1, true);
  assert.match(doc.body.textContent, /The price changed while you were ordering\. Please refresh the page/, "the customer is told, in words");
  assert.equal(doc.querySelectorAll(".thank-you").length, 0, "and no order is shown as placed");
  console.log("PASS  a 409 price_changed is shown as a clear refresh message");
}

/* ---------- 12. A different choice or quantity discards the idempotency key of an attempt still in flight ---------- */
{
  const never = new Promise(() => {});
  const { window, doc, posted } = await boot(pageData(), never);
  const KEY = "skincare_order_idempotency_key";
  fill(doc); choose(doc, "single"); submit(doc); await sleep(80);
  assert.equal(window.sessionStorage.getItem(KEY), posted[0].idempotencyKey);
  choose(doc, "duo");
  assert.equal(window.sessionStorage.getItem(KEY), null, "a different package discards it");
  window.sessionStorage.setItem(KEY, "still-alive");
  plus(doc).click();
  assert.equal(window.sessionStorage.getItem(KEY), null, "so does a different quantity");
  console.log("PASS  choosing a different package or quantity discards the idempotency key of an attempt in flight");
}

/* ---------- 13. Items (package size x quantity) feed the pay-on-delivery gate ---------- */
{
  const { doc } = await boot(pageData());
  const cod = doc.querySelector("input[name='paymentMethod'][value='cod']");
  setField(doc, "state", "Lagos");
  choose(doc, "single");
  for (let i = 0; i < 3; i++) plus(doc).click();
  assert.equal(cod.disabled, false, "4 items: offered");
  plus(doc).click();
  assert.equal(cod.disabled, true, "5 items: withdrawn");
  choose(doc, "trio"); setQty(doc, 1);
  assert.equal(cod.disabled, false, "one trio is 3 items");
  plus(doc).click();
  assert.equal(cod.disabled, true, "2 trios are 6 items, even though the quantity shown is 2");
  console.log("PASS  the pay-on-delivery limit counts items: package size x quantity");
}

/* ---------- 14. A product WITHOUT packages is exactly what it was ---------- */
{
  const { doc, posted } = await boot(pageData({ product: { id: 1, slug: "glow-serum", name: "Radiance Glow Serum", price: 1500000, packageOptions: [] },
    discountTiers: [{ minQuantity: 1, discountPercent: 0, label: null }, { minQuantity: 3, discountPercent: 20, label: "Buy 3, save 20%" }] }));
  assert.ok(doc.getElementById("package-field").classList.contains("field--hidden"));
  assert.ok(!doc.querySelector('[data-field="quantity"]').classList.contains("field--hidden"));
  assert.equal(doc.querySelector('[data-field="quantity"] label').textContent, "Choose quantity");
  assert.equal(total(doc), naira(1500000));
  fill(doc); setField(doc, "quantity", "3");
  assert.equal(total(doc), naira(3 * 1500000 - Math.round((3 * 1500000 * 20) / 100)));
  assert.ok(card(doc).innerHTML.includes("Every discount"), "the shared ladder still applies to a product without packages");
  submit(doc); await sleep(80);
  assert.equal(posted[0].quantity, 3); assert.equal(posted[0].packageId, undefined);
  assert.equal(posted[0].expectedAmount, 3 * 1500000 - 900000, "the guard covers products without packages too");
  console.log("PASS  a product without packages keeps its quantity box, shared ladder, price and payload");
}

/* ---------- 15. Bad data must not break the page, and is never trusted ---------- */
{
  const messy = pageData({
    product: { id: 1, slug: "glow-serum", name: "Radiance Glow Serum", price: 1500000, packageOptions: [
      { id: "noprice", label: "No price of its own" },
      { id: "badqty", label: "Bad quantity", quantity: "x", price: 500000 },
      { id: "nolabel", price: 700000, quantity: 2 },
      { id: "wild", label: "Wild tiers", price: 100000, discountTiers: [{ minQuantity: 1, discountBps: 9500 }, { minQuantity: 0, discountBps: 5000 }, { minQuantity: 1.5, discountBps: 5000 }, null, "x"] },
      { id: "text", label: "Text tiers", price: 100000, discountTiers: "lots" },
      { id: "dup", label: "Duplicate tiers", price: 100000, discountTiers: [{ minQuantity: 1, discountBps: 3000 }, { minQuantity: 1, discountBps: 1000 }] },
      { id: "legacy", label: "One whole percent", price: 100000, discountPercent: 20 },
    ] },
    discountTiers: [], maxOrderQuantity: undefined,
  });
  const { doc, errors } = await boot(messy);
  assert.equal(radios(doc).length, 7);
  choose(doc, "noprice"); assert.equal(total(doc), naira(1500000));
  choose(doc, "badqty"); assert.equal(total(doc), naira(500000));
  choose(doc, "nolabel"); assert.equal(total(doc), naira(700000));
  choose(doc, "wild"); assert.equal(total(doc), naira(100000), "out-of-range and malformed tiers are ignored, never applied");
  choose(doc, "text"); assert.equal(total(doc), naira(100000));
  choose(doc, "dup"); assert.equal(total(doc), naira(90000), "two tiers for one quantity: the SMALLER discount (10%), never over-discounts");
  choose(doc, "legacy"); assert.equal(total(doc), naira(80000), "one whole percent reads as a quantity-1 tier");
  for (let i = 0; i < 30; i++) plus(doc).click();
  assert.ok(Number(qtyInput(doc).value) >= 1, "the stepper still works with no configured ceiling");
  assert.deepEqual(errors.map((e) => e.message), [], "no error was raised anywhere in the page");
  console.log("PASS  missing or malformed prices, quantities, names, tiers and ceiling do not break the page");
}

console.log("\nPACKAGES UI OK");
