// The HTML code editor (CodeMirror 6), built into its own file and loaded only when someone first opens the code view.
// Folding is visual only: the document always holds the full HTML, and getDoc() returns all of it.
import { EditorState, Annotation } from "@codemirror/state";
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } from "@codemirror/view";
import { search, searchKeymap, highlightSelectionMatches, openSearchPanel } from "@codemirror/search";
import { foldGutter, foldKeymap, foldAll, unfoldAll, codeFolding, syntaxHighlighting, HighlightStyle, indentUnit, LRLanguage, LanguageSupport, foldNodeProp, foldService, foldedRanges, syntaxTree, ensureSyntaxTree } from "@codemirror/language";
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
  ".cm-activeLine": { backgroundColor: "#f1f5ff" },
  ".cm-activeLineGutter": { backgroundColor: "#e2e8f5", color: "#111827", fontWeight: "600" },
  ".cm-selectionMatch": { backgroundColor: "#fde68a" },
  ".cm-searchMatch": { backgroundColor: "#fde68a", outline: "1px solid #b45309" },
  ".cm-searchMatch-selected": { backgroundColor: "#fdba74" },
  ".cm-panels": { backgroundColor: "#f3f4f6", color: "#111827", borderTop: "1px solid #d7dbe2" },
  ".cm-panel.cm-search": { padding: "6px 8px", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px", position: "relative" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label": { fontSize: "14px", margin: "0" },
  ".cm-panel.cm-search input[type=text]": { border: "1px solid #9aa3b2", borderRadius: "6px", padding: "5px 8px", minWidth: "8rem", flex: "1 1 8rem", backgroundColor: "#fff", color: "#111827" },
  ".cm-panel.cm-search button": { border: "1px solid #9aa3b2", borderRadius: "6px", padding: "5px 10px", backgroundColor: "#fff", color: "#111827", cursor: "pointer" },
  ".cm-panel.cm-search button[name=close]": { position: "absolute", top: "2px", right: "6px", border: "none", background: "transparent", fontSize: "18px" },
  // Phones and tablets: 16px text (iOS does not zoom in on focus) and fold arrows with a 44px tap target.
  "@media (pointer: coarse), (max-width: 900px)": {
    ".cm-content": { fontSize: "16px" },
    ".cm-gutters": { fontSize: "14px" },
    ".cm-line": { paddingTop: "10px", paddingBottom: "10px" },
    ".cm-foldGutter .cm-gutterElement": { minWidth: "44px", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "20px" },
    ".cm-panel.cm-search input[type=text], .cm-panel.cm-search button": { minHeight: "44px", fontSize: "16px" },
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

// Safety net for folding: a line that starts a more-indented block folds even when the HTML parser found no matching element there
// (unbalanced or unusual markup). Lines where the parser does know the element are left to it, so tidy HTML folds exactly as before.
const indentFold = foldService.of((state, from, to) => {
  const doc = state.doc;
  const line = doc.lineAt(from);
  const lead = (txt) => txt.length - txt.trimStart().length;
  const text = line.text;
  if (!text.trim()) return null;
  const tree = syntaxTree(state);
  for (let n = tree.resolveInner(line.from + lead(text), 1); n; n = n.parent) {
    if (n.name === "Element" && n.from >= line.from && n.from <= line.to && n.to > line.to) return null;
  }
  const base = lead(text);
  let last = null;
  for (let i = line.number + 1; i <= doc.lines; i++) {
    const l = doc.line(i);
    if (!l.text.trim()) continue;
    if (lead(l.text) <= base) break;
    last = l;
  }
  return last ? { from: line.to, to: last.to } : null;
});

// Typing ">" after an opening tag adds the closing tag and leaves the cursor between them (void tags like <br> and <img> are left alone).
const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
const autoCloseTags = EditorView.inputHandler.of((view, from, to, text) => {
  if (text !== ">" || view.state.readOnly) return false;
  const before = view.state.doc.sliceString(Math.max(0, from - 400), from);
  const m = before.match(/<([a-zA-Z][\w:-]*)(?:\s[^<>]*)?$/);
  if (!m || VOID.test(m[1]) || before.endsWith("/")) return false;
  view.dispatch({ changes: { from, to, insert: "></" + m[1] + ">" }, selection: { anchor: from + 1 }, userEvent: "input.type", scrollIntoView: true });
  return true;
});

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
        indentFold, highlightActiveLine(),
        highlightActiveLineGutter(),
        highlightSelectionMatches(),
        search({ top: false }),
        autoCloseTags,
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
          { key: "Shift-Alt-f", run: () => { controller.format(); return true; } },
          ...searchKeymap, ...foldKeymap, ...historyKeymap, ...defaultKeymap,
        ]),
        listeners,
      ],
    }),
  });
  const scroller = view.scrollDOM;
  const controller = {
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
    /** Tidies the whole text; one undo step brings the old layout back. The cursor stays at the same relative place. */
    format() {
      const text = view.state.doc.toString();
      const tidy = formatHtml(text);
      if (tidy === text) return false;
      const ratio = text.length ? view.state.selection.main.head / text.length : 0;
      view.dispatch({ changes: { from: 0, to: text.length, insert: tidy }, selection: { anchor: Math.round(ratio * tidy.length) }, scrollIntoView: true, userEvent: "input.format" });
      return true;
    },
    /** Puts a snippet at the cursor. Text between the markers is selected, ready to be typed over. */
    insert(snippet) {
      const open = snippet.indexOf("\u27e6");
      const close = snippet.indexOf("\u27e7");
      const text = snippet.replace(/[\u27e6\u27e7]/g, "");
      const { from, to } = view.state.selection.main;
      const sel = open >= 0 && close > open ? { anchor: from + open, head: from + close - 1 } : { anchor: from + text.length };
      view.dispatch({ changes: { from, to, insert: text }, selection: sel, scrollIntoView: true, userEvent: "input.paste" });
      view.focus();
    },
    find() { openSearchPanel(view); },
    // Both return how many blocks are folded afterwards, so the toolbar can say what happened. The whole text is parsed first: the
    // parser otherwise works only on what is near the screen, and the blocks further down would be skipped.
    foldAll() { ensureSyntaxTree(view.state, view.state.doc.length, 4000); foldAll(view); return foldedRanges(view.state).size; },
    unfoldAll() { unfoldAll(view); return foldedRanges(view.state).size; },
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
  return controller;
}

window.DodumoduCodeView = { create, format: formatHtml };
