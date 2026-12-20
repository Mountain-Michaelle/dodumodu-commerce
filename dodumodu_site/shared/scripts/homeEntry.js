// Entry of the homepage bundle: the page's own behaviour (home.js, which imports nothing and is tested on its own) plus the cart's
// shared UI. Kept as a separate entry so home.js stays free of imports.
import "./home.js";
import "./imageGuard.js";
import { initCartUi } from "./cart/ui.js";

initCartUi();
