// Blog video players: the one small script an article loads, and only when it contains a video.
// Plain ES2015 (older Android and iOS 10). Pieces: videoProviders (what differs per site), inView (scroll), videoFrame (one player).
import { watchVisibility } from "./inView";
import { createVideoFrame } from "./videoFrame";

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

  Array.prototype.forEach.call(figures, function (figure) {
    var frame = createVideoFrame(figure, figure.getAttribute("data-video"), { onPlay: onPlay });
    if (!frame) return;
    frames.push(frame);
    var link = figure.querySelector(".video-link");
    if (link) link.addEventListener("click", function (event) { event.preventDefault(); frame.start(); });
    watchVisibility(figure, function () { frame.show(autoplayAllowed); }, function () { frame.hide(); });
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) frames.forEach(function (f) { f.hide(); });
  });
})();
