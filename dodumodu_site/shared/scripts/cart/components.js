// Reusable pieces of the cart screens. Each takes plain data and returns an element; none knows about the store or the network,
// so the cart page, the thank-you page and anything built later (a mini-cart, an order history) share them.
import { h, icon } from "./dom.js";
import { imageUrl, DEFAULT_QUALITY } from "../imageUrls.js";
import { formatNaira } from "../pricing.js";
import { imageConfig } from "./api.js";

/** A product picture at a fixed square size, or a neutral placeholder when the product has none. */
export function thumb(image, name, size) {
  const px = size || 96;
  if (!image || !image.key) return h("span", { class: "thumb thumb-empty", "aria-hidden": "true" });
  const cfg = imageConfig();
  const src = imageUrl({ key: image.key, width: px * 2, quality: DEFAULT_QUALITY.gallery || 75, mode: cfg.mode, deliveryBase: cfg.deliveryBase });
  return h("img", { class: "thumb", src: src, alt: name || "", width: px, height: px, loading: "lazy", decoding: "async" });
}

/** [-] n [+] : reports the new number, never changes anything itself. */
export function qtyStepper(qty, max, onChange, label) {
  const btn = (txt, aria, to, off) => h("button", { type: "button", class: "q-btn", "aria-label": aria + " " + label, disabled: off, onclick: () => onChange(to) }, txt);
  return h("div", { class: "qty", role: "group", "aria-label": "Quantity of " + label }, [
    btn("−", "Decrease quantity of", qty - 1, qty <= 1),
    h("span", { class: "q-n", "aria-live": "polite", text: String(qty) }),
    btn("+", "Increase quantity of", qty + 1, qty >= max),
  ]);
}

/** Price with the undiscounted amount struck through when a discount applies. */
export function priceTag(amount, subtotal) {
  return h("span", { class: "price" }, [
    h("strong", { text: formatNaira(amount) }),
    subtotal > amount ? h("s", { class: "was", text: formatNaira(subtotal) }) : null,
  ]);
}

/** One cart line (Temu-style row): picture, name, package, price, quantity, remove. */
export function lineItem(line, opts) {
  const label = line.name || "item";
  const row = h("li", { class: "line" + (line.available ? "" : " gone") });
  const info = [h("a", { class: "line-name", href: line.href || "/", text: label })];
  if (!line.available) {
    info.push(h("p", { class: "line-note", text: "No longer available" }));
    info.push(h("button", { type: "button", class: "link-btn", onclick: opts.onRemove }, "Remove"));
  } else {
    if (line.packages && line.packages.length > 1) {
      const sel = h("select", { class: "pkg", "aria-label": "Package for " + label, onchange: (e) => opts.onPackage(e.target.value) },
        line.packages.map((p) => h("option", { value: p.id, selected: p.id === line.packageId, text: p.label + " · " + formatNaira(p.price) })));
      info.push(sel);
    } else if (line.packageLabel) info.push(h("p", { class: "line-pkg", text: line.packageLabel }));
    info.push(h("div", { class: "line-foot" }, [
      priceTag(line.amount, line.subtotal),
      qtyStepper(line.quantity, opts.max, opts.onQty, label),
    ]));
    if (line.discountAmount > 0) info.push(h("p", { class: "line-save", text: "You save " + formatNaira(line.discountAmount) }));
  }
  row.appendChild(thumb(line.image, label, 96));
  row.appendChild(h("div", { class: "line-info" }, info));
  if (line.available) row.appendChild(h("button", { type: "button", class: "line-x", "aria-label": "Remove " + label + " from cart", onclick: opts.onRemove }, icon("cart-trash")));
  return row;
}

/** Totals block. `rows` = [[label, text, kind?]]. */
export function summary(rows) {
  return h("dl", { class: "sum" }, rows.map((r) => h("div", { class: "sum-row" + (r[2] ? " " + r[2] : "") }, [h("dt", { text: r[0] }), h("dd", { text: r[1] })])));
}

export function notice(text, kind) {
  return h("p", { class: "note " + (kind || "info"), role: kind === "error" ? "alert" : "status", text: text });
}

export function emptyState(title, text, href, cta) {
  return h("div", { class: "empty" }, [h("span", { class: "empty-ic", "aria-hidden": "true" }, icon("cart-bag", "ic-xl")), h("h2", { text: title }), h("p", { text: text }), h("a", { class: "btn btn-primary", href: href, text: cta })]);
}
