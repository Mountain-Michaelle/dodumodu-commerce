import { el, mount, clipped } from "../dom.js";
import { api, ApiError, qs } from "../api.js";
import {
  adminTable, adminPagination, adminField, fieldset, saveBar, readForm, applyFieldErrors, actionButtons, statusBadge,
  toast, toastError, openModal, errorState, adminImageUploader, adminImagePicker, imageBase, resultCount, listScaffold, confirmDialog, promptDialog,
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
    let mode = "design"; // design | html | split. In html and split the textarea is the single source of truth.
    let sourceMode = false;
    const run = (cmd, arg) => { editor.focus(); document.execCommand(cmd, false, arg); scheduleCheck(); };
    const tool = (label, title, fn) => el("button", { class: "button button-small", type: "button", text: label, title, onclick: fn });
    const modeButtons = {};
    const modes = el("div", { class: "rte-modes", role: "group", "aria-label": "View" },
      ...[["design", "Design"], ["html", "HTML"], ["split", "Split"]].map(([key, label]) => (modeButtons[key] = el("button", { type: "button", text: label, "aria-pressed": key === "design" ? "true" : "false", onclick: () => setMode(key) }))));
    const toolbar = el("div", { class: "rte-bar", role: "toolbar", "aria-label": "Formatting" }, modes,
      tool("H2", "Section heading", () => run("formatBlock", "h2")),
      tool("H3", "Sub-heading", () => run("formatBlock", "h3")),
      tool("P", "Paragraph", () => run("formatBlock", "p")),
      tool("B", "Bold", () => run("bold")),
      tool("I", "Italic", () => run("italic")),
      tool("• List", "Bulleted list", () => run("insertUnorderedList")),
      tool("1. List", "Numbered list", () => run("insertOrderedList")),
      tool("Quote", "Quote", () => run("formatBlock", "blockquote")),
      tool("Link", "Link", async () => {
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
      tool("Unlink", "Remove link", () => run("unlink")),
      el("span", { class: "rte-hint muted", text: "Design: write visually. HTML: write real HTML and CSS. Split: both side by side." }));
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
      if (sel && sel.rangeCount && editor.contains(sel.anchorNode)) caret = sel.getRangeAt(0).cloneRange();
    };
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
    const frame = el("div", { class: "rte-frame", hidden: true },
      ...["nw", "n", "ne", "e", "se", "s", "sw", "w"].map((h) => el("span", { class: `rte-h rte-h-${h}`, dataset: { h } })),
      el("span", { class: "rte-grip", title: "Drag to move", "aria-label": "Move", text: "✥" }), tip);
    const stage = el("div", { class: "rte-stage" }, editor, dropLine, frame);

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

    // -- move: drag the picture (mouse: anywhere on it; touch: the ✥ grip). It follows the pointer smoothly (a transform, no re-layout);
    //    a line shows where it will land between paragraphs. Dropping in the left or right edge of the column makes text wrap around it.
    function startMove(e, viaBody) {
      e.preventDefault();
      const grab = viaBody ? picked : e.target;
      grab.setPointerCapture(e.pointerId);
      const sx = e.clientX; const sy = e.clientY;
      let last = e; let raf = 0; let active = !viaBody; let drop = null;
      const blocks = () => [...editor.children].filter((b) => b !== picked);
      const apply = () => {
        raf = 0;
        if (!active) return;
        picked.style.transform = `translate(${last.clientX - sx}px, ${last.clientY - sy}px)`;
        picked.style.opacity = "0.75";
        const er = editor.getBoundingClientRect();
        const s = stage.getBoundingClientRect();
        // Over another picture: put them side by side (left half = before it, right half = after it).
        const under = document.elementFromPoint(last.clientX, last.clientY);
        const mate = under && under !== picked && editor.contains(under) ? targetOf(under) : null;
        const side = mate && mate !== picked && !picked.contains(mate) ? asFigure(mate) : null;
        if (side) {
          const sr = side.getBoundingClientRect();
          const after = last.clientX > sr.left + sr.width / 2;
          drop = { side, after };
          dropLine.hidden = false;
          dropLine.style.left = `${(after ? sr.right : sr.left) - s.left - 2}px`;
          dropLine.style.width = "4px";
          dropLine.style.top = `${sr.top - s.top}px`;
          dropLine.style.height = `${sr.height}px`;
          tip.hidden = false;
          tip.textContent = "Side by side";
          place();
          return;
        }
        dropLine.style.height = "";
        let ref = null; let before = true;
        const list = blocks();
        for (const b of list) {
          const br = b.getBoundingClientRect();
          if (last.clientY < br.top + br.height / 2) { ref = b; break; }
        }
        if (!ref && list.length) { ref = list[list.length - 1]; before = false; }
        const rel = (last.clientX - er.left) / Math.max(1, er.width);
        const zone = rel < 0.28 ? "left" : rel > 0.72 ? "right" : "keep";
        drop = { ref, before, zone };
        if (ref) {
          const rr = ref.getBoundingClientRect();
          dropLine.hidden = false;
          dropLine.style.left = `${er.left - s.left}px`;
          dropLine.style.width = `${er.width}px`;
          dropLine.style.top = `${(before ? rr.top : rr.bottom) - s.top - 1}px`;
        }
        tip.hidden = false;
        tip.textContent = zone === "left" ? "Text wraps on the right" : zone === "right" ? "Text wraps on the left" : "Between paragraphs";
        place();
      };
      const move = (ev) => {
        last = ev;
        if (!active && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 5) { active = true; editor.classList.add("rte-moving"); frame.style.pointerEvents = "none"; }
        if (!raf) raf = requestAnimationFrame(apply);
      };
      const up = () => {
        grab.removeEventListener("pointermove", move);
        grab.removeEventListener("pointerup", up);
        grab.removeEventListener("pointercancel", up);
        if (raf) cancelAnimationFrame(raf);
        editor.classList.remove("rte-moving");
        frame.style.pointerEvents = "";
        dropLine.hidden = true;
        tip.hidden = true;
        picked.style.transform = "";
        picked.style.opacity = "";
        dropLine.style.height = "";
        if (active && drop && drop.side) {
          const mate = drop.side;
          let row = mate.parentElement;
          if (!row.hasAttribute("data-row")) {
            row = document.createElement("div");
            row.setAttribute("data-row", "1");
            mate.before(row);
            row.append(mate);
          }
          if (drop.after) mate.after(picked); else mate.before(picked);
          for (const f of [picked, mate]) { f.removeAttribute("data-al"); f.removeAttribute("data-wm"); }
          tidyRows();
          [picked, mate].forEach(paintFigure);
          scheduleCheck();
        } else if (active && drop && drop.ref) {
          if (drop.before) drop.ref.before(picked); else drop.ref.after(picked);
          if (drop.zone === "left" || drop.zone === "right") picked.setAttribute("data-al", drop.zone);
          else if (["left", "right"].includes(picked.getAttribute("data-al"))) picked.removeAttribute("data-al");
          tidyRows();
          paintFigure(picked);
          scheduleCheck();
        }
        place();
        paintInspector();
      };
      grab.addEventListener("pointermove", move);
      grab.addEventListener("pointerup", up);
      grab.addEventListener("pointercancel", up);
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
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && picked && !document.querySelector(".dialog")) select(null); });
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
        paintFigure(fig);
        place();
        scheduleCheck();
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
      const btn = (label, fn, cls = "button button-small", title = "") => el("button", { class: cls, type: "button", text: label, title, onclick: fn });
      const al = fig.getAttribute("data-al") || "";
      const aligns = [["", "Inline", "Own line, natural width"], ["left", "Left", "Left, text wraps on the right"], ["center", "Center", "Centered"], ["right", "Right", "Right, text wraps on the left"], ["full", "Full", "Full column width"]];
      mount(inspector,
        el("strong", { text: isVideo ? "Video" : "Image" }),
        el("div", { class: "rte-inspector-row", role: "group", "aria-label": "Position" },
          ...aligns.map(([v, t, title]) => btn(t, () => setAlign(v), `button button-small${al === v ? " rte-on" : ""}`, title)),
          btn("Reset size", () => { fig.removeAttribute("data-w"); fig.removeAttribute("data-wm"); paintFigure(fig); place(); paintInspector(); scheduleCheck(); }, "button button-small", "Back to natural size")),
        el("div", { class: "rte-inspector-row" },
          alt ? el("label", { class: "rte-grow" }, el("span", { class: "field-label", text: "Alt text" }), alt) : null,
          cap ? el("label", { class: "rte-grow" }, el("span", { class: "field-label", text: "Caption" }), cap) : null),
        el("div", { class: "rte-inspector-row" },
          el("label", {}, el("span", { class: "field-label", text: "Width (large screens)" }), el("span", { class: "rte-inline" }, wNum, wUnit)),
          el("label", {}, el("span", { class: "field-label", text: "Width on phones" }), el("span", { class: "rte-inline" }, mNum, el("span", { text: "%" }))),
          btn("Apply values", apply, "button button-small button-primary"), btn("Move up", () => move(-1)), btn("Move down", () => move(1)),
          btn("Remove", () => { fig.remove(); select(null); scheduleCheck(); }), btn("Done", () => select(null))),
        el("p", { class: "hint", text: "Drag the square handles to resize (snaps to ¼, ⅓, ½, ⅔, ¾; hold Alt for free). Drag the picture to move it; drop it near the left or right edge to wrap text around it, or onto another picture to put them side by side (rows wrap on small screens). Widths never exceed the page." }));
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
          el("p", { class: "hint", text: "Advice for readers and search engines. Nothing here is a score, and writing naturally beats hitting every tick." }),
          ...Object.entries(groupsMap).map(([group, list]) => el("div", { class: "seo-group" },
            el("h4", { text: group }),
            el("ul", {}, ...list.map((c) => el("li", { class: `seo-${c.status}` },
              el("strong", { text: ({ pass: "✓ ", warn: "! ", fail: "✕ ", info: "i " })[c.status] + c.label }),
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
        el("p", { class: "hint", text: "Optional. Paste CSS for blocks you design in the HTML view (give them a class). Only safe layout and colour properties are kept; images from other sites, positioning and anything wider than the page are removed." }), cssBox),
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

    async function lifecycle(action, label, extra = {}) {
      if (extra.confirm && !(await confirmDialog({ title: label, body: extra.confirm, confirmLabel: label, danger: Boolean(extra.danger) }))) return;
      if (action !== "restore" && action !== "unpublish" && action !== "archive" && !(await save())) return;
      try {
        const res = await api.post(`/blog/${post.id}/${action}`, {});
        post = res.post;
        const failed = res.build && res.build.dispatched === false;
        toast(failed ? `${label}: done, but the site rebuild could not be started. Use “Retry rebuild”.` : (res.changed === false ? "Nothing changed since the last publish" : `${label}: done. The site rebuilds in a few minutes.`), failed ? "error" : "success", 7000);
        modal.close();
        load();
      } catch (err) {
        if (err instanceof ApiError && err.fields) {
          const reasons = Object.values(err.fields).flat();
          toast(`${err.message}${reasons.length ? ": " + reasons.join("; ") : ""}`, "error", 12000);
        } else toastError(err);
      }
    }

    async function preview() {
      if (!(await save())) return;
      const box = el("article", { class: "prose blog-preview" });
      const inner = el("div", {},
        el("p", { class: "hint", text: "How the body reads. The public page uses the site’s own design and is only updated when you publish." }),
        el("div", { class: "rte-modes", role: "group", "aria-label": "Screen size" },
          ...[["Desktop", false], ["Phone", true]].map(([label, phone]) => el("button", { type: "button", text: label, "aria-pressed": String(!phone), onclick: (e) => {
            box.classList.toggle("is-phone", phone);
            for (const b of e.currentTarget.parentNode.children) b.setAttribute("aria-pressed", String(b === e.currentTarget));
          } }))),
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
