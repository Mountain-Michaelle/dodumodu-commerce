// The HTML code editor (CodeMirror 6), built into its own file and loaded only when someone first opens the code view.
// Folding is visual only: the document always holds the full HTML, and getDoc() returns all of it.
import { EditorState, Annotation } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { foldGutter, foldKeymap, foldAll, unfoldAll, codeFolding, syntaxHighlighting, HighlightStyle, indentUnit, LRLanguage, LanguageSupport, foldNodeProp } from "@codemirror/language";
import { history, historyKeymap, defaultKeymap, undo, redo } from "@codemirror/commands";
import { parser as htmlParser } from "@lezer/html";
import { tags as t } from "@lezer/highlight";
import { formatHtml } from "./format.js";

// Every colour is at least 4.5:1 against the white editor background.
const highlight = HighlightStyle.define([
  { tag: t.tagName, color: "#0b4f9e", fontWeight: "600" },
  { tag: [t.angleBracket, t.punctuation, t.separator], color: "#4b5563" },
  { tag: t.attributeName, color: "#8a3b00" },
  { tag: [t.attributeValue, t.string], color: "#0a6b36" },
  { tag: t.comment, color: "#5b6570", fontStyle: "italic" },
  { tag: [t.documentMeta, t.meta], color: "#5b6570" },
  { tag: [t.character, t.special(t.string)], color: "#a21caf" },
  { tag: [t.keyword, t.operatorKeyword], color: "#6d28d9" },
  { tag: [t.propertyName, t.definition(t.propertyName)], color: "#0b4f9e" },
  { tag: [t.number, t.atom, t.bool], color: "#9a3412" },
  { tag: t.invalid, color: "#b91c1c" },
]);

const theme = EditorView.theme({
  "&": { width: "100%", minHeight: "16rem", maxHeight: "70vh", backgroundColor: "#fff", color: "#111827", border: "1px solid #c9ced6", borderRadius: "8px" },
  "&.cm-focused": { outline: "3px solid #1d4ed8", outlineOffset: "1px" },
  ".cm-scroller": { overflow: "auto", WebkitOverflowScrolling: "touch", overscrollBehavior: "contain", fontFamily: "ui-monospace, Menlo, Consolas, monospace", lineHeight: "1.55" },
  ".cm-content": { fontSize: "14px", padding: "8px 0" },
  ".cm-line": { padding: "0 8px" },
  ".cm-gutters": { backgroundColor: "#f3f4f6", color: "#4b5563", borderRight: "1px solid #d7dbe2", fontSize: "13px" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 8px 0 10px", minWidth: "2.4em" },
  ".cm-foldGutter .cm-gutterElement": { cursor: "pointer", minWidth: "22px", textAlign: "center", color: "#1f2937" },
  ".cm-foldGutter .cm-gutterElement:hover": { backgroundColor: "#e5e7eb" },
  ".cm-foldPlaceholder": { backgroundColor: "#e0ecff", border: "1px solid #7aa7e8", color: "#0b3a78", borderRadius: "4px", padding: "0 6px", margin: "0 3px", cursor: "pointer" },
  ".cm-activeLine": { backgroundColor: "transparent" },
  // Phones and tablets: 16px text (iOS does not zoom in on focus) and fold arrows with a 44px tap target.
  "@media (pointer: coarse), (max-width: 900px)": {
    ".cm-content": { fontSize: "16px" },
    ".cm-gutters": { fontSize: "14px" },
    ".cm-line": { paddingTop: "10px", paddingBottom: "10px" },
    ".cm-foldGutter .cm-gutterElement": { minWidth: "44px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "20px" },
  },
});

// The HTML grammar on its own (no embedded JavaScript/CSS grammars: this keeps the download small). An element that spans lines folds
// from the end of its opening tag to the start of its closing tag, so a collapsed block reads <div> ... </div>.
const htmlLanguage = LRLanguage.define({
  parser: htmlParser.configure({
    props: [foldNodeProp.add({
      Element(node) {
        const first = node.firstChild;
        const last = node.lastChild;
        if (!first || first.name !== "OpenTag") return null;
        return { from: first.to, to: last.name === "CloseTag" ? last.from : node.to };
      },
    })],
  }),
  languageData: { commentTokens: { block: { open: "<!--", close: "-->" } } },
});

const fromOutside = Annotation.define();

function tagNameBefore(state, pos) {
  const before = state.doc.sliceString(Math.max(0, pos - 600), pos);
  const m = before.match(/<([a-zA-Z][\w:-]*)[^<]*$/);
  return m ? m[1].toLowerCase() : "block";
}

/** opts: { parent, doc, onChange(), label } -> controller */
function create(opts) {
  let tabFree = false;
  const listeners = EditorView.updateListener.of((u) => {
    if (u.docChanged && !u.transactions.some((tr) => tr.annotation(fromOutside)) && opts.onChange) opts.onChange();
  });
  // The editor lives in a shadow root. Its styles are then applied as a constructed stylesheet, which the admin's strict
  // Content-Security-Policy (no inline <style>) allows; in the page itself the library would have to add a <style> tag.
  if (!opts.parent.attachShadow || !("adoptedStyleSheets" in document)) throw new Error("this browser cannot run the code editor");
  const shadow = opts.parent.attachShadow({ mode: "open" });
  const mountPoint = document.createElement("div");
  shadow.append(mountPoint);
  const view = new EditorView({
    parent: mountPoint,
    state: EditorState.create({
      doc: opts.doc || "",
      extensions: [
        lineNumbers(),
        codeFolding({
          preparePlaceholder: (state, range) => tagNameBefore(state, range.from),
          placeholderDOM(v, onclick, name) {
            const s = document.createElement("span");
            s.className = "cm-foldPlaceholder";
            s.textContent = "...";
            s.setAttribute("role", "button");
            s.setAttribute("tabindex", "0");
            s.setAttribute("aria-label", "Expand <" + name + ">");
            s.addEventListener("click", onclick);
            s.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onclick(e); } });
            return s;
          },
        }),
        foldGutter({
          markerDOM(open) {
            const s = document.createElement("span");
            s.textContent = open ? "\u25be" : "\u25b8"; // down / right triangle
            s.setAttribute("aria-hidden", "true");
            return s;
          },
        }),
        history(),
        new LanguageSupport(htmlLanguage),
        syntaxHighlighting(highlight),
        theme,
        EditorView.lineWrapping,
        EditorState.tabSize.of(2),
        indentUnit.of("  "),
        EditorView.contentAttributes.of({ "aria-label": opts.label || "Article HTML", "aria-multiline": "true", spellcheck: "false", autocapitalize: "off", autocorrect: "off" }),
        EditorView.domEventHandlers({ blur: () => { tabFree = false; } }),
        keymap.of([
          // Tab indents (as the plain box did); Escape then Tab leaves the editor, so keyboard users are never trapped.
          { key: "Escape", run: () => { tabFree = true; return false; } },
          { key: "Tab", run: (v) => { if (tabFree) { tabFree = false; return false; } v.dispatch(v.state.replaceSelection("  "), { scrollIntoView: true, userEvent: "input" }); return true; } },
          ...foldKeymap, ...historyKeymap, ...defaultKeymap,
        ]),
        listeners,
      ],
    }),
  });
  const scroller = view.scrollDOM;
  return {
    view,
    getDoc: () => view.state.doc.toString(),
    /** Replaces the whole text (not counted as a user edit, no undo step for it); position is kept proportionally. */
    setDoc(text, keepPlace) {
      if (text === view.state.doc.toString()) return;
      const len = view.state.doc.length;
      const head = view.state.selection.main.head;
      const ratio = len ? head / len : 0;
      const sRatio = scroller.scrollHeight ? scroller.scrollTop / scroller.scrollHeight : 0;
      view.dispatch({ changes: { from: 0, to: len, insert: text }, annotations: [fromOutside.of(true)] });
      if (keepPlace) {
        const pos = Math.min(text.length, Math.round(ratio * text.length));
        view.dispatch({ selection: { anchor: pos } });
        requestAnimationFrame(() => { scroller.scrollTop = sRatio * scroller.scrollHeight; });
      }
    },
    foldAll: () => foldAll(view),
    unfoldAll: () => unfoldAll(view),
    undo: () => undo(view),
    redo: () => redo(view),
    focus: () => view.focus(),
    scrollState: () => ({ top: scroller.scrollTop, head: view.state.selection.main.head }),
    restoreScroll(s) {
      if (!s) return;
      const pos = Math.min(s.head, view.state.doc.length);
      view.dispatch({ selection: { anchor: pos } });
      requestAnimationFrame(() => { scroller.scrollTop = s.top; });
    },
    destroy: () => view.destroy(),
  };
}

window.DodumoduCodeView = { create, format: formatHtml };
