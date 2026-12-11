// The thank-you page. Paystack sends the customer to /api/cart/paystack-callback, which verifies the payment with Paystack and then lands
// here with ?reference=. This page only READS the result (it never decides one), and waits a little when the answer is still "pending".
import { h, mount, icon } from "./dom.js";
import { cart } from "./ui.js";
import { status } from "./api.js";
import { thumb, notice } from "./components.js";
import { formatNaira } from "../pricing.js";
import { deliveryLabel } from "../deliveryOptions.js";

const POLL_MS = 2500;
const POLL_TRIES = 10;

export function viewDone(root) {
  const ref = (new URLSearchParams(location.search).get("reference") || "").toLowerCase();
  if (!/^ddmc-[a-f0-9]{15}$/.test(ref)) { location.replace("/cart/"); return; }
  let tries = 0;

  const items = (d) => h("ul", { class: "lines done-lines" }, d.items.map((i) => h("li", { class: "line" }, [
    thumb(i.image, i.name, 72),
    h("div", { class: "line-info" }, [h("a", { class: "line-name", href: i.href, text: i.name }), i.packageLabel ? h("p", { class: "line-pkg", text: i.packageLabel }) : null, h("strong", { text: formatNaira(i.amount) })]),
  ])));

  function paint(d, waiting) {
    root.setAttribute("aria-busy", d.state === "pending" && waiting ? "true" : "false");
    if (d.state === "success") {
      cart.clear(); // the payment is confirmed: the cart has done its job
      mount(root, h("div", { class: "done ok" }, [
        h("span", { class: "done-ic", "aria-hidden": "true" }, icon("cart-check", "ic-xl")),
        h("h1", { text: "Thank you, your order is confirmed" }),
        h("p", { class: "lead", text: "We received your payment of " + formatNaira(d.amount) + ". We will call or WhatsApp you to confirm delivery" + (d.deliveryDate ? " for " + deliveryLabel(d.deliveryDate).toLowerCase() : "") + "." }),
        items(d),
        h("p", { class: "ref", text: "Payment reference: " + d.reference }),
        h("a", { class: "btn btn-primary", href: "/", text: "Continue shopping" }),
      ]));
    } else if (d.state === "failed") {
      mount(root, h("div", { class: "done bad" }, [
        h("h1", { text: "Payment was not completed" }), h("p", { class: "lead", text: "Nothing was charged. Your cart is still saved, so you can try again." }),
        h("a", { class: "btn btn-primary", href: "/cart/", text: "Back to cart" }),
      ]));
    } else {
      mount(root, h("div", { class: "done wait" }, [
        h("span", { class: "spin", "aria-hidden": "true" }),
        h("h1", { text: waiting ? "Confirming your payment…" : "We are still confirming your payment" }),
        h("p", { class: "lead", text: waiting ? "This usually takes a few seconds. Please keep this page open." : "If you paid, your order is safe and we will contact you shortly. You can also message us on WhatsApp with this reference." }),
        h("p", { class: "ref", text: "Reference: " + ref }),
        waiting ? null : h("a", { class: "btn btn-primary", href: "/", text: "Back to home" }),
      ]));
    }
  }

  async function poll() {
    const res = await status(ref);
    if (res.status === 404) { mount(root, notice("We could not find that payment.", "error"), h("a", { class: "btn btn-primary", href: "/cart/", text: "Back to cart" })); return; }
    if (res.ok) {
      const d = res.data;
      if (d.state === "pending" && ++tries < POLL_TRIES) { paint(d, true); setTimeout(poll, POLL_MS); return; }
      paint(d, false); return;
    }
    if (++tries < POLL_TRIES) setTimeout(poll, POLL_MS); else paint({ state: "pending", items: [] }, false);
  }
  paint({ state: "pending", items: [] }, true);
  poll();
}
