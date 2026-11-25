import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

/* The package radios and the quantity stepper under them, on the built product page.
 *
 * A customer chooses ONE package, then how many of it, and trusts the price card's Total: it must be the SUM for the
 * whole quantity. Most of this file is about that number: right for every package, right after a long run of random
 * choices and taps, and in agreement with what is sent to the server.
 * The formula in expected() is written out here on purpose rather than imported from the page: a test that reuses
 * the code it checks cannot catch a mistake in it. */

const DIST = new URL("../dist/", import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TIERS = [
  { minQuantity: 1, discountPercent: 0, label: null },
  { minQuantity: 2, discountPercent: 10, label: "Buy 2, save 10%" },
  { minQuantity: 3, discountPercent: 20, label: "Buy 3 or 4, save 20%" },
  { minQuantity: 5, discountPercent: 25, label: "Buy 5+, save 25%" },
];
const PACKAGES = [
  { id: "single", label: "1 bottle", quantity: 1, price: 1500000, discountPercent: 0 },
  { id: "duo", label: "2 bottles", quantity: 2, price: 2700000, discountPercent: 10 },
  { id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000, discountPercent: 20 },
  { id: "family", label: "Family pack (6 bottles)", quantity: 6, price: 7000000, discountPercent: 25 },
  { id: "long", label: "Supercalifragilisticexpialidocious-family-value-pack-with-an-unbreakable-name-that-goes-on", quantity: 4, price: 9999900, discountPercent: 15 },
  { id: "evil", label: "<img src=x onerror=alert(1)>", quantity: 1, price: 100000, discountPercent: 0 },
];
const pageData = (over = {}) => ({
  product: { id: 1, slug: "glow-serum", name: "Radiance Glow Serum", price: 1500000, packageOptions: PACKAGES },
  images: [{ r2Key: "img1.jpg", altText: "Bottle" }], testimonials: [],
  deliveryOptions: ["tomorrow", "next_tomorrow"],
  paymentRules: { codStates: ["Lagos", "Ogun", "Enugu", "Abuja"], codBulkThreshold: 5 },
  discountTiers: TIERS, maxOrderQuantity: 20, ...over,
});

function expected(pkg, count) {
  const pct = pkg.discountPercent;
  const subtotal = pkg.price * count;
  const saved = Math.round((subtotal * pct) / 100);
  return { pct, subtotal, saved, amount: subtotal - saved, maxCount: Math.max(1, Math.floor(20 / pkg.quantity)) };
}
// The storefront prints whole naira (main's formatter rounds kobo), grouped with commas.
const naira = (kobo) => `₦${Math.round(kobo / 100).toLocaleString("en-NG")}`;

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
const total = (doc) => (card(doc).innerHTML.match(/data-emphasis="true">\s*<span>Total<\/span><span>([^<]+)</) || [])[1];
function setField(doc, name, value) {
  const el = doc.querySelector(`[name='${name}']`);
  el.value = value; el.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
}
function fill(doc) {
  setField(doc, "customerName", "Chioma Adeyemi"); setField(doc, "phone", "08012345678"); setField(doc, "whatsapp", "08012345678");
  setField(doc, "address", "12 Allen Avenue, Ikeja"); setField(doc, "state", "Lagos"); setField(doc, "deliveryDate", "tomorrow");
  setField(doc, "paymentMethod", "cod");
}
const submit = (doc) => doc.getElementById("order-form").dispatchEvent(new doc.defaultView.Event("submit", { bubbles: true, cancelable: true }));

/* ---------- 1. Layout: radios first, the stepper right below them, nothing chosen yet ---------- */
{
  const { doc } = await boot(pageData());
  assert.equal(doc.querySelector(".price-row .price"), null, "the hero no longer shows a price");
  assert.equal(doc.getElementById("quantity-price"), null, "the separate price box is gone");
  assert.equal(radios(doc).length, PACKAGES.length, "one radio per package");
  assert.ok(radios(doc).every((r) => r.type === "radio" && r.name === "packageId"), "one radio group, the field the form already validates");
  assert.deepEqual(checked(doc), [], "NOTHING is chosen by default: the customer must choose");
  const pkgField = doc.getElementById("package-field");
  const qtyField = doc.querySelector('[data-field="quantity"]');
  assert.ok(!pkgField.classList.contains("field--hidden"), "the list is shown");
  assert.ok(!qtyField.classList.contains("field--hidden"), "the quantity stepper is shown for a product with packages");
  assert.ok(pkgField.compareDocumentPosition(qtyField) & 4, "the stepper comes AFTER the package list, never above it");
  const between = [...doc.querySelectorAll("#order-form [data-field]")].map((f) => f.dataset.field);
  assert.deepEqual(between.slice(0, 2), ["packageId", "quantity"], "package list first, the stepper directly below it");
  assert.equal(qtyInput(doc).value, "1");
  assert.equal(card(doc).innerHTML.trim(), "", "no package, no price to show: the card stays empty (and hidden by CSS)");
  const option = doc.querySelector(".package-option");
  assert.equal(option.lastElementChild.className, "package-price", "the price is the LAST thing on each row");
  console.log("PASS  radios first, stepper directly below, none chosen, hero price + old price box gone");
}

/* ---------- 2. Text safety and long names ---------- */
{
  const { doc } = await boot(pageData());
  assert.equal(doc.querySelector("img[src='x']"), null, "a package name is text, never markup");
  const evil = doc.querySelector('.package-radio[value="evil"]').closest(".package-option");
  assert.equal(evil.querySelector(".package-name").textContent, "<img src=x onerror=alert(1)>");
  const long = doc.querySelector('.package-radio[value="long"]').closest(".package-option").querySelector(".package-name").textContent;
  assert.ok(long.startsWith("Supercalifragilistic") && long.endsWith("goes-on"), "a long name is kept whole (CSS wraps it)");
  choose(doc, "evil");
  assert.equal(doc.querySelector("#price-breakdown img"), null, "the price card escapes the name too");
  console.log("PASS  names are escaped everywhere, long names are kept whole");
}

/* ---------- 3. Each package carries its own discount: on its card, and in the price card when chosen ---------- */
{
  const { doc } = await boot(pageData());
  for (const pkg of PACKAGES) {
    const chip = doc.querySelector(`.package-radio[value="${pkg.id}"]`).closest(".package-option").querySelector(".package-badge");
    assert.equal(chip ? chip.textContent.trim() : null, pkg.discountPercent > 0 ? `${pkg.discountPercent}% off` : null, `${pkg.id}: the card shows its own discount (and none when it has none)`);
  }
  for (const pkg of PACKAGES) {
    choose(doc, pkg.id);
    const e = expected(pkg, 1);
    assert.deepEqual(checked(doc), [pkg.id], "exactly one package is chosen");
    assert.equal(qtyInput(doc).value, "1");
    assert.equal(total(doc), naira(e.amount), `${pkg.id}: one package costs its price less ITS discount`);
    const html = card(doc).innerHTML;
    assert.equal(html.includes("price-breakdown-badge"), e.pct > 0, `${pkg.id}: badge only when this package has a discount`);
    if (e.pct > 0) assert.ok(html.includes(`${e.pct}% off`) && html.includes(`save ${naira(e.saved)}`), `${pkg.id}: badge text`);
    assert.equal((html.match(/price-breakdown-tier"/g) || []).length, 0, "no quantity ladder: a package has its own discount");
    assert.ok(!html.includes("tier-nudge") && !html.includes("Every discount"), "nothing about unlocking other tiers");
  }
  console.log("PASS  every package shows its own discount on its card and, once chosen, in the price card");
}

/* ---------- 4. Switching packages changes the discount, separately; the Total is the SUM for the quantity ---------- */
{
  const { doc } = await boot(pageData());
  choose(doc, "single");
  assert.equal(total(doc), naira(1500000), "no discount on this one");
  choose(doc, "duo");
  assert.match(card(doc).innerHTML, /10% off/);
  choose(doc, "trio");
  assert.match(card(doc).innerHTML, /20% off/);
  assert.equal(total(doc), naira(2400000), "30,000 less 20%");

  plus(doc).click(); // 2 of the trio
  let e = expected(PACKAGES[2], 2);
  assert.equal(qtyInput(doc).value, "2");
  assert.equal(total(doc), naira(e.amount));
  assert.equal(naira(e.amount), naira(2 * 3000000 - 1200000), "2 x 30,000 less 20% = 48,000: the whole quantity, not one package");
  let html = card(doc).innerHTML;
  assert.ok(html.includes("20% off") && html.includes(`save ${naira(e.saved)}`), "the quantity does not change the package's percent");
  const at = (t) => html.indexOf(t);
  assert.ok(at("Discount (20%)") > -1 && at("Unit price") > at("Discount (20%)") && at("Unit price") < at(">Total<"),
    "row order: discount, THEN the unit price calculation, THEN the total");
  assert.ok(html.includes(`${naira(3000000)} × 2`), "the unit price is shown as a calculation: price x quantity");
  assert.ok(html.includes("Buy 2 get 1 free (3 bottles) × 2"), "the package line names the quantity");
  assert.ok(html.includes(naira(6000000)), "its line shows the subtotal for the whole quantity");

  choose(doc, "duo"); // same quantity (2), a different package: its own discount, separately
  e = expected(PACKAGES[1], 2);
  assert.equal(qtyInput(doc).value, "2", "the quantity is kept when switching");
  assert.equal(total(doc), naira(e.amount));
  assert.match(card(doc).innerHTML, /10% off/);
  assert.ok(!/20% off/.test(card(doc).innerHTML), "the previous package's discount is gone");

  choose(doc, "single");
  assert.equal(card(doc).innerHTML.includes("price-breakdown-badge"), false, "a package without a discount shows none");
  assert.equal(total(doc), naira(3000000), "2 x 15,000, no discount");

  minus(doc).click();
  assert.equal(minus(doc).disabled, true, "the stepper floors at 1");
  qtyInput(doc).value = "5"; qtyInput(doc).dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
  assert.equal(total(doc), naira(5 * 1500000), "typing a quantity works too");
  console.log("PASS  switching radios updates the discount separately; Total is the sum for the whole quantity");
}

/* ---------- 5. Random choices and taps never drift from the right total ---------- */
{
  const { doc } = await boot(pageData());
  let seed = 20260315;
  const rand = (n) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  let priced = 0;
  for (let i = 0; i < 600; i++) {
    const roll = rand(4);
    if (roll === 0) choose(doc, PACKAGES[rand(PACKAGES.length)].id);
    else if (roll === 1) plus(doc).click();
    else if (roll === 2) minus(doc).click();
    else { qtyInput(doc).value = String(1 + rand(25)); qtyInput(doc).dispatchEvent(new doc.defaultView.Event("input", { bubbles: true })); }
    const id = checked(doc)[0];
    if (!id) continue;
    const pkg = PACKAGES.find((p) => p.id === id);
    const count = Number(qtyInput(doc).value);
    const e = expected(pkg, count);
    assert.ok(count >= 1 && count <= e.maxCount, `step ${i}: ${count} of ${id} is within ${e.maxCount}`);
    assert.equal(total(doc), naira(e.amount), `step ${i}: ${count} x ${id}`);
    priced++;
  }
  assert.ok(priced > 400, "most steps had a package chosen, so the assertion really ran");
  console.log(`PASS  600 random choices and taps: the total matched an independent calculation on all ${priced} priced states`);
}

/* ---------- 6. The most you can order is by ITEMS, so a big package allows fewer ---------- */
{
  const { doc } = await boot(pageData());
  choose(doc, "single");
  for (let i = 0; i < 25; i++) plus(doc).click();
  assert.equal(qtyInput(doc).value, "20", "20 single bottles is the ceiling");
  assert.equal(plus(doc).disabled, true);
  choose(doc, "family"); // 6 bottles each: at most 3 packages = 18 bottles
  assert.equal(qtyInput(doc).value, "3", "switching to a 6-bottle package clamps the quantity to what fits (3 x 6 = 18 <= 20)");
  assert.equal(plus(doc).disabled, true, "+ is disabled at the most that fits");
  assert.equal(total(doc), naira(expected(PACKAGES[3], 3).amount));
  console.log("PASS  the quantity ceiling counts items: a 6-bottle package allows 3, and switching clamps");
}

/* ---------- 7. Nothing chosen: the form's own empty-field behaviour applies ---------- */
{
  const { doc, posted } = await boot(pageData());
  fill(doc);
  submit(doc);
  await sleep(80);
  assert.equal(posted.length, 0, "nothing is sent");
  const field = doc.querySelector('[data-field="packageId"]');
  assert.equal(field.dataset.invalid, "true", "the field is marked invalid, like any other empty field");
  assert.equal(field.querySelector(".field-error").textContent, "Choose a package");
  assert.equal(doc.activeElement, radios(doc)[0], "focus goes to the first radio, as it goes to the first invalid input");
  choose(doc, "duo");
  assert.equal(field.dataset.invalid, "false", "the red mark clears the moment a package is chosen");
  console.log("PASS  an empty choice is refused with the existing message, mark and focus, and clears on choosing");
}

/* ---------- 8. What is sent to the server ---------- */
{
  const { doc, posted } = await boot(pageData());
  fill(doc);
  choose(doc, "duo");
  plus(doc).click(); // 2 of the 2-bottle package = 4 items, within the pay-on-delivery limit
  submit(doc);
  await sleep(80);
  assert.equal(posted.length, 1);
  const body = posted[0];
  assert.equal(body.packageId, "duo");
  assert.equal(body.quantity, 2, "quantity is how many of the package");
  assert.equal(body.items, undefined);
  for (const k of ["amount", "subtotal", "unitPrice", "discountPercent", "price"]) assert.ok(!(k in body), `${k} is never sent: the server prices the order`);
  console.log("PASS  payload carries packageId and quantity and no money fields");
}

/* ---------- 9. A different choice or quantity discards the idempotency key of an attempt still in flight ---------- */
{
  const never = new Promise(() => {}); // a request that never answers: the attempt (and its key) is alive
  const { window, doc, posted } = await boot(pageData(), never);
  const KEY = "skincare_order_idempotency_key";
  fill(doc);
  choose(doc, "single");
  submit(doc); await sleep(80);
  assert.equal(window.sessionStorage.getItem(KEY), posted[0].idempotencyKey, "sanity: the in-flight attempt holds its key");
  choose(doc, "duo");
  assert.equal(window.sessionStorage.getItem(KEY), null, "a different package discards it");
  window.sessionStorage.setItem(KEY, "still-alive");
  plus(doc).click();
  assert.equal(window.sessionStorage.getItem(KEY), null, "so does a different quantity: the old key would return the OLD order");
  console.log("PASS  choosing a different package or quantity discards the idempotency key of an attempt in flight");
}

/* ---------- 10. Items (package size x quantity) feed the pay-on-delivery gate ---------- */
{
  const { doc } = await boot(pageData());
  const cod = doc.querySelector("input[name='paymentMethod'][value='cod']");
  setField(doc, "state", "Lagos"); // ceiling: 5 or more items must be paid for up front
  choose(doc, "single");
  for (let i = 0; i < 3; i++) plus(doc).click(); // 4 items
  assert.equal(cod.disabled, false, "4 items: pay on delivery is offered");
  plus(doc).click(); // 5 items
  assert.equal(cod.disabled, true, "5 items: withdrawn");
  choose(doc, "trio"); // quantity clamps? 5 trios = 15 items, still over
  assert.equal(cod.disabled, true, "3 items per package x 5 = 15: still withdrawn");
  qtyInput(doc).value = "1"; qtyInput(doc).dispatchEvent(new doc.defaultView.Event("input", { bubbles: true }));
  assert.equal(cod.disabled, false, "one trio is 3 items: offered again");
  plus(doc).click(); // 2 trios = 6 items
  assert.equal(cod.disabled, true, "2 trios are 6 items: withdrawn, even though the quantity shown is 2");
  console.log("PASS  the pay-on-delivery limit counts items: package size x quantity");
}

/* ---------- 11. A product WITHOUT packages is exactly what it was ---------- */
{
  const { doc, posted } = await boot(pageData({ product: { id: 1, slug: "glow-serum", name: "Radiance Glow Serum", price: 1500000, packageOptions: [] } }));
  assert.ok(doc.getElementById("package-field").classList.contains("field--hidden"), "no empty package list");
  assert.ok(!doc.querySelector('[data-field="quantity"]').classList.contains("field--hidden"), "the quantity box stays");
  assert.equal(total(doc), naira(1500000));
  fill(doc); setField(doc, "quantity", "3");
  assert.equal(total(doc), naira(3 * 1500000 - Math.round((3 * 1500000 * 20) / 100)));
  submit(doc); await sleep(80);
  assert.equal(posted[0].quantity, 3);
  assert.equal(posted[0].packageId, undefined);
  console.log("PASS  a product without packages keeps its quantity box, price and payload");
}

/* ---------- 12. Bad data must not break the page ---------- */
{
  const messy = pageData({
    product: { id: 1, slug: "glow-serum", name: "Radiance Glow Serum", price: 1500000, packageOptions: [
      { id: "noprice", label: "No price of its own" },                  // costs the product price, holds one item
      { id: "badqty", label: "Bad quantity", quantity: "x", price: 500000 }, // a bundle of one
      { id: "nolabel", price: 700000, quantity: 2 },                    // no name at all
      { id: "wild", label: "Wild discount", price: 100000, discountPercent: 150 }, // out of range: treated as none, never trusted
      { id: "text", label: "Text discount", price: 100000, discountPercent: "lots" },
    ] },
    discountTiers: [], maxOrderQuantity: undefined,
  });
  const { doc, errors } = await boot(messy);
  assert.equal(radios(doc).length, 5, "all are listed");
  choose(doc, "noprice");
  assert.equal(total(doc), naira(1500000), "no price of its own: it costs the product price");
  choose(doc, "badqty");
  assert.equal(total(doc), naira(500000), "an unreadable quantity is a bundle of one");
  choose(doc, "nolabel");
  assert.equal(total(doc), naira(700000));
  choose(doc, "wild"); assert.equal(total(doc), naira(100000), "a discount outside 0-100 is ignored, not applied");
  choose(doc, "text"); assert.equal(total(doc), naira(100000), "an unreadable discount is none");
  for (let i = 0; i < 30; i++) plus(doc).click();
  assert.ok(Number(qtyInput(doc).value) >= 1, "the stepper still works with no configured ceiling");
  assert.deepEqual(errors.map((e) => e.message), [], "no error was raised anywhere in the page");
  console.log("PASS  missing price, quantity, name, tiers and ceiling do not break the page");
}

console.log("\nPACKAGES UI OK");
