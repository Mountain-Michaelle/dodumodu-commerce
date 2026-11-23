/* Paste into the DevTools console of the storefront page (desktop Chrome, or Android Chrome via chrome://inspect), BEFORE reproducing the problem.
 * It only records. It survives a reload (sessionStorage), so after the page reloads paste it again and it prints what happened.
 * Nothing is sent anywhere and no form content is recorded.
 *   dmDiag.print()  - print the log          dmDiag.clear() - start over
 */
(function () {
  var KEY = "dm_diag_v1";
  var log = [];
  try { log = JSON.parse(sessionStorage.getItem(KEY) || "[]"); } catch (e) {}
  var t0 = Date.now();
  function put(kind, data) {
    log.push({ t: new Date().toISOString().slice(11, 23), kind: kind, data: data });
    if (log.length > 400) log = log.slice(-400);
    try { sessionStorage.setItem(KEY, JSON.stringify(log)); } catch (e) {}
  }
  var nav = performance.getEntriesByType("navigation")[0] || {};
  // 1. Was this a NEW DOCUMENT, and why? type: navigate | reload | back_forward | prerender. wasDiscarded: Chrome threw the tab away (memory) and restored it.
  put("document-start", { navType: nav.type, wasDiscarded: !!document.wasDiscarded, visibility: document.visibilityState, url: location.pathname });
  if (log.filter(function (x) { return x.kind === "document-start"; }).length > 1) console.warn("[dmDiag] this document has started " + log.filter(function (x) { return x.kind === "document-start"; }).length + " times in this tab session; see dmDiag.print()");
  // 2. What led up to it: lifecycle events fire right before a document goes away.
  ["pagehide", "beforeunload", "freeze", "resume", "visibilitychange", "online", "offline"].forEach(function (ev) {
    window.addEventListener(ev, function (e) { put(ev, { persisted: e.persisted, visibility: document.visibilityState }); }, true);
  });
  // 3. Which policy refused what: blockedURI/directive/sourceFile identify the owner; the policy text tells whether it is OUR meta policy.
  document.addEventListener("securitypolicyviolation", function (e) {
    put("csp-violation", { directive: e.violatedDirective, blocked: e.blockedURI, source: e.sourceFile, line: e.lineNumber, ourPolicy: /^default-src 'none'; script-src 'self'/.test(e.originalPolicy || ""), disposition: e.disposition });
  }, true);
  // 4. Frames added to the page (who creates them, with which sandbox) and when.
  new MutationObserver(function (ms) {
    ms.forEach(function (m) { m.addedNodes.forEach(function (n) { if (n.tagName === "IFRAME") put("iframe-added", { src: (n.src || "").slice(0, 90), sandbox: n.getAttribute("sandbox"), parent: n.parentElement && (n.parentElement.id || n.parentElement.className) }); }); });
  }).observe(document.documentElement, { childList: true, subtree: true });
  // 5. Resource requests that are not ours (fonts, frames, fetch), with sizes.
  new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { if (e.initiatorType === "iframe" || /font|\.woff/.test(e.name) || /cloudflare/.test(e.name)) put("resource", { name: e.name.slice(0, 110), initiator: e.initiatorType, status: e.responseStatus, bytes: e.transferSize, ms: Math.round(e.duration) }); }); }).observe({ type: "resource", buffered: true });
  // 6. Main-thread stalls (a hang) and memory, every 5s. JS heap is Chrome-only.
  try { new PerformanceObserver(function (l) { l.getEntries().forEach(function (e) { if (e.duration > 200) put("long-task", { ms: Math.round(e.duration), at: Math.round(e.startTime) }); }); }).observe({ type: "longtask" }); } catch (e) {}
  setInterval(function () { put("heartbeat", { heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null, iframes: document.querySelectorAll("iframe").length, sinceStartS: Math.round((Date.now() - t0) / 1000) }); }, 5000);
  window.dmDiag = {
    print: function () { console.table(log.map(function (x) { return { t: x.t, kind: x.kind, data: JSON.stringify(x.data) }; })); },
    clear: function () { log = []; try { sessionStorage.removeItem(KEY); } catch (e) {} },
    raw: function () { return log; }
  };
  console.log("[dmDiag] recording. If the tab reloads, paste this again and run dmDiag.print().");
})();
