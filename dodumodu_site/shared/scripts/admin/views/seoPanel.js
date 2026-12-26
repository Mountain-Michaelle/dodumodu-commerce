import { el, clear } from "../dom.js";
import { api } from "../api.js";

const TITLE = [30, 60];
const DESCRIPTION = [110, 160];
const AVAILABILITY = [["InStock", "In stock"], ["OutOfStock", "Out of stock"], ["PreOrder", "Pre-order"], ["LimitedAvailability", "Limited stock"]];
const GRADE_LABEL = { excellent: "Excellent", good: "Good", "needs work": "Needs work", poor: "Poor" };

/** A character counter that turns green inside Google's visible range and amber outside it. */
function counter(range) {
  const node = el("span", { class: "seo-count", "aria-live": "polite" });
  return {
    node,
    update(n) {
      const ok = n >= range[0] && n <= range[1];
      node.textContent = `${n} / ${range[1]} characters`;
      node.className = `seo-count ${n === 0 ? "" : ok ? "is-ok" : "is-warn"}`;
    },
  };
}

/** The score, the problems that block publishing, the advice, and the checks that passed, as one block. */
export function auditNode(audit) {
  const list = (items, kind, heading) => {
    if (!items.length) return null;
    return el("div", { class: `seo-issues seo-${kind}` }, el("h5", { text: heading }),
      el("ul", {}, items.map((i) => el("li", {}, el("strong", { text: `${i.message} ` }), el("span", { class: "hint", text: i.fix })))));
  };
  return el("div", {},
    typeof audit.score === "number" ? el("div", { class: `seo-score seo-${String(audit.grade).replace(/\s+/g, "-")}` },
      el("strong", { class: "seo-score-num", text: String(audit.score) }),
      el("span", { text: ` / 100 · ${GRADE_LABEL[audit.grade] || audit.grade}` })) : null,
    list(audit.errors, "errors", `Blocks publishing (${audit.errors.length})`),
    list(audit.warnings, "warnings", `Worth fixing (${audit.warnings.length})`),
    audit.passed && audit.passed.length ? el("details", {}, el("summary", { text: `${audit.passed.length} checks passed` }),
      el("ul", {}, audit.passed.map((p) => el("li", { text: String(p).replace(/-/g, " ") })))) : null);
}

/**
 * "Search & Google": the focus keyword and structured-data facts (stored in the page's storefront.seo), a live Google result
 * preview, and the server's SEO score for the SAVED page (the same audit a Publish is judged on).
 * getValue() returns the `seo` object. The title and description themselves are product fields (Product > Search engine listing).
 */
export function seoPanel(seo, { product }) {
  const state = {
    focusKeyword: seo.focusKeyword || "", brand: seo.brand || "", gtin: seo.gtin || "", mpn: seo.mpn || "",
    availability: seo.availability || "InStock", noindex: seo.noindex === true,
  };
  const root = el("div", { class: "seo-panel" });
  const titleCount = counter(TITLE);
  const descCount = counter(DESCRIPTION);
  const previewTitle = el("div", { class: "seo-serp-title" });
  const previewUrl = el("div", { class: "seo-serp-url", text: `dodumo.com › ${product.slug || ""}` });
  const previewDesc = el("div", { class: "seo-serp-desc" });
  const result = el("div", { class: "seo-result" }, el("p", { class: "hint", text: "Press “Check SEO” to score the saved page." }));

  function paint() {
    const title = (product.seoTitle || "").trim() || `${product.name} - Dodumo`;
    const desc = (product.seoDescription || "").trim() || (product.description || "").trim();
    previewTitle.textContent = title.length > 60 ? `${title.slice(0, 58)}…` : title;
    previewDesc.textContent = desc.length > 160 ? `${desc.slice(0, 158)}…` : desc;
    titleCount.update((product.seoTitle || "").trim().length);
    descCount.update((product.seoDescription || "").trim().length);
  }

  function text(key, label, hint, max) {
    return el("label", { class: "field" }, el("span", { class: "field-label", text: label }),
      el("input", { class: "input", type: "text", value: state[key], maxlength: max, oninput: (e) => { state[key] = e.target.value; } }),
      hint ? el("span", { class: "hint", text: hint }) : null);
  }

  function showAudit(audit) { clear(result); result.append(auditNode(audit)); }

  const check = el("button", { class: "button", type: "button", text: "Check SEO", onclick: async () => {
    check.disabled = true; check.textContent = "Checking…";
    try { showAudit(await api.get(`/products/${product.id}/seo`)); }
    catch (err) { clear(result); result.append(el("p", { class: "error", text: err && err.message ? err.message : "Could not run the check." })); }
    finally { check.disabled = false; check.textContent = "Check SEO"; }
  } });

  root.append(
    el("p", { class: "form-note", text: "What Google shows for this page. Errors below block publishing; warnings are advice. Save the draft first: the check reads the saved page." }),
    el("div", { class: "seo-serp", "aria-label": "Google result preview" }, previewUrl, previewTitle, previewDesc),
    el("div", { class: "seo-counts" }, el("span", { text: "Title " }), titleCount.node, el("span", { text: " · Description " }), descCount.node,
      el("span", { class: "hint", text: " (edit both under Product > Search engine listing)" })),
    el("div", { class: "field-grid field-grid-2" },
      text("focusKeyword", "Focus keyword", "The phrase shoppers type, e.g. “collagen serum Nigeria”. It should appear in the title, description, URL and a photo's alt text.", 80),
      text("brand", "Brand", "Shown as the product's brand in search results. Default: Dodumo.", 60),
      text("gtin", "Barcode (GTIN)", "Optional. Digits only (8, 12, 13 or 14). Helps Google match the product.", 14),
      text("mpn", "Manufacturer part number", "Optional.", 60),
      el("label", { class: "field" }, el("span", { class: "field-label", text: "Availability shown on Google" }),
        el("select", { class: "input", onchange: (e) => { state.availability = e.target.value; } },
          AVAILABILITY.map(([value, label]) => el("option", { value, text: label, selected: state.availability === value })))),
      el("label", { class: "field field-check" },
        el("input", { type: "checkbox", checked: state.noindex, onchange: (e) => { state.noindex = e.target.checked; } }),
        el("span", { text: " Hide this page from Google (noindex)" }),
        el("span", { class: "hint", text: "Also removes it from the sitemap. Takes effect after you publish." }))),
    el("div", { class: "seo-actions" }, check), result);
  paint();
  return {
    node: root,
    getValue: () => {
      const out = { availability: state.availability, noindex: state.noindex };
      for (const key of ["focusKeyword", "brand", "gtin", "mpn"]) { const v = String(state[key] || "").trim(); if (v) out[key] = v; }
      return out;
    },
  };
}
