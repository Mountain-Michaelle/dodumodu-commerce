// The cart page: lines (priced by the server), totals, then delivery details and payment.
// The browser stores only {slug, package, quantity}; everything shown here comes from POST /api/cart/quote.
import { h, mount } from "./dom.js";
import { cart } from "./ui.js";
import { quote as fetchQuote, checkout as postCheckout } from "./api.js";
import { lineItem, summary, notice, emptyState } from "./components.js";
import { checkoutForm } from "./checkoutForm.js";
import { formatNaira } from "../pricing.js";
import { MAX_QTY } from "./store.js";

const KEY_STORE = "dm.cart.attempt";
// One idempotency key per cart CONTENT: retrying the same cart (double tap, back button, flaky network) can never create a second payment;
// changing the cart, or a refused attempt, starts a new one.
function attemptKey(lines, renew) {
  const sig = JSON.stringify(lines);
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY_STORE));
    if (!renew && saved && saved.sig === sig) return saved.key;
  } catch (e) { /* no storage: a fresh key each time is still correct */ }
  const key = crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3) | 8).toString(16); });
  try { sessionStorage.setItem(KEY_STORE, JSON.stringify({ sig: sig, key: key })); } catch (e) { /* ignore */ }
  return key;
}

export function viewCart(root, siteKey) {
  let data = null;      // last quote
  let failed = "";      // quote error text
  let busy = false;
  let timer = 0;
  let form = null;
  let shell = null;
  let seq = 0;

  const refresh = () => {
    const lines = cart.lines();
    if (!lines.length) { data = null; render(); return; }
    const mine = ++seq;
    fetchQuote(lines).then((res) => {
      if (mine !== seq) return; // a newer request is in flight
      if (res.ok) {
        data = res.data; failed = "";
        // The server repairs a stale package id (and says so): adopt it so the next quote and checkout agree.
        data.lines.forEach((l) => { if (l.available && l.packageId && lines.some((x) => x.slug === l.slug && x.pkg === "")) cart.setPackage(l.slug, "", l.packageId); });
      } else failed = res.data && res.data.message ? res.data.message : "We could not load your cart. Please try again.";
      render();
    });
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(refresh, 220); render(true); };

  function render(stale) {
    const lines = cart.lines();
    root.setAttribute("aria-busy", stale || (lines.length && !data && !failed) ? "true" : "false");
    if (!lines.length) { mount(root, emptyState("Your cart is empty", "Add something you like and it will wait for you here.", "/", "Continue shopping")); return; }
    if (failed && !data) { mount(root, notice(failed, "error"), h("button", { type: "button", class: "btn btn-primary", onclick: refresh }, "Try again")); return; }
    if (!data) { mount(root, h("div", { class: "skeleton", "aria-label": "Loading your cart" }, [h("span"), h("span"), h("span")])); return; }

    // Lines come from the quote (names, pictures, prices); quantity shown is the store's, so a tap feels instant while the quote catches up.
    const list = h("ul", { class: "lines" }, data.lines.map((l) => {
      const stored = lines.filter((x) => x.slug === l.slug && (x.pkg === l.packageId || x.pkg === ""))[0];
      const view = Object.assign({}, l, stored ? { quantity: stored.qty } : {});
      return lineItem(view, {
        max: MAX_QTY,
        onQty: (n) => { cart.setQty(l.slug, stored ? stored.pkg : l.packageId, n); },
        onRemove: () => cart.remove(l.slug, stored ? stored.pkg : l.packageId),
        onPackage: (id) => cart.setPackage(l.slug, stored ? stored.pkg : l.packageId, id),
      });
    }));
    const rows = [["Items (" + cart.count() + ")", formatNaira(data.subtotal)]];
    if (data.discountAmount > 0) rows.push(["Discount", "−" + formatNaira(data.discountAmount), "good"]);
    rows.push(["Total", formatNaira(data.total), "total"]);
    const blocked = !data.allAvailable;

    // The delivery form (and the bot-check widget inside it) is built ONCE and kept in its own box: re-appending an iframe reloads it
    // and would throw away the customer's solved check on every quantity tap. Only the lines, totals and bar are rebuilt.
    if (!shell) {
      form = checkoutForm({ siteKey: siteKey, onSubmit: pay });
      shell = { list: h("div"), note: h("div"), formBox: h("div", { class: "form-box" }), side: h("aside", { class: "cart-side" }), bar: h("div") };
      shell.formBox.appendChild(form.el);
      mount(root, h("div", { class: "cart-grid" }, [h("div", { class: "cart-main" }, [shell.list, shell.note, shell.formBox]), shell.side]), shell.bar);
      form.arm();
    } else if (!root.contains(shell.list)) {
      mount(root, h("div", { class: "cart-grid" }, [h("div", { class: "cart-main" }, [shell.list, shell.note, shell.formBox]), shell.side]), shell.bar);
    }
    form.setTotal(data.total);
    shell.formBox.hidden = blocked;
    mount(shell.list, list);
    mount(shell.note, blocked ? notice("Remove the unavailable items to continue.", "error") : null);
    mount(shell.side, h("h2", { text: "Order summary" }), summary(rows));
    mount(shell.bar, blocked ? null : h("div", { class: "bar" }, [
      h("div", { class: "bar-total" }, [h("span", { text: "Total" }), h("strong", { text: formatNaira(data.total) })]),
      h("a", { class: "btn btn-primary", href: "#checkout", text: "Checkout (" + cart.count() + ")" }),
    ]));
  }

  async function pay(values) {
    if (busy) return;
    busy = true; form.setBusy(true); form.showError("");
    const lines = cart.lines();
    const res = await postCheckout(lines, Object.assign({ idempotencyKey: attemptKey(lines) }, values));
    if (res.ok && res.data.checkoutUrl) { window.location.assign(res.data.checkoutUrl); return; }
    busy = false; form.setBusy(false);
    const code = res.data && res.data.error;
    if (code === "cart_changed") { form.showError(res.data.message); refresh(); }
    else if (code === "attempt_closed" || code === "in_progress") { attemptKey(lines, true); form.showError("Please tap Pay again."); }
    else form.showError((res.data && res.data.message) || "Payment could not be started. Nothing was charged. Please try again.");
    form.reset();
  }

  cart.subscribe(later);
  render();
  refresh();
}
