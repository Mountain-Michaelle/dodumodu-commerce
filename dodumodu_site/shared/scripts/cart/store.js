// The cart, as plain data and a few functions. No library: the whole thing is smaller than the smallest cart library's wrapper.
//
// What is stored is only a WISH: which product (by its public slug), which package, how many. Never a price, a name or a total:
// those are the server's to decide (POST /api/cart/quote) so a tampered browser can change nothing that matters. Everything that
// comes back from storage is re-validated, so a hand-edited or corrupted value can only ever become a smaller, valid cart.
import { localAdapter } from "./storage.js";

export const MAX_LINES = 12; // different products/packages in one cart
export const MAX_QTY = 10;   // of one line (the server enforces its own limit again)
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PKG = /^[A-Za-z0-9_-]{1,40}$/;

/** One valid line or null. */
export function cleanLine(raw) {
  if (!raw || typeof raw !== "object") return null;
  const slug = typeof raw.slug === "string" ? raw.slug : "";
  const pkg = typeof raw.pkg === "string" ? raw.pkg : "";
  const qty = Math.floor(Number(raw.qty));
  if (!SLUG.test(slug) || (pkg !== "" && !PKG.test(pkg)) || !(qty >= 1)) return null;
  return { slug: slug, pkg: pkg, qty: Math.min(qty, MAX_QTY) };
}

/** Anything -> a valid list: bad lines dropped, repeats of one product+package merged, length capped. */
export function cleanLines(value) {
  const list = value && Array.isArray(value.items) ? value.items : [];
  const out = [];
  for (let i = 0; i < list.length && out.length < MAX_LINES; i++) {
    const line = cleanLine(list[i]);
    if (!line) continue;
    const same = out.filter(function (l) { return l.slug === line.slug && l.pkg === line.pkg; })[0];
    if (same) same.qty = Math.min(MAX_QTY, same.qty + line.qty);
    else out.push(line);
  }
  return out;
}

export function createCart(adapter) {
  const store = adapter || localAdapter();
  const listeners = [];
  let lines = cleanLines(store.load());

  const emit = function () { for (let i = 0; i < listeners.length; i++) { try { listeners[i](lines.slice()); } catch (e) { /* one bad listener never stops the rest */ } } };
  const commit = function () { store.save({ v: 1, items: lines }); emit(); };
  const find = function (slug, pkg) { return lines.filter(function (l) { return l.slug === slug && l.pkg === (pkg || ""); })[0]; };

  // Another tab changed the cart: take its version (validated) and tell the page.
  store.watch(function () { lines = cleanLines(store.load()); emit(); });

  return {
    lines: function () { return lines.map(function (l) { return { slug: l.slug, pkg: l.pkg, qty: l.qty }; }); },
    count: function () { return lines.reduce(function (n, l) { return n + l.qty; }, 0); },
    /** Idempotent per product: a product already in the cart is never added again (quantity is changed with setQty).
     *  Returns "added" | "exists" | "full" (the cart is at its line limit) | "invalid". */
    add: function (slug, pkg, qty) {
      const line = cleanLine({ slug: slug, pkg: pkg || "", qty: qty || 1 });
      if (!line) return "invalid";
      if (lines.some(function (l) { return l.slug === line.slug; })) return "exists";
      if (lines.length >= MAX_LINES) return "full";
      lines.push(line);
      commit();
      return "added";
    },
    setQty: function (slug, pkg, qty) {
      const same = find(slug, pkg);
      if (!same) return;
      const n = Math.floor(Number(qty));
      if (!(n >= 1)) return this.remove(slug, pkg);
      same.qty = Math.min(n, MAX_QTY);
      commit();
    },
    /** Moves a line to another package of the same product (merging with it when that one is already in the cart). */
    setPackage: function (slug, pkg, next) {
      const same = find(slug, pkg);
      if (!same || !PKG.test(next || "")) return;
      lines = lines.filter(function (l) { return l !== same; });
      const there = find(slug, next);
      if (there) there.qty = Math.min(MAX_QTY, there.qty + same.qty); else lines.push({ slug: slug, pkg: next, qty: same.qty });
      commit();
    },
    remove: function (slug, pkg) {
      lines = lines.filter(function (l) { return !(l.slug === slug && l.pkg === (pkg || "")); });
      commit();
    },
    clear: function () { lines = []; commit(); },
    subscribe: function (fn) {
      listeners.push(fn);
      return function () { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); };
    },
  };
}
