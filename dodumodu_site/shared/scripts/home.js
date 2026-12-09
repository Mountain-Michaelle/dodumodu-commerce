// Homepage (/) behaviour. The page is complete without it; this adds two small things and nothing else:
//   1. the header gets a shadow once the page has scrolled
//   2. the review strip gets previous / next buttons (it always scrolls and snaps by touch and keyboard on its own)
// No network, no storage, no framework, no checkout code. The only state is two attributes in the DOM.
(function () {
  var header = document.querySelector("[data-home-header]");
  var track = document.querySelector("[data-reviews-track]");
  var queued = false;
  var scrolled = false;

  function paintHeader() {
    var past = (window.pageYOffset || document.documentElement.scrollTop || 0) > 8;
    if (header && past !== scrolled) {
      scrolled = past;
      header.setAttribute("data-scrolled", past ? "true" : "false");
    }
  }

  var prev = document.querySelector("[data-reviews-prev]");
  var next = document.querySelector("[data-reviews-next]");

  function paintArrows() {
    if (!track || !prev || !next) return;
    // Nothing to scroll (every review fits): no arrows at all, rather than two faded ones.
    var overflow = track.scrollWidth > track.clientWidth + 2;
    prev.hidden = next.hidden = !overflow;
    // At the start the strip rests at 0, or at its side padding on a browser that predates scroll-padding.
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
    // The buttons exist in the HTML as hidden: without this script the strip is simply a scrollable list. paintArrows() reveals them
    // only when there is something to scroll.
    var step = function (direction) {
      // About one screenful of cards: the browser snaps to the nearest card afterwards.
      track.scrollLeft += direction * Math.max(track.clientWidth * 0.85, 240);
    };
    prev.addEventListener("click", function () { step(-1); });
    next.addEventListener("click", function () { step(1); });
    track.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    paintArrows();
  }
})();
