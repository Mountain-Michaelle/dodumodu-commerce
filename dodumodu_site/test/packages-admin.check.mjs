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
{
  const { doc, posted } = await open("products", { "/admin/products": { products: [], page: PAGE }, "/admin/categories": { categories: [] } });
  buttonByText(doc, "+ Add product").click();
  await sleep(30);
  const root = doc.querySelector(".package-editor");
  assert.ok(root, "the product form has a Packages section");
  assert.match(root.textContent, /No packages/);
  const price = doc.querySelector("input[name=price]");
  assert.equal(price.readOnly, false, "no packages: the single price is editable");

  const add = buttonByText(doc, "Add package");
  assert.ok(add.querySelector("svg"), "the add button carries an SVG plus");
  add.click(); add.click(); add.click(); // three quick clicks make three distinct rows, never one shared id
  const rowEls = () => [...doc.querySelectorAll(".package-editor-row")];
  assert.equal(rowEls().length, 3);
  assert.equal(new Set(rowEls().map((r) => r.dataset.packageId)).size, 3, "every new package gets its own id");
  ok("the + button adds a row each click, each with its own id");

  // Fill: name, quantity, price
  const fill = (row, name, qty, kobo) => {
    const [n, q, p] = row.querySelectorAll("input");
    type(doc, n, name); type(doc, q, String(qty)); type(doc, p, String(kobo));
  };
  fill(rowEls()[0], "1 bottle", 1, 1500000);
  fill(rowEls()[1], "Buy 2 get 1 free", 3, 3000000);
  fill(rowEls()[2], "Family pack", 6, 5500000);
  assert.equal(price.readOnly, true, "with packages, the single price is read-only");
  assert.equal(price.value, "1500000", "...and shows the cheapest package");
  assert.match(rowEls()[1].textContent, /₦30,000/, "each price shows what it means in naira as you type");
  type(doc, rowEls()[0].querySelectorAll("input")[2], "1400000");
  assert.equal(price.value, "1400000", "it follows edits to the cheapest package");
  ok("the single price follows the cheapest package and locks while packages exist");

  // Refuse bad input before it leaves the browser
  fill(rowEls()[2], "Family pack", 0, 5500000);
  buttonByText(doc, "Create product").click(); await sleep(30);
  assert.equal(posted.filter((p) => p.path === "/admin/products").length, 0, "a zero quantity never reaches the server");
  assert.match(doc.body.textContent, /needs a quantity of 1 or more/);
  fill(rowEls()[2], "", 6, 5500000);
  buttonByText(doc, "Create product").click(); await sleep(30);
  assert.equal(posted.filter((p) => p.path === "/admin/products").length, 0);
  assert.match(doc.body.textContent, /Every package needs a name/);
  fill(rowEls()[2], "Family pack", 6, 0);
  buttonByText(doc, "Create product").click(); await sleep(30);
  assert.equal(posted.filter((p) => p.path === "/admin/products").length, 0);
  assert.match(doc.body.textContent, /needs a price greater than zero/);
  ok("a bad quantity, a blank name and a zero price are each refused in the browser");

  // Save for real
  fill(rowEls()[2], "Family pack", 6, 5500000);
  type(doc, doc.querySelector("input[name=name]"), "Glow Serum");
  type(doc, doc.querySelector("input[name=slug]"), "glow-serum");
  type(doc, doc.querySelector("textarea[name=description]"), "d");
  buttonByText(doc, "Create product").click(); await sleep(40);
  const sent = posted.find((p) => p.path === "/admin/products");
  assert.ok(sent, "the product was sent");
  assert.deepEqual(sent.body.packageOptions.map((p) => [p.label, p.quantity, p.price]),
    [["1 bottle", 1, 1400000], ["Buy 2 get 1 free", 3, 3000000], ["Family pack", 6, 5500000]]);
  assert.equal(sent.body.price, 1400000);
  assert.ok(sent.body.packageOptions.every((p) => typeof p.id === "string" && p.id.length > 3));
  ok("saving sends every package with its id, quantity and price, and the cheapest as the product price");

  // Removing the last package unlocks the price again
  // (a fresh form, since the modal closes on a successful save)
}
{
  const { doc } = await open("products", { "/admin/products": { products: [], page: PAGE }, "/admin/categories": { categories: [] } });
  buttonByText(doc, "+ Add product").click(); await sleep(30);
  buttonByText(doc, "Add package").click();
  const price = doc.querySelector("input[name=price]");
  assert.equal(price.readOnly, true);
  doc.querySelector(".package-editor-row .icon-button").click();
  assert.equal(price.readOnly, false, "no packages left: the single price is editable again");
  assert.match(doc.querySelector(".package-editor").textContent, /No packages/);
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
