// Deterrent, not protection: stops the casual save (right-click or long-press "save image", dragging a photo out). Anyone can still
// take a screenshot or read the network tab. One delegated listener per event, no per-image work, no timers.
function stop(e) {
  var t = e.target;
  if (t && t.tagName === "IMG") e.preventDefault();
}
document.addEventListener("contextmenu", stop);
document.addEventListener("dragstart", stop);
