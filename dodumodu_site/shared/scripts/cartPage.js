// Entry of the cart bundle (the cart page and the thank-you page share it): which screen runs is told by <body data-view>.
import { initCartUi } from "./cart/ui.js";
import { viewCart } from "./cart/viewCart.js";
import { viewDone } from "./cart/viewDone.js";

initCartUi();
const root = document.getElementById("cart-root");
if (root) {
  const view = document.body.getAttribute("data-view");
  const siteKey = (document.getElementById("cf-turnstile-key") || {}).content || "";
  if (view === "done") viewDone(root); else viewCart(root, siteKey);
}
