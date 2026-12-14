// The delivery details + pay step. Fields and rules mirror the order form (same state list, same delivery-day rules, same phone
// pattern); the server checks them again, so nothing here is trusted. Reuses the existing bot check and honeypot.
import { h } from "./dom.js";
import { NIGERIA_STATES, stateLabel } from "../nigeriaStates.js";
import { deliveryChoices, deliveryLabel } from "../deliveryOptions.js";
import { armTurnstile, freshToken, checkSignal, abandonCheck, resetTurnstile } from "../turnstileLazy.js";
import { formatNaira } from "../pricing.js";

const PHONE = /^\+?[0-9]{10,14}$/;
const CONTACT_KEY = "dm.cart.contact";
const remembered = () => { try { return JSON.parse(localStorage.getItem(CONTACT_KEY)) || {}; } catch (e) { return {}; } };
const remember = (v) => { try { localStorage.setItem(CONTACT_KEY, JSON.stringify(v)); } catch (e) { /* storage blocked: fine */ } };

function field(id, label, control, hint) {
  return h("div", { class: "fld" }, [h("label", { for: id, text: label }), control, h("p", { class: "fld-err", id: id + "-err", role: "alert" }), hint ? h("p", { class: "fld-hint", text: hint }) : null]);
}

/** Returns { el, setTotal(kobo), setBusy(bool), showError(msg), fieldErrors(map) }. onSubmit(values) is called with validated values. */
export function checkoutForm(opts) {
  const saved = remembered();
  const input = (name, type, extra) => h("input", Object.assign({ id: "f-" + name, name: name, type: type, class: "inp", value: saved[name] || "" }, extra || {}));
  const name = input("customerName", "text", { autocomplete: "name", required: true, maxlength: "120" });
  const phone = input("phone", "tel", { autocomplete: "tel", inputmode: "tel", required: true, maxlength: "16", placeholder: "08031234567" });
  const email = input("customerEmail", "email", { autocomplete: "email", maxlength: "254" });
  const address = h("textarea", { id: "f-address", name: "address", class: "inp", rows: "2", required: true, maxlength: "500", autocomplete: "street-address" }, saved.address || "");
  const state = h("select", { id: "f-state", name: "state", class: "inp", required: true, autocomplete: "address-level1" },
    [h("option", { value: "", text: "Select state" })].concat(NIGERIA_STATES.map((s) => h("option", { value: s, selected: saved.state === s, text: stateLabel(s) }))));
  const choices = deliveryChoices();
  const day = h("select", { id: "f-day", name: "deliveryDate", class: "inp", required: true },
    [h("option", { value: "", text: "Select a day" })].concat(choices.map((c) => h("option", { value: c, text: deliveryLabel(c) }))));
  const trap = h("div", { class: "trap", "aria-hidden": "true" }, [h("label", { for: "f-website", text: "Leave this empty" }), h("input", { id: "f-website", name: "website", type: "text", tabindex: "-1", autocomplete: "off" })]);
  const token = h("input", { type: "hidden", name: "turnstileToken" });
  const host = h("div", { class: "cf-turnstile", id: "cf-turnstile", "data-sitekey": opts.siteKey || "" });
  const status = h("div", { class: "form-status", role: "status", "aria-live": "polite" });
  const pay = h("button", { type: "submit", class: "btn btn-primary pay" }, "Pay with Paystack");

  const form = h("form", { class: "ck", novalidate: true, id: "checkout", "aria-label": "Delivery details" }, [
    h("h2", { text: "Delivery details" }),
    field("f-customerName", "Full name", name),
    field("f-phone", "Phone number", phone, "We call or WhatsApp this number to confirm delivery."),
    field("f-customerEmail", "Email (optional)", email),
    field("f-address", "Delivery address", address),
    field("f-state", "State", state),
    field("f-day", "Delivery day", day),
    trap, token, host, status, pay,
    h("p", { class: "secure", text: "Secure payment by Paystack. We never see your card details." }),
  ]);

  const setErr = (id, msg) => { const e = form.querySelector("#" + id + "-err"); if (e) e.textContent = msg || ""; const c = form.querySelector("#" + id); if (c) c.setAttribute("aria-invalid", msg ? "true" : "false"); };
  const val = (el) => String(el.value || "").trim();
  function validate() {
    let first = null;
    const bad = (id, msg) => { setErr(id, msg); if (!first) first = id; };
    ["f-customerName", "f-phone", "f-customerEmail", "f-address", "f-state", "f-day"].forEach((id) => setErr(id, ""));
    if (val(name).length < 2) bad("f-customerName", "Enter your full name");
    if (!PHONE.test(val(phone).replace(/[\s-]/g, ""))) bad("f-phone", "Enter a valid phone number");
    if (val(email) && !/^\S+@\S+\.\S+$/.test(val(email))) bad("f-customerEmail", "Enter a valid email or leave it empty");
    if (val(address).length < 5) bad("f-address", "Enter your delivery address");
    if (!val(state)) bad("f-state", "Select your state");
    if (!val(day)) bad("f-day", "Select a delivery day");
    if (first) { const el = form.querySelector("#" + first); if (el) el.focus(); return null; }
    return {
      customerName: val(name), phone: val(phone).replace(/[\s-]/g, ""), customerEmail: val(email) || undefined,
      address: val(address), state: val(state), deliveryDate: val(day), website: val(form.querySelector("#f-website")),
    };
  }
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const v = validate();
    if (!v) return;
    remember({ customerName: v.customerName, phone: v.phone, customerEmail: v.customerEmail || "", address: v.address, state: v.state });
    v.turnstileToken = freshToken();
    v.checkSignal = checkSignal();
    if (!v.turnstileToken) abandonCheck();
    opts.onSubmit(v);
  });
  return {
    el: form,
    // Called once the form is in the page: the check looks its host element up by id, so it cannot be armed before that.
    arm: () => armTurnstile(form, () => true),
    setTotal: (kobo) => { pay.textContent = "Pay " + formatNaira(kobo) + " with Paystack"; },
    setBusy: (busy) => { pay.disabled = busy; pay.setAttribute("aria-busy", busy ? "true" : "false"); if (busy) status.textContent = "Taking you to Paystack…"; },
    showError: (msg) => { status.textContent = msg || ""; status.className = "form-status" + (msg ? " bad" : ""); },
    reset: () => resetTurnstile(),
  };
}
