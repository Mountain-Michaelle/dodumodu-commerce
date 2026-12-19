import { el, mount, clipped } from "../dom.js";
import { icon, iconButton } from "../icons.js";
import { attachCodeView } from "../codeView.js";
import { api, ApiError, qs } from "../api.js";
import {
  adminTable, adminPagination, adminField, fieldset, saveBar, readForm, applyFieldErrors, actionButtons, statusBadge,
  toast, toastError, openModal, errorState, adminImageUploader, adminImagePicker, imageBase, resultCount, listScaffold, confirmDialog, promptDialog, colourDialog,
} from "../ui.js";

// Blog. Articles are written here, stored in Neon, and published as static pages by the storefront build.
//
// What the operator sees is the WORKING COPY. "Publish" freezes it (server side) and asks for a site rebuild; until then the
// public page is unchanged. The server sanitises every save, so this editor is a convenience, never the security boundary:
// the article HTML shown back after a save is the server's cleaned version.
//
// The rich editor is a contenteditable field. Its HTML is never assigned raw: loaded content goes through `inertInto` (parsed in an
// inert document, unsafe elements and event/style attributes removed) before it enters the page.

const STATUS = { draft: ["unprocessed", "Draft"], published: ["active", "Published"], archived: ["inactive", "Archived"] };
const UNSAFE = "script,style,iframe,object,embed,link,meta,form,input,button,textarea,select,svg,math,base";

// Attributes that may stay on editor content. Inline style is re-applied with the CSSOM (the admin's CSP forbids style="" markup but not
// element.style), and the sanitiser on the server remains the real gate.
// A newline written as "\n" is copied into the minified bundle as a real line break (the asset check counts them), so build it instead.
const NL = String.fromCharCode(10);
const KEEP_ATTR = /^(href|src|alt|width|height|class|data-w|data-wm|data-al|data-blog-video|data-row|colspan|rowspan)$/;
function inertInto(target, html) {
  const doc = new DOMParser().parseFromString(`<body>${html || ""}</body>`, "text/html");
  for (const bad of doc.querySelectorAll(UNSAFE)) bad.remove();
  const frag = document.createDocumentFragment();
  while (doc.body.firstChild) frag.append(document.adoptNode(doc.body.firstChild));
  for (const node of frag.querySelectorAll("*")) {
    const css = node.getAttribute("style");
    for (const attr of [...node.attributes]) if (!KEEP_ATTR.test(attr.name)) node.removeAttribute(attr.name);
    if (css) node.style.cssText = css;
    if (node.hasAttribute("data-blog-video")) { node.setAttribute("contenteditable", "false"); node.textContent = `▶ Video (${node.getAttribute("data-blog-video")})`; node.classList.add("rte-video"); }
    if (node.tagName === "FIGURE" || node.hasAttribute("data-blog-video")) paintFigure(node);
    if (node.tagName === "IMG") node.setAttribute("draggable", "false");
  }
  target.textContent = "";
  target.append(frag);
}

/** The editor shows size and position with the CSSOM, the same hints the published page turns into responsive CSS. */
function paintFigure(node) {
  if (node.parentElement && node.parentElement.hasAttribute("data-row")) { // in a row the page shares the line equally; the sheet lays it out
    for (const k of ["width", "float", "margin"]) node.style[k] = "";
    return;
  }
  const w = node.getAttribute("data-w");
  const al = node.getAttribute("data-al");
  node.style.width = w || "";
  node.style.float = al === "left" || al === "right" ? al : "";
  node.style.margin = al === "center" ? "0 auto" : al === "left" ? "0 1rem .5rem 0" : al === "right" ? "0 0 .5rem 1rem" : "";
  node.style.maxWidth = "100%";
  const wm = node.getAttribute("data-wm");
  if (wm) node.style.setProperty("--wm", wm); else node.style.removeProperty("--wm");
}

// Designed styles are shown with constructed stylesheets (CSSOM): the admin allows no <style> markup, and this keeps the article's CSS out of the app.
let liveSheets = [];
function showStyles(css, scope) {
  clearStyles();
  if (!css || !("adoptedStyleSheets" in document) || typeof CSSStyleSheet === "undefined") return;
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css.replace(/\.prose\b/g, scope));
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    liveSheets.push(sheet);
  } catch { /* invalid CSS while typing: the server will tell what it kept */ }
}
function clearStyles() {
  if (liveSheets.length) document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => !liveSheets.includes(x));
  liveSheets = [];
}

/** "<style>..</style><p>..</p>" -> { css, body }: the editor keeps designed styles in their own box, never inside the page. */
function splitStyles(html) {
  const sheets = [];
  const body = String(html || "").replace(/<style[^>]*>([\s\S]*?)<\/style>/gi, (all, css) => { sheets.push(css.trim()); return ""; });
  return { css: sheets.filter(Boolean).join(NL), body };
}

/** A YouTube or Vimeo address -> "provider:id", else "". (The server validates again.) */
function videoKey(url) {
  const u = String(url || "").trim();
  let m = u.match(/^https:\/\/(?:www\.|m\.)?youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)([A-Za-z0-9_-]{11})/) || u.match(/^https:\/\/youtu\.be\/([A-Za-z0-9_-]{11})/);
  if (m) return `youtube:${m[1]}`;
  m = u.match(/^https:\/\/(?:player\.)?vimeo\.com\/(?:video\/)?(\d{5,12})/);
  return m ? `vimeo:${m[1]}` : "";
}

const csv = (value) => String(value || "").split(",").map((s) => s.trim()).filter(Boolean);

export function blogView({ shell, identity }) {
  let host;
  let ui;
  let groups = [];
  const state = { page: 1, pageSize: 20, search: "", status: "" };
  const can = (permission) => (identity?.permissions || []).includes(permission);

  async function loadGroups() {
    try { groups = (await api.get("/blog/groups")).categories || []; } catch { groups = []; }
  }

  async function load() {
    try {
      const data = await ui.load((signal) => api.get(`/blog${qs({
        page: state.page, pageSize: state.pageSize, search: state.search || undefined, status: state.status || undefined, sort: "updatedAt", order: "desc",
      })}`, signal), { pending: "Loading articles…" });
      if (data) render(data);
    } catch (err) { ui.results(errorState(err, load)); }
  }

  function render({ posts, page }) {
    ui.results(
      el("div", { class: "list-summary" }, resultCount({ page, noun: "article" })),
      adminTable({
        caption: "Articles",
        rows: posts || [],
        rowKey: (row) => row.id,
        onRowClick: (row) => openEditor(row.id),
        empty: (posts || []).length ? null : { title: "No articles yet", body: "Press “+ New article” to write the first one." },
        columns: [
          { label: "Title", render: ({ row }) => clipped(row.title || "(untitled)", { class: "strong" }) },
          { label: "Status", render: ({ row }) => statusBadge(STATUS[row.status]?.[0] || "inactive", STATUS[row.status]?.[1] || row.status) },
          { label: "Address", render: ({ row }) => el("span", { class: "muted", text: `/blog/${row.slug}/` }) },
          { label: "Home", render: ({ row }) => el("span", { class: "muted", text: row.featured ? `Featured #${row.featuredOrder}` : "" }) },
          { label: "Updated", render: ({ row }) => el("span", { class: "muted", text: String(row.updatedAt || "").slice(0, 10) }) },
          { label: "Actions", className: "col-actions", render: ({ row }) => actionButtons([{ label: "Edit", onSelect: () => openEditor(row.id) }]) },
        ],
      }),
      adminPagination({
        page, pageSizeOptions: [20, 50, 100],
        onPage: (n) => { state.page = n; load(); },
        onPageSize: (n) => { state.pageSize = n; state.page = 1; load(); },
      }));
  }

  async function createArticle() {
    const answer = await promptDialog({
      title: "New article", body: "Give it a working title. You can change the title and the address (slug) any time before publishing.", confirmLabel: "Create draft",
      fields: [{ name: "title", label: "Working title", required: true, placeholder: "e.g. How to layer skincare products" }],
    });
    if (!answer) return;
    try {
      const data = await api.post("/blog", { title: answer.title });
      toast("Draft created", "success");
      load();
      openEditor(data.post.id);
    } catch (err) { toastError(err); }
  }

  async function openEditor(id) {
    let data;
    try { data = await api.get(`/blog/${id}`); } catch (err) { toastError(err); return; }
    let post = data.post;
    const featuredMax = data.featuredMax || 5;
    const intents = data.intents || [];
    const body = el("div");
    const cleanups = [];
    const modal = openModal({ title: post.title || "Article", render: () => body, width: "wide" });
    const editorOverlay = body.closest(".overlay");
    const editorBox = body.closest(".modal");
    if (editorBox) editorBox.classList.add("is-editor");
    if (editorOverlay) editorOverlay.classList.add("is-editor");
    // Full screen editing: the editor window takes the whole screen (Esc leaves it, then Esc again closes the window as before).
    let full = false;
    const setFull = (on) => {
      full = on;
      const box = body.closest(".modal");
      if (box) box.classList.toggle("is-full", on);
      if (editorOverlay) editorOverlay.classList.toggle("is-full", on);
      fullButton.replaceChildren(icon(on ? "compress" : "expand"));
      fullButton.setAttribute("aria-pressed", String(on));
      fullButton.title = on ? "Leave full screen (Esc)" : "Full screen editor";
      fullButton.setAttribute("aria-label", fullButton.title);
      placeSoon();
    };
    if (editorOverlay) new MutationObserver((_, obs) => { if (!document.body.contains(editorOverlay)) { clearStyles(); cleanups.forEach((f) => f()); obs.disconnect(); } }).observe(document.body, { childList: true });

    let cover = post.coverR2Key ? { r2Key: post.coverR2Key, width: post.coverWidth, height: post.coverHeight, variants: post.coverVariants || [] } : null;
    let videos = (post.videos || []).map((v) => ({ ...v, url: v.url || (v.provider === "youtube" ? `https://www.youtube.com/watch?v=${v.videoId}` : `https://vimeo.com/${v.videoId}`) }));

    // ---- rich text ----
    const editor = el("div", { class: "rte prose", contenteditable: "true", role: "textbox", "aria-multiline": "true", "aria-label": "Article body" });
    const parts = splitStyles(post.bodyHtml);
    inertInto(editor, parts.body);
    const cssBox = el("textarea", { class: "input textarea rte-source", rows: 8, spellcheck: false, value: parts.css, "aria-label": "Custom styles", placeholder: ".card { background: #fdf2f0; padding: 16px; border-radius: 12px; }" });
    cssBox.value = parts.css;
    showStyles(parts.css, ".rte");
    cssBox.addEventListener("input", () => showStyles(cssBox.value, ".rte"));
    const source = el("textarea", { class: "input textarea rte-source", rows: 18, spellcheck: false, "aria-label": "Article HTML", placeholder: "<section class=\"card\"><h2>Your own HTML</h2><p style=\"color:#b4443a\">Write or paste HTML and CSS here. Switch to Design or Split to see it.</p></section>" });
    const live = el("div", { class: "rte-live prose blog-preview", "aria-label": "Designed result" });
    const splitBox = el("div", { class: "rte-split", hidden: true }, source, live);
    const codeView = attachCodeView(source); // CodeMirror, fetched the first time the code view opens; the textarea stays the source of truth
    let mode = "design"; // design | html | split. In html and split the textarea is the single source of truth.
    let sourceMode = false;
    // ---- safety: a picture or video is never lost by accident ----
    // Structural steps (move, remove, resize values) keep a snapshot so Ctrl+Z / the undo button can put things back. Anything else that
    // changes how many pictures or videos the article holds (a stray Backspace, a paragraph command over a picture) is undone on the spot.
    const history = [];
    const mediaCount = () => editor.querySelectorAll("figure, [data-blog-video], img").length;
    const snapshot = () => { history.push({ html: editor.innerHTML, css: cssBox.value }); if (history.length > 30) history.shift(); };
    const restore = (state) => { select(null); inertInto(editor, state.html); cssBox.value = state.css; showStyles(state.css, ".rte"); scheduleCheck(); };
    const undoStep = () => { const last = history.pop(); if (last) { restore(last); return true; } return false; };
    /** Runs one editing step; if it changed the number of pictures/videos it is rolled back. */
    const guarded = (step) => {
      const saved = { html: editor.innerHTML, css: cssBox.value };
      const before = mediaCount();
      try { step(); } catch (err) { restore(saved); toastError(err); return; }
      if (mediaCount() !== before) { restore(saved); toast("That would have removed or duplicated a picture or video, so it was undone. Use the picture's own tools (trash button) to remove one.", "info", 6000); }
    };
    const restoreCaret = () => { // color pickers and menus take focus: put the cursor back where the writer was
      editor.focus();
      const sel = window.getSelection();
      if (caret && editor.contains(caret.startContainer) && editor.contains(caret.endContainer)) { sel.removeAllRanges(); sel.addRange(caret.cloneRange()); }
    };
    // Every action leaves the writer's words selected, so the next action (bold, then size, then color…) works on the same text.
    // The selection is remembered as character positions, which survive the editor replacing nodes (font tags to spans, split paragraphs…).
    const charPos = (node, offset) => { const r = document.createRange(); r.selectNodeContents(editor); r.setEnd(node, offset); return r.toString().length; };
    const nodeAt = (pos, atEnd) => { // at a boundary the start goes into the next piece of text, the end stays in the previous one
      const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
      let n = walker.nextNode(); let left = pos; let last = null;
      while (n) { const len = n.nodeValue.length; if (atEnd ? left <= len : left < len) return [n, left]; left -= len; last = n; n = walker.nextNode(); }
      return last ? [last, last.nodeValue.length] : [editor, 0];
    };
    let keeping = 0;
    const keep = (fn) => {
      const sel = window.getSelection();
      const r = sel && sel.rangeCount && editor.contains(sel.anchorNode) && editor.contains(sel.focusNode) ? sel.getRangeAt(0) : null;
      const from = r ? charPos(r.startContainer, r.startOffset) : -1;
      const to = r ? charPos(r.endContainer, r.endOffset) : -1;
      keeping++;
      try { fn(); } finally { keeping--; }
      if (from < 0 || keeping) return;
      const a = nodeAt(from, from === to); const b = nodeAt(to, true);
      const range = document.createRange();
      range.setStart(a[0], a[1]); range.setEnd(b[0], b[1]);
      sel.removeAllRanges(); sel.addRange(range);
      caret = range.cloneRange();
    };
    // The browser writes style="..." attributes for commands like align; the admin's Content-Security-Policy ignores those, so each one is
    // re-applied through the style object (which it allows) and the same CSS stays visible.
    const reapplyStyles = () => { for (const n of editor.querySelectorAll("[style]")) { const c = n.getAttribute("style"); if (c && !n.style.length) { n.removeAttribute("style"); n.style.cssText = c; } } };
    // Alignment is set on the paragraphs themselves (style.textAlign), not with the browser's justify commands. Under the admin's security
    // rules the browser ignores the style text it writes, so it believes a justified paragraph is already left-aligned and does nothing:
    // the editor looked fixed but the saved text stayed justified. Stray text-align on inline pieces inside is removed too.
    const LEAF_BLOCKS = "p,h1,h2,h3,h4,h5,h6,li,blockquote,div";
    const blocksInSelection = () => {
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount) return [];
      const range = sel.getRangeAt(0);
      const hit = [];
      for (const b of editor.querySelectorAll(LEAF_BLOCKS)) {
        if (b.querySelector(LEAF_BLOCKS) || b.closest("figure,.video,.rte-media")) continue; // containers and picture/video frames are not text blocks
        if (range.intersectsNode(b)) hit.push(b);
      }
      if (!hit.length) { // text directly inside the editor (or inside a container with no block of its own)
        const node = range.startContainer.nodeType === 3 ? range.startContainer.parentNode : range.startContainer;
        const own = node.closest && node.closest(LEAF_BLOCKS);
        if (own && editor.contains(own)) hit.push(own);
      }
      return hit;
    };
    const alignText = (value) => {
      restoreCaret();
      keep(() => guarded(() => {
        for (const b of blocksInSelection()) {
          b.style.textAlign = value;
          for (const inner of b.querySelectorAll("[style*='text-align']")) { inner.style.removeProperty("text-align"); if (!inner.getAttribute("style")) inner.removeAttribute("style"); }
        }
      }));
      scheduleCheck(); refreshTools();
    };
    const alignOfSelection = () => {
      const [first] = blocksInSelection();
      if (!first) return "";
      const v = first.style.textAlign || getComputedStyle(first).textAlign;
      return v === "start" ? "left" : v === "end" ? "right" : v;
    };
    const ALIGN_COMMANDS = { justifyLeft: "left", justifyCenter: "center", justifyRight: "right", justifyFull: "justify" };
    const run = (cmd, arg) => { restoreCaret(); keep(() => guarded(() => document.execCommand(cmd, false, arg))); reapplyStyles(); scheduleCheck(); refreshTools(); };
    /** Wraps the selection in <span style="…">. The browser's own fontSize command marks the exact range (even across paragraphs);
     *  its <font> markers are then swapped for the span. Only styles the server's allow-list keeps are used. */
    const styleSelection = (css) => {
      restoreCaret();
      keep(() => {
        const prop = css.split(":")[0].trim();
        const sel = window.getSelection();
        if (sel && sel.rangeCount && sel.isCollapsed) { // nothing selected: what is typed next gets the style
          const span = document.createElement("span");
          span.setAttribute("style", css);
          span.textContent = "\u200b";
          sel.getRangeAt(0).insertNode(span);
          const r = document.createRange(); r.setStart(span.firstChild, 1); r.collapse(true);
          sel.removeAllRanges(); sel.addRange(r); caret = r.cloneRange();
          return;
        }
        // Own wrapper (not the browser's fontSize command, which behaves differently once styleWithCSS is on): every text piece inside the
        // selection gets the style. A piece that already sits alone in a span just has that one property changed, so values never pile up.
        const range = sel.getRangeAt(0);
        const [name, ...rest] = css.split(":"); const value = rest.join(":").trim();
        const walker = document.createTreeWalker(range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer.parentNode : range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
        const pieces = [];
        for (let n = walker.nextNode(); n; n = walker.nextNode()) if (range.intersectsNode(n) && n.nodeValue.length) pieces.push(n);
        if (!pieces.length && range.commonAncestorContainer.nodeType === 3) pieces.push(range.commonAncestorContainer);
        for (const node of pieces) {
          let t = node;
          if (t === range.endContainer && range.endOffset < t.nodeValue.length) t.splitText(range.endOffset);
          if (t === range.startContainer && range.startOffset > 0) t = t.splitText(range.startOffset);
          if (t.nodeValue === "" || (t === range.endContainer && range.endOffset === 0)) continue;
          const parent = t.parentNode;
          if (parent && parent !== editor && parent.tagName === "SPAN" && parent.childNodes.length === 1 && parent.hasAttribute("style")) { parent.style.setProperty(name.trim(), value); continue; }
          const span = document.createElement("span");
          span.style.setProperty(name.trim(), value);
          parent.insertBefore(span, t); span.appendChild(t);
        }
        for (const inner of editor.querySelectorAll("span[style]")) { // an enclosing span with the same property is overridden by the inner one; drop empties
          if (!inner.getAttribute("style")) inner.replaceWith(...inner.childNodes);
        }
        void prop;
      });
      scheduleCheck();
    };
    /** Word-style sizes in pixels: a list of common sizes, any number typed in, and A+ / A- stepping through the list. */
    const SIZES = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 64, 72];
    const SIZE_MIN = 6; const SIZE_MAX = 200;
    const currentSize = () => {
      const sel = window.getSelection();
      const n = sel && sel.anchorNode && editor.contains(sel.anchorNode) ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
      return n ? Math.round(parseFloat(getComputedStyle(n).fontSize) * 10) / 10 : 16;
    };
    const setSize = (px) => {
      const v = Math.round(Number(px) * 10) / 10;
      if (!isFinite(v) || v <= 0) { sizeInput.value = String(currentSize()); return; }
      const clamped = Math.min(SIZE_MAX, Math.max(SIZE_MIN, v));
      styleSelection(`font-size:${clamped}px`);
      sizeInput.value = String(clamped);
      refreshTools();
    };
    const stepSize = (dir) => {
      restoreCaret();
      const now = currentSize();
      const next = dir > 0 ? SIZES.find((x) => x > now + 0.01) : [...SIZES].reverse().find((x) => x < now - 0.01);
      setSize(next || (dir > 0 ? SIZE_MAX : SIZE_MIN));
    };
    const sizeInput = el("input", { class: "input rte-size", type: "text", inputmode: "decimal", value: "16", list: "rte-sizes", title: "Text size in pixels: pick one or type your own and press Enter", "aria-label": "Text size in pixels", autocomplete: "off" });
    const sizeList = el("datalist", { id: "rte-sizes" }, ...SIZES.map((x) => el("option", { value: String(x) })));
    sizeInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); restoreCaret(); setSize(sizeInput.value); }
      else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); stepSize(e.key === "ArrowUp" ? 1 : -1); }
      else if (e.key === "Escape") { e.stopPropagation(); restoreCaret(); }
    });
    sizeInput.addEventListener("change", () => { restoreCaret(); setSize(sizeInput.value); });
    /** Toggle a styled span: if the cursor is already inside one with this style, take it off, otherwise put it on. */
    const toggleStyle = (css, probe) => {
      restoreCaret();
      const sel = window.getSelection();
      const here = sel && sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      const existing = here && here.closest(`span[style*="${probe}"]`);
      if (existing && editor.contains(existing)) { keep(() => existing.replaceWith(...existing.childNodes)); scheduleCheck(); return; }
      styleSelection(css);
    };
    const useCss = () => document.execCommand("styleWithCSS", false, true);
    const toolStates = []; // [button, command]: pressed while the cursor is in text that has it
    const refreshTools = () => {
      for (const [b, cmd] of toolStates) { let on = false;
        if (ALIGN_COMMANDS[cmd]) on = alignOfSelection() === ALIGN_COMMANDS[cmd];
        else try { on = document.queryCommandState(cmd); } catch (e) { /* not supported */ } b.setAttribute("aria-pressed", String(on)); }
      if (document.activeElement !== sizeInput) sizeInput.value = String(currentSize());
    };
    const glyph = (content, title, fn, state) => {
      const b = el("button", { class: "button button-small rte-ib", type: "button", title, "aria-label": title, onmousedown: (e) => e.preventDefault(), onclick: fn }, content);
      if (state) { b.setAttribute("aria-pressed", "false"); toolStates.push([b, state]); }
      return b;
    };
    const ib = (name, title, fn, state) => {
      const b = iconButton(name, title, fn);
      b.addEventListener("mousedown", (e) => e.preventDefault()); // keep the text selection while the button is used
      if (state) { b.setAttribute("aria-pressed", "false"); toolStates.push([b, state]); }
      return b;
    };
    const group = (label, ...items) => el("span", { class: "rte-group", role: "group", "aria-label": label }, ...items);
    const colourTool = (title, glyphNode, apply, initial) => {
      // The app's own colour dialog (a code can be pasted into it); the browser's colour window cannot take a pasted code.
      let current = initial;
      const swatch = el("span", { class: "rte-swatch", "aria-hidden": "true" });
      swatch.style.backgroundColor = current;
      const button = el("button", { type: "button", class: "button button-small rte-ib rte-colour-wrap", title, "aria-label": title }, glyphNode, swatch);
      button.addEventListener("mousedown", (e) => e.preventDefault()); // keep the words selected while the dialog opens
      button.addEventListener("click", async () => {
        const chosen = await colourDialog({ title, value: current });
        if (!chosen) { restoreCaret(); return; }
        current = chosen;
        swatch.style.backgroundColor = chosen;
        restoreCaret();
        keep(() => { useCss(); apply(chosen); });
        scheduleCheck();
      });
      return button;
    };
    const picker = (title, options, onPick) => {
      const sel = el("select", { class: "select rte-pick", title, "aria-label": title }, ...options.map(([v, t]) => el("option", { value: v, text: t })));
      sel.addEventListener("change", () => { if (sel.value) onPick(sel.value); sel.value = ""; });
      return sel;
    };
    const modeButtons = {};
    const modes = el("span", { class: "rte-modes", role: "group", "aria-label": "View" },
      ...[["design", "design", "Design view (write visually)"], ["html", "code", "HTML view (write real HTML and CSS)"], ["split", "split", "Split view (HTML and the designed result side by side)"]]
        .map(([key, ic, label]) => (modeButtons[key] = iconButton(ic, label, () => setMode(key), { pressed: key === "design", cls: "rte-mode" }))));
    for (const k of ["html", "split"]) for (const ev of ["pointerenter", "focus"]) modeButtons[k].addEventListener(ev, () => codeView.warm(), { once: true, passive: true });
    const fullButton = iconButton("expand", "Full screen editor", () => setFull(!full), { pressed: false });
    const BLOCKS = [["", "Style"], ["p", "Paragraph"], ["h2", "Heading 2"], ["h3", "Heading 3"], ["h4", "Heading 4"], ["blockquote", "Quote"]];
    const toolbar = el("div", { class: "rte-bar", role: "toolbar", "aria-label": "Formatting" },
      group("View", modes, fullButton),
      group("Paragraph style", picker("Paragraph style", BLOCKS, (v) => run("formatBlock", v)),
        sizeInput, sizeList,
        glyph(el("span", { class: "rte-grow", text: "A+" }), "Bigger text (steps through the sizes)", () => stepSize(1)),
        glyph(el("span", { class: "rte-shrink", text: "A-" }), "Smaller text (steps through the sizes)", () => stepSize(-1))),
      group("Text style",
        glyph(el("b", { text: "B" }), "Bold (Ctrl+B)", () => run("bold"), "bold"),
        glyph(el("i", { text: "I" }), "Italic (Ctrl+I)", () => run("italic"), "italic"),
        glyph(el("u", { text: "U" }), "Underline (Ctrl+U)", () => run("underline"), "underline"),
        glyph(el("s", { text: "S" }), "Strikethrough", () => run("strikeThrough"), "strikeThrough"),
        glyph(el("span", { class: "rte-double", text: "S" }), "Double strikethrough", () => toggleStyle("text-decoration:line-through double", "line-through double")),
        glyph(el("span", { class: "rte-wavy", text: "U" }), "Wavy underline", () => toggleStyle("text-decoration:underline wavy", "underline wavy")),
        glyph(el("span", {}, "x", el("sup", { text: "2" })), "Superscript", () => run("superscript"), "superscript"),
        glyph(el("span", {}, "x", el("sub", { text: "2" })), "Subscript", () => run("subscript"), "subscript"),
        glyph(el("code", { text: "</>" }), "Inline code", () => toggleCode()),
        glyph(el("span", { class: "rte-small-caps", text: "Aa" }), "UPPERCASE", () => toggleStyle("text-transform:uppercase", "text-transform:uppercase"))),
      group("Color",
        colourTool("Text color", el("span", { class: "rte-a", text: "A" }), (v) => document.execCommand("foreColor", false, v), "#b4443a"),
        colourTool("Highlight color", el("span", { class: "rte-hl", text: "H" }), (v) => document.execCommand("hiliteColor", false, v), "#fff3c4")),
      group("Alignment",
        ib("align-left", "Align left", () => alignText("left"), "justifyLeft"), ib("align-center", "Center", () => alignText("center"), "justifyCenter"),
        ib("align-right", "Align right", () => alignText("right"), "justifyRight"), ib("align-justify", "Justify", () => alignText("justify"), "justifyFull")),
      group("Lists and blocks",
        ib("list-ul", "Bulleted list", () => run("insertUnorderedList"), "insertUnorderedList"), ib("list-ol", "Numbered list", () => run("insertOrderedList"), "insertOrderedList"),
        ib("quote", "Quote", () => run("formatBlock", "blockquote")), ib("rule", "Horizontal line", () => run("insertHorizontalRule"))),
      group("Links",
        ib("link", "Add link", async () => {
          const sel = window.getSelection();
          const range = sel && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
          const answer = await promptDialog({
            title: "Add a link", confirmLabel: "Add link",
            body: "Select the words first, then paste the address. Pages on this site can start with /.",
            fields: [{ name: "url", label: "Address", placeholder: "https://… or /products/…", required: true, pattern: /^(https?:\/\/|\/(?!\/)|mailto:|tel:|#)/i, patternMessage: "Use https://, mailto:, tel: or a page on this site starting with /" }],
          });
          if (!answer) return;
          editor.focus();
          if (range) { sel.removeAllRanges(); sel.addRange(range); }
          run("createLink", answer.url);
        }),
        ib("unlink", "Remove link", () => run("unlink"))),
      group("Clean up",
        ib("eraser", "Clear formatting", () => { restoreCaret(); keep(() => { run("removeFormat"); for (const sp of editor.querySelectorAll("span[style]")) if (window.getSelection().containsNode(sp, true)) sp.replaceWith(...sp.childNodes); }); }),
        ib("undo", "Undo", () => { if (!undoStep()) run("undo"); }), ib("redo", "Redo", () => run("redo"))));
    function toggleCode() {
      restoreCaret();
      const sel = window.getSelection();
      const here = sel && sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
      const existing = here && here.closest("code");
      if (existing && editor.contains(existing)) { keep(() => existing.replaceWith(...existing.childNodes)); scheduleCheck(); return; }
      if (sel && sel.rangeCount && !sel.isCollapsed) keep(() => { const c = document.createElement("code"); c.append(sel.getRangeAt(0).extractContents()); sel.getRangeAt(0).insertNode(c); scheduleCheck(); });
    }
    // What leaves the editor is the writer's content only: none of the editor's own helpers (selection class, drag flags, video placeholder text,
    // preview sizing) is saved. The size and position are stored as data-w / data-wm / data-al hints and become responsive CSS at publish.
    const serialize = () => {
      const clone = editor.cloneNode(true);
      for (const n of clone.querySelectorAll("figure, [data-blog-video], img")) {
        n.classList.remove("rte-picked", "rte-video");
        if (!n.getAttribute("class")) n.removeAttribute("class");
        n.removeAttribute("draggable");
        n.removeAttribute("contenteditable");
        if (n.tagName === "FIGURE" || n.hasAttribute("data-blog-video")) n.removeAttribute("style");
        if (n.hasAttribute("data-blog-video")) n.textContent = "";
      }
      return clone.innerHTML;
    };
    const withStyles = (css, body) => (css ? "<style>" + NL + css + NL + "</style>" + NL : "") + body;
    const fullHtml = () => {
      if (sourceMode) return source.value; // the textarea holds the whole article, <style> included
      return withStyles(cssBox.value.trim(), serialize());
    };

    // ---- Design / HTML / Split ----
    let liveTimer = 0;
    const renderLive = () => {
      const parts = splitStyles(source.value);
      inertInto(live, parts.body);
      cssBox.value = parts.css;
      showStyles(parts.css, ".rte-live");
    };
    function setMode(next) {
      if (next === mode) return;
      select(null);
      const wasSource = sourceMode;
      if (wasSource) codeView.leave();
      if (!wasSource && next !== "design") source.value = withStyles(cssBox.value.trim(), serialize());
      if (wasSource && next === "design") {
        const parts = splitStyles(source.value);
        inertInto(editor, parts.body);
        cssBox.value = parts.css;
        showStyles(parts.css, ".rte");
      }
      mode = next;
      sourceMode = next !== "design";
      for (const [key, b] of Object.entries(modeButtons)) b.setAttribute("aria-pressed", String(key === next));
      stage.hidden = sourceMode;
      splitBox.hidden = !sourceMode;
      splitBox.classList.toggle("is-split", next === "split");
      live.hidden = next !== "split";
      if (sourceMode) codeView.enter(!wasSource);
      if (next === "split") renderLive();
      else if (next === "html") clearStyles();
    }
    source.addEventListener("input", () => {
      if (mode !== "split") return;
      clearTimeout(liveTimer);
      liveTimer = setTimeout(renderLive, 250);
    });
    source.addEventListener("keydown", (e) => { // Tab indents instead of leaving the box
      if (e.key !== "Tab" || e.shiftKey) return;
      e.preventDefault();
      const { selectionStart: a, selectionEnd: b } = source;
      source.setRangeText("  ", a, b, "end");
      source.dispatchEvent(new Event("input"));
    });
    live.hidden = true;

    // ---- pictures and videos: inserted at the cursor, then handled like layers (select, drag the edges to resize, drag to move, align) ----
    let caret = null; // the last cursor position inside the article, so "insert image" lands where the writer was working
    const onSelectionChange = () => {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && editor.contains(sel.anchorNode)) { caret = sel.getRangeAt(0).cloneRange(); refreshTools(); }
    };
    cleanups.push(() => codeView.destroy());
    document.addEventListener("selectionchange", onSelectionChange);
    cleanups.push(() => document.removeEventListener("selectionchange", onSelectionChange));

    const insertBlock = (node) => {
      if (sourceMode) { source.value += node.outerHTML; return; }
      let ref = caret && editor.contains(caret.startContainer) ? caret.startContainer : null;
      while (ref && ref.parentNode !== editor) ref = ref.parentNode;
      if (ref) ref.after(node); else editor.append(node);
    };
    const insertImage = (media) => {
      if (!media) return;
      const fig = document.createElement("figure");
      const img = document.createElement("img");
      img.setAttribute("src", `${imageBase()}/${media.r2Key}`);
      img.setAttribute("alt", "");
      img.setAttribute("draggable", "false");
      if (media.width && media.height) { img.setAttribute("width", String(media.width)); img.setAttribute("height", String(media.height)); }
      fig.append(img);
      insertBlock(fig);
      if (!sourceMode) { select(fig, { focusAlt: true }); fig.scrollIntoView({ block: "nearest" }); }
      toast("Image added. Describe it (alt text), then drag its corners to resize or drag it to move it.", "success", 6000);
      scheduleCheck();
    };
    const imageBar = el("div", { class: "rte-images" },
      adminImageUploader({ label: "Upload & insert image", onUploaded: (media, dims) => insertImage({ ...media, width: dims?.width || media.width, height: dims?.height || media.height }) }),
      adminImagePicker({ label: "Insert uploaded image", title: "Choose the image to insert", max: 1, onSelect: ([m]) => insertImage(m) }),
      el("span", { class: "hint", text: "Inserted at your cursor. Click a picture to resize, move or align it." }));

    let picked = null;
    const inspector = el("div", { class: "rte-inspector", hidden: true });
    const tip = el("span", { class: "rte-tip", hidden: true });
    const dropLine = el("span", { class: "rte-drop", hidden: true });
    const dragTip = el("span", { class: "rte-drag-tip", hidden: true });
    const frame = el("div", { class: "rte-frame", hidden: true },
      ...["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((h) => el("span", { class: `rte-h rte-h-${h}`, dataset: { h } })),
      el("span", { class: "rte-grip", title: "Drag to move", "aria-label": "Move", text: "✥" }), tip);
    const stage = el("div", { class: "rte-stage" }, editor, dropLine, dragTip, frame);

    const targetOf = (node) => (node && node.closest ? node.closest("figure, [data-blog-video], img") : null);
    const asFigure = (node) => {
      if (node.tagName !== "IMG") return node;
      if (node.parentElement && node.parentElement.tagName === "FIGURE") return node.parentElement;
      const fig = document.createElement("figure");
      node.replaceWith(fig);
      fig.append(node);
      return fig;
    };

    /** The frame follows the picked element (resize handles at its corners and edges). */
    let placeRaf = 0;
    function place() {
      if (!picked || !picked.isConnected) { frame.hidden = true; return; }
      const s = stage.getBoundingClientRect();
      const r = picked.getBoundingClientRect();
      frame.hidden = false;
      frame.style.left = `${r.left - s.left}px`;
      frame.style.top = `${r.top - s.top}px`;
      frame.style.width = `${r.width}px`;
      frame.style.height = `${r.height}px`;
    }
    const placeSoon = () => { if (!placeRaf) placeRaf = requestAnimationFrame(() => { placeRaf = 0; place(); }); };
    window.addEventListener("resize", placeSoon);
    cleanups.push(() => window.removeEventListener("resize", placeSoon));
    editor.addEventListener("input", placeSoon);

    function select(node, opts = {}) {
      if (picked) { picked.classList.remove("rte-picked"); picked.removeAttribute("draggable"); }
      picked = node ? asFigure(node) : null;
      if (!picked) { inspector.hidden = true; frame.hidden = true; return; }
      picked.classList.add("rte-picked");
      paintInspector();
      place();
      if (opts.focusAlt) { const a = inspector.querySelector('[aria-label="Alt text"]'); if (a) a.focus(); }
    }

    // -- resize: drag any handle. Width is kept as a percentage of the column (so it scales with the page) and snaps to common fractions;
    //    hold Alt for free sizing. The picture's proportions never change.
    const SNAPS = [25, 33.3, 50, 66.7, 75, 100];
    /** A row needs two or more members: a lone picture goes back to being an ordinary block, an empty row disappears. */
    const tidyRows = () => {
      for (const row of editor.querySelectorAll("[data-row]")) {
        const members = [...row.children].filter((c) => c.matches("figure, [data-blog-video]"));
        if (members.length >= 2) continue;
        row.replaceWith(...row.childNodes);
        members.forEach(paintFigure);
      }
    };

    function startResize(e, handle) {
      e.preventDefault();
      if (picked.parentElement && picked.parentElement.hasAttribute("data-row")) return; // row members share the line equally
      const grab = e.target;
      grab.setPointerCapture(e.pointerId);
      const cs = window.getComputedStyle(editor);
      const avail = editor.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      const r0 = picked.getBoundingClientRect();
      const dirX = handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0;
      const dirY = handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0;
      const ratio = r0.width / Math.max(1, r0.height);
      const sx = e.clientX; const sy = e.clientY;
      let last = e; let raf = 0;
      const apply = () => {
        raf = 0;
        const dx = dirX * (last.clientX - sx);
        const dy = dirY * (last.clientY - sy) * ratio;
        const dw = dirX && dirY ? (dx + dy) / 2 : (dirX ? dx : dy);
        let pct = Math.max(48, Math.min(avail, r0.width + dw)) / avail * 100;
        if (!last.altKey) for (const snap of SNAPS) if (Math.abs(pct - snap) < 1.6) pct = snap;
        pct = Math.round(pct * 10) / 10;
        picked.setAttribute("data-w", `${pct}%`);
        paintFigure(picked);
        place();
        tip.hidden = false;
        tip.textContent = `${pct}%`;
      };
      const move = (ev) => { last = ev; if (!raf) raf = requestAnimationFrame(apply); };
      const up = () => {
        grab.removeEventListener("pointermove", move);
        grab.removeEventListener("pointerup", up);
        grab.removeEventListener("pointercancel", up);
        if (raf) cancelAnimationFrame(raf);
        apply();
        tip.hidden = true;
        paintInspector();
        scheduleCheck();
      };
      grab.addEventListener("pointermove", move);
      grab.addEventListener("pointerup", up);
      grab.addEventListener("pointercancel", up);
    }

    // -- move: drag the picture (mouse: anywhere on it; touch: the ✥ grip). A small copy of it follows the pointer; the original stays
    //    where it was, faded, until you let go. Where it will land is shown the way a word processor does it:
    //      * a blinking caret between two letters of a paragraph (the paragraph is split there)
    //      * a bar beside another picture (they become a row, side by side)
    //      * a line between blocks when you are not over any text
    //    Near the left or right edge of the column the text wraps around it. The window scrolls by itself near its top and bottom edge.
    const caretAt = (x, y) => {
      if (document.caretPositionFromPoint) { const p = document.caretPositionFromPoint(x, y); return p ? { node: p.offsetNode, offset: p.offset } : null; }
      if (document.caretRangeFromPoint) { const r = document.caretRangeFromPoint(x, y); return r ? { node: r.startContainer, offset: r.startOffset } : null; }
      return null;
    };
    const TEXT_BLOCK = "p, h2, h3, h4, blockquote";
    const scrollParentOf = (node) => {
      for (let n = node.parentElement; n && n !== document.body; n = n.parentElement) {
        if (/(auto|scroll)/.test(getComputedStyle(n).overflowY) && n.scrollHeight > n.clientHeight) return n;
      }
      return document.scrollingElement || document.documentElement;
    };
    // The part of the scroller the writer can actually see: the sticky tool bar covers the top of it, so content under the bar counts as off-screen.
    const visibleBox = (scroller) => {
      const win = scroller === document.scrollingElement || scroller === document.documentElement;
      const box = win ? { top: 0, bottom: window.innerHeight } : scroller.getBoundingClientRect();
      const bar = toolbar.getBoundingClientRect();
      const stuck = getComputedStyle(toolbar).position === "sticky" && bar.bottom > box.top && bar.top <= box.top + 4;
      return { top: stuck ? Math.max(box.top, bar.bottom) : box.top, bottom: box.bottom };
    };
    /** Splits a text block at the caret and puts the picture in between (at the very start or end it just goes before / after). */
    const insertAtCaret = (block, node, offset, fig) => {
      const before = document.createRange();
      before.setStart(block, 0);
      before.setEnd(node, offset);
      const at = before.toString().length;
      if (at <= 0) { block.before(fig); return; }
      if (at >= block.textContent.length) { block.after(fig); return; }
      const tail = document.createRange();
      tail.setStart(node, offset);
      tail.setEnd(block, block.childNodes.length);
      const rest = block.cloneNode(false);
      rest.removeAttribute("id");
      rest.append(tail.extractContents());
      block.after(rest);
      block.after(fig);
    };

    function startMove(e, viaBody) {
      e.preventDefault();
      const grab = viaBody ? picked : e.target;
      grab.setPointerCapture(e.pointerId);
      const sx = e.clientX; const sy = e.clientY;
      const source = picked.getBoundingClientRect();
      const scroller = scrollParentOf(editor);
      let last = e; let raf = 0; let active = !viaBody; let drop = null; let ghost = null;
      const lift = () => {
        active = true;
        editor.classList.add("rte-moving");
        picked.classList.add("rte-lifted");
        inspector.classList.add("is-away"); // the tools fade and let the pointer through, so text underneath can be targeted
        frame.classList.add("is-dragging"); // handles hidden, but the grip still holds the pointer when the drag began on it
        // a small copy that follows the pointer, anchored where it was grabbed (large pictures are shown reduced so they never cover the target)
        const scale = Math.min(1, 260 / Math.max(1, source.width));
        ghost = picked.cloneNode(true);
        ghost.classList.remove("rte-picked", "rte-lifted");
        ghost.removeAttribute("data-row");
        ghost.className += " rte-ghost";
        ghost.style.cssText = `width:${source.width * scale}px;height:${source.height * scale}px`;
        ghost.dataset.ox = String((sx - source.left) * scale);
        ghost.dataset.oy = String((sy - source.top) * scale);
        document.body.append(ghost);
      };
      const find = (x, y) => {
        const er = editor.getBoundingClientRect();
        const rel = (x - er.left) / Math.max(1, er.width);
        const zone = rel < 0.28 ? "left" : rel > 0.72 ? "right" : "keep";
        // 1. over another picture: side by side
        const stack = document.elementsFromPoint(x, y).filter((n) => editor.contains(n) && n !== editor && !picked.contains(n));
        const mate = stack.length ? targetOf(stack[0]) : null;
        if (mate && !picked.contains(mate) && mate !== picked) return { kind: "side", mate: asFigure(mate), after: x > mate.getBoundingClientRect().left + mate.getBoundingClientRect().width / 2 };
        // 2. over text: a caret position inside a paragraph
        const c = caretAt(x, y);
        if (c && c.node && editor.contains(c.node) && c.node !== editor && !picked.contains(c.node)) {
          const host = c.node.nodeType === 1 ? c.node : c.node.parentElement;
          const block = host && host.closest(TEXT_BLOCK);
          const inner = host && host.closest("li, td, th, figure, pre, [data-blog-video]");
          const nested = inner && editor.contains(inner) && block && (inner.contains(block) || block.contains(inner)); // inside a list item, cell or caption: not split
          if (block && editor.contains(block) && !nested) return { kind: "caret", block, node: c.node, offset: c.offset, zone };
        }
        // 3. otherwise between top-level blocks, nearest by height
        const list = [...editor.children].filter((b) => b !== picked);
        let ref = null; let beforeRef = true;
        for (const b of list) { const br = b.getBoundingClientRect(); if (y < br.top + br.height / 2) { ref = b; break; } }
        if (!ref && list.length) { ref = list[list.length - 1]; beforeRef = false; }
        return ref ? { kind: "block", ref, before: beforeRef, zone } : null;
      };
      const show = () => {
        const s = stage.getBoundingClientRect();
        dropLine.classList.remove("is-caret", "is-bar");
        dropLine.style.cssText = "";
        if (!drop) { dropLine.hidden = true; dragTip.hidden = true; return; }
        dropLine.hidden = false;
        dragTip.hidden = false;
        if (drop.kind === "side") {
          const r = drop.mate.getBoundingClientRect();
          dropLine.classList.add("is-bar");
          Object.assign(dropLine.style, { left: `${(drop.after ? r.right : r.left) - s.left - 2}px`, top: `${r.top - s.top}px`, height: `${r.height}px` });
          dragTip.textContent = "Side by side";
        } else if (drop.kind === "caret") {
          const range = document.createRange();
          range.setStart(drop.node, drop.offset);
          range.collapse(true);
          let r = range.getClientRects()[0];
          if (!r || !r.height) { const b = drop.block.getBoundingClientRect(); r = { left: b.left, top: b.top, height: 20 }; }
          dropLine.classList.add("is-caret");
          Object.assign(dropLine.style, { left: `${r.left - s.left - 1}px`, top: `${r.top - s.top}px`, height: `${r.height}px` });
          dragTip.textContent = drop.zone === "left" ? "Text wraps on the right" : drop.zone === "right" ? "Text wraps on the left" : "Drop here";
        } else {
          const er = editor.getBoundingClientRect();
          const rr = drop.ref.getBoundingClientRect();
          Object.assign(dropLine.style, { left: `${er.left - s.left}px`, width: `${er.width}px`, top: `${(drop.before ? rr.top : rr.bottom) - s.top - 1}px` });
          dragTip.textContent = drop.zone === "left" ? "Text wraps on the right" : drop.zone === "right" ? "Text wraps on the left" : "Between paragraphs";
        }
        // the label rides next to the pointer, inside the stage
        dragTip.style.cssText = `left:${last.clientX - s.left + 16}px;top:${last.clientY - s.top + 16}px`;
      };
      const tick = () => {
        raf = 0;
        if (!active) return;
        if (ghost) { ghost.style.left = `${last.clientX - Number(ghost.dataset.ox)}px`; ghost.style.top = `${last.clientY - Number(ghost.dataset.oy)}px`; }
        // the window scrolls while the pointer is near its top or bottom edge, so a long article can be crossed in one drag
        const box = visibleBox(scroller);
        const edge = 70;
        const dy = last.clientY < box.top + edge ? -Math.ceil((box.top + edge - last.clientY) / 4) : last.clientY > box.bottom - edge ? Math.ceil((last.clientY - (box.bottom - edge)) / 4) : 0;
        if (dy) scroller.scrollTop += dy;
        drop = find(last.clientX, last.clientY);
        show();
        raf = requestAnimationFrame(tick); // keeps going while held still near an edge
      };
      const move = (ev) => {
        last = ev;
        if (!active && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 5) { lift(); }
        if (active && !raf) raf = requestAnimationFrame(tick);
      };
      const finish = (commit) => {
        grab.removeEventListener("pointermove", move);
        grab.removeEventListener("pointerup", up);
        grab.removeEventListener("pointercancel", cancel);
        if (raf) cancelAnimationFrame(raf);
        if (ghost) ghost.remove();
        editor.classList.remove("rte-moving");
        picked.classList.remove("rte-lifted");
        frame.classList.remove("is-dragging");
        inspector.classList.remove("is-away");
        dropLine.hidden = true;
        dropLine.className = "rte-drop";
        dropLine.style.cssText = "";
        dragTip.hidden = true;
        dragTip.style.cssText = "";
        const sx2 = last.clientX; const sy2 = last.clientY;
        const stayedPut = sx2 >= source.left && sx2 <= source.right && sy2 >= source.top && sy2 <= source.bottom; // let go on itself: nothing to do
        document.removeEventListener("keydown", onKey, true);
        const keep = { html: editor.innerHTML, css: cssBox.value };
        if (commit && active && drop && !stayedPut) try {
          snapshot();
          const hint = (zone) => { if (zone === "left" || zone === "right") picked.setAttribute("data-al", zone); else if (["left", "right"].includes(picked.getAttribute("data-al"))) picked.removeAttribute("data-al"); };
          if (drop.kind === "side") {
            const mate = drop.mate;
            let row = mate.parentElement;
            if (!row.hasAttribute("data-row")) { row = document.createElement("div"); row.setAttribute("data-row", "1"); mate.before(row); row.append(mate); }
            if (drop.after) mate.after(picked); else mate.before(picked);
            for (const f of [picked, mate]) { f.removeAttribute("data-al"); f.removeAttribute("data-wm"); }
            tidyRows();
            [picked, mate].forEach(paintFigure);
          } else {
            if (drop.kind === "caret") insertAtCaret(drop.block, drop.node, drop.offset, picked);
            else if (drop.before) drop.ref.before(picked); else drop.ref.after(picked);
            hint(drop.zone);
            for (const empty of editor.querySelectorAll(TEXT_BLOCK)) if (!empty.textContent.trim() && !empty.querySelector("img, br, figure, [data-blog-video]") ) empty.remove();
            tidyRows();
            paintFigure(picked);
          }
          if (!editor.contains(picked)) throw new Error("The picture could not be placed there");
          scheduleCheck();
        } catch (err) {
          history.pop();
          restore(keep); // never leave the article without it: back exactly as it was
          toast("Could not drop it there, so it was put back. Try a spot between two lines.", "info", 5000);
          return;
        }
        place();
        paintInspector();
      };
      const onKey = (ev) => { if (ev.key === "Escape") { ev.stopImmediatePropagation(); ev.preventDefault(); finish(false); } };
      document.addEventListener("keydown", onKey, true);
      const up = () => finish(true);
      const cancel = () => finish(false);
      grab.addEventListener("pointermove", move);
      grab.addEventListener("pointerup", up);
      grab.addEventListener("pointercancel", cancel);
      if (!viaBody) lift();
    }

    frame.addEventListener("pointerdown", (e) => {
      if (!picked || e.button > 0) return;
      const h = e.target.dataset && e.target.dataset.h;
      if (h) startResize(e, h);
      else if (e.target.classList.contains("rte-grip")) startMove(e, false);
    });
    editor.addEventListener("pointerdown", (e) => {
      const t = targetOf(e.target);
      if (!t || !editor.contains(t)) { select(null); return; }
      select(t);
      if (e.pointerType === "mouse" && e.button === 0) startMove(e, true);
    });
    editor.addEventListener("dragstart", (e) => { if (targetOf(e.target)) e.preventDefault(); }); // our own drag replaces the browser's
    // Selecting text with the mouse: while the button is held and the pointer is near (or past) the top or bottom of what is visible,
    // the page scrolls and the selection keeps growing. The browser alone stops at the edge of the tool bar or the frame.
    editor.addEventListener("mousedown", (e) => {
      if (e.button !== 0 || e.defaultPrevented) return;
      const scroller = scrollParentOf(editor);
      let x = e.clientX; let y = e.clientY; let raf = 0;
      const step = () => {
        raf = 0;
        const v = visibleBox(scroller);
        const edge = 36;
        const dy = y < v.top + edge ? -Math.ceil((v.top + edge - y) / 3) : y > v.bottom - edge ? Math.ceil((y - (v.bottom - edge)) / 3) : 0;
        if (!dy) return;
        scroller.scrollTop += dy;
        const c = caretAt(x, Math.min(Math.max(y, v.top + 2), v.bottom - 2));
        const sel = window.getSelection();
        if (c && c.node && editor.contains(c.node) && sel && sel.rangeCount && sel.extend) sel.extend(c.node, c.offset);
        raf = requestAnimationFrame(step); // keeps going while the pointer is held still at the edge
      };
      const stop = () => {
        document.removeEventListener("mousemove", move, true);
        document.removeEventListener("mouseup", stop, true);
        window.removeEventListener("blur", stop);
        if (raf) cancelAnimationFrame(raf);
      };
      const move = (ev) => { if (!(ev.buttons & 1)) { stop(); return; } x = ev.clientX; y = ev.clientY; if (!raf) raf = requestAnimationFrame(step); };
      document.addEventListener("mousemove", move, true);
      document.addEventListener("mouseup", stop, true);
      window.addEventListener("blur", stop);
    });
    // Leaving the picture: Esc, a click anywhere that is not the picture, its handles or its tools, or the × on the tools. Esc goes
    // picture first, then full screen, then (as always) the window itself.
    const onEscape = (e) => {
      if (e.key !== "Escape" || document.querySelector(".dialog")) return;
      if (editorOverlay && editorOverlay !== [...document.querySelectorAll(".overlay")].pop()) return;
      if (picked) { select(null); e.stopImmediatePropagation(); e.preventDefault(); }
      else if (full) { setFull(false); e.stopImmediatePropagation(); e.preventDefault(); }
    };
    const onOutsidePress = (e) => {
      if (!picked || !(e.target instanceof Element)) return;
      if (editorOverlay && !editorOverlay.contains(e.target)) return; // another window (image library, dialogs) is not "outside"
      if (e.target.closest(".rte-frame, .rte-inspector, figure, [data-blog-video]")) return;
      select(null);
    };
    document.addEventListener("keydown", onEscape, true);
    document.addEventListener("pointerdown", onOutsidePress, true);
    cleanups.push(() => { document.removeEventListener("keydown", onEscape, true); document.removeEventListener("pointerdown", onOutsidePress, true); });
    // pasted HTML SOURCE (copied from a file or an AI answer) means markup: show it designed, not as code
    editor.addEventListener("paste", (e) => {
      const cd = e.clipboardData;
      if (!cd || cd.getData("text/html")) return;
      const text = cd.getData("text/plain");
      const tags = (text.match(/<\/?(?:p|div|h[1-6]|section|article|aside|ul|ol|li|table|figure|img|style|span|a|strong|em|blockquote)\b/gi) || []).length;
      if (tags < 2) return;
      e.preventDefault();
      const split = splitStyles(text);
      if (split.css) { cssBox.value = (cssBox.value ? cssBox.value + NL : "") + split.css; showStyles(cssBox.value, ".rte"); }
      const tmp = document.createElement("div");
      inertInto(tmp, split.body);
      document.execCommand("insertHTML", false, tmp.innerHTML);
      scheduleCheck();
    });

    /** The one deliberate way to delete a picture or video (the trash button, or Delete while it is selected). It can be undone. */
    function removePicked() {
      if (!picked) return;
      snapshot();
      const gone = picked;
      select(null);
      gone.remove();
      tidyRows();
      scheduleCheck();
      toast("Removed. Press Ctrl+Z (or the undo button) to bring it back.", "info", 5000);
    }
    // Typing, Backspace, Delete, cut or paste that would swallow a picture or video is refused: they are only removed on purpose.
    let warnedKeys = 0;
    editor.addEventListener("beforeinput", (e) => {
      const kind = e.inputType || "";
      const sel = window.getSelection();
      const deleting = kind.startsWith("delete");
      const replacing = kind.startsWith("insert") && sel && !sel.isCollapsed;
      if (!deleting && !replacing) return;
      let ranges = [];
      if (deleting && e.getTargetRanges) ranges = e.getTargetRanges();
      if (!ranges.length && sel && sel.rangeCount) ranges = [sel.getRangeAt(0)];
      const media = editor.querySelectorAll("figure, [data-blog-video], [data-row], img");
      for (const r of ranges) {
        const rg = document.createRange();
        rg.setStart(r.startContainer, r.startOffset);
        rg.setEnd(r.endContainer, r.endOffset);
        for (const m of media) {
          if (rg.intersectsNode(m)) {
            e.preventDefault();
            if (Date.now() - warnedKeys > 4000) { warnedKeys = Date.now(); toast("Pictures and videos are removed with the trash button on their tools, not by typing over them.", "info", 5000); }
            return;
          }
        }
      }
    });
    editor.addEventListener("keydown", (e) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && !e.shiftKey && e.key.toLowerCase() === "z" && history.length) { e.preventDefault(); undoStep(); return; }
      if (picked && (e.key === "Delete" || e.key === "Backspace") && !(e.target instanceof Element && e.target.closest("input, textarea, select"))) { e.preventDefault(); removePicked(); }
    });
    inspector.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) { e.preventDefault(); const apply = inspector.querySelector(".rte-apply"); if (apply) apply.click(); } });

    // -- exact values, alignment buttons and caption (the frame does the rest by hand)
    function paintInspector() {
      const fig = picked;
      if (!fig) return;
      const isVideo = fig.hasAttribute("data-blog-video");
      const img = fig.querySelector("img");
      const cur = (fig.getAttribute("data-w") || "").match(/^(\d+(?:\.\d+)?)(%|px)$/);
      const wNum = el("input", { class: "input", type: "number", min: 1, max: 2000, step: "any", value: cur ? cur[1] : "", placeholder: "auto", "aria-label": "Width on large screens" });
      const wUnit = el("select", { class: "select", "aria-label": "Width unit" }, el("option", { value: "%", text: "%" }), el("option", { value: "px", text: "px" }));
      wUnit.value = cur ? cur[2] : "%";
      const mCur = (fig.getAttribute("data-wm") || "").match(/^(\d+(?:\.\d+)?)%$/);
      const mNum = el("input", { class: "input", type: "number", min: 10, max: 100, step: 5, value: mCur ? mCur[1] : "", placeholder: "100", "aria-label": "Width on phones (%)" });
      const alt = img ? el("input", { class: "input", type: "text", value: img.getAttribute("alt") || "", maxlength: 300, "aria-label": "Alt text", placeholder: "Describe the picture (required to publish)" }) : null;
      const capNode = fig.querySelector("figcaption");
      const cap = isVideo ? null : el("input", { class: "input", type: "text", value: capNode ? capNode.textContent : "", maxlength: 300, "aria-label": "Caption", placeholder: "Caption (optional)" });
      const apply = () => {
        const n = Number(wNum.value);
        const pct = wUnit.value === "%";
        if (n > 0 && n <= (pct ? 100 : 2000)) fig.setAttribute("data-w", `${n}${wUnit.value}`); else fig.removeAttribute("data-w");
        const m = Number(mNum.value);
        if (m >= 10 && m <= 100) fig.setAttribute("data-wm", `${m}%`); else fig.removeAttribute("data-wm");
        if (img && alt) img.setAttribute("alt", alt.value.trim());
        if (cap) {
          const text = cap.value.trim();
          let node = fig.querySelector("figcaption");
          if (text && !node) { node = document.createElement("figcaption"); fig.append(node); }
          if (node) { if (text) node.textContent = text; else node.remove(); }
        }
        snapshot();
        paintFigure(fig);
        scheduleCheck();
        select(null); // applied: the frame and tools go away
      };
      const setAlign = (value) => {
        if (value) fig.setAttribute("data-al", value); else fig.removeAttribute("data-al");
        if (value === "full") fig.setAttribute("data-w", "100%");
        paintFigure(fig);
        place();
        paintInspector();
        scheduleCheck();
      };
      const move = (dir) => {
        const sib = dir < 0 ? fig.previousElementSibling : fig.nextElementSibling;
        if (!sib) return;
        if (dir < 0) sib.before(fig); else sib.after(fig);
        place();
        scheduleCheck();
      };
      const al = fig.getAttribute("data-al") || "";
      const aligns = [["", "pos-inline", "In line: its own line, natural width"], ["left", "pos-left", "Left: text wraps on the right"], ["center", "pos-center", "Centered"], ["right", "pos-right", "Right: text wraps on the left"], ["full", "pos-full", "Full column width"]];
      const inRow = !!(fig.parentElement && fig.parentElement.hasAttribute("data-row"));
      mount(inspector,
        el("div", { class: "rte-inspector-head" },
          el("strong", { text: isVideo ? "Video" : "Image" }),
          el("span", { class: "rte-inspector-actions" },
            iconButton("up", "Move up one block", () => move(-1)), iconButton("down", "Move down one block", () => move(1)),
            iconButton("trash", `Remove this ${isVideo ? "video" : "image"} from the article`, () => removePicked(), { cls: "button-danger" }),
            iconButton("close", "Close these tools (Esc)", () => select(null)))),
        inRow ? el("p", { class: "hint", text: "In a row: the pictures share the line and wrap on small screens. Drag it out of the row to position it on its own." }) :
          el("div", { class: "rte-inspector-row", role: "group", "aria-label": "Position" },
            ...aligns.map(([v, ic, title]) => iconButton(ic, title, () => setAlign(v), { pressed: al === v, cls: al === v ? "rte-on" : "" })),
            iconButton("reset", "Back to natural size", () => { fig.removeAttribute("data-w"); fig.removeAttribute("data-wm"); paintFigure(fig); place(); paintInspector(); scheduleCheck(); })),
        el("div", { class: "rte-inspector-row" },
          alt ? el("label", { class: "rte-grow" }, el("span", { class: "field-label", text: "Alt text" }), alt) : null,
          cap ? el("label", { class: "rte-grow" }, el("span", { class: "field-label", text: "Caption" }), cap) : null),
        inRow ? null : el("div", { class: "rte-inspector-row" },
          el("label", {}, el("span", { class: "field-label", text: "Width (large screens)" }), el("span", { class: "rte-inline" }, wNum, wUnit)),
          el("label", {}, el("span", { class: "field-label", text: "Width on phones" }), el("span", { class: "rte-inline" }, mNum, el("span", { text: "%" }))),
          el("button", { class: "button button-small button-primary rte-apply", type: "button", text: "Apply", onclick: apply })),
        el("p", { class: "hint", text: "Drag the corners to resize · drag the picture anywhere in the text (a caret shows where it lands) · edges wrap text · drop on another picture for a row · Esc closes." }));
      inspector.hidden = false;
    }

    // ---- cover ----
    const coverBox = el("div", { class: "field-row" });
    const paintCover = () => mount(coverBox,
      el("div", { class: "uploader-row" },
        cover ? el("div", { class: "image-preview" }, el("img", { class: "picker-thumb", src: `${imageBase()}/${cover.r2Key}`, alt: "", loading: "lazy" })) : el("span", { class: "muted", text: "No cover image" }),
        adminImageUploader({ label: cover ? "Change cover" : "Upload cover", onUploaded: (m, d) => { cover = { r2Key: m.r2Key, width: d?.width || m.width || null, height: d?.height || m.height || null, variants: [] }; paintCover(); scheduleCheck(); } }),
        adminImagePicker({ label: "Reuse uploaded", title: "Choose the cover image", max: 1, onSelect: ([m]) => { if (m) { cover = { r2Key: m.r2Key, width: m.width || null, height: m.height || null, variants: [] }; paintCover(); scheduleCheck(); } } }),
        cover ? el("button", { class: "button button-small", type: "button", text: "Remove", onclick: () => { cover = null; paintCover(); scheduleCheck(); } }) : null));
    paintCover();

    // ---- videos (YouTube / Vimeo links only; shown as our own thumbnail that links out, no third-party script) ----
    const videoBox = el("div", { class: "video-list" });
    const paintVideos = () => mount(videoBox,
      ...videos.map((v, i) => el("div", { class: "video-row" },
        el("input", { class: "input", type: "url", placeholder: "YouTube or Vimeo address", value: v.url || "", oninput: (e) => { v.url = e.target.value; } }),
        el("input", { class: "input", type: "text", placeholder: "Title", value: v.title || "", oninput: (e) => { v.title = e.target.value; } }),
        el("input", { class: "input", type: "text", placeholder: "Thumbnail description (alt)", value: v.thumbAlt || "", oninput: (e) => { v.thumbAlt = e.target.value; } }),
        el("div", { class: "uploader-row" },
          v.thumbKey ? el("img", { class: "picker-thumb", src: `${imageBase()}/${v.thumbKey}`, alt: "", loading: "lazy" }) : el("span", { class: "muted", text: "No thumbnail" }),
          adminImageUploader({ label: "Thumbnail", onUploaded: (m, d) => { v.thumbKey = m.r2Key; v.thumbWidth = d?.width || m.width || null; v.thumbHeight = d?.height || m.height || null; paintVideos(); } }),
          el("button", { class: "button button-small", type: "button", text: "Insert in article", onclick: () => {
            const key = videoKey(v.url);
            if (!key) { toast("Use a YouTube or Vimeo address first", "error"); return; }
            if (!v.thumbKey) { toast("Add a thumbnail first: the article shows it, linking to the video", "error"); return; }
            const marker = document.createElement("div");
            marker.setAttribute("data-blog-video", key);
            marker.setAttribute("contenteditable", "false");
            marker.className = "rte-video";
            marker.textContent = `▶ Video (${key})`;
            if (sourceMode) source.value += `<div data-blog-video="${key}"></div>`; else editor.append(marker);
            toast("Video added at the end of the article. Drag it where you want it.", "success");
            scheduleCheck();
          } }),
          el("button", { class: "button button-small", type: "button", text: "Remove video", onclick: () => { videos.splice(i, 1); paintVideos(); } })))),
      videos.length < 10 ? el("button", { class: "button button-small", type: "button", text: "+ Add video", onclick: () => { videos.push({ url: "", title: "", thumbAlt: "" }); paintVideos(); } }) : null);
    paintVideos();

    // ---- SEO checklist: advice from the server (one source of truth), never a score ----
    const checkBox = el("div", { class: "seo-checks", "aria-live": "polite" });
    let timer = null;
    let seq = 0;
    function scheduleCheck() { clearTimeout(timer); timer = setTimeout(runCheck, 900); }
    async function runCheck() {
      const mine = ++seq;
      try {
        const res = await api.post("/blog/seo-check", { ...collect(), id: post.id });
        if (mine !== seq) return;
        const groupsMap = {};
        for (const c of res.checks || []) (groupsMap[c.group] = groupsMap[c.group] || []).push(c);
        mount(checkBox,
          el("p", { class: "hint", text: res.gatesOn ? "Items tagged “Required to publish” must be fixed before the article can go live (an admin can override one with a written reason). The rest is advice, never a score." : "Advice for readers and search engines. Nothing here is a score, and writing naturally beats hitting every tick." }),
          ...Object.entries(groupsMap).map(([group, list]) => el("div", { class: "seo-group" },
            el("h4", { text: group }),
            el("ul", {}, ...list.map((c) => el("li", { class: `seo-${c.status}` },
              el("strong", { text: ({ pass: "✓ ", warn: "! ", fail: "✕ ", info: "i " })[c.status] + c.label }),
              c.required && res.gatesOn && c.status !== "pass" && c.status !== "info" ? el("span", { class: "badge badge-warn", text: " Required to publish" }) : null,
              c.detail ? el("span", { class: "muted", text: ` — ${c.detail}` }) : null))))));
      } catch { /* advice only: a failed check must never get in the way of writing */ }
    }

    // ---- form ----
    const form = el("form", { class: "form", onsubmit: (e) => e.preventDefault() },
      post.live ? el("p", { class: "hint" }, `Live at ${post.livePath}. `, post.hasUnpublishedChanges ? "You have changes that are not published yet." : "No unpublished changes.") : null,
      fieldset({ legend: "Article", columns: 1, fields: [
        adminField({ name: "title", label: "Title", value: post.title }),
        adminField({ name: "slug", label: "Address (slug)", value: post.slug, hint: post.live ? "Changing a live article’s address keeps the old one redirecting to the new one." : "Lower-case words and hyphens." }),
        adminField({ name: "excerpt", label: "Summary (shown on cards and as the opening line)", type: "textarea", rows: 3, value: post.excerpt }),
      ] }),
      el("div", { class: "field" }, el("span", { class: "field-label", text: "Body" }), toolbar, stage, splitBox, inspector, imageBar,
        el("p", { class: "field-error", dataset: { errorFor: "bodyHtml" } })),
      el("details", { class: "seo-panel" }, el("summary", { text: "Design (custom styles)" }),
        el("p", { class: "hint", text: "Optional. Paste CSS for blocks you design in the HTML view (give them a class). Only safe layout and color properties are kept; images from other sites, positioning and anything wider than the page are removed." }), cssBox),
      fieldset({ legend: "Cover image", columns: 1, fields: [coverBox, adminField({ name: "coverAlt", label: "Cover description (alt text)", value: post.coverAlt })] }),
      fieldset({ legend: "Videos", columns: 1, fields: [videoBox] }),
      fieldset({ legend: "Organise", columns: 2, fields: [
        adminField({ name: "categoryId", label: "Category", type: "select", value: post.categoryId ?? "", options: [{ value: "", label: "— none —" }, ...groups.map((g) => ({ value: g.id, label: g.name }))] }),
        adminField({ name: "newCategory", label: "…or a new category", value: "", placeholder: "e.g. Skincare tips" }),
        adminField({ name: "tags", label: "Tags (comma separated)", value: (post.tags || []).join(", ") }),
        adminField({ name: "authorName", label: "Author", value: post.authorName }),
        adminField({ name: "authorRole", label: "Author role", value: post.authorRole }),
      ] }),
      fieldset({ legend: "Search intent", columns: 2, fields: [
        adminField({ name: "searchIntent", label: "What is the reader trying to do?", type: "select", value: post.searchIntent || "", options: [{ value: "", label: "— choose —" }, ...intents.map((i) => ({ value: i, label: i }))] }),
        adminField({ name: "focusQuery", label: "Main search phrase", value: post.focusQuery, hint: "One natural phrase a person would type. Use it where it fits, not everywhere." }),
        adminField({ name: "relatedTerms", label: "Related phrases (comma separated)", value: (post.relatedTerms || []).join(", ") }),
      ] }),
      fieldset({ legend: "Products", columns: 2, fields: [
        adminField({ name: "relatedProducts", label: "Related products (slugs, comma separated)", value: (post.relatedProducts || []).join(", ") }),
        adminField({ name: "ctaProductSlug", label: "Call-to-action product (slug)", value: post.ctaProductSlug }),
        adminField({ name: "ctaText", label: "Call-to-action text", value: post.ctaText }),
      ] }),
      fieldset({ legend: "Search appearance", columns: 1, fields: [
        adminField({ name: "seoTitle", label: "SEO title (about 50–60 characters, unique)", value: post.seoTitle }),
        adminField({ name: "seoDescription", label: "SEO description (about 120–160 characters, unique)", type: "textarea", rows: 2, value: post.seoDescription }),
        adminField({ name: "canonicalUrl", label: "Canonical address (only if the original lives elsewhere)", value: post.canonicalUrl, placeholder: "https://…" }),
        adminField({ name: "indexable", label: "Let search engines index this article", type: "checkbox", value: post.indexable !== false }),
      ] }),
      fieldset({ legend: "Homepage", columns: 2, fields: [
        adminField({ name: "featured", label: `Feature on the homepage (up to ${featuredMax})`, type: "checkbox", value: post.featured }),
        adminField({ name: "featuredOrder", label: "Order (smaller first)", type: "number", value: post.featuredOrder ?? 0, min: 0, step: 1 }),
      ] }),
      el("details", { class: "seo-panel", open: true }, el("summary", { text: "Search checklist" }), checkBox));
    form.addEventListener("input", scheduleCheck);

    function collect() {
      const v = readForm(form);
      return {
        slug: v.slug || "", title: v.title || "", excerpt: v.excerpt || "", bodyHtml: fullHtml(),
        categoryId: v.categoryId ? Number(v.categoryId) : null, tags: csv(v.tags),
        authorName: v.authorName || "", authorRole: v.authorRole || "", searchIntent: v.searchIntent || "", focusQuery: v.focusQuery || "", relatedTerms: csv(v.relatedTerms),
        cover: cover ? { r2Key: cover.r2Key, width: cover.width || null, height: cover.height || null, variants: cover.variants || [] } : null, coverAlt: v.coverAlt || "",
        videos: videos.filter((x) => (x.url || "").trim()).map((x) => ({ url: x.url, title: x.title || "", thumbKey: x.thumbKey || "", thumbAlt: x.thumbAlt || "", thumbWidth: x.thumbWidth || null, thumbHeight: x.thumbHeight || null, description: x.description || "" })),
        relatedProducts: csv(v.relatedProducts), ctaProductSlug: v.ctaProductSlug || "", ctaText: v.ctaText || "",
        seoTitle: v.seoTitle || "", seoDescription: v.seoDescription || "", canonicalUrl: v.canonicalUrl || "",
        indexable: Boolean(v.indexable), featured: Boolean(v.featured), featuredOrder: Number(v.featuredOrder) || 0,
      };
    }

    async function save() {
      try {
        const nc = (readForm(form).newCategory || "").trim();
        let payload = collect();
        if (nc) {
          const made = await api.post("/blog/groups", { name: nc });
          payload.categoryId = made.category.id;
          await loadGroups();
        }
        const res = await api.put(`/blog/${post.id}`, { ...payload, expectedUpdatedAt: post.updatedAt ? new Date(post.updatedAt).toISOString() : undefined });
        post = res.post;
        const kept = splitStyles(post.bodyHtml); // what the server kept, not what was typed
        select(null);
        inertInto(editor, kept.body);
        cssBox.value = kept.css;
        showStyles(kept.css, sourceMode ? ".rte-live" : ".rte");
        if (sourceMode) { source.value = withStyles(kept.css, kept.body); if (mode === "split") renderLive(); }
        applyFieldErrors(form, {});
        toast(res.warnings && res.warnings.length ? `Saved. ${res.warnings.slice(0, 3).join(" ")}` : "Saved", "success", res.warnings && res.warnings.length ? 9000 : undefined);
        load();
        runCheck();
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.isValidation && err.fields) applyFieldErrors(form, err.fields);
        toastError(err);
        return false;
      }
    }

    async function lifecycle(action, label, extra = {}, overrides = null) {
      if (!overrides && extra.confirm && !(await confirmDialog({ title: label, body: extra.confirm, confirmLabel: label, danger: Boolean(extra.danger) }))) return;
      if (!overrides && action !== "restore" && action !== "unpublish" && action !== "archive" && !(await save())) return;
      try {
        const res = await api.post(`/blog/${post.id}/${action}`, overrides ? { overrides } : {});
        post = res.post;
        const failed = res.build && res.build.dispatched === false;
        toast(failed ? `${label}: done, but the site rebuild could not be started. Use “Retry rebuild”.` : (res.changed === false ? "Nothing changed since the last publish" : `${label}: done. The site rebuilds in a few minutes.`), failed ? "error" : "success", 7000);
        modal.close();
        load();
      } catch (err) {
        if (err instanceof ApiError && err.fields) {
          const ids = Array.isArray(err.fields._gateIds) ? err.fields._gateIds : [];
          const reasons = Object.entries(err.fields).filter(([k]) => k.charAt(0) !== "_").map(([, v]) => v).flat();
          toast(`${err.message}${reasons.length ? ": " + reasons.join("; ") : ""}`, "error", 12000);
          // Admins may publish past a rule with a written reason (kept in the log); everyone else is told who can.
          if (ids.length && action === "publish" && (identity?.role === "admin" || identity?.role === undefined)) {
            const answer = await promptDialog({
              title: "Publish anyway?", confirmLabel: "Publish with this reason",
              body: `Rules not met: ${ids.join(", ")}. Only do this when the rule genuinely does not apply to this article. The reason is recorded.`,
              fields: [{ name: "reason", label: "Why does this not apply?", multiline: true, required: true, validate: (v) => (v.length < 20 ? "Write at least 20 characters." : "") }],
            });
            if (answer && answer.reason) {
              const o = {};
              for (const id of ids) o[id] = answer.reason;
              return lifecycle(action, label, extra, o);
            }
          } else if (ids.length) toast("Ask an admin to review: only they can publish past a required rule.", "error", 8000);
        } else toastError(err);
      }
    }

    async function preview() {
      if (!(await save())) return;
      const box = el("article", { class: "prose blog-preview" });
      const inner = el("div", {},
        el("p", { class: "hint", text: "How the body reads. The public page uses the site’s own design and is only updated when you publish." }),
        el("span", { class: "rte-modes", role: "group", "aria-label": "Screen size" },
          ...[["desktop", "Desktop width", false], ["phone", "Phone width", true]].map(([ic, label, phone]) => iconButton(ic, label, (e) => {
            box.classList.toggle("is-phone", phone);
            for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
          }, { pressed: !phone, cls: "rte-mode" }))),
        post.coverR2Key ? el("img", { class: "blog-preview-cover", src: `${imageBase()}/${post.coverR2Key}`, alt: post.coverAlt || "" }) : null,
        el("h2", { text: post.title }), el("p", { class: "muted", text: post.excerpt }), box);
      const kept = splitStyles(post.bodyHtml);
      inertInto(box, kept.body);
      const view = openModal({ title: "Preview", render: () => inner, width: "wide" });
      showStyles(kept.css, ".blog-preview");
      const overlay = view.body.closest(".overlay");
      if (overlay) new MutationObserver((_, obs) => { if (!document.body.contains(overlay)) { showStyles(cssBox.value, ".rte"); obs.disconnect(); } }).observe(document.body, { childList: true });
    }

    const actions = el("div", { class: "blog-actions" },
      el("button", { class: "button", type: "button", text: "Preview", onclick: preview }),
      post.live && post.liveUrl ? el("a", { class: "button", href: post.liveUrl, target: "_blank", rel: "noopener", text: "View live" }) : null,
      can("blog:publish") && post.status !== "archived" ? el("button", { class: "button button-primary", type: "button", text: post.live ? "Save & republish" : "Save & publish", onclick: () => lifecycle("publish", post.live ? "Republish" : "Publish") }) : null,
      can("blog:publish") && post.live ? el("button", { class: "button", type: "button", text: "Unpublish", onclick: () => lifecycle("unpublish", "Unpublish", { confirm: "The article leaves the site (and the sitemap) after the next rebuild." }) }) : null,
      can("blog:publish") && post.status === "published" ? el("button", { class: "button", type: "button", text: "Archive", onclick: () => lifecycle("archive", "Archive", { confirm: "The article leaves the site and is kept here." }) }) : null,
      can("blog:publish") && post.status === "archived" ? el("button", { class: "button", type: "button", text: "Restore to draft", onclick: () => lifecycle("restore", "Restore") }) : null,
      can("blog:publish") ? el("button", { class: "button", type: "button", text: "Retry rebuild", onclick: async () => { try { await api.post("/blog/rebuild", {}); toast("Rebuild requested", "success"); } catch (e) { toastError(e); } } }) : null,
      can("blog:publish") ? el("button", { class: "button button-danger", type: "button", text: "Delete", onclick: async () => {
        if (!(await confirmDialog({ title: "Delete article", body: "This removes the article for good.", confirmLabel: "Delete", danger: true }))) return;
        try { await api.del(`/blog/${post.id}`); toast("Deleted", "success"); modal.close(); load(); } catch (e) { toastError(e); }
      } }) : null);

    mount(body, actions, form,
      saveBar({ saveLabel: "Save draft", onCancel: () => modal.close(), onSave: async () => { if (await save()) { /* stay open so writing can continue */ } } }));
    runCheck();
  }

  return {
    start() {
      host = el("div");
      mount(shell.content,
        el("div", { class: "list-panel" },
          el("div", { class: "list-head" },
            el("h2", { class: "list-title", text: "Blog" }),
            can("blog:write") ? el("button", { class: "button button-primary", type: "button", text: "+ New article", onclick: createArticle }) : null),
          host));
      ui = listScaffold(host);
      let t = null;
      ui.controls.append(
        el("input", { class: "input", type: "search", placeholder: "Search articles…", "aria-label": "Search articles", oninput: (e) => { clearTimeout(t); const v = e.target.value; t = setTimeout(() => { state.search = v.trim(); state.page = 1; load(); }, 300); } }),
        el("select", { class: "select", "aria-label": "Status", onchange: (e) => { state.status = e.target.value; state.page = 1; load(); } },
          el("option", { value: "", text: "All statuses" }), el("option", { value: "draft", text: "Drafts" }), el("option", { value: "published", text: "Published" }), el("option", { value: "archived", text: "Archived" })));
      loadGroups();
      load();
    },
  };
}
