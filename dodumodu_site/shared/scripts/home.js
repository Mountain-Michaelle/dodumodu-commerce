// Homepage behaviour: header, client-side product search and review controls.
(function () {
  var header = document.querySelector("[data-home-header]");
  var hero = document.querySelector("[data-home-hero]");
  var menu = document.querySelector(".hd-menu");
  var search = document.querySelector("[data-home-search]");
  var searchButton = document.querySelector("[data-home-search-submit]");
  var searchStatus = document.querySelector("[data-home-search-status]");
  var productList = document.querySelector("[data-home-products]");
  var productSection = document.getElementById("products");
  var track = document.querySelector("[data-reviews-track]");
  var queued = false;

  function paintHeader() {
    if (header && productSection) {
      var threshold = Math.min(320, window.innerHeight * 0.8);
      var pinned = productSection.getBoundingClientRect().top <= threshold;
      if (pinned && header.getAttribute("data-sticky") !== "true") header.setAttribute("data-sticky", "true");
      else if (!pinned && header.getAttribute("data-sticky") === "true") header.removeAttribute("data-sticky");
    }
  }

  if (hero) hero.addEventListener("transitionend", paintHeader);

  if (header && menu) {
    menu.hidden = false;
    header.setAttribute("data-menu-ready", "true");
    menu.addEventListener("click", function () {
      var open = menu.getAttribute("aria-expanded") !== "true";
      menu.setAttribute("aria-expanded", open ? "true" : "false");
      menu.setAttribute("aria-label", open ? "Close navigation" : "Open navigation");
      header.setAttribute("data-menu-open", open ? "true" : "false");
    });
    window.addEventListener("resize", function () {
      if (window.innerWidth >= 768) {
        menu.setAttribute("aria-expanded", "false");
        menu.setAttribute("aria-label", "Open navigation");
        header.removeAttribute("data-menu-open");
      }
    });
  }

  var searchTimer = 0;
  function filterProducts(reveal) {
    if (!search || !productList) return;
    var query = search.value.trim().toLocaleLowerCase();
    var products = productList.querySelectorAll("[data-home-product]");
    var matches = 0;
    for (var i = 0; i < products.length; i += 1) {
      var visible = !query || products[i].textContent.toLocaleLowerCase().indexOf(query) !== -1;
      products[i].hidden = !visible;
      if (visible) matches += 1;
    }
    if (searchStatus) {
      searchStatus.textContent = query
        ? matches
          ? matches + (matches === 1 ? " product found" : " products found")
          : "No products found. Try again."
        : "";
    }
    if (hero) {
      if (query) {
        hero.setAttribute("aria-hidden", "true");
        hero.setAttribute("inert", "");
      } else {
        hero.removeAttribute("aria-hidden");
        hero.removeAttribute("inert");
      }
      paintHeader();
    }
    if (query && reveal && productSection) productSection.scrollIntoView();
  }

  function scheduleSearch() {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(function () { filterProducts(true); }, 180);
  }

  function runSearch() {
    window.clearTimeout(searchTimer);
    filterProducts(false);
    if (productSection) productSection.scrollIntoView();
  }

  if (search) search.addEventListener("input", scheduleSearch);
  if (search) search.addEventListener("keydown", function (event) {
    if (event.key === "Enter") runSearch();
  });
  if (searchButton) searchButton.addEventListener("click", runSearch);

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
