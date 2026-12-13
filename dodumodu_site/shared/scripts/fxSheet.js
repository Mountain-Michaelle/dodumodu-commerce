// Writes the effects' styles through the CSS object model as a constructed stylesheet. That is not an inline style, so the page's CSP
// (no inline styles) leaves it alone. A browser without constructed stylesheets (a few years old) returns false and simply shows the
// plain page: every effect is an extra, never a requirement. A rule the browser cannot parse only loses itself.
export function addRules(rules) {
  const D = document;
  if (!window.CSSStyleSheet || !("adoptedStyleSheets" in D)) return false;
  let sh;
  try { sh = new CSSStyleSheet(); } catch (e) { return false; }
  rules.forEach((r) => { try { sh.insertRule(r, sh.cssRules.length); } catch (e) { /* only this rule is lost */ } });
  try { D.adoptedStyleSheets = D.adoptedStyleSheets.concat([sh]); } catch (e) { return false; }
  return true;
}
