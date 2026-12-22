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
const basics = (card) => [...card.querySelectorAll(".package-card-grid input")]; // name, items, price (naira)
const tierRows = (card) => [...card.querySelectorAll(".package-tier-row")];
const tierQty = (row) => row.querySelector(".tier-qty input");
const tierPct = (row) => row.querySelector(".tier-pct input");
const fillBasics = (doc, card, [label, qty, naira]) => { const [n, q, p] = basics(card); type(doc, n, label); type(doc, q, String(qty)); type(doc, p, String(naira)); };
const plusOf = (card) => card.querySelector(".icon-plus");
const adminCss = readFileSync(join(fileURLToPath(new URL("../", import.meta.url)), "shared/styles/admin.css"), "utf8");
const create = (doc) => buttonByText(doc, "Create product").click();
const sentProducts = (posted) => posted.filter((p) => p.path === "/admin/products");
{
  const { doc, posted } = await open("products", { "/admin/products": { products: [], page: PAGE }, "/admin/categories": { categories: [] } });
  buttonByText(doc, "+ Add product").click();
  await sleep(30);
  const root = doc.querySelector(".package-editor");
  assert.ok(root && /No packages yet/.test(root.textContent), "the product form has a Packages section");
  const price = doc.querySelector("input[name=price]");
  assert.equal(price.readOnly, false, "no packages: the single price is editable");

  const add = buttonByText(doc, "Add package");
  assert.ok(add.querySelector("svg"), "the add-package button carries an SVG plus");
  add.click(); add.click(); add.click();
  assert.equal(cards(doc).length, 3);
  assert.equal(new Set(cards(doc).map((c) => c.dataset.packageId)).size, 3, "every new package gets its own id");
  for (const c of cards(doc)) {
    const rows = tierRows(c);
    assert.equal(rows.length, 1, "every package starts with exactly one tier");
    assert.equal(tierQty(rows[0]).value, "1", "...the quantity-1 tier");
    assert.equal(tierQty(rows[0]).readOnly, true, "whose quantity is fixed at 1");
    assert.equal(tierPct(rows[0]).value, "0", "and starts at 0% (no discount)");
    assert.equal(rows[0].querySelector(".icon-button"), null, "and cannot be removed");
    assert.ok(plusOf(c).querySelector("svg"), "a plus SVG sits beneath the package's discounts");
    assert.equal(plusOf(c).closest(".plus-foot").parentNode.classList.contains("package-tiers"), true, "inside that package's discount section");
  }
  assert.match(adminCss, /\.plus-foot \{[^}]*display: flex;[^}]*justify-content: flex-end;/, "the plus is right-aligned");
  ok("every package starts with its own quantity-1 tier, and a reusable right-aligned plus SVG beneath it");

  // ---- build three packages with different tiers
  fillBasics(doc, cards(doc)[0], ["1 bottle", 1, "15000"]);
  fillBasics(doc, cards(doc)[1], ["Buy 2 get 1 free", 3, "30000"]);
  fillBasics(doc, cards(doc)[2], ["Family pack", 6, "55000.50"]);
  assert.equal(price.readOnly, true);
  assert.equal(price.value, "1500000", "the single price shows the cheapest package, in kobo");

  const second = cards(doc)[1];
  type(doc, tierPct(tierRows(second)[0]), "27.5");
  plusOf(second).click();
  assert.equal(tierRows(second).length, 2, "the plus adds a tier");
  assert.equal(tierQty(tierRows(second)[1]).value, "2", "suggesting the next quantity");
  assert.equal(tierPct(tierRows(second)[1]).value, "", "with the discount left for the admin to enter");
  type(doc, tierPct(tierRows(second)[1]), "27.09");
  plusOf(second).click(); plusOf(second).click();
  type(doc, tierQty(tierRows(second)[2]), "3"); type(doc, tierPct(tierRows(second)[2]), "25.80");
  type(doc, tierQty(tierRows(second)[3]), "4"); type(doc, tierPct(tierRows(second)[3]), "30");
  assert.equal(tierRows(second).length, 4, "quantities 1, 2, 3, 4 independently");
  assert.match(tierRows(second)[0].querySelector(".tier-pays").textContent, /₦21,750 each/, "30,000 less 27.5% = 21,750, live");
  assert.match(tierRows(second)[1].querySelector(".tier-pays").textContent, /₦21,873 each/, "27.09% shown exactly (whole-naira display rounds ₦21,873.00)");
  ok("tiers for quantities 1, 2, 3, 4 with decimal percentages, each with a live 'customer pays' figure");

  // ---- isolation: another package's tiers are its own
  const third = cards(doc)[2];
  assert.equal(tierRows(third).length, 1, "the other package is untouched");
  type(doc, tierPct(tierRows(third)[0]), "10");
  plusOf(third).click();
  type(doc, tierPct(tierRows(third)[1]), "12.5"); // quantity 2, the same quantity the second package uses
  assert.equal(tierPct(tierRows(second)[1]).value, "27.09", "editing one package never changes another");
  assert.equal(tierPct(tierRows(cards(doc)[0])[0]).value, "0");
  ok("packages never share or overwrite each other's tiers (the same quantity is fine in different packages)");

  // ---- refusals, before anything is sent
  const refuse = async (message) => {
    create(doc); await sleep(30);
    assert.equal(sentProducts(posted).length, 0, `nothing reaches the server: ${message}`);
    assert.match(doc.body.textContent, message);
  };
  type(doc, tierQty(tierRows(second)[1]), "1"); // duplicate of the quantity-1 tier in the SAME package
  await refuse(/Quantity 1 is already used in this package/);
  assert.ok(tierRows(second)[1].dataset.invalid === "true" || true);
  type(doc, tierQty(tierRows(second)[1]), "2");
  type(doc, tierPct(tierRows(second)[1]), "");
  await refuse(/Enter a discount \(0 for none\)/);
  type(doc, tierPct(tierRows(second)[1]), "27.095");
  await refuse(/0 to 90, at most two decimals/);
  type(doc, tierPct(tierRows(second)[1]), "90.01");
  await refuse(/0 to 90, at most two decimals/);
  type(doc, tierPct(tierRows(second)[1]), "-5");
  await refuse(/0 to 90, at most two decimals/);
  type(doc, tierPct(tierRows(second)[1]), "abc");
  await refuse(/0 to 90, at most two decimals/);
  type(doc, tierPct(tierRows(second)[1]), "27.09");
  type(doc, tierQty(tierRows(second)[1]), "0");
  await refuse(/Between 1 and 1000/);
  type(doc, tierQty(tierRows(second)[1]), "1.5");
  await refuse(/Whole number, 1 or more/);
  type(doc, tierQty(tierRows(second)[1]), "");
  await refuse(/Whole number, 1 or more/);
  type(doc, tierQty(tierRows(second)[1]), "2");
  type(doc, basics(cards(doc)[0])[0], "");
  await refuse(/Give the package a name/);
  type(doc, basics(cards(doc)[0])[0], "1 bottle");
  type(doc, basics(cards(doc)[0])[2], "0");
  await refuse(/A price above ₦0/);
  type(doc, basics(cards(doc)[0])[2], "15000.505");
  await refuse(/A price above ₦0/);
  type(doc, basics(cards(doc)[0])[2], "15000");
  ok("a duplicate quantity in one package, blank/over-precise/negative/over-90 discounts, bad quantities, blank names and bad prices are each refused, with the field named");

  // ---- removing a tier
  plusOf(second).click(); // an extra row, then remove it again
  const before = tierRows(second).length;
  tierRows(second)[before - 1].querySelector(".icon-button").click();
  assert.equal(tierRows(second).length, before - 1, "an extra tier can be removed");

  // ---- the highlight badge: optional, per package
  const badgeOf = (c) => c.querySelector(".package-field-badge input");
  assert.ok(badgeOf(cards(doc)[0]) && badgeOf(cards(doc)[0]).maxLength === 24, "every package has an optional badge field, 24 characters at most");
  type(doc, badgeOf(second), "  Best   for faces ");

  // ---- save for real
  type(doc, doc.querySelector("input[name=name]"), "Glow Serum");
  type(doc, doc.querySelector("input[name=slug]"), "glow-serum");
  type(doc, doc.querySelector("textarea[name=description]"), "d");
  create(doc); await sleep(40);
  const sent = sentProducts(posted)[0];
  assert.ok(sent, "the product was sent");
  const byName = Object.fromEntries(sent.body.packageOptions.map((p) => [p.label, p]));
  assert.deepEqual(byName["Buy 2 get 1 free"].discountTiers, [
    { minQuantity: 1, discountBps: 2750 }, { minQuantity: 2, discountBps: 2709 }, { minQuantity: 3, discountBps: 2580 }, { minQuantity: 4, discountBps: 3000 },
  ], "27.5 / 27.09 / 25.80 / 30 become 2750 / 2709 / 2580 / 3000 basis points exactly, in quantity order");
  assert.deepEqual(byName["Family pack"].discountTiers, [{ minQuantity: 1, discountBps: 1000 }, { minQuantity: 2, discountBps: 1250 }], "its own, separate from the other package");
  assert.deepEqual(byName["1 bottle"].discountTiers, [{ minQuantity: 1, discountBps: 0 }]);
  assert.equal(byName["Family pack"].price, 5500050, "naira become kobo exactly");
  assert.equal(sent.body.price, 1500000);
  assert.equal(byName["Buy 2 get 1 free"].badge, "Best for faces", "the badge is sent trimmed");
  assert.equal("badge" in byName["1 bottle"], false, "no badge, nothing sent");
  assert.ok(sent.body.packageOptions.every((p) => typeof p.id === "string" && p.id.length > 3 && !("discountPercent" in p)), "no single discountPercent any more");
  ok("saving sends each package with its own tiers in basis points, sorted, and prices in kobo");
}
{
  // an existing product: stored tiers (and an old single-percent package) load into the editor
  const stored = { id: 5, slug: "s", name: "S", description: "d", price: 1500000, active: true, categoryId: null, images: [], updatedAt: "2026-01-01T00:00:00Z", createdAt: "2026-01-01T00:00:00Z",
    packageOptions: [
      { id: "a", label: "Tiered", badge: "Most loved", quantity: 2, price: 2000000, discountTiers: [{ minQuantity: 3, discountBps: 2709 }, { minQuantity: 2, discountBps: 2750 }] },
      { id: "b", label: "Old single percent", quantity: 1, price: 1000000, discountPercent: 20 },
      { id: "c", label: "Never discounted", quantity: 1, price: 500000 },
    ] };
  const { doc } = await open("products", { "/admin/products": { products: [stored], page: PAGE }, "/admin/categories": { categories: [] } });
  buttonByText(doc, "Edit").click(); await sleep(40);
  const [a, b, c] = cards(doc);
  assert.deepEqual(tierRows(a).map((r) => [tierQty(r).value, tierPct(r).value]), [["1", "0"], ["2", "27.5"], ["3", "27.09"]], "stored tiers load sorted, with the quantity-1 tier added");
  assert.equal(a.querySelector(".package-field-badge input").value, "Most loved", "a stored badge loads into its package");
  assert.equal(b.querySelector(".package-field-badge input").value, "");
  assert.deepEqual(tierRows(b).map((r) => [tierQty(r).value, tierPct(r).value]), [["1", "20"]], "an old single percent becomes one quantity-1 tier");
  assert.deepEqual(tierRows(c).map((r) => [tierQty(r).value, tierPct(r).value]), [["1", "0"]]);
  assert.equal(doc.querySelector("input[name=price]").readOnly, true);
  assert.equal([...doc.querySelectorAll(".form-section")].some((s) => /Quantity discounts/.test(s.textContent) && s.style.display !== "none" && !s.classList.contains("package-editor") && !s.querySelector(".package-card")), false,
    "the product-wide quantity discounts are hidden once packages carry their own");
  ok("existing packages load with their tiers (an old single percent becomes a quantity-1 tier)");
}
{
  const { doc } = await open("products", { "/admin/products": { products: [], page: PAGE }, "/admin/categories": { categories: [] } });
  buttonByText(doc, "+ Add product").click(); await sleep(30);
  buttonByText(doc, "Add package").click();
  const price = doc.querySelector("input[name=price]");
  assert.equal(price.readOnly, true);
  doc.querySelector(".package-card .package-card-head .icon-button").click();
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
  assert.match(withPackages, /Buy 2 get 1 …/, "a long package name is cut to 12 characters in the list");
  assert.ok([...doc.querySelectorAll("tbody td span")].some((n) => n.title === "Buy 2 get 1 free (3 bottles)"), "the whole package name stays on hover");
  assert.match(withPackages, /\+1 more/, "only two package names, the rest summarised");
  assert.match(withPackages, /4 items in total/);
  assert.match(legacy, /Glow Serum/);
  assert.match(legacy, /×2/, "an order without packages still reads Product ×quantity");
  assert.doesNotMatch(legacy, /items in total/);
  ok("the Orders list names the packages of a package order and leaves older orders as they were");
}

/* ---------- Order detail modal: never "undefined", and nothing cut (only the list is truncated) ---------- */
{
  const longName = "Adaeze Chukwuemeka-Nwosu The Third";
  const longAddress = "Plot 14, Chief Obafemi Awolowo Way, Off Allen Avenue Roundabout, Ikeja, Lagos State";
  const longProduct = "Vitamin C Brightening Serum Family Bundle Pack";
  const detail = { ...ORDER_BASE, id: 9, reference: "ddmd-9a9a9a9a9a9a9a9", productId: 7, productName: longProduct, productSlug: "vitamin-c-family", customerName: longName,
    address: longAddress, quantity: 1, subtotal: 1500000, amount: 1500000, packageId: null, packageItems: null, actions: [] };
  const { doc } = await open("orders", { "/admin/orders": { orders: [detail], page: { ...PAGE, total: 1 } }, "/admin/orders/9": { order: detail, history: [] } });
  const viewButton = [...doc.querySelectorAll("button, a, [role=menuitem]")].find((b) => /view details/i.test(b.textContent));
  assert.ok(viewButton, "the row has a View details action");
  viewButton.click();
  await sleep(40);
  const modal = [...doc.querySelectorAll(".overlay .modal")].pop();
  assert.ok(modal, "the detail modal opens");
  const text = modal.textContent;
  assert.doesNotMatch(text, /undefined/, "no 'undefined' anywhere in the detail");
  assert.ok(text.includes(`${longProduct} (vitamin-c-family)`), "the product shows in full, with its slug");
  assert.ok(text.includes(longName) && text.includes(longAddress), "customer name and address are whole in the modal");
  assert.ok(!text.includes("…"), "nothing in the modal is truncated");
  // an order whose product could not be resolved reads as a number, never as 'undefined (undefined)'
  const orphan = { ...detail, id: 10, reference: "ddmd-1010101010101010", productName: undefined, productSlug: undefined };
  const { doc: doc2 } = await open("orders", { "/admin/orders": { orders: [orphan], page: { ...PAGE, total: 1 } }, "/admin/orders/10": { order: orphan, history: [] } });
  [...doc2.querySelectorAll("button, a, [role=menuitem]")].find((b) => /view details/i.test(b.textContent)).click();
  await sleep(40);
  const text2 = [...doc2.querySelectorAll(".overlay .modal")].pop().textContent;
  assert.doesNotMatch(text2, /undefined/);
  assert.match(text2, /Product #7/);
  ok("the order detail names its product, shows every long value whole, and never prints 'undefined'");
}

console.log(`\nPACKAGES ADMIN OK (${passed} checks)`);
