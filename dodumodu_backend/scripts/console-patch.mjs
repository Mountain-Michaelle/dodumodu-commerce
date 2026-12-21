// Fixes for the admin console bundle (built by dodumodu_site, not part of this repository).
// Each patch replaces one exact, unique piece of the minified bundle and fails loudly if the bundle contains it
// more than once; a fix the bundle already has natively is skipped. Applying is idempotent.
//
//  1. table-empty-state : the shared table helper (Y) returned the "empty" panel whenever an `empty` option was
//     passed, even when rows existed, so Users and Auth log never listed anything. The empty panel is now
//     shown only when there are no rows, and a plain string `empty` is accepted as the title.
//  2. identity-permissions : the console read its permission list from `perms` of /auth/me (the new-style keys,
//     empty for the legacy ones) so every "Add"/"Upload" control gated on products:write, categories:write,
//     media:write, testimonials... stayed hidden. It now prefers the `permissions` list /auth/me returns.
//  3. clear-toolbar : the page toolbar (where Users puts "+ Add user") was not cleared on navigation, so the
//     button leaked onto unrelated sections until a refresh.
//  5. nav-permissions / nav-gating : the sidebar listed every section for everybody and had no "hide what I may
//     not open". Each section now carries the registry key that gates it (media, blocked, settings included),
//     sections the signed-in user does not hold are not listed, and opening one by URL falls back to the first
//     section they may use. The server enforces the same keys on every request (src/auth/route-access.ts).
//  6. new-order : "+ New order" on Orders (src/auth-ui/console-new-order.js), appended as its own script.
//  4. route-scoped-shell : a view that finishes loading after the operator has moved on wrote its toolbar and
//     content into the NEW section. Each route now gets a shell whose targets are detached once it is stale.
import { readFileSync } from "node:fs";
export const PATCH_MARK = "/*console-fixes*/";
export const NEW_ORDER_SOURCE = readFileSync(new URL("../src/auth-ui/console-new-order.js", import.meta.url), "utf8");
export const NEW_ORDER_MARK = "/*console-new-order*/";
export const ABUSE_SOURCE = readFileSync(new URL("../src/auth-ui/console-abuse.js", import.meta.url), "utf8");
export const ABUSE_MARK = "/*console-abuse*/";

export const PATCHES = [
  {
    id: "table-empty-state",
    // Structural, like the patches below: the site build renames identifiers whenever its source changes (the rows
    // variable stayed `s` but `empty` moved from `n` to `o`, so the old literal text silently stopped matching). The
    // names are read from the table helper's own signature, and nothing is touched when that shape is not there.
    applied: (js) => /if\(([\w$]+)&&\(!([\w$]+)\|\|\2\.length===0\)\)return \1=typeof \1=="string"/.test(js),
    find(js) {
      const sig = /\{columns:[\w$]+,rows:([\w$]+),rowKey:[\w$]+,onRowClick:[\w$]+,empty:([\w$]+),loading:[\w$]+,caption:[\w$]+,rowClass:[\w$]+\}\)\{/.exec(js);
      if (!sig) return null;
      const [, rows, empty] = sig;
      const m = new RegExp(`if\\(${re(empty)}\\)return ([\\w$]+)\\("div",\\{class:"table-state"\\},\\1\\("p",\\{class:"table-state-title",text:${re(empty)}\\.title\\|\\|"Nothing here yet"\\}\\)`).exec(js);
      if (!m) return null;
      return {
        from: m[0],
        to: `if(${empty}&&(!${rows}||${rows}.length===0))return ${empty}=typeof ${empty}=="string"?{title:${empty}}:${empty},${m[1]}("div",{class:"table-state"},${m[1]}("p",{class:"table-state-title",text:${empty}.title||"Nothing here yet"})`,
      };
    },
  },
  {
    id: "identity-permissions",
    // Structural: the local variable that holds the /auth/me session is named by esbuild, and the letter
    // changes whenever the site's api.js changes shape (a literal 's' stopped matching, the patch silently
    // did not apply, and every control gated on a permission disappeared from the console). Read the name
    // from the bundle instead, like the patches below, and require it on both sides of the rewrite.
    applied: (js) => /permissions:Array\.isArray\((\w+)\.permissions\)\?\1\.permissions:\1\.perms\|\|\[\]\}/.test(js),
    find(js) {
      const m = /role:(\w+)\.role,permissions:\1\.perms\|\|\[\]\}/.exec(js);
      if (!m) return null;
      return { from: m[0], to: `role:${m[1]}.role,permissions:Array.isArray(${m[1]}.permissions)?${m[1]}.permissions:${m[1]}.perms||[]}` };
    },
  },
  // The next two patches are STRUCTURAL: the site build minifies identifiers differently every time its source changes
  // (He -> je, Yt -> Gt ...), so they read the names from the bundle instead of assuming them. `find` returns the exact
  // text to replace and its replacement for THIS bundle, or null when the shape is not there (then nothing is touched).
  {
    id: "clear-toolbar",
    applied: (js) => /([\w$]+)\(!1\),([\w$]+)\(([\w$]+)\),\2\(([\w$]+)\)\},closeNav:\(\)=>\1\(!1\)\}/.test(js),
    find(js) {
      const m = /([\w$]+)\(!1\),([\w$]+)\(([\w$]+)\)\},closeNav:\(\)=>\1\(!1\)\}/.exec(js);
      const t = /content:([\w$]+),toolbar:([\w$]+),/.exec(js);
      if (!m || !t || t[1] !== m[3]) return null;
      return { from: m[0], to: `${m[1]}(!1),${m[2]}(${m[3]}),${m[2]}(${t[2]})},closeNav:()=>${m[1]}(!1)}` };
    },
  },
  {
    id: "route-scoped-shell",
    applied: (js) => /let __aaK=window\.__aaRoute=/.test(js),
    find(js) {
      // `[\w$]`, not `\w`: the minifier names variables like `$e`, and `$` is not a word character.
      const m = /let ([\w$]+)=([\w$]+)\[([\w$]+)\]\(\{shell:([\w$]+),identity:([\w$]+),onNavigate:([\w$]+)\}\)/.exec(js);
      if (!m) return null;
      const [from, out, views, key, shell, ident, nav] = m;
      return {
        from,
        to: `let __aaK=window.__aaRoute=(window.__aaRoute||0)+1,__aaTb=document.createElement("div"),__aaCt=document.createElement("div"),__aaSh=Object.create(${shell},{toolbar:{get:()=>__aaK===window.__aaRoute?${shell}.toolbar:__aaTb},content:{get:()=>__aaK===window.__aaRoute?${shell}.content:__aaCt}}),${out}=${views}[${key}]({shell:__aaSh,identity:${ident},onNavigate:${nav}})`,
      };
    },
  },
];

const re = (name) => name.replace(/[$]/g, "\\$"); // a minified name may contain `$`, which means "end of input" in a pattern
const count = (s, needle) => s.split(needle).length - 1;


// Earlier builds of this script wrote the sidebar gating with fixed minified names. Undo exactly that text first
// so a bundle that already carries it is re-patched by gateNav() instead of keeping the fragile version.
// The "Background jobs" item (Settings) exists only in site builds that have the cron switch; gating it is optional so a console without it still patches.
const BACKGROUND_NAV = ['{id:"background",label:"Background jobs"}', '{id:"background",label:"Background jobs",perm:"settings.manage"}'];

const LEGACY_NAV = [
  ['{id:"media",label:"Media"}', '{id:"media",label:"Media",perm:"media.view"}'],
  ['{id:"blocks",label:"Blocked"}', '{id:"blocks",label:"Blocked",perm:"blocks.manage"}'],
  ['{id:"discounts",label:"Discount tiers"},{id:"payment",label:"Payment rules"}', '{id:"discounts",label:"Discount tiers",perm:"settings.manage"},{id:"payment",label:"Payment rules",perm:"settings.manage"}'],
  ['e("nav",{class:"sidebar-nav","aria-label":"Sections"},Zt.map(h=>e("div",{class:"nav-group"},e("h2",{class:"nav-group-title",text:h.group}),e("ul",{class:"nav-list"},h.items.map(f=>{',
   'e("nav",{class:"sidebar-nav","aria-label":"Sections"},Zt.map(h=>({...h,items:h.items.filter(f=>__aaAllowed(t,f))})).filter(h=>h.items.length).map(h=>e("div",{class:"nav-group"},e("h2",{class:"nav-group-title",text:h.group}),e("ul",{class:"nav-list"},h.items.map(f=>{'],
  ['{content:r,toolbar:u,titleFor(h){',
   '{isHidden:h=>{let f=Zt.flatMap(g=>g.items).find(g=>g.id===h);return!!f&&!__aaAllowed(t,f)},firstVisible:()=>{let f=Zt.flatMap(g=>g.items).find(g=>__aaAllowed(t,g));return f&&f.id},content:r,toolbar:u,titleFor(h){'],
  ['var Zt=[{group:"Catalogue"',
   'function __aaAllowed(i,f){return!f.perm||!i||i.role==="admin"||!Array.isArray(i.v2perms)||i.v2perms.includes(f.perm)}var Zt=[{group:"Catalogue"'],
];

// The sidebar gating touches five places that must agree on the minified names of the nav list and the identity.
// So it is ONE all-or-nothing step that reads those names from the bundle instead of assuming them. If anything
// does not line up (a different console build) the whole step is skipped and the console behaves as before;
// it can never be half-applied. The injected code is also wrapped so that a mistake can only ever mean "show the
// section", never a blocked screen.
export function gateNav(js) {
  const list = /var (\w+)=\[\{group:"Catalogue",items:\[/.exec(js)?.[1];
  const ident = /function \w+\(\{[^}]*identity:(\w+)\}\)\{/.exec(js)?.[1];
  if (!list || !ident) return null;
  // The sidebar: every name in it (the element helper, the group and item parameters) is whatever esbuild chose
  // for this build, and it chooses differently whenever the site's source changes. A literal `h`/`f` here stopped
  // matching after an unrelated change to the orders view, and because this gate is all-or-nothing a restricted
  // user then saw every section. So read the names from the bundle, as the shell object below already does.
  const sidebar = new RegExp(
    `(\\w+)\\("nav",\\{class:"sidebar-nav","aria-label":"Sections"\\},${list}\\.map\\((\\w+)=>\\1\\("div",\\{class:"nav-group"\\},\\1\\("h2",\\{class:"nav-group-title",text:\\2\\.group\\}\\),\\1\\("ul",\\{class:"nav-list"\\},\\2\\.items\\.map\\((\\w+)=>\\{`,
  ).exec(js);
  const sidebarDone = new RegExp(
    `${list}\\.map\\((\\w+)=>\\(\\{\\.\\.\\.\\1,items:\\1\\.items\\.filter\\(__aaI=>__aaAllowed\\(${ident},__aaI\\)\\)\\}\\)\\)\\.filter\\(\\1=>\\1\\.items\\.length\\)\\.map\\(`,
  ).test(js);
  if (!sidebar && !sidebarDone) return null;
  // The shell object the console returns; its element names and the titleFor parameter change with every site
  // build, so read them. On a bundle that already carries this step the object is
  // `{isHidden:...,content:X,toolbar:Y,titleFor(h){`.
  const shell = /\{content:(\w+),toolbar:(\w+),titleFor\((\w+)\)\{/.exec(js)
    ?? /firstVisible:\(\)=>\{.*?\},content:(\w+),toolbar:(\w+),titleFor\((\w+)\)\{/.exec(js);
  if (!shell) return null;
  const [, content, toolbar, titleArg] = shell;
  const routeFrom = `{content:${content},toolbar:${toolbar},titleFor(${titleArg}){`;
  const steps = [
    ['{id:"media",label:"Media"}', '{id:"media",label:"Media",perm:"media.view"}'],
    ['{id:"blocks",label:"Blocked"}', '{id:"blocks",label:"Blocked",perm:"blocks.manage"}'],
    ['{id:"discounts",label:"Discount tiers"},{id:"payment",label:"Payment rules"}', '{id:"discounts",label:"Discount tiers",perm:"settings.manage"},{id:"payment",label:"Payment rules",perm:"settings.manage"}'],
    ...(sidebar ? [[sidebar[0], sidebar[0].replace(`${list}.map(${sidebar[2]}=>${sidebar[1]}(`, `${list}.map(${sidebar[2]}=>({...${sidebar[2]},items:${sidebar[2]}.items.filter(__aaI=>__aaAllowed(${ident},__aaI))})).filter(${sidebar[2]}=>${sidebar[2]}.items.length).map(${sidebar[2]}=>${sidebar[1]}(`)]] : []),
    [BACKGROUND_NAV[0], BACKGROUND_NAV[1]],
    [routeFrom, `{isHidden:h=>{try{let f=${list}.flatMap(g=>g.items).find(g=>g.id===h);return!!f&&!__aaAllowed(${ident},f)}catch{return!1}},firstVisible:()=>{try{let f=${list}.flatMap(g=>g.items).find(g=>__aaAllowed(${ident},g));return f&&f.id}catch{return void 0}},content:${content},toolbar:${toolbar},titleFor(${titleArg}){`],
    [`var ${list}=[{group:"Catalogue"`, `function __aaAllowed(i,f){try{return!f.perm||!i||i.role==="admin"||!Array.isArray(i.v2perms)||i.v2perms.includes(f.perm)}catch{return!0}}var ${list}=[{group:"Catalogue"`],
  ];
  const optional = new Set([BACKGROUND_NAV[0]]);
  let out = js;
  for (const [from, to] of steps) {
    if (out.includes(to)) continue;                                  // already applied
    if (optional.has(from) && count(out, from) === 0) continue;      // an item this build of the site may not have
    if (count(out, from) !== 1) return null;                         // does not line up: apply nothing
    out = out.replace(from, () => to);
  }
  return out;
}

/** The {from,to} a patch means for THIS bundle (null when it does not apply to it). */
export function resolvePatch(p, js) {
  return p.find ? p.find(js) : { from: p.from, to: p.to };
}

export function patchConsoleJs(js) {
  let out = js.replace(/^\/\*console-fixes(?:-v1)?\*\//, "");
  for (const patch of PATCHES) {
    const p = resolvePatch(patch, out);
    if (!p) continue;                                       // not this bundle's shape: leave it alone
    if (out.includes(p.to)) continue;                       // already applied
    const n = count(out, p.from);
    // Never ambiguous: two matches would mean patching the wrong place. No match is allowed, so a console build
    // that already contains a fix natively is left alone (the browser tests still prove the behaviour).
    if (n > 1) throw new Error(`console patch "${patch.id}": expected at most 1 match, found ${n}`);
    if (n === 1) out = out.replace(p.from, () => p.to);
  }
  for (const [from, to] of LEGACY_NAV) if (out.includes(to)) out = out.replace(to, () => from);
  const gated = gateNav(out);
  if (gated) out = gated;
  // The new-order script is always the last block: replaced wholesale so an edited script reaches the bundle.
  const at = out.indexOf(NEW_ORDER_MARK);
  if (at >= 0) out = out.slice(0, at).replace(/\n$/, "");
  out += `\n${NEW_ORDER_MARK}\n${NEW_ORDER_SOURCE}\n${ABUSE_MARK}\n${ABUSE_SOURCE}`;
  return PATCH_MARK + out;
}
