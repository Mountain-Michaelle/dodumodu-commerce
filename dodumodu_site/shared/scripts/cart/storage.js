// Where the cart lives. The store (store.js) never touches storage itself: it talks to an ADAPTER with three methods, so moving the
// cart from "this device" to "this customer's account" later is a new adapter and nothing else changes.
//
//   load()          -> the saved value (anything: the store validates it) or null
//   save(value)     -> persist it; must never throw
//   watch(callback) -> call back when ANOTHER tab or window changed it; returns a function that stops watching
//
// SERVER ADAPTER (when sign-in exists): same three methods. load() fetches GET /cart for the signed-in customer, save() PUTs the
// sanitised lines, watch() can poll or be a no-op. The server must treat the lines as a WISH LIST only: price, name and
// availability are always recomputed (see POST /api/cart/quote), exactly as an order already does.
const KEY = "dm.cart.v1";

export function localAdapter(storage) {
  const ls = storage || (typeof localStorage === "undefined" ? null : localStorage);
  return {
    load() {
      try { return ls ? JSON.parse(ls.getItem(KEY)) : null; } catch (e) { return null; } // blocked, full or corrupt storage = an empty cart
    },
    save(value) {
      try { if (ls) ls.setItem(KEY, JSON.stringify(value)); } catch (e) { /* private mode / quota: the cart still works for this page */ }
    },
    watch(callback) {
      if (typeof window === "undefined" || !window.addEventListener) return function () {};
      const on = function (e) { if (e.key === KEY || e.key === null) callback(); };
      window.addEventListener("storage", on);
      return function () { window.removeEventListener("storage", on); };
    },
  };
}
