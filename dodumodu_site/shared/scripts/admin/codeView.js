import { el } from "./dom.js";
import { icon } from "./icons.js";

// The article's HTML code view: the plain <textarea> stays the single source of truth (every existing read and write of `source.value`
// keeps working), and this adds a CodeMirror editor on top of it. The editor is a separate file fetched when the code view is FIRST
// opened, so the visual editor and the page stay light. Folding is only a way of looking: the text in the textarea is always the full HTML.
let loading = null;
function loadEditorFile() {
  if (window.DodumoduCodeView) return Promise.resolve(window.DodumoduCodeView);
  if (loading) return loading;
  loading = new Promise((resolve, reject) => {
    const mine = document.querySelector('script[src*="admin."]');
    const base = mine && mine.src ? mine.src.replace(/[^/]*$/, "") : "/admin/assets/";
    const s = document.createElement("script");
    s.async = true;
    s.src = base + __ADMIN_CODEVIEW_JS__;
    s.onload = () => (window.DodumoduCodeView ? resolve(window.DodumoduCodeView) : reject(new Error("code editor did not start")));
    s.onerror = () => { loading = null; reject(new Error("code editor could not be loaded")); };
    document.head.append(s);
  });
  return loading;
}

const DEBOUNCE_MS = 150;

export function attachCodeView(source) {
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value");
  const read = () => nativeValue.get.call(source);
  const write = (v) => nativeValue.set.call(source, v);
  let api = null; // the editor, once loaded
  let dirty = false; // the editor holds changes the textarea has not received yet
  let timer = 0;
  let formatNext = false; // entering from the visual view: tidy the HTML once, as soon as the editor is ready
  let saved = null; // scroll and cursor from the last time the code view was left
  let active = false;

  const flush = () => {
    if (!dirty || !api) return;
    clearTimeout(timer);
    dirty = false;
    write(api.getDoc());
  };
  const onChange = () => {
    dirty = true;
    clearTimeout(timer);
    timer = setTimeout(() => { flush(); source.dispatchEvent(new Event("input")); }, DEBOUNCE_MS);
  };
  // Anything that reads the textarea (saving, switching view, the live preview) gets the editor's latest text; anything that
  // writes it (loading an article, inserting a video) updates the editor too.
  Object.defineProperty(source, "value", {
    configurable: true,
    get() { flush(); return read(); },
    set(v) { write(v); dirty = false; if (api) api.setDoc(String(v)); },
  });

  const button = (name, text, label, run) => {
    const b = el("button", { type: "button", class: "button button-small rte-cm-btn", "aria-label": label, title: label, onclick: run });
    if (name) b.append(icon(name));
    b.append(el("span", { text }));
    return b;
  };
  const bar = el("div", { class: "rte-cm-bar", role: "toolbar", "aria-label": "Code view tools" },
    button("compress", "Collapse all", "Collapse all blocks", () => api && api.foldAll()),
    button("expand", "Expand all", "Expand all blocks", () => api && api.unfoldAll()),
    button("undo", "Undo", "Undo", () => { if (api) { api.undo(); api.focus(); } }),
    button("redo", "Redo", "Redo", () => { if (api) { api.redo(); api.focus(); } }));
  const status = el("p", { class: "rte-cm-status", role: "status", text: "Loading the code editor…" });
  const host = el("div", { class: "rte-cm-host" });
  const wrap = el("div", { class: "rte-cm", hidden: true }, bar, host, status);
  source.after(wrap);

  const showEditor = () => { source.hidden = true; wrap.hidden = false; status.hidden = true; };

  async function ready() {
    if (api) return;
    let lib;
    const capable = typeof Element !== "undefined" && !!Element.prototype.attachShadow && "adoptedStyleSheets" in document && typeof CSSStyleSheet !== "undefined" && "replaceSync" in CSSStyleSheet.prototype;
    try {
      if (!capable) throw new Error("no shadow styles");
      lib = await loadEditorFile();
    } catch (e) {
      status.textContent = "The code editor could not be loaded, so the plain box is shown instead. Your text is safe.";
      wrap.hidden = false; bar.hidden = true; host.hidden = true; // the textarea stays as the fallback
      source.hidden = false;
      return;
    }
    if (api) return;
    const start = read();
    api = lib.create({ parent: host, doc: start, onChange, label: "Article HTML" });
    api.lib = lib;
    showEditor();
    if (formatNext && read() === start) {
      formatNext = false;
      const tidy = lib.format(start);
      if (tidy !== start) { write(tidy); api.setDoc(tidy, true); }
    }
    if (active && saved) api.restoreScroll(saved);
  }

  return {
    /** Called whenever the HTML or Split view is shown. `fromDesign` is true when the text was just produced from the visual editor. */
    enter(fromDesign) {
      active = true;
      wrap.hidden = false;
      if (!api) {
        status.hidden = false;
        formatNext = !!fromDesign;
        source.hidden = false; // usable at once while the editor file arrives
        ready();
        return;
      }
      if (fromDesign) {
        const text = read();
        const tidy = api.lib.format(text);
        if (tidy !== text) write(tidy);
        api.setDoc(tidy, true);
      }
      api.restoreScroll(saved);
    },
    /** Called when the HTML or Split view is left. */
    leave() {
      active = false;
      if (api) { saved = api.scrollState(); flush(); }
    },
    destroy() { clearTimeout(timer); if (api) api.destroy(); },
  };
}
