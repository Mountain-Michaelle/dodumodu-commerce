import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PATCHES, resolvePatch, PATCH_MARK, NEW_ORDER_SOURCE, ABUSE_SOURCE, patchConsoleJs, gateNav } from "./console-patch.mjs";
import { minifyJs } from "./minify-assets.mjs";
import { ADMIN_CONSOLE_ASSETS, ADMIN_CONSOLE_HTML } from "../src/generated/adminPages";

const js = Object.entries(ADMIN_CONSOLE_ASSETS).find(([n]) => n.endsWith(".min.js") && !n.startsWith("admincm."))!;
// The shipped bundle is MINIFIED (no comments, short names). Patching matches the bundle's own text and marker
// comments, so the patched-but-unminified form is kept beside it as the build input and the checks run on that form.
const base = readFileSync(new URL("../src/generated/console-bundle.base.js", import.meta.url), "utf8");
test("shipped console bundle is the minified form of the patched base and is referenced by its hashed name", () => {
  assert.equal(js[1], minifyJs(base), "regenerate adminPages.ts: scripts/build-admin-pages.mjs");
  assert.ok(ADMIN_CONSOLE_HTML.includes(js[0]));
  assert.ok(base.startsWith(PATCH_MARK));
  for (const patch of PATCHES) {
    if (patch.applied) {
      // Structural patch (reads the minified names from the bundle): it must be in the shipped text, and the bundle must
      // still be one it recognises - otherwise the site's code changed shape and the fix is silently not being applied.
      assert.ok(patch.applied(base), `${patch.id}: not applied - the site's minified code changed shape; update its pattern`);
      continue;
    }
    const p = resolvePatch(patch, base)!;
    assert.ok(base.includes(p.to), patch.id);
    if (!p.to.includes(p.from)) assert.ok(!base.includes(p.from), `${patch.id}: unpatched text still present`);
  }
});
test("the shipped bundle carries the CURRENT new-order and abuse scripts (regenerate adminPages.ts after editing them)", () => {
  assert.ok(base.includes(NEW_ORDER_SOURCE));
  assert.ok(base.includes(ABUSE_SOURCE));
  assert.ok(js[1].includes("aa-new-order") && js[1].includes("aa-abuse-panel"), "both injected screens are in what is served");
  assert.ok(!/\/\/ "\+ New order"/.test(js[1]) && !js[1].includes("Self-contained on purpose"), "the developer comments are gone from what is served");
});
test("patching is idempotent, skips fixes a bundle already has, and refuses an ambiguous anchor", () => {
  assert.equal(patchConsoleJs(base), base);
  assert.ok(patchConsoleJs("function other(){}").includes("function other(){}"), "an unrelated bundle is not rejected");
  const twice = `${tableHelper("n")};${tableHelper("n")}`;
  assert.throws(() => patchConsoleJs(twice), /expected at most 1 match, found 2/);
});

// The table helper as the site build minifies it, under a caller-chosen name for the `empty` option.
const tableHelper = (empty: string) =>
  `function Q({columns:t,rows:s,rowKey:a,onRowClick:${empty === "o" ? "n" : "o"},empty:${empty},loading:l,caption:m,rowClass:p}){if(l)return e("div",{class:"table-state"},e("div",{class:"spinner"}));` +
  `if(${empty})return e("div",{class:"table-state"},e("p",{class:"table-state-title",text:${empty}.title||"Nothing here yet"}),e("p",{}))}`;

test("table-empty-state reads the table helper's own names (a rebuilt site renames them) and never patches a shape it does not know", () => {
  for (const empty of ["n", "o", "zz", "$e"]) {
    const out = patchConsoleJs(tableHelper(empty));
    assert.ok(out.includes(`if(${empty}&&(!s||s.length===0))return ${empty}=typeof ${empty}=="string"?{title:${empty}}:${empty},e("div"`), `${empty}: patched`);
    assert.equal(patchConsoleJs(out), out, `${empty}: idempotent`);
  }
  const unknown = 'function Q({columns:t,rows:s}){if(n)return e("div",{class:"table-state"},e("p",{class:"table-state-title",text:n.title||"Nothing here yet"}))}';
  assert.ok(patchConsoleJs(unknown).includes(unknown), "an unrecognised signature is left exactly as it was");
});
test("generator writes the same bundle that is shipped", () => {
  assert.match(readFileSync(new URL("./build-admin-pages.mjs", import.meta.url), "utf8"), /patchConsoleJs/);
});

// A miniature console with just the places the sidebar gating touches, under caller-chosen minified names.
const mini = (list: string, ident: string, opts: { sidebar?: boolean } = {}) =>
  `function ut({root:a,onNavigate:s,identity:${ident}}){let n=${opts.sidebar === false ? 'e("nav",{class:"other"},X.map(h=>1))' :
    `e("nav",{class:"sidebar-nav","aria-label":"Sections"},${list}.map(h=>e("div",{class:"nav-group"},e("h2",{class:"nav-group-title",text:h.group}),e("ul",{class:"nav-list"},h.items.map(f=>{`}return{content:r,toolbar:u,titleFor(h){}}}` +
  `var ${list}=[{group:"Catalogue",items:[{id:"orders",label:"Orders",perm:"orders.view"},{id:"media",label:"Media"}]},{group:"System",items:[{id:"blocks",label:"Blocked"},{id:"discounts",label:"Discount tiers"},{id:"payment",label:"Payment rules"}]}];`;

test("sidebar gating reads the console's own minified names (a rebuilt console renames them)", () => {
  for (const [list, ident] of [["Zt", "t"], ["Qz", "me"]]) {
    const out = gateNav(mini(list, ident))!;
    assert.ok(out, `${list}/${ident}: applied`);
    assert.ok(out.includes(`${list}.flatMap(`) && out.includes(`__aaAllowed(${ident},f)`));
    if (list !== "Zt") assert.ok(!/\bZt\b/.test(out), "no stale name from another build is left behind");
    assert.ok(out.includes('{id:"media",label:"Media",perm:"media.view"}') && out.includes('perm:"settings.manage"') && out.includes('perm:"blocks.manage"'));
    assert.equal(gateNav(out), out, "idempotent");
  }
});

test("sidebar gating is all-or-nothing: if any anchor is missing NOTHING is injected (never a half-applied shell)", () => {
  const out = gateNav(mini("Qz", "t", { sidebar: false }));
  assert.equal(out, null);
  const patched = patchConsoleJs(mini("Qz", "t", { sidebar: false }));
  for (const frag of ["isHidden", "firstVisible", "__aaAllowed", 'perm:"media.view"']) assert.ok(!patched.includes(frag), `${frag} must not be injected`);
  assert.equal(gateNav("function nothing(){}"), null);
});

test("the injected gating can never block a screen: a lookup failure means 'show it'", () => {
  const out = gateNav(mini("Qz", "t"))!;
  assert.match(out, /isHidden:h=>\{try\{/);
  assert.match(out, /catch\{return!1\}/);
  assert.match(out, /function __aaAllowed\(i,f\)\{try\{/);
});

// The names esbuild gives the sidebar's helper, group, item and titleFor parameters change whenever the site's source
// changes (an unrelated edit to the orders view moved the group letter from h to g, the literal anchor stopped
// matching, and since the gate is all-or-nothing a restricted user saw every section). gateNav reads them.
const navFixture = ({ el, grp, item, title }: { el: string; grp: string; item: string; title: string }) =>
  `var Zt=[{group:"Catalogue",items:[{id:"products",label:"Products"},{id:"media",label:"Media"}]},{group:"Settings",items:[{id:"blocks",label:"Blocked"},{id:"discounts",label:"Discount tiers"},{id:"payment",label:"Payment rules"}]}];` +
  `function Xy({root:r,identity:t}){let n=${el}("nav",{class:"sidebar-nav","aria-label":"Sections"},Zt.map(${grp}=>${el}("div",{class:"nav-group"},${el}("h2",{class:"nav-group-title",text:${grp}.group}),${el}("ul",{class:"nav-list"},${grp}.items.map(${item}=>{return ${item}.id})))));return{content:c,toolbar:u,titleFor(${title}){return ${title}}}}`;

test("sidebar gating applies whatever letters the site build chose, and keeps them", () => {
  for (const letters of [
    { el: "e", grp: "h", item: "f", title: "h" }, // the build the literal anchors were written against
    { el: "e", grp: "g", item: "h", title: "g" }, // the build after the orders view changed
    { el: "q", grp: "z", item: "w", title: "k" }, // anything else
  ]) {
    const out = gateNav(navFixture(letters));
    const tag = JSON.stringify(letters);
    assert.ok(out, `${tag}: applied`);
    // the rewritten chain still hands the ORIGINAL group letter to the unchanged tail of the expression
    assert.ok(out.includes(`.filter(${letters.grp}=>${letters.grp}.items.length).map(${letters.grp}=>${letters.el}("div",{class:"nav-group"}`), `${tag}: group letter kept`);
    assert.ok(out.includes("__aaAllowed(t,__aaI)") && out.includes("perm:\"media.view\""), `${tag}: items filtered by permission`);
    assert.ok(out.includes(`titleFor(${letters.title}){`), `${tag}: shell keeps its parameter`);
    assert.equal(gateNav(out), out, `${tag}: applying again changes nothing`);
  }
});

test("sidebar gating still refuses, and applies nothing, when the sidebar is not the expected shape", () => {
  const fixture = navFixture({ el: "e", grp: "g", item: "h", title: "g" });
  assert.equal(gateNav(fixture.replace('"aria-label":"Sections"', '"aria-label":"Menu"')), null);
  assert.equal(gateNav(fixture.replace("titleFor(g){", "other(g){")), null);
});

test("route-scoped-shell and table-empty-state read minified names that contain $ (e.g. `$e`), which \\w does not match", () => {
  const route = 'let a=ga[t]({shell:we,identity:$e,onNavigate:ba}),n=s?[]:[]';
  const out = patchConsoleJs(route);
  assert.ok(out.includes("window.__aaRoute"), "patched although the identity variable is `$e`");
  assert.equal(patchConsoleJs(out), out, "and idempotent");
});
