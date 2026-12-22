import { el, mount } from "../dom.js";
import { api, ApiError } from "../api.js";
import {
  adminField, fieldset, saveBar, readForm, applyFieldErrors, toast, toastError, errorState,
} from "../ui.js";

// Discount tiers and pay-on-delivery rules.
//
// Both are small, flat settings the storefront reads on every page load, so both
// are single-request screens rather than lists.
//
// The point worth restating is that these take effect on the NEXT order. An order
// already placed keeps the tier it was given, because its price is a snapshot - so
// editing a tier never rewrites what somebody was charged.

/**
 * The tier table, shared by the global "Quantity discounts" page (productId null) and by a product's own
 * discounts (a modal opened from the product form). A product's own tiers REPLACE the global ones for that
 * product, they are not added to them; saving none returns it to the global tiers.
 */
export function tierEditor({ tiers: existing, productId = null, onSaved }) {
  // Always seeded with a quantity-1 tier: the API rejects a set without one,
  // because an un-tiered quantity has to resolve to a defined percentage.
  const rows = existing.length
    ? existing.map((t) => ({ ...t }))
    : [{ minQuantity: 1, discountPercent: 0, label: "", active: true }];
  const url = productId ? `/discount-tiers?productId=${productId}` : "/discount-tiers";
  const tbody = el("tbody");

  function paint() {
    mount(tbody, rows.map((tier, index) => el("tr", {},
      el("td", {}, el("input", {
        class: "input input-narrow", type: "number", min: 1, step: 1, value: tier.minQuantity,
        "aria-label": "Minimum quantity",
        oninput: (e) => { tier.minQuantity = Number(e.target.value) || 0; },
      })),
      el("td", {}, el("input", {
        class: "input input-narrow", type: "number", min: 0, max: 100, step: 1, value: tier.discountPercent,
        "aria-label": "Discount percent",
        oninput: (e) => { tier.discountPercent = Number(e.target.value) || 0; },
      })),
      el("td", {}, el("input", {
        class: "input", type: "text", value: tier.label || "", placeholder: "Shown on the product page",
        "aria-label": "Label",
        oninput: (e) => { tier.label = e.target.value; },
      })),
      el("td", {}, el("input", {
        type: "checkbox", checked: tier.active !== false, "aria-label": "Active",
        onchange: (e) => { tier.active = e.target.checked; },
      })),
      el("td", {}, el("button", {
        class: "button button-small button-danger", type: "button", text: "Remove",
        disabled: rows.length === 1,
        onclick: () => { rows.splice(index, 1); paint(); },
      })))));
  }
  paint();

  const form = el("form", { class: "form", onsubmit: (e) => e.preventDefault() },
    el("p", { class: "form-note" }, productId
      ? "Only this product uses these. They replace the global discounts for it, so include every quantity you want discounted. Orders already placed keep the discount they were given."
      : "Takes effect on the next order placed. Orders already placed keep the discount they were actually given."),
    el("div", { class: "table-wrap" },
      el("table", { class: "table" },
        el("thead", {}, el("tr", {},
          el("th", { scope: "col", text: "From quantity" }),
          el("th", { scope: "col", text: "Discount %" }),
          el("th", { scope: "col", text: "Label" }),
          el("th", { scope: "col", text: "Active" }),
          el("th", { scope: "col", text: "" }))),
        tbody)),
    el("div", { class: "form-inline" },
      el("button", {
        class: "button", type: "button", text: "+ Add tier",
        onclick: () => { rows.push({ minQuantity: 1, discountPercent: 0, label: "", active: true }); paint(); },
      })),
    productId ? el("div", { class: "form-inline" },
      el("button", {
        class: "button", type: "button", text: "Use the global discounts instead",
        onclick: async () => {
          try { await api.put(url, []); toast("This product now uses the global discounts", "success"); onSaved?.(); } catch (err) { toastError(err); }
        },
      })) : null,
    saveBar({
      saveLabel: "Save tiers",
      onSave: async () => {
        try {
          await api.put(url, rows.map((tier) => ({
            minQuantity: Number(tier.minQuantity),
            discountPercent: Number(tier.discountPercent),
            label: tier.label || null,
            active: tier.active !== false,
          })));
          toast("Discount tiers saved", "success");
          onSaved?.();
        } catch (err) {
          if (err instanceof ApiError && err.isValidation && err.fields) {
            applyFieldErrors(form, err.fields);
            return;
          }
          toastError(err);
        }
      },
    }));

  return form;
}

export function discountsView({ shell }) {
  let host;

  async function load() {
    mount(host, el("div", { class: "table-state" },
      el("div", { class: "spinner", "aria-hidden": "true" }),
      el("p", { class: "muted", text: "Loading tiers…" })));
    try {
      const { discountTiers } = await api.get("/discount-tiers");
      render(discountTiers || []);
    } catch (err) {
      mount(host, errorState(err, load));
    }
  }

  function render(existing) {
    mount(host, tierEditor({ tiers: existing, onSaved: load }));
  }

  return {
    start() {
      host = el("div");
      mount(shell.content,
        el("div", { class: "list-panel" },
          el("div", { class: "list-head" }, el("h2", { class: "list-title", text: "Quantity discounts" })),
          el("div", { class: "panel-body" }, host)));
      load();
    },
  };
}

/**
 * Settings -> Background jobs: the on/off switch for the Worker's 15-minute run (payment reconciliation and the page rebuild after a new
 * deploy). Pausing it spares the Worker request and lets the database sleep during a paid campaign. Card states are plain words, and the
 * consequence of pausing is stated before the button, not after.
 */
export function backgroundJobsView({ shell }) {
  let host;
  const HOURS = [
    { value: "24", label: "For 24 hours" }, { value: "72", label: "For 3 days" },
    { value: "168", label: "For 7 days" }, { value: "", label: "Until I turn it back on" },
  ];
  const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

  async function load() {
    mount(host, el("div", { class: "table-state" },
      el("div", { class: "spinner", "aria-hidden": "true" }), el("p", { class: "muted", text: "Loading…" })));
    try {
      const { backgroundJobs } = await api.get("/background-jobs");
      render(backgroundJobs);
    } catch (err) {
      mount(host, errorState(err, load));
    }
  }

  async function change(body, done) {
    try {
      await api.put("/background-jobs", body);
      toast(done, "success", 6000);
      load();
    } catch (err) {
      toastError(err);
    }
  }

  function render(state) {
    const duration = el("select", { class: "select", name: "hours", "aria-label": "How long to pause" },
      HOURS.map((o) => el("option", { value: o.value, text: o.label, selected: o.value === "72" })));
    mount(host,
      el("div", { class: "job-status" },
        el("span", { class: state.paused ? "protect-chip" : "protect-chip is-protected", text: state.paused ? "Paused" : "Running" }),
        el("span", { class: "muted", text: state.paused
          ? `${state.until ? `Resumes by itself ${when(state.until)}.` : "Stays paused until you turn it back on."}${state.pausedBy ? ` Paused by ${state.pausedBy}.` : ""}`
          : "Runs every 15 minutes, and only touches the database when something needs doing." })),
      el("div", { class: "job-explain" },
        el("p", { text: "What it does each run:" }),
        el("ul", {},
          el("li", { text: "Checks payments that are still pending and settles any the payment provider has already confirmed." }),
          el("li", { text: "After a new version of the site is deployed, rebuilds every published page once." }))),
      el("p", { class: "form-note" }, state.paused
        ? "While paused: new orders and payments still work and payment confirmations from Paystack and OPay are still received. Only the safety-net re-check of stuck payments and the rebuild after a deploy wait. Resume before you deploy a new version, and after a campaign so a missed payment confirmation is caught."
        : "Pausing is for busy periods such as an ads campaign. While paused, new orders and payments still work and payment confirmations are still received. Only the safety-net re-check of stuck payments and the rebuild after a deploy wait."),
      state.paused
        ? el("div", { class: "job-actions" },
          el("button", { class: "button button-primary", type: "button", text: "Resume now", onclick: () => change({ paused: false }, "Background jobs are running again.") }))
        : el("div", { class: "job-actions" },
          duration,
          el("button", { class: "button", type: "button", text: "Pause background jobs", onclick: () => {
            const hours = duration.value ? Number(duration.value) : null;
            change({ paused: true, hours }, hours ? `Paused for ${hours >= 48 ? `${hours / 24} days` : `${hours} hours`}. It resumes by itself.` : "Paused until you turn it back on.");
          } })));
  }

  return {
    start() {
      host = el("div");
      mount(shell.content,
        el("div", { class: "list-panel" },
          el("div", { class: "list-head" }, el("h2", { class: "list-title", text: "Background jobs" })),
          el("div", { class: "panel-body" }, host)));
      load();
    },
  };
}

export function paymentView({ shell }) {
  let host;

  async function load() {
    mount(host, el("div", { class: "table-state" },
      el("div", { class: "spinner", "aria-hidden": "true" }),
      el("p", { class: "muted", text: "Loading rules…" })));
    try {
      const { paymentRules } = await api.get("/payment-rules");
      render(paymentRules);
    } catch (err) {
      mount(host, errorState(err, load));
    }
  }

  function render(rules) {
    const form = el("form", { class: "form", onsubmit: (e) => e.preventDefault() },
      fieldset({ legend: "Where pay on delivery is allowed", fields: [
        adminField({
          name: "codStates", label: "States", value: (rules.codStates || []).join(", "),
          hint: "Comma separated. “Abuja” and “FCT” count as one place, and “X State” is the same as “X”.",
        }),
      ] }),
      fieldset({ legend: "How much", fields: [
        adminField({
          name: "codBulkThreshold", label: "Most items that can pay on delivery", type: "number",
          value: Math.max(0, (rules.codBulkThreshold ?? 1) - 1), min: 0, max: 50, step: 1,
          hint: "Set 5 to let orders of 1–5 items pay on delivery and make 6 or more pay now. Set 0 to switch it off entirely.",
        }),
      ] }),
      el("p", { class: "form-note" },
        "The server re-checks every order against these rules before it prices anything, so the storefront hiding the option is a convenience and not the control."),
      saveBar({
        saveLabel: "Save rules",
        onSave: async () => {
          const values = readForm(form);
          // Split, trim, drop blanks and de-duplicate. The API tidies again, but
          // sending "Lagos, , lagos" is a confusing round trip to watch happen.
          const seen = new Map();
          for (const state of values.codStates.split(",")) {
            const trimmed = state.trim();
            if (trimmed) seen.set(trimmed.toLowerCase(), trimmed);
          }
          try {
            const { paymentRules } = await api.put("/payment-rules", {
              codStates: [...seen.values()],
              codBulkThreshold: Math.max(0, Math.floor(Number(values.codBulkThreshold) || 0)) + 1, // stored as the FIRST quantity that must pay now
            });
            toast(
              paymentRules.codStates.length
                ? `Saved. Pay on delivery applies in ${paymentRules.codStates.join(", ")} for up to ${paymentRules.codBulkThreshold - 1} item(s).`
                : "Saved with no states — pay on delivery is now switched off everywhere.",
              "success", 6000,
            );
            load();
          } catch (err) {
            if (err instanceof ApiError && err.isValidation && err.fields) {
              applyFieldErrors(form, err.fields);
              return;
            }
            toastError(err);
          }
        },
      }));
    mount(host, form);
  }

  return {
    start() {
      host = el("div");
      mount(shell.content,
        el("div", { class: "list-panel" },
          el("div", { class: "list-head" }, el("h2", { class: "list-title", text: "Pay-on-delivery rules" })),
          el("div", { class: "panel-body" }, host)));
      load();
    },
  };
}
