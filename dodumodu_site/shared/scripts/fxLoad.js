// Shared by the effect chunks (never by the first script). A chunk is a script plus a real stylesheet, fetched one after another by
// importance: button -> star -> form (the thank-you page loads only its stylesheet). A stylesheet from a <link> is understood by every
// browser (constructed stylesheets are not on older Android) and the page's policy allows it (same origin). Each step waits for the
// browser to be idle, so a weak phone never has two of them competing with the page.
export function later(fn) {
  if (window.requestIdleCallback) requestIdleCallback(fn, { timeout: 3000 }); else setTimeout(fn, 800);
}

// Loads a stylesheet and calls done(true) once it is applied, done(false) if it could not be (6 s, or a failed fetch).
// Older WebViews never fire a <link>'s load event, so the sheet is also polled.
export function loadCss(href, done) {
  const l = document.createElement("link");
  let fin = false, poll = 0, t = 0;
  const end = (ok) => { if (fin) return; fin = true; clearInterval(poll); clearTimeout(t); done(ok); };
  l.rel = "stylesheet";
  l.href = href;
  l.onload = () => end(true);
  l.onerror = () => end(false);
  poll = setInterval(() => { try { if (l.sheet && l.sheet.cssRules) end(true); } catch (e) { /* not ready */ } }, 150);
  t = setTimeout(() => end(false), 6000);
  document.head.appendChild(l);
}

// Loads the next chunk's script (one retry after 3 s).
export function loadJs(src) {
  if (!src) return;
  let tries = 0;
  const go = () => {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onerror = () => { s.remove(); if (++tries < 2) setTimeout(go, 3000); };
    document.head.appendChild(s);
  };
  later(go);
}
