// Blog video players: the one small script an article loads, and only when it contains a video.
// Plain ES2015 (older Android and iOS 10). Pieces: videoProviders (what differs per site), inView (scroll), videoFrame (one player).
import { watchVisibility } from "./inView";
import { createVideoFrame } from "./videoFrame";
import { PROVIDERS } from "./videoProviders";

(function () {
  var figures = document.querySelectorAll("[data-video]");
  if (!figures.length) return;

  // No motion for readers who asked for less of it or are saving data: they tap to play instead.
  var conn = navigator.connection || {};
  var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var autoplayAllowed = !reduced && !conn.saveData;

  var frames = [];
  function onPlay(current) { // one video at a time
    for (var i = 0; i < frames.length; i++) if (frames[i] !== current && frames[i].isPlaying()) frames[i].hide();
  }

  // If the browser's policy ever blocks the player frame, drop it and let the links work as ordinary links (never a dead thumbnail).
  var blocked = false;
  document.addEventListener("securitypolicyviolation", function (e) {
    if (e.violatedDirective && e.violatedDirective.indexOf("frame-src") === 0) {
      blocked = true;
      Array.prototype.forEach.call(document.querySelectorAll("figure[data-video] iframe"), function (f) { f.parentNode.removeChild(f); });
      frames.forEach(function (f) { f.failed(); });
    }
  });

  // A video still ~800px below the screen: open the connection to its player's server now, so the player starts sooner when it arrives.
  var warm = {};
  var ahead = "IntersectionObserver" in window ? new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      var provider = entry.isIntersecting && PROVIDERS[(entry.target.getAttribute("data-video") || "").split(":")[0]];
      if (!provider || warm[provider.origin]) return;
      warm[provider.origin] = true;
      var link = document.createElement("link");
      link.rel = "preconnect";
      link.href = provider.origin;
      document.head.appendChild(link);
    });
  }, { rootMargin: "800px 0px" }) : null;
  function warmUp(figure) { if (ahead) ahead.observe(figure); }

  Array.prototype.forEach.call(figures, function (figure) {
    var frame = createVideoFrame(figure, figure.getAttribute("data-video"), { onPlay: onPlay });
    if (!frame) return;
    frames.push(frame);
    // Every link in the figure (thumbnail and caption) plays the video here instead of leaving the page.
    figure.addEventListener("click", function (event) {
      var a = event.target && event.target.closest ? event.target.closest("a[href]") : null;
      if (blocked || !a || !figure.contains(a)) return;
      event.preventDefault();
      frame.start();
    });
    warmUp(figure);
    watchVisibility(figure, function () { frame.show(autoplayAllowed); }, function () { frame.hide(); });
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) frames.forEach(function (f) { f.hide(); });
  });
})();
