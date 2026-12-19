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

// Ready-made blocks for the writer. Each uses only styling the blog accepts; text between the diamond marks is selected after inserting.
const SNIPPETS = [
  ["Note box (amber)", '<div style="background:#fff7e6;border-left:4px solid #f59e0b;padding:14px 18px;margin:20px 0;border-radius:8px"><p><strong>\u27e6Tip\u27e7</strong> Write your note here.</p></div>'],
  ["Key point box (green)", '<div style="background:#ecfdf3;border-left:4px solid #16a34a;padding:14px 18px;margin:20px 0;border-radius:8px"><p><strong>\u27e6Key point\u27e7</strong> Say it in one sentence.</p></div>'],
  ["Two columns", '<div style="display:flex;flex-wrap:wrap;gap:16px;margin:20px 0"><div style="flex:1 1 240px"><h3>\u27e6Left heading\u27e7</h3><p>Text.</p></div><div style="flex:1 1 240px"><h3>Right heading</h3><p>Text.</p></div></div>'],
  ["Button link", '<p style="text-align:center;margin:24px 0"><a href="https://" style="display:inline-block;padding:12px 24px;background:#0f766e;color:#ffffff;border-radius:8px;font-weight:bold">\u27e6Button text\u27e7</a></p>'],
  ["Pull quote", '<blockquote style="font-size:20px;text-align:center;margin:24px 0"><p>\u27e6A line worth remembering\u27e7</p></blockquote>'],
  ["Question and answer", "<h3>\u27e6Question?\u27e7</h3><p>Answer.</p>"],
  ["Checklist", "<ul><li>\u27e6First point\u27e7</li><li>Second point</li><li>Third point</li></ul>"],
  ["Divider line", "<hr>"],
];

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
  const snippets = el("select", { class: "input rte-cm-snip", "aria-label": "Insert a ready-made block at the cursor", title: "Insert a ready-made block at the cursor", onchange: () => {
    const i = Number(snippets.value);
    snippets.value = "";
    if (api && SNIPPETS[i]) api.insert(SNIPPETS[i][1]);
  } }, el("option", { value: "", text: "Insert block…" }), ...SNIPPETS.map((x, i) => el("option", { value: String(i), text: x[0] })));
  const bar = el("div", { class: "rte-cm-bar", role: "toolbar", "aria-label": "Code view tools" },
    button("", "Format", "Tidy the HTML (Shift+Alt+F)", () => { if (api) { api.format(); api.focus(); } }),
    button("", "Find", "Find and replace (Ctrl+F)", () => { if (api) api.find(); }),
    snippets,
    button("compress", "Collapse all", "Collapse all blocks", () => { if (!api) return; const n = api.foldAll(); say(n ? n + (n === 1 ? " block collapsed" : " blocks collapsed") + ". Use Expand all to show everything." : "Nothing to collapse: there are no multi-line blocks."); }),
    button("expand", "Expand all", "Expand all blocks", () => { if (!api) return; api.unfoldAll(); say("Everything is expanded."); }),
    button("undo", "Undo", "Undo", () => { if (api) { api.undo(); api.focus(); } }),
    button("redo", "Redo", "Redo", () => { if (api) { api.redo(); api.focus(); } }));
  const status = el("p", { class: "rte-cm-status", role: "status", text: "Loading the code editor…" });
  const host = el("div", { class: "rte-cm-host" });
  const wrap = el("div", { class: "rte-cm", hidden: true }, bar, host, status);
  source.after(wrap);

  const showEditor = () => { source.hidden = true; wrap.hidden = false; status.hidden = true; };
  let sayTimer = 0;
  const say = (msg) => { status.textContent = msg; status.hidden = false; clearTimeout(sayTimer); sayTimer = setTimeout(() => { status.hidden = true; }, 4000); };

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
    /** Starts fetching the editor file (pointer over or focus on the HTML button), so it is ready by the time it is opened. */
    warm() { if (!api) loadEditorFile().catch(() => {}); },
    /** Called when the HTML or Split view is left. */
    leave() {
      active = false;
      if (api) { saved = api.scrollState(); flush(); }
    },
    destroy() { clearTimeout(timer); if (api) api.destroy(); },
  };
}
