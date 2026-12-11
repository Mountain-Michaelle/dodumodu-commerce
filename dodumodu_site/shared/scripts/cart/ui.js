// The cart's small shared UI: the "add" buttons, the count in the header, the "Added" confirmation. Used by every page that has them
// (the homepage and the cart page), so each behaves the same and there is one place to change it.
//
// Markup contract (all set by the page builder, none of it styled inline):
//   [data-cart-add="<slug>"] + data-cart-pkg + data-cart-name   a button that adds one
//   [data-cart-count]                                           an element showing the number of items; hidden when 0
import { createCart } from "./store.js";

export const cart = createCart();

let toastTimer = 0;
function toast(text, viewCart) {
  let el = document.querySelector("[data-cart-toast]");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    el.setAttribute("data-cart-toast", "");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    document.body.appendChild(el);
  }
  el.textContent = "";
  const msg = document.createElement("span");
  msg.textContent = text;
  el.appendChild(msg);
  if (viewCart) {
    const link = document.createElement("a");
    link.href = "/cart/";
    link.textContent = "View cart";
    el.appendChild(link);
  }
  el.setAttribute("data-show", "true");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.removeAttribute("data-show"); }, 3200);
}

function paintCount(lines) {
  const n = lines.reduce(function (sum, l) { return sum + l.qty; }, 0);
  const els = document.querySelectorAll("[data-cart-count]");
  for (let i = 0; i < els.length; i++) {
    const el = els[i];
    const was = el.textContent;
    el.textContent = n > 99 ? "99+" : String(n);
    el.hidden = n === 0;
    if (was !== el.textContent && n > 0) { el.removeAttribute("data-bump"); void el.offsetWidth; el.setAttribute("data-bump", "true"); }
    const link = el.closest("a");
    if (link) link.setAttribute("aria-label", n ? "Cart, " + n + (n === 1 ? " item" : " items") : "Cart");
  }
}

export function initCartUi() {
  paintCount(cart.lines());
  cart.subscribe(paintCount);
  document.addEventListener("click", function (e) {
    const btn = e.target && e.target.closest ? e.target.closest("[data-cart-add]") : null;
    if (!btn) return;
    e.preventDefault();
    const name = btn.getAttribute("data-cart-name") || "Item";
    const result = cart.add(btn.getAttribute("data-cart-add"), btn.getAttribute("data-cart-pkg") || "", 1);
    if (result === "added") {
      toast(name + " added to cart", true);
      btn.setAttribute("data-added", "true");
      setTimeout(function () { btn.removeAttribute("data-added"); }, 900);
    } else if (result === "exists") toast(name + " is already in your cart", true);
    else if (result === "full") toast("Your cart is full", true);
  });
}
