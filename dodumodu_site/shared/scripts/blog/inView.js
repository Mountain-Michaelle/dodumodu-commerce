// "Is this element on screen?" as two plain callbacks. Shown at half visible, hidden below a fifth: the gap stops a video that sits
// right on the edge from flickering between play and pause while the reader scrolls slowly.
// Returns false when the browser cannot tell (old browsers): the caller then simply leaves the video to a tap.
export function watchVisibility(element, onShow, onHide) {
  if (!("IntersectionObserver" in window)) return false;
  var observer = new IntersectionObserver(function (entries) {
    for (var i = 0; i < entries.length; i++) {
      var ratio = entries[i].intersectionRatio;
      if (ratio >= 0.5) onShow();
      else if (ratio < 0.2) onHide();
    }
  }, { threshold: [0, 0.2, 0.5] });
  observer.observe(element);
  return true;
}
