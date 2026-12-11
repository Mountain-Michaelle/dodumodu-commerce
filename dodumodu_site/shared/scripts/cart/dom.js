// A tiny element builder, so the cart's screens are written as small named components instead of HTML strings. Text always goes in as
// text (never parsed), so a product name can never become markup; there are no inline styles, so the page's CSP stays strict.
export function h(tag, attrs, children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const k in attrs) {
      const v = attrs[k];
      if (v === false || v == null) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.slice(0, 2) === "on") el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
  }
  if (children) for (const c of [].concat(children)) if (c != null && c !== false) el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  return el;
}
export function mount(root, ...nodes) {
  while (root.firstChild) root.removeChild(root.firstChild);
  for (const n of nodes) if (n) root.appendChild(n);
}
export const icon = (name, cls) => {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("class", cls || "ic");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("viewBox", "0 0 24 24");
  const use = document.createElementNS(NS, "use");
  use.setAttribute("href", "#" + name);
  svg.appendChild(use);
  return svg;
};
