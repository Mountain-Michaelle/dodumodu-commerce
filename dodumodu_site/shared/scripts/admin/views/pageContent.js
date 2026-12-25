import { el, mount, clear } from "../dom.js";
import { api, ApiError } from "../api.js";
import {
  adminField, saveBar, readForm, applyFieldErrors, toast, toastError,
  openModal, errorState,
} from "../ui.js";
import { DEFAULT_SECTION_TITLES, SECTION_TITLE_KEYS } from "../../sectionTitles.js";
import { effectsPanel } from "./effectsPanel.js";
import { seoPanel } from "./seoPanel.js";
import { splitFooterLinks, joinFooterLinks, contactProblem } from "../footerContacts.js";
import {
  normalizeStorefront, SECTION_IDS, SECTION_LABELS,
  CTA_ALIGNMENTS, CTA_BACKGROUNDS, CTA_FONT_SIZES, DEFAULT_TRUST_BADGES,
} from "../../storefrontSections.js";

const grid = (fields) => el("div", { class: "field-grid field-grid-2" }, fields);
const group = (title, content, open = false) => el("details", { class: "page-editor-group", open },
  el("summary", { text: title }), el("div", { class: "page-editor-body" }, content));

/** Repeatable rows with add/remove/move controls; no drag-and-drop dependency. */
export function listEditor(items, definitions, { addLabel, max = 20 }) {
  const rows = (items || []).map((item) => ({ ...item }));
  const list = el("div", { class: "page-list" });
  const add = el("button", { class: "button", type: "button", text: addLabel,
    onclick: () => { rows.push(Object.fromEntries(definitions.map((field) => [field.key, ""]))); render(); } });
  const node = el("div", {}, list, el("div", {}, add));

  function render() {
    clear(list);
    add.disabled = rows.length >= max;
    rows.forEach((row, index) => {
      const move = (to) => { const [item] = rows.splice(index, 1); rows.splice(to, 0, item); render(); };
      const fields = definitions.map((definition) => {
        const control = definition.type === "textarea"
          ? el("textarea", { class: "input textarea", rows: definition.rows || 3, value: row[definition.key] ?? "",
            oninput: (event) => { row[definition.key] = event.target.value; } })
          : el("input", { class: "input", type: "text", value: row[definition.key] ?? "",
            maxlength: definition.max || 600, oninput: (event) => { row[definition.key] = event.target.value; } });
        return el("label", { class: `field${definition.wide ? " field-wide" : ""}` },
          el("span", { class: "field-label", text: definition.label }), control);
      });
      list.append(el("section", { class: "page-list-row", "aria-label": `${addLabel.replace(/^Add /, "")} ${index + 1}` },
        el("div", { class: "page-list-row-head" },
          el("span", { class: "page-list-row-title", text: `Item ${index + 1}` }),
          el("div", { class: "page-list-actions" },
            el("button", { class: "button button-small", type: "button", text: "Move up", disabled: index === 0, onclick: () => move(index - 1) }),
            el("button", { class: "button button-small", type: "button", text: "Move down", disabled: index === rows.length - 1, onclick: () => move(index + 1) }),
            el("button", { class: "button button-small button-danger", type: "button", text: "Remove",
              onclick: () => { rows.splice(index, 1); render(); } }))),
        el("div", { class: "page-list-fields" }, fields)));
    });
  }
  render();
  return { node, getValue: () => rows.map((row) => Object.fromEntries(definitions.map((field) => [field.key, String(row[field.key] ?? "")]))) };
}

const benefitFields = [
  { key: "icon", label: "Icon (emoji or check, truck, shield, phone, clock, warning)", max: 40 },
  { key: "title", label: "Title", max: 120 }, { key: "body", label: "Description", type: "textarea", wide: true },
];
const stepFields = [{ key: "title", label: "Title", max: 120 }, { key: "body", label: "Description", type: "textarea", wide: true }];
const faqFields = [{ key: "q", label: "Question", max: 200, wide: true }, { key: "a", label: "Answer", type: "textarea", wide: true }];
const badgeFields = [{ key: "icon", label: "Icon", max: 40 }, { key: "text", label: "Text", max: 80 }];
const footerLinkFields = [{ key: "label", label: "Link label", max: 80 }, { key: "href", label: "Destination", max: 300, wide: true }];
const SUMMARY_FLAGS = ["showRating", "showDeliveryBadge", "showSummary", "showTrustBadges", "showButton"];
const words = (key) => key.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase());

/** `onPublish(product)` (optional) is what "Save & publish" calls once the draft is saved; without it only Save draft is offered. */
export function openPageContentEditor(product, { onPublish } = {}) {
  const body = el("div", { class: "table-state" },
    el("div", { class: "spinner", "aria-hidden": "true" }), el("p", { class: "muted", text: "Loading page content…" }));
  const modal = openModal({ title: `Page content — ${product.name}`, render: () => body });

  api.get(`/products/${product.id}/page`).then(({ page }) => {
    const content = page || {};
    const storefront = normalizeStorefront(content.storefront);
    const titles = { ...DEFAULT_SECTION_TITLES, ...(content.sectionTitles || {}) };
    const benefits = listEditor(content.benefits || [], benefitFields, { addLabel: "Add benefit", max: 12 });
    const steps = listEditor(content.howToUse || [], stepFields, { addLabel: "Add step", max: 12 });
    const faqs = listEditor(content.faq || [], faqFields, { addLabel: "Add question", max: 20 });
    const badges = listEditor((content.trustBadges || []).length ? content.trustBadges : DEFAULT_TRUST_BADGES, badgeFields, { addLabel: "Add trust badge", max: 8 });
    // Support email and phone are plain fields; the list below holds the other footer links (see footerContacts.js).
    const contacts = splitFooterLinks(storefront.footer.links);
    const footerLinks = listEditor(contacts.others, footerLinkFields, { addLabel: "Add footer link", max: 8 });

    // normalizeStorefront drops keys it does not know, so the saved `seo` object is read raw and written back by seoPanel.
    const seo = seoPanel((content.storefront && content.storefront.seo) || {}, { product });
    const fx = effectsPanel(storefront.effects, { slug: product.slug || "" });
    const titleField = (key, label) => adminField({ name: `title_${key}`, label, value: titles[key] || "" });
    const ctaFields = (key) => {
      const c = storefront[key];
      return [
        adminField({ name: `${key}_showHeading`, label: "Show heading", type: "checkbox", value: c.showHeading }),
        adminField({ name: `${key}_showDescription`, label: "Show description", type: "checkbox", value: c.showDescription }),
        adminField({ name: `${key}_description`, label: "Description paragraphs", type: "textarea", rows: 7, value: c.description,
          hint: "Plain text: a blank line starts a new paragraph. Or use formatted HTML (bold, italic, underline, colour, size, alignment, lists, headings); pictures, scripts and links that leave the page are removed." }),
        adminField({ name: `${key}_alignment`, label: "Description alignment", type: "select", value: c.alignment,
          options: CTA_ALIGNMENTS.map((value) => ({ value, label: words(value) })) }),
        adminField({ name: `${key}_fontSize`, label: "Description font size", type: "select", value: c.fontSize,
          options: CTA_FONT_SIZES.map((value) => ({ value, label: value === "default" ? "Default (about 14.7px)" : `${value}px` })) }),
        adminField({ name: `${key}_background`, label: "Description background", type: "select", value: c.background,
          options: CTA_BACKGROUNDS.map((value) => ({ value, label: value === "none" ? "None" : "Subtle translucent panel" })) }),
        adminField({ name: `${key}_showButton`, label: "Show button", type: "checkbox", value: c.showButton }),
        adminField({ name: `${key}_buttonText`, label: "Button text", value: c.buttonText }),
        adminField({ name: `${key}_showNote`, label: "Show note", type: "checkbox", value: c.showNote }),
        adminField({ name: `${key}_note`, label: "Note below button", value: c.note, type: "textarea", rows: 2 }),
      ];
    };

    const sectionSettings = SECTION_IDS.map((id) => el("div", { class: "page-section-setting" },
      adminField({ name: `section_${id}_enabled`, label: `${SECTION_LABELS[id]} visible`, type: "checkbox", value: storefront.sections[id].enabled }),
      adminField({ name: `section_${id}_order`, label: "Position", type: "number", min: 0, step: 1, value: storefront.sections[id].order })));
    const labelKeys = Object.keys(storefront.order.labels);

    const form = el("form", { class: "form", onsubmit: (event) => event.preventDefault() },
      el("p", { class: "form-note" }, "This is a DRAFT. Nothing reaches customers until you publish: use Save & publish, or Publish… from the product. Lower position numbers appear first; the gallery and summary always stay side by side."),
      group("Search & Google (SEO)", [seo.node], true),
      group("Section visibility and order", sectionSettings),
      group("Header and breadcrumb", grid([
        adminField({ name: "nav_orderText", label: "Header order button", value: storefront.nav.orderText }),
        adminField({ name: "nav_homeText", label: "Home breadcrumb label", value: storefront.nav.homeText }),
        adminField({ name: "nav_categoryText", label: "Category breadcrumb label", value: storefront.nav.categoryText }),
      ])),
      group("Bottom order button (phones)", [grid([
        adminField({ name: "dock_enabled", label: "Show the bottom order button on phones", type: "checkbox", value: storefront.dock.enabled }),
        adminField({ name: "dock_text", label: "Button text", value: storefront.dock.text, hint: "Up to 40 characters. It appears after the visitor scrolls past the intro and rests while the order form is on screen." }),
      ])]),
      group("Product gallery and summary", [
        grid([
          adminField({ name: "heroAlt", label: "Main image alt text", value: content.heroAlt || "" }),
          adminField({ name: "ratingValue", label: "Rating", value: content.ratingValue || "4.9" }),
          adminField({ name: "ratingCount", label: "Review count", value: content.ratingCount || "1,048" }),
          adminField({ name: "deliveryBadge", label: "Delivery badge", value: content.deliveryBadge || "Free delivery in Lagos & Ogun" }),
          adminField({ name: "summaryHtml", label: "Summary", type: "textarea", rows: 5, value: content.summaryHtml || "",
            hint: "Formatting is kept: HTML such as <b>, <i>, <u>, <mark>, <span style=\"color:#b00020;font-size:20px\">, <p style=\"text-align:center\">, lists and headings. Pictures, scripts, tables and links that leave the page are removed." }),
          adminField({ name: "summary_buttonText", label: "Summary button text", value: storefront.summary.buttonText }),
          ...SUMMARY_FLAGS.map((key) => adminField({ name: `summary_${key}`, label: words(key), type: "checkbox", value: storefront.summary[key] })),
        ]), el("h4", { text: "Trust badges" }), badges.node,
      ]),
      group("Offer strip animation", [fx.node]),
      group("Benefits", [titleField("benefits", "Section heading"), benefits.node]),
      group("Customer reviews and WhatsApp screenshots", [grid([
        titleField("testimonials", "Customer reviews heading"), titleField("whatsapp", "WhatsApp screenshots heading"),
      ]), el("p", { class: "hint", text: "Reviews and screenshots are still managed in the existing testimonials screen." })]),
      group("Middle call-to-action", [titleField("middleCta", "Heading"), grid(ctaFields("middleCta"))]),
      group("How to use", [titleField("howToUse", "Section heading"), steps.node]),
      group("Order form", [
        el("p", { class: "form-note" }, "Only copy and labels are editable. Field names, validation, payment methods, pricing, Turnstile and submission stay fixed."),
        titleField("order", "Order form heading"),
        adminField({ name: "order_intro", label: "Introductory copy", type: "textarea", rows: 4, value: storefront.order.intro }),
        adminField({ name: "order_submitNote", label: "Note above submit button", type: "textarea", rows: 3, value: storefront.order.submitNote }),
        grid(labelKeys.map((key) => adminField({ name: `order_label_${key}`, label: `${words(key)} label`, value: storefront.order.labels[key] }))),
      ]),
      group("FAQ", [titleField("faq", "Section heading"), faqs.node]),
      group("Final call-to-action", [titleField("finalCta", "Heading"), grid(ctaFields("finalCta"))]),
      group("Footer", [grid([
        adminField({ name: "footer_copyright", label: "Copyright", value: storefront.footer.copyright }),
        adminField({ name: "footer_text", label: "Additional descriptive or legal text", type: "textarea", rows: 4, value: storefront.footer.text }),
      ]),
      el("h4", { class: "detail-heading", text: "Customer support" }),
      grid([
        adminField({ name: "footer_supportEmail", label: "Support email", value: contacts.email, type: "email", autocomplete: "off",
          placeholder: "support@dodumo.com", hint: "Shown in the footer as an email link. Leave blank to hide it." }),
        adminField({ name: "footer_supportPhone", label: "Support phone", value: contacts.phone, autocomplete: "off",
          placeholder: "+2348012345678", hint: "Shown in the footer as a call link. Leave blank to hide it." }),
      ]),
      el("h4", { class: "detail-heading", text: "Other footer links" }),
      el("p", { class: "hint", text: "Allowed destinations: anchors (#faq). This page is a lead funnel, so links cannot leave it." }), footerLinks.node]),
      saveBar({
        saveLabel: "Save draft", onCancel: () => modal.close(),
        secondaryLabel: onPublish ? "Save & publish" : "", onSecondary: onPublish ? () => save(true) : null,
        onSave: () => save(false),
      }));
    async function save(publishAfter) {
          const values = readForm(form);
          for (const id of SECTION_IDS) {
            storefront.sections[id].enabled = values[`section_${id}_enabled`];
            storefront.sections[id].order = Number(values[`section_${id}_order`]);
          }
          for (const key of ["orderText", "homeText", "categoryText"]) storefront.nav[key] = values[`nav_${key}`];
          storefront.dock.enabled = values.dock_enabled;
          storefront.dock.text = values.dock_text;
          for (const key of SUMMARY_FLAGS) storefront.summary[key] = values[`summary_${key}`];
          storefront.summary.buttonText = values.summary_buttonText;
          for (const key of ["middleCta", "finalCta"]) {
            for (const flag of ["showHeading", "showDescription", "showButton", "showNote"]) storefront[key][flag] = values[`${key}_${flag}`];
            for (const field of ["description", "alignment", "fontSize", "background", "buttonText", "note"]) storefront[key][field] = values[`${key}_${field}`];
          }
          storefront.order.intro = values.order_intro;
          storefront.order.submitNote = values.order_submitNote;
          for (const key of labelKeys) storefront.order.labels[key] = values[`order_label_${key}`];
          storefront.footer.copyright = values.footer_copyright;
          storefront.footer.text = values.footer_text;
          const problem = contactProblem({ email: values.footer_supportEmail, phone: values.footer_supportPhone });
          if (problem) { toast(problem, "error", 7000); return; }
          storefront.footer.links = joinFooterLinks({
            ...contacts, others: footerLinks.getValue(), email: values.footer_supportEmail, phone: values.footer_supportPhone,
          });
          const sectionTitles = Object.fromEntries(SECTION_TITLE_KEYS.map((key) => [key, values[`title_${key}`]]));
          try {
            await api.put(`/products/${product.id}/page`, {
              summaryHtml: values.summaryHtml, sectionTitles,
              ratingValue: values.ratingValue, ratingCount: values.ratingCount,
              heroAlt: values.heroAlt, deliveryBadge: values.deliveryBadge,
              benefits: benefits.getValue(), howToUse: steps.getValue(), faq: faqs.getValue(),
              trustBadges: badges.getValue(), storefront: { ...storefront, effects: fx.getValue(), seo: seo.getValue() },
            });
            toast(publishAfter ? "Draft saved. Opening publish…" : "Draft saved. It is live once you publish.", "success", 5000);
            modal.close();
            if (publishAfter && onPublish) onPublish(product);
          } catch (err) {
            if (err instanceof ApiError && err.isValidation && err.fields) { applyFieldErrors(form, err.fields); toast("Some fields need attention.", "error", 6000); return; }
            toastError(err);
          }
    }
    mount(body, form);
  }).catch((err) => mount(body, errorState(err, () => modal.close())));
  return modal;
}
