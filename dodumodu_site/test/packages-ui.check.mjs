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
const optionOf = (doc, id) => doc.querySelector(`.package-radio[value="${id}"]`).nextElementSibling; // the radio comes BEFORE its card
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
      // No discount at quantity 1: the card shows the NEXT one it unlocks (the nearest higher tier that takes something off), or nothing.
      const next = pkg.discountTiers.filter((t) => t.minQuantity > 1 && t.discountBps > 0 && Math.floor((pkg.price * t.discountBps + 5000) / 10000) > 0)
        .sort((a, b) => a.minQuantity - b.minQuantity)[0];
      const badge = optionOf(doc, pkg.id).querySelector(".package-badge");
      if (next) {
        assert.ok(badge && badge.classList.contains("package-badge--next"), `${pkg.id}: the unlockable discount is visible by default`);
        assert.equal(badge.textContent, `Buy ${next.minQuantity}, save ${pct(next.discountBps)}%`, `${pkg.id}: exactly what it earns, and where`);
      } else {
        assert.equal(badge, null, `${pkg.id}: no discount to unlock, so no badge`);
      }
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

/* ---------- 6. Switching packages: each has its own tiers, and every choice starts at ONE ---------- */
{
  const { doc } = await boot(pageData());
  choose(doc, "duo"); setQty(doc, 2);
  assert.ok(card(doc).innerHTML.includes("30% off"));
  choose(doc, "single");
  assert.equal(qtyInput(doc).value, "1", "choosing another package resets the quantity to 1: it was decided for the OTHER package");
  assert.equal(total(doc), naira(1500000), "single at 1 has no discount");
  assert.ok(!card(doc).innerHTML.includes("price-breakdown-badge") && !wasInTotal(doc), "and shows no crossed-out price");
  plus(doc).click(); plus(doc).click(); // 3 singles -> 10%
  assert.ok(card(doc).innerHTML.includes("10% off"));
  choose(doc, "duo"); // back to 1, deliberately raised again
  assert.equal(qtyInput(doc).value, "1");
  assert.equal(total(doc), naira(expected(PACKAGES[1], 1).amount));
  assert.ok(card(doc).innerHTML.includes("27.5% off") && !card(doc).innerHTML.includes("10% off"), "the previous package's tier is gone");
  console.log("PASS  every choice of package starts at quantity 1, with that package's own tier");
}

/* ---------- 7. Maximum quantity counts items, and the top tier applies there ---------- */
{
  const { doc } = await boot(pageData());
  choose(doc, "single");
  for (let i = 0; i < 25; i++) plus(doc).click();
  assert.equal(qtyInput(doc).value, "20"); assert.equal(plus(doc).disabled, true);
  assert.equal(total(doc), naira(expected(PACKAGES[0], 20).amount));
  choose(doc, "family"); // 6 items each: at most 3
  assert.equal(qtyInput(doc).value, "1", "a new choice starts at 1, so a big number can never carry over");
  for (let i = 0; i < 6; i++) plus(doc).click();
  assert.equal(qtyInput(doc).value, "3", "a 6-item package allows at most 3 (3 x 6 = 18 <= 20)");
  assert.equal(plus(doc).disabled, true);
  assert.equal(total(doc), naira(expected(PACKAGES[3], 3).amount));
  choose(doc, "single");
  assert.equal(qtyInput(doc).value, "1");
  console.log("PASS  the quantity ceiling counts items; a new choice never inherits a high quantity");
}

/* ---------- 7b. No package yet: the stepper answers, does not count ---------- */
{
  const { doc } = await boot(pageData());
  const qtyField = doc.querySelector('[data-field="quantity"]');
  const pkgField = doc.getElementById("package-field");
  assert.equal(doc.getElementById("quantity-stepper").dataset.idle, "true", "the stepper looks resting before a choice");
  plus(doc).click(); await sleep(20);
  assert.equal(qtyInput(doc).value, "1", "+ before choosing does not count");
  assert.equal(qtyField.querySelector(".field-error").textContent, "Choose a package first.", "and says what to do");
  assert.equal(qtyField.dataset.invalid, "true");
  assert.equal(pkgField.dataset.invalid, "true", "the package list is marked too, so the customer sees where to go");
  assert.equal(card(doc).innerHTML.trim(), "", "no price for nothing");
  minus(doc).click(); await sleep(20);
  assert.equal(qtyInput(doc).value, "1");
  setQty(doc, 7); await sleep(20);
  assert.equal(qtyInput(doc).value, "1", "typing a quantity before choosing is reset to 1");
  assert.equal(qtyField.querySelector(".field-error").textContent, "Choose a package first.", "the message survives the form's own clear-on-input");

  choose(doc, "trio");
  assert.equal(qtyField.querySelector(".field-error").textContent, "", "choosing a package clears the guidance");
  assert.equal(qtyField.dataset.invalid, "false"); assert.equal(pkgField.dataset.invalid, "false");
  assert.equal(doc.getElementById("quantity-stepper").dataset.idle, "false");
  assert.equal(qtyInput(doc).value, "1");
  plus(doc).click(); plus(doc).click();
  assert.equal(qtyInput(doc).value, "3");
  assert.equal(qtyField.querySelector(".field-error").textContent, "", "once a package is chosen the stepper just counts");
  console.log("PASS  no package yet: + / - / typing are answered with 'Choose a package first.' and never counted; choosing clears it");
}

/* ---------- 7c. The card is styled from a SIBLING radio, so any browser can do it ---------- */
{
  const { doc } = await boot(pageData());
  const radio = doc.querySelector('.package-radio[value="duo"]');
  const label = radio.nextElementSibling;
  assert.ok(label.classList.contains("package-option") && label.tagName === "LABEL");
  assert.equal(label.htmlFor, radio.id, "the label is tied to its radio by id");
  assert.equal(doc.querySelector(".package-option .package-radio"), null, "no radio is nested inside a card (that would need :has() to style the card)");
  label.click();
  assert.equal(radio.checked, true, "tapping the card chooses the package");
  assert.deepEqual(checked(doc), ["duo"]);
  console.log("PASS  radio is a sibling before its label; tapping the label chooses it");
}

/* ---------- 7d. The chosen payment option is marked on its card (it used to rely on :has()) ---------- */
{
  const { doc } = await boot(pageData());
  const label = (value) => doc.querySelector(`input[name='paymentMethod'][value='${value}']`).closest(".radio-option");
  const radioOf = (value) => doc.querySelector(`input[name='paymentMethod'][value='${value}']`);
  for (const v of ["pay_now", "cod"]) assert.equal(label(v).dataset.checked, String(radioOf(v).checked), `${v}: the mark equals the radio from the start, whichever option is the default`);
  setField(doc, "state", "Lagos"); choose(doc, "single"); // the page re-evaluates pay-on-delivery when pricing refreshes
  assert.equal(radioOf("cod").disabled, false, "sanity: pay on delivery is offered for one bottle in Lagos");
  radioOf("cod").click();
  assert.equal(label("cod").dataset.checked, "true"); assert.equal(label("pay_now").dataset.checked, "false");
  radioOf("pay_now").click();
  assert.equal(label("pay_now").dataset.checked, "true"); assert.equal(label("cod").dataset.checked, "false");
  // the gate falling back automatically (a big order) is marked too, though it fires no change event
  radioOf("cod").click();
  choose(doc, "family"); setQty(doc, 3); // 18 items: pay on delivery is withdrawn
  for (const v of ["pay_now", "cod"]) assert.equal(label(v).dataset.checked, String(radioOf(v).checked), `${v}: still equal after the automatic fall-back`);
  assert.equal(label("cod").dataset.checked, "false");
  console.log("PASS  the chosen payment option is marked on its card, including the automatic fall-back");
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
  submit(doc); await sleep(80);
  assert.equal(posted.length, 1);
  const body = posted[0];
  assert.equal(body.packageId, "duo"); assert.equal(body.quantity, 2); assert.equal(body.items, undefined);
  assert.ok(!("expectedAmount" in body), "no total travels with the order: the page is prerendered and never asks the server to compare prices");
  for (const k of ["amount", "subtotal", "unitPrice", "discountPercent", "discountBps", "price"]) assert.ok(!(k in body), `${k} is never sent: the server prices the order`);
  console.log("PASS  payload: packageId and quantity; no prices or discounts, no shown total");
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

/* ---------- 15b. The admin's highlight badge, the "Add N more" line, and room reserved up front ---------- */
{
  const withBadge = PACKAGES.map((p) => p.id === "duo" ? { ...p, badge: "Best for faces" } : p.id === "evil" ? { ...p, badge: "<b onmouseover=alert(1)>x</b>" } : p);
  const { doc, errors } = await boot(pageData({ product: { id: 1, slug: "glow-serum", name: "S", price: 1500000, packageOptions: withBadge } }));
  const duo = optionOf(doc, "duo");
  assert.ok(duo.classList.contains("package-option--marked"), "a package with a badge is marked");
  assert.equal(duo.querySelector(".package-ribbon").textContent, "Best for faces");
  assert.equal(optionOf(doc, "trio").querySelector(".package-ribbon"), null, "no badge, no ribbon");
  assert.equal(optionOf(doc, "evil").querySelector(".package-ribbon b"), null, "badge text is text, never markup");
  assert.equal(doc.getElementById("package-list").classList.contains("has-offers"), true, "a product with discounts reserves room");
  const nudge = doc.getElementById("package-nudge");
  assert.equal(nudge.textContent, ""); assert.equal(nudge.dataset.room, "true");
  choose(doc, "duo"); // tiers 1:27.5%, 2:30%, 4:40%
  assert.equal(nudge.textContent, "You saved ₦7,425 · add 1 more to save ₦16,200");
  plus(doc).click(); assert.equal(nudge.textContent, "You saved ₦16,200 · add 2 more to save ₦43,200");
  plus(doc).click(); assert.equal(nudge.textContent, "You saved ₦24,300 · add 1 more to save ₦43,200");
  plus(doc).click(); assert.equal(nudge.textContent, "You saved ₦43,200", "top tier: only what was saved");
  choose(doc, "family"); // tiers 1:0%, 2:25.8%
  assert.equal(nudge.textContent, "Add 1 more to save ₦36,120", "a package that earns nothing yet is told what the first discount takes");
  plus(doc).click(); assert.equal(nudge.textContent, "You saved ₦36,120", "top tier");
  choose(doc, "evil"); assert.equal(nudge.textContent, "", "a package with no discounts says nothing");
  assert.deepEqual(errors.map((e) => e.message), []);
  // a product with no discounts anywhere reserves nothing and shows nothing
  const flat = await boot(pageData({ product: { id: 1, slug: "glow-serum", name: "S", price: 1500000, packageOptions: [{ id: "a", label: "A", quantity: 1, price: 100000, discountTiers: [] }, { id: "b", label: "B", quantity: 2, price: 150000, discountTiers: [{ minQuantity: 1, discountBps: 0 }] }] } }));
  assert.equal(flat.doc.getElementById("package-list").classList.contains("has-offers"), false);
  assert.equal(flat.doc.getElementById("package-nudge").dataset.room, "false");
  choose(flat.doc, "a"); assert.equal(flat.doc.getElementById("package-nudge").textContent, "");
  console.log("PASS  admin badge ribbon (escaped), 'You saved / add N more to save' from each package's own tiers, none when none, room reserved only when discounts exist");
}

/* ---------- 16. Older browsers: what actually ships ---------- */
{
  const html = readFileSync(new URL("products/glow-serum/index.html", DIST), "utf8");
  const css = readFileSync(new URL(html.match(/site\.[a-f0-9]+\.min\.css/)[0], DIST), "utf8");
  const js = readFileSync(new URL(html.match(/site\.[a-f0-9]+\.min\.js/)[0], DIST), "utf8");
  const rules = css.match(/[^{}]+\{[^}]*\}/g) || [];
  const mine = rules.filter((r) => /package-|radio-option|price-total|price-was|quantity-stepper\[/.test(r));
  assert.ok(mine.length > 10, "found the package and payment rules");
  assert.deepEqual(mine.filter((r) => r.includes(":has(")), [], ":has() needs Chrome 105; no package or payment rule may depend on it");
  assert.deepEqual(css.match(/#[0-9a-fA-F]{8}\b/g) || [], [], "no 8-digit hex colours anywhere: Chrome before 62 drops the whole declaration (the tint just is not there)");
  const card = css.match(/\.package-list \.package-radio:checked\+\.package-option\{[^}]*\}/);
  assert.ok(card, "the chosen card is styled from the checked sibling radio");
  assert.match(card[0], /border-color:var\(--color-radio\)/);
  assert.match(card[0], /background:rgba\(127,\s*154,\s*26,\s*\.08\)/, "its tint is rgba(), which every browser parses");
  assert.match(card[0], /box-shadow:0 0 0 1px var\(--color-radio\) inset/);
  assert.match(css, /\.package-radio:checked\+\.package-option \.package-dot\{/, "and so is the dot");
  assert.match(css, /\.radio-option\[data-checked=("?)true\1\]\{[^}]*border-color/, "and the chosen payment option");
  assert.ok(!/\.package-radio:focus-visible/.test(css), "focus ring uses :focus (an unsupported :focus-visible would drop the whole rule)");
  assert.ok(!/\.price-total\{[^}]*gap/.test(css), "no flex gap between the crossed-out and current price (older browsers ignore it and the two touch)");
  const modern = js.match(/padStart|padEnd|Object\.(entries|values|fromEntries)|\.flat\(|flatMap|\.at\(|replaceAll|allSettled|structuredClone/g);
  assert.equal(modern, null, "customer script uses nothing past ES2015: " + JSON.stringify(modern));
  console.log("PASS  shipped assets: no :has() in package/payment rules, no 8-digit hex colours, sibling-based chosen card, no ES2016+ APIs");
}

console.log("\nPACKAGES UI OK");
