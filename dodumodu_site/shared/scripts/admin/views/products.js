import { el, mount, clear, formatNaira, formatDateTime, toWireTimestamp } from "../dom.js";
import { api, ApiError, qs } from "../api.js";
import { DEFAULT_SECTION_TITLES, SECTION_TITLE_KEYS } from "../../sectionTitles.js";
import {
  adminTable, adminSearch, adminFilters, adminPagination, resultCount, adminField,
  fieldset, saveBar, readForm, applyFieldErrors, actionButtons, statusBadge, toast,
  toastError, openModal, confirmDialog, definitionList, errorState, adminImageUploader,
  listScaffold,
  adminImagePicker,
} from "../ui.js";
import { mountDeploymentStatus, mountStatusUnavailable } from "../deployStatus.js";
import { tierEditor } from "./settings.js";
import { packageTiers, formatBps, discountAmountFor } from "../../pricing.js";

// Packages.
//
// A package is a bundle: a name, how many items are in it, ONE price for the whole bundle and ITS OWN quantity discounts.
// Those discounts are a list of tiers ("from N of this package, so much off") that belongs to the package alone, so choosing
// another package on the storefront switches to that package's tiers; nothing is shared. Every package starts with a
// quantity-1 tier (0% means no discount at one) and more tiers are added with the plus under them: 1, 2, 3, 4 ... each its
// own percentage. Once a product has any package, the single price above is not used: the form shows it read-only as the
// cheapest package, which is also what the server saves. Adding the same package twice is harmless (the server collapses an
// identical repeat); the same name with different numbers is refused and named.
//
// The price is typed in NAIRA (₦15,000), not kobo, and a percentage with up to two decimals (27.5, 27.09, 25.80). Neither is
// ever held as a float: naira become kobo by exact decimal parsing and a percentage becomes whole BASIS POINTS (100 = 1%),
// exactly as the server stores it. Each tier shows what the customer pays for one package at that quantity, live, using the
// same arithmetic as the storefront, so a wrong number is visible before it is saved.
const PLUS_SVG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const CLOSE_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const newPackageId = () => `pk-${(globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)).replace(/-/g, "").slice(0, 10)}`;
const nairaText = (kobo) => (kobo % 100 === 0 ? String(kobo / 100) : (kobo / 100).toFixed(2));

// "27.5" -> 2750, "27.09" -> 2709, "25.80" -> 2580, by reading the digits, never by multiplying a float. null when it is
// blank, has more than two decimals, is not a plain number, or exceeds 90.00%.
export function percentToBps(text) {
  const m = /^(\d{1,2})(?:\.(\d{1,2}))?$/.exec(String(text).trim());
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0"));
  return bps <= 9000 ? bps : null;
}
const bpsToText = (bps) => formatBps(bps);

// A small, reusable icon button: the plus under a list, aligned to the right of its container.
function plusIconButton({ label, onclick }) {
  return el("div", { class: "plus-foot" },
    el("button", { class: "icon-plus", type: "button", "aria-label": label, title: label, onclick }, el("span", { html: PLUS_SVG })));
}

function packageEditor(product, form, onCount) {
  // Packages saved before bundles and discounts existed have no quantity (a bundle of one), may have no price of their
  // own (they cost the product price) and have no tiers; one saved with a single whole percent reads as one quantity-1 tier.
  // Every package is shown with a quantity-1 tier (0% when it had none), which prices exactly as before.
  const rows = (product.packageOptions || []).map((p) => {
    const tiers = packageTiers(p).map((t) => ({ minQuantity: String(t.minQuantity), percent: bpsToText(t.discountBps) }));
    if (!tiers.some((t) => t.minQuantity === "1")) tiers.unshift({ minQuantity: "1", percent: "0" });
    return { id: p.id, label: p.label, quantity: String(p.quantity ?? 1), price: nairaText(p.price ?? product.price ?? 0), tiers };
  });
  const list = el("div", { class: "package-editor-list" });
  const addButton = el("button", { class: "package-add", type: "button", "aria-label": "Add a package" },
    el("span", { html: PLUS_SVG }), el("span", { text: "Add package" }));

  const koboOf = (r) => {
    const n = Number(r.price);
    return Number.isFinite(n) && n > 0 && /^\d+(\.\d{1,2})?$/.test(String(r.price).trim()) ? Math.round(n * 100) : null;
  };
  // The first thing wrong inside one package's own tiers: { index, field, message } or null. Duplicates are judged within
  // THIS package only.
  const tierProblem = (r) => {
    const seen = new Set();
    for (const [i, t] of r.tiers.entries()) {
      if (!/^\d+$/.test(String(t.minQuantity).trim())) return { index: i, field: "qty", message: "Whole number, 1 or more" };
      const q = Number(t.minQuantity);
      if (q < 1 || q > 1000) return { index: i, field: "qty", message: "Between 1 and 1000" };
      if (seen.has(q)) return { index: i, field: "qty", message: `Quantity ${q} is already used in this package` };
      seen.add(q);
      if (String(t.percent).trim() === "") return { index: i, field: "pct", message: "Enter a discount (0 for none)" };
      if (percentToBps(t.percent) === null) return { index: i, field: "pct", message: "0 to 90, at most two decimals" };
    }
    return null;
  };
  // The first thing wrong with a row, as { field, message, index? }, or null.
  const problem = (r) => {
    if (!String(r.label).trim()) return { field: "label", message: "Give the package a name" };
    const q = Number(r.quantity);
    if (!Number.isInteger(q) || q < 1 || q > 1000) return { field: "quantity", message: "Whole number, 1 or more" };
    if (koboOf(r) === null) return { field: "price", message: "A price above ₦0 (kobo allowed, e.g. 15000.50)" };
    const t = tierProblem(r);
    return t ? { field: `tier-${t.field}`, message: t.message, index: t.index } : null;
  };

  // The single price follows the cheapest package while any exist, and is editable again when none do.
  function syncPrice() {
    const priceInput = form()?.elements?.price;
    if (priceInput) {
      const prices = rows.map(koboOf).filter((n) => n !== null);
      priceInput.readOnly = rows.length > 0;
      if (rows.length > 0 && prices.length) priceInput.value = String(Math.min(...prices));
    }
    onCount?.(rows.length);
  }

  function renderRows() {
    clear(list);
    if (!rows.length) {
      list.append(el("div", { class: "package-empty" },
        el("p", { class: "package-empty-title", text: "No packages yet" }),
        el("p", { class: "form-note", text: "Customers order this product at the single price above. Add a package to sell bundles, each with its own price and quantity discounts." })));
    }
    rows.forEach((row, index) => {
      const errorsAt = {}; // "label" | "quantity" | "price" -> span
      const touch = (key) => { (row.touched ||= {})[key] = true; };
      const mark = () => {
        const p = problem(row);
        for (const f of ["label", "quantity", "price"]) {
          const bad = p && p.field === f && row.touched?.[f];
          errorsAt[f].textContent = bad ? p.message : "";
          errorsAt[f].parentNode.dataset.invalid = bad ? "true" : "false";
        }
        refreshTiers();
      };
      const field = (key, label, attrs, extra) => {
        const err = el("span", { class: "package-field-error", role: "alert" });
        errorsAt[key] = err;
        const input = el("input", {
          ...attrs, value: row[key], "aria-label": `${label} for package ${index + 1}`,
          oninput: (e) => { row[key] = e.target.value; touch(key); mark(); syncPrice(); },
          onblur: () => { touch(key); mark(); },
        });
        const wrap = el("label", { class: `package-field package-field-${key}` }, el("span", { class: "package-field-label", text: label }),
          extra ? el("span", { class: "package-input" }, extra.before ? el("span", { class: "package-affix", text: extra.before }) : null, input) : input, err);
        return wrap;
      };

      // ---- this package's own discount tiers
      const tierList = el("div", { class: "package-tiers-list" });
      function refreshTiers() {
        const kobo = koboOf(row);
        const p = problem(row);
        for (const [i, t] of row.tiers.entries()) {
          const rowEl = tierList.children[i + 1]; // child 0 is the header
          if (!rowEl) continue;
          const bps = percentToBps(t.percent);
          const bad = p && p.index === i ? p : null;
          rowEl.querySelector(".tier-qty-error").textContent = bad && bad.field === "tier-qty" && t.touched ? bad.message : "";
          rowEl.querySelector(".tier-pct-error").textContent = bad && bad.field === "tier-pct" && t.touched ? bad.message : "";
          rowEl.dataset.invalid = bad && t.touched ? "true" : "false";
          const pays = rowEl.querySelector(".tier-pays");
          if (kobo !== null && bps !== null) {
            const off = discountAmountFor(kobo, bps);
            pays.textContent = bps > 0 ? `${formatNaira(kobo - off)} each` : `${formatNaira(kobo)} each`;
            pays.dataset.state = bps > 0 ? "ok" : "idle";
          } else { pays.textContent = "—"; pays.dataset.state = "idle"; }
        }
      }
      function renderTiers() {
        clear(tierList);
        tierList.append(el("div", { class: "package-tier-head", "aria-hidden": "true" },
          el("span", { text: "From quantity" }), el("span", { text: "Discount" }), el("span", { text: "Customer pays" }), el("span")));
        row.tiers.forEach((t, ti) => {
          const first = ti === 0; // the quantity-1 tier: always present, always 1
          const qtyErr = el("span", { class: "package-field-error tier-qty-error", role: "alert" });
          const pctErr = el("span", { class: "package-field-error tier-pct-error", role: "alert" });
          const qty = el("input", { type: "text", inputmode: "numeric", value: t.minQuantity, readOnly: first, "aria-label": `Quantity for tier ${ti + 1} of package ${index + 1}`,
            oninput: (e) => { t.minQuantity = e.target.value; t.touched = true; refreshTiers(); },
            onblur: () => { t.touched = true; refreshTiers(); } });
          const pct = el("input", { type: "text", inputmode: "decimal", value: t.percent, placeholder: "e.g. 27.5", "aria-label": `Discount percent for tier ${ti + 1} of package ${index + 1}`,
            oninput: (e) => { t.percent = e.target.value; t.touched = true; refreshTiers(); },
            onblur: () => { t.touched = true; refreshTiers(); } });
          const remove = first
            ? el("span", { class: "tier-remove-spacer" })
            : el("button", { class: "icon-button", type: "button", "aria-label": `Remove tier ${ti + 1} of package ${index + 1}`,
              onclick: () => { row.tiers.splice(ti, 1); renderTiers(); refreshTiers(); } }, el("span", { html: CLOSE_SVG }));
          tierList.append(el("div", { class: "package-tier-row", "data-first": String(first) },
            el("label", { class: "tier-cell tier-qty" }, qty, qtyErr),
            el("label", { class: "tier-cell tier-pct" }, el("span", { class: "package-input" }, pct, el("span", { class: "package-affix", text: "%" })), pctErr),
            el("span", { class: "tier-pays", "aria-live": "polite" }),
            remove));
        });
      }
      const addTier = plusIconButton({
        label: `Add a quantity discount to package ${index + 1}`,
        onclick: () => {
          const next = Math.min(1000, Math.max(0, ...row.tiers.map((t) => Number(t.minQuantity)).filter(Number.isFinite)) + 1);
          row.tiers.push({ minQuantity: String(next), percent: "" });
          renderTiers(); refreshTiers();
          tierList.querySelector(".package-tier-row:last-child .tier-pct input")?.focus();
        },
      });

      const remove = el("button", { class: "icon-button", type: "button", "aria-label": `Remove ${row.label || `package ${index + 1}`}`,
        onclick: () => { rows.splice(index, 1); renderRows(); syncPrice(); } }, el("span", { html: CLOSE_SVG }));

      renderTiers();
      const card = el("section", { class: "package-card", "data-package-id": row.id, "aria-label": `Package ${index + 1}` },
        el("header", { class: "package-card-head" }, el("span", { class: "package-card-title", text: `Package ${index + 1}` }), remove),
        el("div", { class: "package-card-grid" },
          field("label", "Package name", { type: "text", maxlength: 120, placeholder: "e.g. Buy 2 get 1 free" }),
          field("quantity", "Items in package", { type: "number", min: 1, max: 1000, step: 1, inputmode: "numeric" }),
          field("price", "Price", { type: "number", min: 0, step: "any", inputmode: "decimal", placeholder: "15000" }, { before: "₦" })),
        el("div", { class: "package-tiers" },
          el("h4", { class: "package-tiers-title", text: "Quantity discounts" }),
          tierList, addTier));
      list.append(card);
      refreshTiers();
    });
  }

  addButton.addEventListener("click", () => {
    rows.push({ id: newPackageId(), label: "", quantity: "1", price: "", tiers: [{ minQuantity: "1", percent: "0" }] });
    renderRows();
    syncPrice();
    list.querySelector(".package-card:last-child input")?.focus();
  });

  renderRows();
  const node = el("div", { class: "form-section package-editor" },
    el("h3", { class: "detail-heading", text: "Packages" }),
    el("p", { class: "form-note", text: "Each package is a bundle with its own price and its own quantity discounts, for example “3 bottles” for ₦30,000 with 20% off from 2. Once you add one, the single price above is no longer used." }),
    list, addButton);

  return {
    node,
    syncPrice,
    // What gets saved, or the first problem found (so the admin is told before the server has to say it). The package and
    // field at fault are marked and focused.
    read() {
      for (const [i, r] of rows.entries()) {
        const p = problem(r);
        if (p) {
          const label = String(r.label).trim();
          (r.touched ||= {})[p.field] = true;
          for (const t of r.tiers) t.touched = true;
          renderRows();
          const card = list.children[i];
          if (p.field.startsWith("tier-")) {
            const rowEl = card?.querySelectorAll(".package-tier-row")[p.index];
            rowEl?.querySelector(p.field === "tier-qty" ? ".tier-qty input" : ".tier-pct input")?.focus();
          } else {
            card?.querySelector(`.package-field-${p.field} input`)?.focus();
            const err = card?.querySelector(`.package-field-${p.field} .package-field-error`);
            if (err) { err.textContent = p.message; err.parentNode.dataset.invalid = "true"; }
          }
          return { error: `${label ? `“${label}”` : `Package ${i + 1}`}: ${p.message}.` };
        }
      }
      return { packages: rows.map((r) => ({
        id: r.id, label: String(r.label).trim(), quantity: Number(r.quantity), price: koboOf(r),
        discountTiers: r.tiers.map((t) => ({ minQuantity: Number(t.minQuantity), discountBps: percentToBps(t.percent) })).sort((x, y) => x.minQuantity - y.minQuantity),
      })) };
    },
  };
}

// Products.
//
// Two behaviours are worth calling out.
//
// The detail screen is ONE request. The server returns product, category, images,
// page content, latest publish and the order count together, so opening a product
// editor is one round trip rather than five sequential ones - which is what an N+1
// looks like from the operator's side, as a spinner.
//
// Archive is not delete. A product that has ever sold cannot be removed without
// destroying the record of what was bought, so DELETE /products/:id sets
// active = false. The button says "Archive" so nobody expects a row to vanish.

export function productsView({ shell, identity, onNavigate }) {
  const state = { page: 1, pageSize: 50, q: "", categoryId: "", active: "" };
  let host;
  let ui;
  let controlsBuilt = false;
  let categories = [];

  const can = (permission) => (identity?.permissions || []).includes(permission);

  async function load() {
    try {
      // The category list feeds the FILTER, not the rows, so it is fetched outside
      // the scaffold's cancellation: cancelling it mid-search would empty a dropdown
      // the operator is using.
      const cats = api.get("/categories?pageSize=100").catch(() => ({ categories: [] }));
      const data = await ui.load((signal) => api.get(`/products${qs({
        q: state.q, categoryId: state.categoryId, active: state.active,
        page: state.page, pageSize: state.pageSize,
      })}`, signal), { pending: "Loading products…" });
      if (!data) return;
      categories = (await cats).categories || [];
      buildControls();
      render(data);
    } catch (err) {
      ui.results(errorState(err, load));
    }
  }

  /**
   * Populated once, after the first load, and never rebuilt.
   *
   * The category dropdown cannot be built before that load because its options ARE
   * the response - which is exactly why it used to be rebuilt on every render, and
   * why the search box kept closing. Waiting for the options and then building once
   * gives a populated dropdown that persists.
   */
  function buildControls() {
    if (controlsBuilt) return;
    controlsBuilt = true;
    mount(ui.controls,
      adminSearch({
        value: state.q, placeholder: "Search name or slug",
        onSearch: (value) => { state.q = value; state.page = 1; load(); },
      }),
      adminFilters({
        value: { categoryId: state.categoryId, active: state.active },
        filters: [
          { key: "categoryId", label: "Category", options: categories.map((c) => ({ value: c.id, label: c.name })) },
          { key: "active", label: "State", options: [
            { value: "true", label: "Active" },
            { value: "false", label: "Archived" },
          ] },
        ],
        onChange: (next) => {
          state.categoryId = next.categoryId || "";
          state.active = next.active || "";
          state.page = 1;
          load();
        },
      }));
  }

  // While any row is building, the list refreshes itself quietly (no spinner) until it is live or failed, so a row
  // never keeps saying "Deploying" after the build has finished. Stops when the list leaves the screen.
  let listTimer = null;
  function watchBuilding(products) {
    clearTimeout(listTimer);
    if (!products.some((row) => row.latestPublish?.buildStatus === "triggered")) return;
    listTimer = setTimeout(async () => {
      if (!host?.isConnected) return;
      try {
        const data = await api.get(`/products${qs({
          q: state.q, categoryId: state.categoryId, active: state.active, page: state.page, pageSize: state.pageSize,
        })}`);
        if (host?.isConnected) render(data);
      } catch { watchBuilding(products); }
    }, 4000);
  }

  function render({ products, page }) {
    watchBuilding(products);
    const showView = can("products:read"); // view storefront is a read-level action
    ui.results(
      el("div", { class: "list-summary" }, resultCount({ page, noun: "product" })),
      adminTable({
        caption: "Products",
        rows: products,
        rowKey: (row) => row.id,
        onRowClick: (row) => openDetail(row.id),
        empty: products.length === 0
          ? {
              title: "No products yet",
              body: "Create your first product to add it to the storefront.",
              action: can("products:write")
                ? el("button", {
                    class: "button button-primary",
                    type: "button",
                    text: "+ Add product",
                    onclick: () => openForm(null),
                  })
                : null,
            }
          : undefined,
        columns: [
          { label: "Name", render: ({ row }) => el("div", { class: "stack" },
            el("span", { class: "strong", text: row.name }),
            el("code", { class: "reference", text: row.slug })) },
          { label: "Category", render: ({ row }) => (row.categoryName
            ? el("span", { text: row.categoryName })
            : el("span", { class: "muted", text: "Uncategorised" })) },
          { label: "Price", className: "col-num", render: ({ row }) => formatNaira(row.price) },
          { label: "State", render: ({ row }) => statusBadge(row.active ? "active" : "inactive", row.active ? "Active" : "Archived") },
          { label: "Publish", className: "col-num", render: ({ row }) => {
            if (!row.latestPublish) {
              return el("span", { class: "badge badge-neutral", text: "Not published" });
            }
            const status = row.latestPublish.buildStatus ?? "pending";
            const hasLive = Boolean(row.latestPublish.hasLive);
            // "verified" is the only state that means customers are being served this version. While a newer
            // version builds or fails, the previous verified one stays live, and the label says so.
            const label = status === "verified" ? "Live"
              : status === "triggered" ? (hasLive ? "Updating (previous version live)" : "Deploying")
              : status === "failed" ? (hasLive ? "Update failed (previous version live)" : "Deploy failed")
              : (hasLive ? "Update not started (previous version live)" : "Awaiting deploy");
            return statusBadge(
              status === "failed" ? "failed" : status === "triggered" ? "triggered" : status === "verified" ? "active" : "neutral",
              label);
          }},
          { label: "Updated", className: "col-when", render: ({ row }) => el("span", { class: "nowrap", text: formatDateTime(row.updatedAt) }) },
          { label: "Actions", className: "col-actions", render: ({ row }) => actionButtons([
            { label: "Edit", onSelect: () => openForm(row) },
            row.latestPublish && showView
              ? { label: "View storefront", onSelect: () => { window.open(`/${row.slug}/`, "_blank"); } }
              : null,
            ...(can("products:write") && row.active
              ? [{ label: "Archive", danger: true, onSelect: () => archive(row) }]
              : []),
          ].filter(Boolean)) },
        ],
      }),
      adminPagination({
        page,
        onPage: (n) => { state.page = n; load(); },
        onPageSize: (n) => { state.pageSize = n; state.page = 1; load(); },
      }));
  }

  /* ---- one-request detail ---- */

  async function openDetail(id) {
    let detail;
    try {
      detail = await api.get(`/products/${id}`);
    } catch (err) {
      toastError(err);
      return null;
    }
    const { product, category, images, page, latestPublish, orderCount } = detail;
    // The observed deployment status is fetched separately and rendered into its
    // own host, so the panel never blocks the detail view and never blocks ON the
    // detail view: a slow verification must not delay the editor opening.
    const deploymentHost = el("div", { class: "deploy-host" });
    loadDeploymentStatus(product, deploymentHost);
    return openModal({
      title: product.name,
      render: (close) => el("div", { class: "detail" },
        el("div", { class: "detail-header" },
          statusBadge(product.active ? "active" : "inactive", product.active ? "Active" : "Archived"),
          el("code", { class: "reference", text: product.slug })),

        definitionList([
          ["Category", category ? category.name : el("span", { class: "muted", text: "Uncategorised" })],
          ["Price", formatNaira(product.price)],
          ["Packages", (product.packageOptions || []).length
            ? el("ul", { class: "dialog-list" }, product.packageOptions.map((p) => el("li", { text: `${p.label} — ${p.quantity ?? 1} item${(p.quantity ?? 1) === 1 ? "" : "s"} — ${formatNaira(p.price ?? product.price)}${packageTiers(p).filter((t) => t.discountBps > 0).map((t) => ` — ${t.minQuantity}+: ${formatBps(t.discountBps)}% off`).join("")}` })))
            : el("span", { class: "muted", text: "None" })],
          ["Description", product.description],
          ["Orders", String(orderCount)],
          ["Images", String(images.length)],
        ]),

        el("h3", { class: "detail-heading", text: "Page content" }),
        // Draft is not published. Conflating the two is how an admin edits a page
        // and then wonders why nothing changed for customers.
        definitionList([
          ["Summary", page?.summaryHtml
            ? el("span", { text: "Written" })
            : el("span", { class: "muted", text: "Not written yet (defaults are used)" })],
          ["Benefits", String((page?.benefits || []).length)],
          ["How to use", String((page?.howToUse || []).length)],
          ["FAQ", String((page?.faq || []).length)],
        ]),

        el("h3", { class: "detail-heading", text: "Latest publish" }),
        deploymentHost,
        latestPublish
          ? definitionList([
            ["Published", formatDateTime(latestPublish.createdAt)],
            ["By", latestPublish.publishedBy],
          ])
          : el("p", { class: "muted", text: "This product has never been published." }),

        el("div", { class: "detail-actions" },
          el("button", { class: "button button-primary", type: "button", text: "Edit product", onclick: () => { close(); openForm(product); } }),
          el("button", { class: "button", type: "button", text: "Images", onclick: () => { close(); openImages(product); } }),
          el("button", { class: "button", type: "button", text: "Edit page content", onclick: () => { close(); openPageContent(product); } }),
          el("button", { class: "button", type: "button", text: "Publish…", onclick: () => { close(); openPublish(product); } }),
          // Offered only when there is a snapshot and the last attempt did not reach
          // Cloudflare. It re-fires the deploy against the SAME snapshot, so retrying
          // can never change what customers will receive.
          latestPublish && ["failed", "pending"].includes(latestPublish.buildStatus)
            ? el("button", {
              class: "button button-danger", type: "button", text: "Rebuild storefront",
              title: "Ask Cloudflare to rebuild the site from the last published snapshot",
              onclick: () => { close(); retryDeploy(product); },
            })
            : null,
          el("button", { class: "button", type: "button", text: "Close", onclick: close }))),
    });
  }

  function openForm(existing) {
    const isNew = !existing;
    const product = existing || {
      slug: "", name: "", description: "", price: 0, categoryId: null, active: true,
      packageOptions: [], seoTitle: "", seoDescription: "",
    };
    const body = el("div");
    const modal = openModal({ title: isNew ? "Add product" : `Edit ${product.name}`, render: () => body });

    let form;
    let discountsSection = null;
    // Packages carry their own discount, so the product-wide quantity discounts only apply while there are none.
    const packages = packageEditor(product, () => form, (count) => { if (discountsSection) discountsSection.style.display = count > 0 ? "none" : ""; });
    form = el("form", { class: "form", onsubmit: (e) => e.preventDefault() },
      fieldset({ legend: "Product", fields: [
        adminField({ name: "name", label: "Name", value: product.name }),
        adminField({ name: "slug", label: "URL slug", value: product.slug, hint: "Lowercase letters, numbers and single dashes." }),
        adminField({ name: "description", label: "Description", value: product.description, type: "textarea", rows: 4 }),
      ] }),
      fieldset({ legend: "Pricing and placement", columns: 2, fields: [
        // Kobo, not naira: the server stores integers, and a decimal in this box
        // would be a rounding rule invented in the browser.
        adminField({ name: "price", label: "Price (kobo)", type: "number", value: product.price, min: 1, step: 1, hint: "₦15,000 is 1500000. Not used once the product has packages: it then shows the cheapest package." }),
        adminField({
          name: "categoryId", label: "Category", type: "select", value: product.categoryId ?? "",
          options: [{ value: "", label: "— none —" }, ...categories.map((c) => ({ value: c.id, label: c.name }))],
        }),
        adminField({ name: "active", label: "Active (visible on the storefront)", type: "checkbox", value: product.active !== false }),
        adminField({
          name: "botCheckEnabled", label: "Bot check on the order form (Cloudflare)", type: "checkbox", value: product.botCheckEnabled !== false,
          hint: "Takes effect within a minute, no rebuild. Off: customers are never asked to verify; spam protection then relies on the hidden field and the spam rules. Orders that skipped the check are marked in the order list.",
        }),
      ] }),
      fieldset({ legend: "Search engine listing", columns: 2, fields: [
        adminField({ name: "seoTitle", label: "SEO title", value: product.seoTitle || "" }),
        adminField({ name: "seoDescription", label: "SEO description", value: product.seoDescription || "", type: "textarea" }),
      ] }),
      packages.node,
      isNew ? null : (discountsSection = el("div", { class: "form-section" },
        el("h3", { class: "detail-heading", text: "Quantity discounts" }),
        el("p", { class: "form-note", text: "Discounts follow the total number of items in an order. This product uses the global discounts unless you set its own here. Saved separately from the product." }),
        el("button", {
          class: "button", type: "button", text: "Set this product’s discounts",
          onclick: () => openTiers(product),
        }))),
      el("div", { class: "form-section" },
        el("h3", { class: "detail-heading", text: "Carousel images" }),
        isNew
          ? el("p", { class: "form-note", text: "After you create the product, the carousel image uploader opens so you can add its photos." })
          : el("p", { class: "form-note", text: "The photos customers swipe through on the product page. The first one is the main photo. Save any changes above first: this opens a separate window." }),
        isNew ? null : el("button", {
          class: "button", type: "button", text: "Add or manage carousel images",
          onclick: () => { modal.close(); openImages(product); },
        })),
      isNew ? null : el("p", { class: "form-note" },
        "Changing the price affects only NEW orders. Every order already placed keeps the price, discount and total it was created with."),
      saveBar({
        saveLabel: isNew ? "Create product" : "Save changes",
        onCancel: () => modal.close(),
        onSave: async () => {
          const values = readForm(form);
          const picked = packages.read();
          if (picked.error) { toast(picked.error, "error", 6000); return; }
          const payload = {
            name: values.name,
            slug: values.slug,
            description: values.description,
            price: Number(values.price),
            categoryId: values.categoryId ? Number(values.categoryId) : null,
            packageOptions: picked.packages,
            seoTitle: values.seoTitle || null,
            seoDescription: values.seoDescription || null,
            active: values.active,
            botCheckEnabled: values.botCheckEnabled,
          };
          try {
            if (isNew) {
              const { product: created } = await api.post("/products", payload);
              toast(`Product “${created.name}” created`, "success");
              modal.close();
              load();
              openImages(created);
            } else {
              await api.patch(`/products/${product.id}`, {
                ...payload, expectedUpdatedAt: toWireTimestamp(product.updatedAt),
              });
              toast("Product updated", "success");
              modal.close();
              load();
            }
          } catch (err) {
            if (err instanceof ApiError && err.isValidation && err.fields) {
              applyFieldErrors(form, err.fields);
              return;
            }
            if (err instanceof ApiError && err.isConflict) {
              toast(err.message, "error", 6000);
              return;
            }
            toastError(err);
          }
        },
      }));

    mount(body, form);
    packages.syncPrice();
    return modal;
  }

  // This product's own discount tiers, in the same editor the global page uses. Open it, change it, save: it
  // is a separate request from the product itself, so it never waits on (or is lost with) the product form.
  async function openTiers(product) {
    const body = el("div");
    const modal = openModal({ title: `Discounts for ${product.name}`, render: () => body });
    try {
      const { discountTiers } = await api.get(`/discount-tiers?productId=${product.id}`);
      mount(body, tierEditor({ tiers: discountTiers || [], productId: product.id, onSaved: () => modal.close() }));
    } catch (err) {
      mount(body, errorState(err, () => { modal.close(); openTiers(product); }));
    }
  }

  async function archive(row) {
    const ok = await confirmDialog({
      title: `Archive “${row.name}”?`,
      danger: true,
      confirmLabel: "Archive product",
      body: el("div", {},
        el("p", { text: "It will be taken off the storefront immediately." }),
        el("p", { class: "muted", text: "It is not deleted. A product is never deleted once it has been ordered, because the order history has to keep saying what was bought." })),
    });
    if (!ok) return;
    try {
      const version = encodeURIComponent(toWireTimestamp(row.updatedAt) || "");
      const result = await api.del(`/products/${row.id}?expectedUpdatedAt=${version}`);
      toast(`“${row.name}” archived (${result.orderCount} order${result.orderCount === 1 ? "" : "s"} kept)`, "success");
      load();
    } catch (err) {
      toastError(err);
    }
  }

  /* ---- page content: draft, and the publish that makes it live ---- */

  function openPageContent(product) {
    const body = el("div", { class: "table-state" },
      el("div", { class: "spinner", "aria-hidden": "true" }),
      el("p", { class: "muted", text: "Loading page content…" }));
    const modal = openModal({ title: `Page content — ${product.name}`, render: () => body });

    api.get(`/products/${product.id}/page`).then(({ page }) => {
      const content = page || {};
      const form = el("form", { class: "form", onsubmit: (e) => e.preventDefault() },
        el("p", { class: "form-note" },
          "This is a DRAFT. Nothing here reaches a customer until you publish, and publishing captures an immutable snapshot rather than changing what is on screen."),
        fieldset({ legend: "Section headings", columns: 2, fields: SECTION_TITLE_KEYS.map((key) => {
          const sectionLabels = {
            benefits: "Benefits section heading",
            testimonials: "Customer reviews heading",
            whatsapp: "WhatsApp screenshots heading",
            howToUse: "How to use section heading",
            faq: "FAQ section heading",
            middleCta: "Middle call-to-action heading",
            order: "Order form heading",
            finalCta: "Final call-to-action heading",
          };
          const saved = content.sectionTitles || {};
          return adminField({
            name: key,
            label: sectionLabels[key],
            value: saved[key] !== undefined && saved[key] !== null ? String(saved[key]) : DEFAULT_SECTION_TITLES[key],
          });
        }) }),
        fieldset({ legend: "Copy", fields: [
          adminField({ name: "ratingValue", label: "Rating", value: content.ratingValue || "" }),
          adminField({ name: "ratingCount", label: "Review count", value: content.ratingCount || "" }),
        ] }),
        fieldset({ legend: "Copy", fields: [
          // The server sanitises this to a short allowlist of inline tags, so
          // formatting survives and everything else is dropped. The hint says so,
          // because "my <div> disappeared" otherwise looks like a bug.
          adminField({
            name: "summaryHtml", label: "Summary", type: "textarea", rows: 5,
            value: content.summaryHtml || "",
            hint: "Basic formatting only: bold, italic and line breaks are kept. Other tags are removed on the server.",
          }),
          adminField({ name: "ctaText", label: "Button text", value: content.ctaText || "" }),
          adminField({ name: "heroAlt", label: "Hero image alt text", value: content.heroAlt || "", hint: "Read aloud by screen readers when the image fails." }),
          adminField({ name: "deliveryBadge", label: "Delivery badge", value: content.deliveryBadge || "" }),
        ] }),
        saveBar({
          saveLabel: "Save draft",
          onCancel: () => modal.close(),
          onSave: async () => {
            const values = readForm(form);
            const sectionTitles = {};
            for (const key of SECTION_TITLE_KEYS) sectionTitles[key] = values[key];
            try {
              await api.put(`/products/${product.id}/page`, {
                summaryHtml: values.summaryHtml,
                sectionTitles,
                ratingValue: values.ratingValue,
                ratingCount: values.ratingCount,
                ctaText: values.ctaText,
                heroAlt: values.heroAlt,
                deliveryBadge: values.deliveryBadge,
              });
              toast("Draft saved. It is live once you publish.", "success", 5000);
              modal.close();
            } catch (err) {
              if (err instanceof ApiError && err.isValidation && err.fields) {
                applyFieldErrors(form, err.fields);
                return;
              }
              toastError(err);
            }
          },
        }));
      mount(body, form);
    }).catch((err) => mount(body, errorState(err, () => modal.close())));

    return modal;
  }

  /**
   * Publishing takes no body at all: the snapshot is assembled from the rows. This
   * dialog exists only because a publish reaches customers, and "are you sure" is
   * warranted for that in a way it is not for saving a draft.
   */
  /**
 * What the operator is told after a publish, and why the two states are worded
 * separately.
 *
 * The publish SUCCEEDED in both branches. The only thing that differs is whether
 * Cloudflare accepted the rebuild request. Saying "publish failed" after a deploy
 * failure would be a lie about the durable artefact - the snapshot exists and is
 * correct - and it would invite an operator to publish again on top of it.
 *
 * No time estimate is quoted. "Live in 1-3 minutes" is a promise nobody has
 * measured, and on a bad day it is the thing an operator holds you to.
 */
function publishOutcome(result) {
  const deployment = result?.deployment || {};
  // "failed" (GitHub refused or was unreachable) and "pending" (no token configured) both mean no build is
  // running. Both carry the exact reason, which is shown rather than a generic apology.
  if (deployment.status === "failed" || deployment.status === "pending") {
    return {
      kind: "error",
      message: result.reused
        ? "Already published, but the build could not start."
        : "Published, but the build could not start.",
      detail: deployment.error || "The deploy request was not accepted. The snapshot is safe - retry the build.",
      retry: true,
    };
  }
  if (result.outcome === "unchanged") {
    return {
      kind: "success",
      message: "No changes since the last publish.",
      detail: "This version is already built and live. Nothing was rebuilt.",
      retry: false,
    };
  }
  if (result.outcome === "already-running") {
    return {
      kind: "success",
      message: "This version is already being built.",
      detail: "No second build was started. Watch the steps in the panel.",
      retry: false,
    };
  }
  return {
    kind: "success",
    message: `Published (${result.publishRef || `snapshot #${result.publishId}`}).`,
    detail: "Build started. The panel shows each step as it happens.",
    retry: false,
  };
}

async function openPublish(product) {
    const history = await api.get(`/products/${product.id}/publishes`).catch(() => ({ publishes: [] }));
    const list = history.publishes || [];

    const ok = await confirmDialog({
      title: `Publish ${product.name}?`,
      confirmLabel: "Publish now",
      body: el("div", {},
        el("p", { text: "This captures the current draft as a new snapshot. Customers see it once the site is rebuilt." }),
        list.length
          ? el("div", {},
            el("h3", { class: "dialog-subhead", text: "Previous publishes" }),
            el("ul", { class: "dialog-list" }, list.slice(0, 5).map((entry) => el("li", {
              // The status word is spelled out rather than shown raw, because
              // "triggered" next to a date reads as "the build started" and it does
              // not mean that - it means the request was accepted.
              text: `${formatDateTime(entry.createdAt)} by ${entry.publishedBy} `
                + `— ${describeBuildStatus(entry.buildStatus)}`,
            }))))
          : el("p", { class: "muted", text: "This product has never been published." })),
    });
    if (!ok) return;

    try {
      const result = await api.post(`/products/${product.id}/publish`, {});
      const outcome = publishOutcome(result);
      toast(outcome.message, outcome.kind, 6000);
      if (outcome.detail) toast(outcome.detail, outcome.kind === "error" ? "error" : "info", 9000);
      // Reopened either way: the detail view carries the live steps, the exact error and the retry button.
      load();
      openDetail(product.id);
    } catch (err) {
      // Only reachable when the PUBLISH itself failed - the snapshot was never
      // written - which is genuinely an error and genuinely different.
      toastError(err);
    }
  }

  /** Retries only the rebuild, against the snapshot that already exists. */
  async function retryDeploy(product, refresh) {
    try {
      const result = await api.post(`/products/${product.id}/redeploy`, {});
      const outcome = publishOutcome(result);
      toast(outcome.kind === "error" ? "The build could not start." : "Build started.", outcome.kind, 6000);
      if (outcome.kind === "error" && outcome.detail) toast(outcome.detail, "error", 9000);
      load();
      if (refresh) refresh(); else openDetail(product.id);
    } catch (err) {
      toastError(err);
    }
  }

  /**
 * Fetches the OBSERVED deployment status and mounts it.
 *
 * The fetch goes to the API, which in turn fetches the public storefront. So this
 * panel is never showing what the panel itself inferred - it is showing what a
 * customer would actually receive.
 */
async function loadDeploymentStatus(product, host) {
  const refresh = () => loadDeploymentStatus(product, host);
  try {
    const status = await api.get(`/products/${product.id}/status`);
    mountDeploymentStatus(host, status, { onRetry: () => retryDeploy(product, refresh) });
    // While a build runs the panel keeps itself current: poll until it is live or failed, and stop as soon as
    // the panel is closed. A stale "deploying" is exactly what this exists to prevent.
    clearTimeout(host._pollTimer);
    const building = status.state === "DEPLOYING" || status.build?.state === "running";
    host._pollUntil = host._pollUntil || Date.now() + 25 * 60 * 1000;
    if (building && host.isConnected && Date.now() < host._pollUntil) {
      host._pollTimer = setTimeout(() => { if (host.isConnected) refresh(); }, 3000);
    } else if (!building) {
      host._pollUntil = 0;
    }
  } catch {
    mountStatusUnavailable(host, refresh);
  }
}

/** Plain-English names for the four deployment states. */
  function describeBuildStatus(status) {
    switch (status) {
      case "pending": return "build not started";
      // Deliberately not "building": the hook was accepted, and nothing has
      // confirmed a build has started.
      case "triggered": return "rebuild requested";
      case "deployed": return "live";
      case "failed": return "rebuild failed";
      default: return String(status ?? "unknown");
    }
  }

  /**
   * Images for one product. The uploader resizes in the browser before sending, so
   * what lands in object storage is already a sensible size rather than a 6 MB
   * phone photo.
   *
   * The list is replaced wholesale on save (PUT /products/:id/images) because an
   * image row has no id the form ever saw, so there is nothing to merge against.
   * One write path also means display order is decided in exactly one place.
   */
  async function openImages(product) {
    const body = el("div", { class: "table-state" },
      el("div", { class: "spinner", "aria-hidden": "true" }),
      el("p", { class: "muted", text: "Loading images…" }));
    const modal = openModal({ title: `Images — ${product.name}`, render: () => body });

    try {
      const detail = await api.get(`/products/${product.id}`);
      let images = (detail.images || []).map((image) => ({
        id: image.id, r2Key: image.r2Key, altText: image.altText || "", displayOrder: image.displayOrder ?? 0,
      })).sort((a, b) => a.displayOrder - b.displayOrder);

      const listHost = el("div", { class: "image-list" });

      function paint() {
        mount(listHost, images.length === 0
          ? el("p", { class: "muted", text: "No images yet. Upload one below." })
          : el("ul", { class: "image-rows" }, images.map((image, index) => el("li", { class: "image-row" },
            el("span", { class: "image-order", text: String(index + 1) }),
            el("code", { class: "reference", text: image.r2Key }),
            el("input", {
              class: "input", type: "text", value: image.altText, placeholder: "Alt text",
              "aria-label": "Alt text",
              oninput: (e) => { image.altText = e.target.value; },
            }),
            el("button", {
              class: "button button-small", type: "button", text: "↑", title: "Move up",
              disabled: index === 0,
              onclick: () => { [images[index - 1], images[index]] = [images[index], images[index - 1]]; paint(); },
            }),
            el("button", {
              class: "button button-small", type: "button", text: "↓", title: "Move down",
              disabled: index === images.length - 1,
              onclick: () => { [images[index + 1], images[index]] = [images[index], images[index + 1]]; paint(); },
            }),
            el("button", {
              class: "button button-small button-danger", type: "button", text: "Remove",
              onclick: () => { images.splice(index, 1); paint(); },
            })))));
      }
      paint();

      mount(body,
        el("p", { class: "form-note" }, "Order is what customers see first. Saving replaces the whole list."),
        listHost,
        el("div", { class: "uploader-row" },
          // Two routes to the same outcome: upload a NEW file, or reuse something
          // already in the library. Without the second, every product that wanted
          // the same shot uploaded its own copy and the library filled with
          // near-duplicates while the originals sat unreferenced.
          adminImageUploader({
            productId: product.id,
            onUploaded: (media) => {
              images.push({ id: null, r2Key: media.r2Key, altText: "", displayOrder: images.length });
              paint();
              toast("Image uploaded. Remember to save.", "success");
            },
          }),
          adminImagePicker({
            title: "Reuse an uploaded image",
            max: 1,
            onSelect: ([media]) => {
              if (!media) return;
              if (images.some((image) => image.r2Key === media.r2Key)) {
                toast("That image is already on this product", "info");
                return;
              }
              images.push({ id: null, r2Key: media.r2Key, altText: "", displayOrder: images.length });
              paint();
              toast("Image added. Remember to save.", "success");
            },
          })),
        saveBar({
          saveLabel: "Save images",
          onCancel: () => modal.close(),
          onSave: async () => {
            try {
              await api.put(`/products/${product.id}/images`, {
                images: images.map((image, index) => ({
                  r2Key: image.r2Key,
                  altText: image.altText,
                  displayOrder: index,
                })),
              });
              toast("Images saved", "success");
              modal.close();
            } catch (err) {
              toastError(err);
            }
          },
        }));
    } catch (err) {
      mount(body, errorState(err, () => modal.close()));
    }

    return modal;
  }

  return {
    start() {
      host = el("div", { class: "list" });
      mount(shell.content,
        el("div", { class: "list-panel" },
          el("div", { class: "list-head" },
            el("h2", { class: "list-title", text: "All products" }),
            can("products:write")
              ? el("button", { class: "button button-primary", type: "button", text: "+ Add product", onclick: () => openForm(null) })
              : null),
          host));
      ui = listScaffold(host);
      load();
    },
  };
}
