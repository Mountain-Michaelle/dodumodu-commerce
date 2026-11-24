import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import assert from "node:assert/strict";

/* The admin side of packages, driven through the real built admin bundle:
 *   - the product form: the + button, the rows, the single price following the cheapest package,
 *     what is actually sent on save, and what is refused before it is sent;
 *   - the Orders list: a package order shows what was chosen, an older order looks as it always did. */

const distDir = join(fileURLToPath(new URL("../", import.meta.url)), "dist");
const bundle = readdirSync(distDir).find((f) => /^admin\..*\.min\.js$/.test(f));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const ME = { email: "owner@example.com", permissions: ["orders:read", "orders:write", "orders:delete", "orders:payment-override", "categories:read", "categories:write", "products:read", "products:write", "media:read", "media:write", "settings:write"] };
const PAGE = { page: 1, pageSize: 50, total: 1, totalPages: 1 };
const ORDER_BASE = {
  createdAt: "2026-01-01T10:00:00Z", updatedAt: "2026-01-01T10:00:00Z", customerName: "Chioma", phone: "08012345678", whatsapp: "08012345678",
  address: "12 Allen Avenue", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod", status: "confirmed_cod", productName: "Glow Serum",
  unitPrice: 1500000, discountPercent: 0, discountAmount: 0, currency: "NGN",
};

async function open(hash, routes) {
  const posted = [];
  const page = new JSDOM("<!doctype html><html><body><div id='app'></div></body></html>", { url: `http://localhost:8787/admin/#${hash}`, pretendToBeVisual: true, runScripts: "outside-only" });
  page.window.fetch = async (url, init) => {
    const path = new URL(String(url), "http://localhost:8787").pathname;
    if (init && typeof init.body === "string") posted.push({ path, method: init.method, body: JSON.parse(init.body) });
    if (path === "/admin/me") return json(ME);
    return json(routes[path] ?? {});
  };
  page.window.TextEncoder ??= globalThis.TextEncoder;
  page.window.TextDecoder ??= globalThis.TextDecoder;
  for (const key of ["window", "document", "Node", "navigator", "location", "getComputedStyle"]) {
    Object.defineProperty(globalThis, key, { value: key === "window" ? page.window : key === "document" ? page.window.document : page.window[key], configurable: true, writable: true });
  }
  page.window.eval(readFileSync(join(distDir, bundle), "utf8"));
  await sleep(80);
  return { window: page.window, doc: page.window.document, posted };
}
const type = (doc, input, value) => { input.value = value; input.dispatchEvent(new doc.defaultView.Event("input", { bubbles: true })); };
const buttonByText = (doc, text) => [...doc.querySelectorAll("button")].find((b) => b.textContent.trim().includes(text));
let passed = 0;
const ok = (name) => { passed++; console.log(`PASS  ${name}`); };

/* ---------- Product form ---------- */
const cards = (doc) => [...doc.querySelectorAll(".package-card")];
const inputsOf = (card) => [...card.querySelectorAll("input")]; // name, items, price (naira), discount
const typeInto = (doc, card, [label, qty, naira, pct]) => {
  const [n, q, p, d] = inputsOf(card);
  type(doc, n, label); type(doc, q, String(qty)); type(doc, p, String(naira)); type(doc, d, String(pct));
};
{
  const { doc, posted } = await open("products", { "/admin/products": { products: [], page: PAGE }, "/admin/categories": { categories: [] } });
  buttonByText(doc, "+ Add product").click();
  await sleep(30);
  const root = doc.querySelector(".package-editor");
  assert.ok(root, "the product form has a Packages section");
  assert.match(root.textContent, /No packages yet/);
  const price = doc.querySelector("input[name=price]");
  assert.equal(price.readOnly, false, "no packages: the single price is editable");

  const add = buttonByText(doc, "Add package");
  assert.ok(add.querySelector("svg"), "the add button carries an SVG plus");
  add.click(); add.click(); add.click(); // three quick clicks make three distinct cards, never one shared id
  assert.equal(cards(doc).length, 3);
  assert.equal(new Set(cards(doc).map((c) => c.dataset.packageId)).size, 3, "every new package gets its own id");
  assert.equal(inputsOf(cards(doc)[0]).length, 4, "name, items, price and DISCOUNT, all defined when the package is created");
  ok("the + button adds a card each click, each with its own id and its own discount field");

  // Fill them in. Prices are typed in NAIRA.
  typeInto(doc, cards(doc)[0], ["1 bottle", 1, "15000", 0]);
  typeInto(doc, cards(doc)[1], ["Buy 2 get 1 free", 3, "30000", 0]);
  typeInto(doc, cards(doc)[2], ["Family pack", 6, "55000.50", 10]);
  assert.equal(price.readOnly, true, "with packages, the single price is read-only");
  assert.equal(price.value, "1500000", "...and shows the cheapest package, in kobo as before");
  ok("prices are typed in naira and the single price follows the cheapest package and locks");

  // One-tap discount presets set the discount and show what the customer pays
  const second = cards(doc)[1];
  const twenty = [...second.querySelectorAll(".package-preset")].find((b) => b.textContent === "20%");
  twenty.click();
  assert.equal(inputsOf(second)[3].value, "20", "the preset fills the discount field");
  assert.equal(twenty.dataset.active, "true", "and shows as the active one");
  assert.match(second.querySelector(".package-preview").textContent, /Customer pays ₦24,000 per package \(saves ₦6,000\)/,
    "30,000 less 20% = 24,000, live");
  assert.match(cards(doc)[2].querySelector(".package-preview").textContent, /₦49,500\.45 per package \(saves ₦5,500\.05\)/, "kobo are shown, never rounded away");
  type(doc, inputsOf(second)[3], "15");
  assert.equal(twenty.dataset.active, "false", "typing a different number un-highlights the preset");
  assert.match(second.querySelector(".package-preview").textContent, /₦25,500/, "the preview follows typing");
  ok("discount presets and the live 'customer pays' line work, per package, independently");

  // Refuse bad input before it leaves the browser, naming the package and the field
  const create = () => buttonByText(doc, "Create product").click();
  const created = () => posted.filter((p) => p.path === "/admin/products").length;
  typeInto(doc, cards(doc)[2], ["Family pack", 0, "55000", 10]);
  create(); await sleep(30);
  assert.equal(created(), 0, "a zero quantity never reaches the server");
  assert.match(doc.body.textContent, /Family pack.*Whole number, 1 or more/);
  assert.equal(cards(doc)[2].querySelector(".package-field-quantity").dataset.invalid, "true", "the field at fault is marked");
  typeInto(doc, cards(doc)[2], ["Family pack", 6, "55000", 95]);
  create(); await sleep(30);
  assert.equal(created(), 0);
  assert.match(doc.body.textContent, /Whole percent, 0 to 90/);
  typeInto(doc, cards(doc)[2], ["", 6, "55000", 10]);
  create(); await sleep(30);
  assert.equal(created(), 0);
  assert.match(doc.body.textContent, /Give the package a name/);
  typeInto(doc, cards(doc)[2], ["Family pack", 6, "0", 10]);
  create(); await sleep(30);
  assert.equal(created(), 0);
  assert.match(doc.body.textContent, /A price above ₦0/);
  typeInto(doc, cards(doc)[2], ["Family pack", 6, "55000.505", 10]);
  create(); await sleep(30);
  assert.equal(created(), 0, "more than two decimals of naira is refused rather than silently rounded");
  ok("a bad quantity, discount over 90%, blank name, zero price and sub-kobo price are each refused, with the field named");

  // Save for real
  typeInto(doc, cards(doc)[2], ["Family pack", 6, "55000.50", 10]);
  type(doc, doc.querySelector("input[name=name]"), "Glow Serum");
  type(doc, doc.querySelector("input[name=slug]"), "glow-serum");
  type(doc, doc.querySelector("textarea[name=description]"), "d");
  create(); await sleep(40);
  const sent = posted.find((p) => p.path === "/admin/products");
  assert.ok(sent, "the product was sent");
  assert.deepEqual(sent.body.packageOptions.map((p) => [p.label, p.quantity, p.price, p.discountPercent]),
    [["1 bottle", 1, 1500000, 0], ["Buy 2 get 1 free", 3, 3000000, 15], ["Family pack", 6, 5500050, 10]],
    "naira become kobo exactly, and every package carries its own discount");
  assert.equal(sent.body.price, 1500000);
  assert.ok(sent.body.packageOptions.every((p) => typeof p.id === "string" && p.id.length > 3));
  ok("saving sends each package with its id, quantity, price in kobo and its own discount");
}
{
  const { doc } = await open("products", { "/admin/products": { products: [], page: PAGE }, "/admin/categories": { categories: [] } });
  buttonByText(doc, "+ Add product").click(); await sleep(30);
  buttonByText(doc, "Add package").click();
  const price = doc.querySelector("input[name=price]");
  assert.equal(price.readOnly, true);
  doc.querySelector(".package-card .icon-button").click();
  assert.equal(price.readOnly, false, "no packages left: the single price is editable again");
  assert.match(doc.querySelector(".package-editor").textContent, /No packages yet/);
  ok("removing the last package gives the single price back");
}

/* ---------- Orders list ---------- */
{
  const orders = [
    { ...ORDER_BASE, id: 1, reference: "ddmd-a1b2c3d4e5f6071", quantity: 4, subtotal: 4500000, amount: 3600000, packageId: null,
      packageItems: [
        { id: "single", label: "1 bottle", quantity: 1, price: 1500000, count: 1 },
        { id: "trio", label: "Buy 2 get 1 free (3 bottles)", quantity: 3, price: 3000000, count: 1 },
        { id: "x", label: "Extra A", quantity: 1, price: 100, count: 2 },
      ] },
    { ...ORDER_BASE, id: 2, reference: "ddmd-e5f60718a1b2c3d", quantity: 2, subtotal: 3000000, amount: 2700000, packageId: null, packageItems: null, discountPercent: 10, discountAmount: 300000 },
  ];
  const { doc } = await open("orders", { "/admin/orders": { orders, page: { ...PAGE, total: 2 } } });
  const cells = [...doc.querySelectorAll("tbody tr")].map((r) => r.textContent);
  const withPackages = cells.find((t) => t.includes("ddmd-a1b2c3d4e5f6071"));
  const legacy = cells.find((t) => t.includes("ddmd-e5f60718a1b2c3d"));
  assert.match(withPackages, /1 bottle/);
  assert.match(withPackages, /Buy 2 get 1 free \(3 bottles\)/);
  assert.match(withPackages, /\+1 more/, "only two package names, the rest summarised");
  assert.match(withPackages, /4 items in total/);
  assert.match(legacy, /Glow Serum/);
  assert.match(legacy, /×2/, "an order without packages still reads Product ×quantity");
  assert.doesNotMatch(legacy, /items in total/);
  ok("the Orders list names the packages of a package order and leaves older orders as they were");
}

console.log(`\nPACKAGES ADMIN OK (${passed} checks)`);
