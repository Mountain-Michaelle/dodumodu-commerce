// Homepage behaviour: menu, client-side product search and review controls.
//
// Layout rule for everything below: nothing the visitor is looking at may move by itself. The header is an ordinary header that pins
// to the top (and slides in) once the products are reached; its slot keeps its height, so pinning moves nothing. Hiding and showing
// the hero is done with the visitor's position compensated in the same frame (see setHero), so the products never jump up or down.
(function () {
  var root = document.documentElement;
  var header = document.querySelector("[data-home-header]");
  var hero = document.querySelector("[data-home-hero]");
  var menu = document.querySelector(".hd-menu");
  var search = document.querySelector("[data-home-search]");
  var searchButton = document.querySelector("[data-home-search-submit]");
  var searchStatus = document.querySelector("[data-home-search-status]");
  var productList = document.querySelector("[data-home-products]");
  var productSection = document.getElementById("products");
  var empty = document.querySelector("[data-home-empty]");
  var emptyText = document.querySelector("[data-home-empty-text]");
  var track = document.querySelector("[data-reviews-track]");
  var queued = false;
  var token = 0; // bumped by every search run; a scroll that finishes after a newer run does nothing
  var searchTimer = 0;

  function headerHeight() { return header ? header.offsetHeight : 0; }

  // An instant scroll, whatever the page's smooth-scroll setting is. (scrollTo reads scroll-behavior when it is called.)
  function jump(y) {
    root.classList.add("jump");
    window.scrollTo(0, y);
    root.classList.remove("jump");
  }

  function anchor() { return productSection ? productSection.querySelector(".sec-head") || productSection : null; }

  // Where the page must be scrolled so the product heading sits just under the sticky header.
  function targetY() {
    var a = anchor();
    if (!a) return 0;
    return Math.max(0, Math.round(window.pageYOffset + a.getBoundingClientRect().top - headerHeight() - 12));
  }

  function settled(run, mine) {
    var last = -1;
    var still = 0;
    var start = Date.now();
    (function tick() {
      if (mine !== token) return;
      var y = Math.round(window.pageYOffset);
      still = y === last ? still + 1 : 0;
      last = y;
      if (still >= 4 || Date.now() - start > 1500) run();
      else requestAnimationFrame(tick);
    })();
  }

  // Shows or hides the hero WITHOUT moving what is on screen: the products' position is measured before and after, and the scroll
  // position is corrected by exactly the difference, in the same frame (nothing paints in between).
  function setHero(visible) {
    if (!hero || hero.hidden === !visible) return;
    var a = anchor();
    var before = a ? a.getBoundingClientRect().top : 0;
    hero.hidden = !visible;
    if (a) {
      var delta = a.getBoundingClientRect().top - before;
      if (delta) jump(window.pageYOffset + delta);
    }
  }

  // ---- the header: plain at the top of the page, pinned (and slid in) from the products on ----
  var slot = header ? header.parentNode : null;
  var pinned = false;
  var leaving = false;
  var leaveTimer = 0;
  var searching = false; // a search is active: the header holds the search box, so it must stay on screen while the page moves to the results
  var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  function unpinNow() {
    window.clearTimeout(leaveTimer);
    header.removeAttribute("data-pinned");
    header.removeAttribute("data-leave");
    header.removeAttribute("data-instant");
    slot.style.height = "";
    pinned = false;
    leaving = false;
  }

  function paintHeader() {
    if (!header || !slot || !productSection) return;
    var top = productSection.getBoundingClientRect().top;
    var h = pinned ? slot.offsetHeight : header.offsetHeight;
    // Two thresholds (pin at 40 px below the header, unpin at 120 px): a few pixels of layout change can never flip it back and forth.
    var want = searching || (pinned && !leaving ? top <= h + 120 : top <= h + 40);
    if (want && !pinned) {
      // The plain header is already on screen (page at the very top): swap without an animation, nobody can see it.
      var plainVisible = slot.getBoundingClientRect().bottom > 0;
      slot.style.height = h + "px";
      if (plainVisible || still) header.setAttribute("data-instant", "");
      header.setAttribute("data-pinned", "");
      pinned = true;
    } else if (want && leaving) {
      window.clearTimeout(leaveTimer);
      leaving = false;
      header.removeAttribute("data-leave");
    } else if (!want && pinned && !leaving) {
      if (still || slot.getBoundingClientRect().bottom > 0) unpinNow();
      else {
        leaving = true;
        header.setAttribute("data-leave", "");
        leaveTimer = window.setTimeout(unpinNow, 210);
      }
    }
  }

  function closeMenu() {
    if (!menu || !header) return;
    menu.setAttribute("aria-expanded", "false");
    menu.setAttribute("aria-label", "Open navigation");
    header.removeAttribute("data-menu-open");
  }

  if (header && menu) {
    menu.hidden = false;
    header.setAttribute("data-menu-ready", "true");
    menu.addEventListener("click", function () {
      var open = menu.getAttribute("aria-expanded") !== "true";
      menu.setAttribute("aria-expanded", open ? "true" : "false");
      menu.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
      header.setAttribute("data-menu-open", open ? "true" : "false");
    });
    // The open menu is a panel over the page (it takes no room), so choosing a link, pressing Escape or tapping elsewhere just closes it.
    header.addEventListener("click", function (event) {
      var el = event.target;
      while (el && el !== header) {
        if (el.tagName === "A" && el.closest && el.closest(".nav")) { closeMenu(); return; }
        el = el.parentNode;
      }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && header.getAttribute("data-menu-open") === "true") { closeMenu(); menu.focus(); }
    });
    document.addEventListener("click", function (event) {
      if (header.getAttribute("data-menu-open") === "true" && event.target && !header.contains(event.target)) closeMenu();
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth >= 768) closeMenu();
      if (pinned && !leaving) slot.style.height = header.offsetHeight + "px";
    });
  }

  function plain(text) {
    var s = String(text).toLowerCase();
    return s.normalize ? s.normalize("NFD").replace(/[̀-ͯ]/g, "") : s;
  }

  function filterProducts() {
    if (!search || !productList) return;
    var raw = search.value.trim();
    var words = plain(raw).split(/\s+/).filter(Boolean);
    var products = productList.querySelectorAll("[data-home-product]");
    var matches = 0;
    for (var i = 0; i < products.length; i += 1) {
      var text = plain(products[i].textContent);
      var visible = true;
      for (var w = 0; w < words.length; w += 1) if (text.indexOf(words[w]) === -1) { visible = false; break; }
      if (products[i].hidden === visible) products[i].hidden = !visible;
      if (visible) matches += 1;
    }
    var none = words.length > 0 && matches === 0;
    if (searchStatus) {
      searchStatus.textContent = !words.length ? "" : matches ? matches + " result" + (matches > 1 ? "s" : "") : "No results";
    }
    if (empty) {
      empty.hidden = !none;
      if (none && emptyText) {
        emptyText.textContent = "Nothing matches “" + (raw.length > 40 ? raw.slice(0, 40) + "…" : raw) + "”. Check the spelling, try a shorter word, or look at everything we have.";
      }
    }

    var mine = (token += 1);
    searching = words.length > 0;
    if (searching) paintHeader(); // pinned BEFORE the page starts moving, so the box being typed in never scrolls out of sight
    if (!words.length) {
      // Cleared: the hero comes back ABOVE what the visitor is looking at; the products stay exactly where they are.
      if (productSection) productSection.classList.remove("searching");
      setHero(true);
      paintHeader();
      return;
    }
    if (productSection) productSection.classList.add("searching");
    var y = targetY();
    var now = Math.round(window.pageYOffset);
    if (hero && !hero.hidden) {
      // The hero is in the document: scroll the products into view smoothly first; once it is above the screen, drop it unseen.
      if (Math.abs(y - now) > 2) {
        window.scrollTo(0, y);
        settled(function () { setHero(false); }, mine);
      } else setHero(false);
    } else if (Math.abs(y - now) > 8) {
      window.scrollTo(0, y);
    }
  }

  function scheduleSearch() {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(filterProducts, 180);
  }

  function runSearch() {
    window.clearTimeout(searchTimer);
    filterProducts();
  }

  function clearSearch() {
    if (!search) return;
    search.value = "";
    runSearch();
  }

  if (search) search.addEventListener("input", scheduleSearch);
  if (search) search.addEventListener("keydown", function (event) {
    if (event.key === "Enter") runSearch();
    else if (event.key === "Escape" && search.value) clearSearch();
  });
  if (searchButton) searchButton.addEventListener("click", runSearch);
  var clears = document.querySelectorAll("[data-home-clear]");
  for (var c = 0; c < clears.length; c += 1) clears[c].addEventListener("click", clearSearch);

  var prev = document.querySelector("[data-reviews-prev]");
  var next = document.querySelector("[data-reviews-next]");

  function paintArrows() {
    if (!track || !prev || !next) return;
    var overflow = track.scrollWidth > track.clientWidth + 2;
    prev.hidden = next.hidden = !overflow;
    var pad = parseFloat(window.getComputedStyle(track).paddingLeft) || 0;
    prev.disabled = track.scrollLeft <= pad + 2;
    next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
  }

  function onScroll() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function () {
      queued = false;
      paintHeader();
      paintArrows();
    });
  }

  window.addEventListener("scroll", onScroll, { passive: true });
  paintHeader();

  if (track && prev && next) {
    var step = function (direction) {
      track.scrollLeft += direction * Math.max(track.clientWidth * 0.85, 240);
    };
    prev.addEventListener("click", function () { step(-1); });
    next.addEventListener("click", function () { step(1); });
    track.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    paintArrows();
  }
})();
