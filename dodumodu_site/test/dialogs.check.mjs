// The colour parser and the "one window at a time" rule, which the colour, confirm, prompt and record windows all rely on.
import assert from "node:assert/strict";
import { parseColour, singleFlight } from "../shared/scripts/admin/ui.js";

assert.equal(parseColour("b4443a"), "#b4443a");
assert.equal(parseColour(" #B4443A "), "#b4443a");
assert.equal(parseColour("#b43"), "#bb4433");
assert.equal(parseColour("rgb(1, 2, 3)"), "#010203");
assert.equal(parseColour("rgba(255,0,0,0.5)"), "#ff0000");
assert.equal(parseColour("rgb(300,0,0)"), null);
assert.equal(parseColour("red; background:url(x)"), null);
assert.equal(parseColour(""), null);

let made = 0;
let finish;
const first = singleFlight("k", () => { made++; return new Promise((r) => { finish = r; }); }, "busy");
const second = singleFlight("k", () => { made++; return Promise.resolve("never"); }, "busy");
assert.equal(made, 1, "a second ask while the first is open does not open another");
assert.equal(await second, "busy");
finish("done");
assert.equal(await first, "done");
await Promise.resolve();
const third = singleFlight("k", () => { made++; return Promise.resolve("again"); }, "busy");
assert.equal(await third, "again", "after the first closes, the same window can open again");
assert.equal(made, 2);
console.log("dialogs ok");
