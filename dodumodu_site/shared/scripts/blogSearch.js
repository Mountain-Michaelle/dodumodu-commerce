// Blog archive search. The page works without this file: every article is a plain link in the paginated list, and the form simply
// reloads /blog/. With it, typing filters the whole archive instantly from /blog/search.json, which is fetched ONCE, only when the
// reader first focuses the box (never for someone who just reads), and is a static file at the edge: no API, no database.
//
// Results are built with textContent, never innerHTML, so nothing in an article's title or summary can become markup.
// Plain ES2015 (esbuild targets older Android and iOS 10).
(function () {
  var form = document.querySelector("[data-blog-search]");
  var out = document.querySelector("[data-blog-results]");
  if (!form || !out) return;
  var input = form.querySelector("input");
  var list = out.querySelector("[data-blog-list]");
  var status = out.querySelector("[data-blog-status]");
  var browse = document.querySelectorAll("[data-blog-browse]");
  var posts = null;
  var loading = false;
  var waiting = null;

  function load(then) {
    if (posts) return then();
    waiting = then;
    if (loading) return;
    loading = true;
    var xhr = new XMLHttpRequest();
    xhr.open("GET", "/blog/search.json");
    xhr.onload = function () {
      try { posts = JSON.parse(xhr.responseText).posts || []; } catch (e) { posts = []; }
      loading = false;
      if (waiting) waiting();
    };
    xhr.onerror = function () { loading = false; status.textContent = "Search is unavailable right now. Browse the list below."; out.hidden = false; };
    xhr.send();
  }

  function words(q) { return q.toLowerCase().replace(/[^a-z0-9\s'-]+/g, " ").split(/\s+/).filter(Boolean); }

  function find(q) {
    var terms = words(q);
    if (!terms.length) return null;
    var hits = [];
    for (var i = 0; i < posts.length; i++) {
      var p = posts[i];
      var title = p.t.toLowerCase();
      var hay = title + " " + (p.e || "").toLowerCase() + " " + (p.c || "").toLowerCase() + " " + (p.g || "").toLowerCase();
      var score = 0;
      for (var j = 0; j < terms.length; j++) {
        if (hay.indexOf(terms[j]) === -1) { score = -1; break; }
        score += title.indexOf(terms[j]) !== -1 ? 3 : 1;
      }
      if (score > 0) hits.push({ p: p, s: score, i: i });
    }
    hits.sort(function (a, b) { return b.s - a.s || a.i - b.i; });
    return hits.map(function (h) { return h.p; });
  }

  function card(p) {
    var li = document.createElement("li");
    var a = document.createElement("a");
    a.className = "pcard";
    a.href = p.u;
    var body = document.createElement("span");
    body.className = "pcard-body";
    var k = document.createElement("span");
    k.className = "kicker";
    k.textContent = p.c || "";
    var h = document.createElement("h2");
    h.textContent = p.t;
    var ex = document.createElement("span");
    ex.className = "pcard-ex";
    ex.textContent = p.e || "";
    body.appendChild(k); body.appendChild(h); body.appendChild(ex);
    a.appendChild(body);
    li.appendChild(a);
    return li;
  }

  function show(q) {
    var hits = q.replace(/\s+/g, "") ? find(q) : null;
    for (var i = 0; i < browse.length; i++) browse[i].hidden = !!hits;
    if (!hits) { out.hidden = true; return; }
    while (list.firstChild) list.removeChild(list.firstChild);
    hits.slice(0, 24).forEach(function (p) { list.appendChild(card(p)); });
    status.textContent = hits.length
      ? hits.length + (hits.length === 1 ? " article" : " articles") + " found for “" + q.trim() + "”"
      : "No articles match “" + q.trim() + "”. Try fewer or different words.";
    out.hidden = false;
  }

  function run() { load(function () { show(input.value); }); }
  input.addEventListener("focus", function () { load(function () {}); });
  input.addEventListener("input", run);
  form.addEventListener("submit", function (e) { e.preventDefault(); run(); });
  var m = /[?&]q=([^&]*)/.exec(location.search);
  if (m) { try { input.value = decodeURIComponent(m[1].replace(/\+/g, " ")); } catch (e) { /* a malformed query is ignored */ } run(); }
})();
