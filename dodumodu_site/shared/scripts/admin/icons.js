// Small outline icons for the admin, drawn as inline SVG (no icon font, no image request). One place to add or change a glyph.
// icon("expand") returns a <span class="icon"> holding the <svg>; the colour is the button's text colour, so it follows hover, active
// and disabled states with no extra CSS. Always give the BUTTON its own aria-label/title: the icon itself is hidden from screen readers.
const NS = "http://www.w3.org/2000/svg";

// Each entry is the "d" of one or more paths on a 24x24 grid (stroke icons).
const PATHS = {
  design: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"],
  code: ["M16 18l6-6-6-6", "M8 6l-6 6 6 6"],
  split: ["M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z", "M12 3v18"],
  desktop: ["M2 4h20v12H2z", "M8 20h8", "M12 16v4"],
  phone: ["M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z", "M11 18h2"],
  expand: ["M8 3H5a2 2 0 0 0-2 2v3", "M21 8V5a2 2 0 0 0-2-2h-3", "M3 16v3a2 2 0 0 0 2 2h3", "M16 21h3a2 2 0 0 0 2-2v-3"],
  compress: ["M8 3v3a2 2 0 0 1-2 2H3", "M21 8h-3a2 2 0 0 1-2-2V3", "M3 16h3a2 2 0 0 1 2 2v3", "M16 21v-3a2 2 0 0 1 2-2h3"],
  close: ["M18 6L6 18", "M6 6l12 12"],
  trash: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6"],
  up: ["M12 19V5", "M5 12l7-7 7 7"],
  down: ["M12 5v14", "M19 12l-7 7-7-7"],
  undo: ["M9 14L4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 0 11H11"],
  redo: ["M15 14l5-5-5-5", "M20 9H9.5a5.5 5.5 0 0 0 0 11H13"],
  link: ["M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7", "M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"],
  unlink: ["M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7", "M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7", "M4 4l16 16"],
  "list-ul": ["M8 6h13", "M8 12h13", "M8 18h13", "M3 6h.01", "M3 12h.01", "M3 18h.01"],
  "list-ol": ["M10 6h11", "M10 12h11", "M10 18h11", "M4 6h1v4", "M4 10h2", "M6 18H4c0-1 2-2 2-3s-1-1.5-2-1"],
  quote: ["M3 21c3 0 7-1 7-8V5H3v8h4", "M14 21c3 0 7-1 7-8V5h-7v8h4"],
  rule: ["M3 12h18", "M8 7l4-4 4 4", "M8 17l4 4 4-4"],
  eraser: ["M7 21h13", "M5 15l9-9 5 5-6 6H8z", "M9 11l5 5"],
  "align-left": ["M17 10H3", "M21 6H3", "M21 14H3", "M17 18H3"],
  "align-center": ["M18 10H6", "M21 6H3", "M21 14H3", "M18 18H6"],
  "align-right": ["M21 10H7", "M21 6H3", "M21 14H3", "M21 18H7"],
  "align-justify": ["M21 10H3", "M21 6H3", "M21 14H3", "M21 18H3"],
  // where a picture or video sits relative to the text
  "pos-inline": ["M3 4h18", "M3 20h18", "M7 8h10v8H7z"],
  "pos-left": ["M3 5h8v7H3z", "M14 6h7", "M14 10h7", "M3 16h18", "M3 20h18"],
  "pos-right": ["M13 5h8v7h-8z", "M3 6h7", "M3 10h7", "M3 16h18", "M3 20h18"],
  "pos-center": ["M7 4h10v8H7z", "M3 16h18", "M3 20h18"],
  "pos-full": ["M3 4h18v10H3z", "M3 18h18"],
  reset: ["M3 12a9 9 0 1 0 3-6.7L3 8", "M3 3v5h5"],
};

export function icon(name, size = 18) {
  const paths = PATHS[name];
  const span = document.createElement("span");
  span.className = "icon";
  span.setAttribute("aria-hidden", "true");
  if (!paths) return span;
  const svg = document.createElementNS(NS, "svg");
  for (const [key, value] of [["viewBox", "0 0 24 24"], ["width", size], ["height", size], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.6"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["focusable", "false"]]) svg.setAttribute(key, String(value));
  for (const d of paths) {
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  span.append(svg);
  return span;
}

/** An icon-only button: the label is for screen readers and the hover tooltip. */
export function iconButton(name, label, onclick, { pressed = null, cls = "" } = {}) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = `button button-small rte-ib${cls ? ` ${cls}` : ""}`;
  b.title = label;
  b.setAttribute("aria-label", label);
  if (pressed !== null) b.setAttribute("aria-pressed", String(pressed));
  b.append(icon(name));
  if (onclick) b.addEventListener("click", onclick);
  return b;
}
