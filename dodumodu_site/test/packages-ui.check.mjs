import { JSDOM, VirtualConsole } from "jsdom";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";

/* The package list on the built product page.
 *
 * What is being protected is the number on the screen. A customer picks packages and trusts the total, and a
 * wrong total is a wrong order, so most of this file is about that number: it must be right after the first tap,
 * after a long sequence of random taps, and it must agree with what is sent to the server. The formula in
 * expected() is written out here on purpose rather than imported from the page: a test that reuses the code it
 * checks cannot catch a mistake in it. */

const DIST = new URL("../dist/", import.meta.url);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TIERS = [
  { minQuantity: 1, discountPercent: 0, label: null },
  { minQuantity: 2, discountPercent: 10, label: "Buy 2, save 10%" },
  { minQuantity: 3, discountPercent: 20, label: "Buy 3 or 4, save 20%" },
  { minQuantity: 5, discountPercent: 25, label: "Buy 5+, save 25%" },
];
const PACKAGES = [
  { id: "single", label: "1 bottle", quantity: 1, price: 1500000 },
  { id: "duo", label: "2 bottles", quantity: 2, price: 2700000 },
  { id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000 },
  { id: "long", label: "Supercalifragilisticexpialidocious-family-value-pack-with-an-unbreakable-name-that-goes-on", quantity: 4, price: 9999900 },
  { id: "evil", label: "<img src=x onerror=alert(1)>", quantity: 1, price: 100000 },
];
const pageData = (over = {}) => ({
  product: { id: 1, slug: "glow-serum", name: "Radiance Glow Serum", price: 1500000, packageOptions: PACKAGES },
  images: [{ r2Key: "img1.jpg", altText: "Bottle" }], testimonials: [],
  deliveryOptions: ["tomorrow", "next_tomorrow"],
  paymentRules: { codStates: ["Lagos", "Ogun", "Enugu", "Abuja"], codBulkThreshold: 5 },
  discountTiers: TIERS, maxOrderQuantity: 20, ...over,
});

function expected(selection, packages = PACKAGES, tiers = TIERS) {
  let units = 0; let subtotal = 0;
  for (const [id, count] of selection) {
    const p = packages.find((x) => x.id === id);
    units += p.quantity * count; subtotal += p.price * count;
  }
  const pct = [...tiers].sort((a, b) => b.minQuantity - a.minQuantity).find((t) => t.minQuantity <= units)?.discountPercent ?? 0;
  return { units, subtotal, pct, amount: subtotal - Math.round((subtotal * pct) / 100) };
}
// Whole naira without decimals, otherwise exactly two: the amount owed is in kobo and must be shown as such.
const naira = (kobo) => `₦${(kobo / 100).toLocaleString("en-NG", kobo % 100 === 0 ? {} : { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function boot(data, createOrderResponse = { ok: true, status: 200, json: async () => ({ reference: "ddmd-1", status: "confirmed_cod", quantity: 1, amount: 1 }) }) {
  const html = readFileSync(new URL("products/glow-serum/index.html", DIST), "utf8");
  const js = readFileSync(new URL(html.match(/site\.[a-f0-9]+\.min\.js/)[0], DIST), "utf8");
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => { if (!/Not implemented: navigation/.test(e.message)) console.error(e); });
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
  window.eval(js);
  await sleep(60);
  return { window, doc: window.document, posted };
}

const rows = (doc) => [...doc.querySelectorAll(".package-option")];
const row = (doc, id) => doc.querySelector(`.package-option[data-package-id="${id}"]`);
const tick = (doc, id) => { const c = row(doc, id).querySelector(".package-check"); c.checked = !c.checked; c.dispatchEvent(new doc.defaultView.Event("change", { bubbles: true })); };
const step = (doc, id, action) => row(doc, id).querySelector(`[data-action="${action}"]`).click();
const total = (doc) => {
  const r = [...doc.querySelectorAll("#price-breakdown .price-breakdown-row")].find((x) => x.textContent.includes("Total"));
  return r?.querySelector("span:last-child").textContent;
};
const selectionOf = (doc) => new Map(rows(doc).filter((r) => r.dataset.selected === "true")
  .map((r) => [r.dataset.packageId, Number(r.querySelector(".package-count-value").textContent)]));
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

/* ---------- 1. Layout: the list replaces the hero price and the quantity box ---------- */
{
  const { doc } = await boot(pageData());
  assert.equal(doc.querySelector(".price-row .price"), null, "the hero no longer shows a price");
  assert.equal(doc.querySelectorAll(".price-row .price").length, 0);
  assert.equal(rows(doc).length, PACKAGES.length, "one row per package");
  assert.ok(!doc.getElementById("package-field").classList.contains("field--hidden"), "the list is shown");
  assert.ok(doc.querySelector('[data-field="quantity"]').classList.contains("field--hidden"), "the quantity box is hidden: units come from packages");
  const form = doc.getElementById("order-form");
  const ids = [...form.querySelectorAll("[data-field]")].map((f) => f.dataset.field);
  assert.equal(ids[0], "packages", "the package list is the FIRST input in the form");

  assert.equal(row(doc, "single").dataset.selected, "true", "the first package starts ticked, so a price is already on screen");
  assert.equal(total(doc), naira(1500000));
  const priceEl = row(doc, "trio").querySelector(".package-price");
  assert.equal(priceEl.textContent, naira(3000000));
  assert.equal(priceEl, row(doc, "trio").querySelector(".package-main").lastElementChild, "the price is the LAST thing on the row");
  console.log("PASS  list is first, hero price gone, first package pre-ticked, price last on each row");
}

/* ---------- 2. Text safety and long names ---------- */
{
  const { doc } = await boot(pageData());
  assert.equal(doc.querySelector("img[src='x']"), null, "a package name is text, never markup");
  assert.equal(row(doc, "evil").querySelector(".package-name").textContent, "<img src=x onerror=alert(1)>");
  const long = row(doc, "long").querySelector(".package-name").textContent;
  assert.ok(long.startsWith("Supercalifragilistic") && long.endsWith("goes-on"), "a long name is kept whole");
  console.log("PASS  names are escaped, long names are kept whole (CSS wraps them)");
}

/* ---------- 3. Every tap updates the total, and it is the right total ---------- */
{
  const { doc } = await boot(pageData());
  tick(doc, "trio"); // single + trio = 4 units, 20%
  let e = expected(new Map([["single", 1], ["trio", 1]]));
  assert.equal(e.units, 4); assert.equal(e.pct, 20);
  assert.equal(total(doc), naira(e.amount));
  assert.match(doc.getElementById("price-breakdown").textContent, /Discount \(20%\)/);
  assert.match(doc.getElementById("price-breakdown").textContent, /Add 1 more item to unlock 25% off/);

  step(doc, "single", "increment"); // single x2 + trio = 5 units, 25%
  e = expected(new Map([["single", 2], ["trio", 1]]));
  assert.equal(e.pct, 25);
  assert.equal(total(doc), naira(e.amount));

  step(doc, "single", "decrement"); step(doc, "single", "decrement"); // floor at 1, never 0 or negative
  assert.equal(selectionOf(doc).get("single"), 1);
  assert.equal(row(doc, "single").querySelector("[data-action='decrement']").disabled, true);

  tick(doc, "single"); tick(doc, "trio"); // nothing ticked
  assert.match(doc.getElementById("price-breakdown").textContent, /Choose a package/);
  console.log("PASS  each tick/step re-prices correctly, with the right tier, and the stepper floors at 1");
}

/* ---------- 4. A burst of random taps never drifts from the right total ---------- */
{
  const { doc } = await boot(pageData());
  let seed = 20260315;
  const rand = (n) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
  const ids = PACKAGES.map((p) => p.id);
  let checked = 0;
  for (let i = 0; i < 600; i++) {
    const id = ids[rand(ids.length)];
    const r = rand(3);
    if (r === 0) tick(doc, id);
    else if (selectionOf(doc).has(id)) step(doc, id, r === 1 ? "increment" : "decrement");
    const sel = selectionOf(doc);
    const e = expected(sel);
    assert.ok(e.units <= 20, `units never exceed the ceiling (tap ${i}: ${e.units})`);
    if (sel.size) { assert.equal(total(doc), naira(e.amount), `tap ${i}: ${JSON.stringify([...sel])}`); checked++; }
  }
  assert.ok(checked > 300, "most taps ended with something ticked, so the assertion really ran");
  console.log(`PASS  600 random taps: the total matched an independent calculation on all ${checked} priced states`);
}

/* ---------- 5. The ceiling is enforced in the UI, not discovered at submit ---------- */
{
  const { doc } = await boot(pageData({ maxOrderQuantity: 5 }));
  tick(doc, "trio"); // single(1) + trio(3) = 4
  assert.equal(row(doc, "long").querySelector(".package-check").disabled, true, "a 4-unit pack would make 8 > 5: disabled");
  assert.equal(row(doc, "duo").querySelector(".package-check").disabled, true, "4 + 2 = 6 > 5: disabled");
  assert.equal(row(doc, "evil").querySelector(".package-check").disabled, false, "4 + 1 = 5 fits exactly");
  assert.equal(row(doc, "trio").querySelector("[data-action='increment']").disabled, true, "another trio would make 7 > 5");
  tick(doc, "evil"); // exactly at the ceiling
  assert.equal(row(doc, "single").querySelector("[data-action='increment']").disabled, true, "at 5 of 5: nothing more can be added");
  assert.equal(total(doc), naira(expected(new Map([["single", 1], ["trio", 1], ["evil", 1]])).amount));
  console.log("PASS  the ceiling disables exactly what would exceed it, and allows exactly the ceiling");
}

/* ---------- 6. What is sent to the server ---------- */
{
  const { doc, posted } = await boot(pageData());
  fill(doc);
  tick(doc, "trio"); step(doc, "trio", "increment"); // single x1, trio x2 = 7 units
  // 7 units is over the pay-on-delivery ceiling (5), so the order is paid up front: that is a different
  // rule (and a different test); here we only need a payload, so keep the units under it.
  step(doc, "trio", "decrement"); // single x1 + trio x1 = 4 units
  submit(doc);
  await sleep(80);
  assert.equal(posted.length, 1);
  const body = posted[0];
  assert.deepEqual(body.items, [{ packageId: "single", count: 1 }, { packageId: "trio", count: 1 }]);
  assert.equal(body.quantity, 4, "quantity is the total units (advisory: the server recomputes it)");
  assert.equal(body.packageId, undefined, "no single packageId any more");
  for (const k of ["amount", "subtotal", "unitPrice", "discountPercent", "price"]) assert.ok(!(k in body), `${k} is never sent: the server prices the order`);
  console.log("PASS  payload carries items + total units and no money fields");
}

/* ---------- 7. Nothing ticked: refused in the browser, nothing sent ---------- */
{
  const { doc, posted } = await boot(pageData());
  fill(doc);
  tick(doc, "single");
  submit(doc);
  await sleep(80);
  assert.equal(posted.length, 0);
  assert.match(doc.querySelector('[data-field="packages"] .field-error').textContent, /Choose at least one package/);
  tick(doc, "duo"); // choosing something clears the complaint
  assert.equal(doc.querySelector('[data-field="packages"] .field-error').textContent, "");
  console.log("PASS  an empty selection is refused with a message, and the message clears on choosing");
}

/* ---------- 8. A changed selection drops the key of an attempt that is still alive ---------- */
{
  // A request that never answers: the attempt (and its idempotency key) is alive, as it is during a slow
  // connection or a retry after a dropped one. Replaying that key with a different selection would hand
  // back the OLD order while the screen shows the new one.
  const never = new Promise(() => {});
  const { window, doc, posted } = await boot(pageData(), never);
  const KEY = "skincare_order_idempotency_key";
  fill(doc);
  submit(doc); await sleep(80);
  assert.equal(posted.length, 1);
  assert.equal(window.sessionStorage.getItem(KEY), posted[0].idempotencyKey, "sanity: the in-flight attempt holds its key");
  step(doc, "single", "increment");
  assert.equal(window.sessionStorage.getItem(KEY), null, "changing the selection discards that key");
  console.log("PASS  changing the selection discards the idempotency key of an attempt still in flight");
}

/* ---------- 9. A product WITHOUT packages is exactly what it was ---------- */
{
  const { doc, posted } = await boot(pageData({ product: { id: 1, slug: "glow-serum", name: "Radiance Glow Serum", price: 1500000, packageOptions: [] } }));
  assert.ok(doc.getElementById("package-field").classList.contains("field--hidden"), "no empty package box");
  assert.ok(!doc.querySelector('[data-field="quantity"]').classList.contains("field--hidden"), "the quantity box stays");
  assert.equal(total(doc), naira(1500000));
  fill(doc); setField(doc, "quantity", "3");
  assert.equal(total(doc), naira(3 * 1500000 - Math.round((3 * 1500000 * 20) / 100)));
  submit(doc); await sleep(80);
  assert.equal(posted[0].quantity, 3);
  assert.equal(posted[0].items, undefined);
  console.log("PASS  a product without packages keeps its quantity box, price and payload");
}

console.log("\nPACKAGES UI OK");
