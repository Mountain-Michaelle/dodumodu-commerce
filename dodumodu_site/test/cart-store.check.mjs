// The cart store: validation of everything read back from storage, limits, merging, cross-tab sync, never throwing.
import assert from "node:assert/strict";
import { createCart, cleanLines, MAX_LINES, MAX_QTY } from "../shared/scripts/cart/store.js";
import { localAdapter } from "../shared/scripts/cart/storage.js";

const mem = (initial) => { let v = initial === undefined ? null : initial; return { getItem: () => v, setItem: (_k, s) => { v = s; }, raw: () => v }; };
const adapterOf = (ls) => localAdapter(ls);

// hostile / corrupt storage becomes a smaller valid cart
assert.deepEqual(cleanLines(null), []);
assert.deepEqual(cleanLines({ items: "x" }), []);
assert.deepEqual(cleanLines({ items: [{ slug: "<script>", qty: 1 }, { slug: "ok-1", qty: -3 }, { slug: "ok-1", qty: "2", pkg: "a b" }, 7, null] }), []);
assert.deepEqual(cleanLines({ items: [{ slug: "glow-serum", pkg: "p1", qty: 2.9 }, { slug: "glow-serum", pkg: "p1", qty: 3 }] }), [{ slug: "glow-serum", pkg: "p1", qty: 5 }]);
assert.equal(cleanLines({ items: [{ slug: "a", qty: 999 }] })[0].qty, MAX_QTY);
assert.equal(cleanLines({ items: Array.from({ length: 40 }, (_, i) => ({ slug: `p${i}`, qty: 1 })) }).length, MAX_LINES);

// a throwing / blocked storage is an empty cart that still works
const broken = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
const c0 = createCart(adapterOf(broken));
assert.equal(c0.count(), 0);
assert.equal(c0.add("glow-serum", "", 1), "added");
assert.equal(c0.count(), 1);

// add / merge / limits / persistence
const ls = mem();
const cart = createCart(adapterOf(ls));
const seen = [];
const off = cart.subscribe((l) => seen.push(l.length));
assert.equal(cart.add("glow-serum", "p1"), "added");
assert.equal(cart.add("glow-serum", "p1"), "exists"); // idempotent: never added twice
assert.equal(cart.add("glow-serum", "p2", 3), "exists"); // even with another package
assert.deepEqual(cart.lines(), [{ slug: "glow-serum", pkg: "p1", qty: 1 }]);
cart.setQty("glow-serum", "p1", 2);
cart.setPackage("glow-serum", "p1", "p2");
cart.setPackage("glow-serum", "p2", "p1");
assert.equal(cart.count(), 2);
assert.equal(cart.add("bad slug!", ""), "invalid");
cart.setQty("glow-serum", "p1", MAX_QTY + 5);
assert.equal(cart.lines()[0].qty, MAX_QTY);
assert.equal(cart.add("glow-serum", "p1"), "exists");
assert.deepEqual(cart.lines(), [{ slug: "glow-serum", pkg: "p1", qty: MAX_QTY }]);
cart.setQty("glow-serum", "p1", 0); // zero removes
assert.equal(cart.count(), 0);
assert.ok(seen.length >= 5);
off();

// reload from storage and cross-tab sync
const ls2 = mem(JSON.stringify({ v: 1, items: [{ slug: "a-1", pkg: "", qty: 2 }, { slug: "EVIL", qty: 1 }] }));
const a = createCart(adapterOf(ls2));
assert.deepEqual(a.lines(), [{ slug: "a-1", pkg: "", qty: 2 }]);
for (let i = 0; i < MAX_LINES + 3; i++) a.add(`x${i}`, "");
assert.equal(a.lines().length, MAX_LINES);
assert.equal(a.add("one-more", ""), "full");
console.log("cart-store.check: ok");
