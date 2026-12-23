// One video on the page. The article ships a thumbnail link inside a 16:9 box (works with no script at all); this puts the real player
// into that box and decides when it plays:
//   * it is created only when the box is first about half on screen (nothing third-party loads for a reader who never gets there)
//   * it plays while on screen and pauses when it scrolls away or the tab is hidden
//   * if the reader pauses it themselves, it stays paused until they press play again
// The player sits in an iframe; we only ever talk to it with postMessage, to the provider's own origin.
import { PROVIDERS } from "./videoProviders";

export function createVideoFrame(figure, key, handlers) {
  var parts = key.split(":");
  var provider = PROVIDERS[parts[0]];
  var id = parts[1];
  if (!provider || !id) return null;

  var box = figure.querySelector(".video-frame");
  var title = figure.getAttribute("data-video-title") || "Video";
  var iframe = null;
  var loaded = false;
  var queued = null;       // what to send once the frame has loaded: "play" | "pause"
  var playing = false;
  var userPaused = false;  // the reader paused (or it ended): do not restart it on their behalf
  var weAskedToPause = false;

  function send(message) {
    if (iframe && loaded && iframe.contentWindow) iframe.contentWindow.postMessage(JSON.stringify(message), provider.origin);
  }

  function command(name) {
    if (!iframe) return;
    if (!loaded) { queued = name; return; }
    send(provider[name]());
  }

  function onMessage(event) {
    if (!iframe || event.source !== iframe.contentWindow || event.origin !== provider.origin) return;
    var state = provider.read(event.data);
    if (state === "playing") {
      playing = true;
      userPaused = false;
      if (handlers.onPlay) handlers.onPlay(api);
    } else if (state === "paused" || state === "ended") {
      playing = false;
      if (weAskedToPause) weAskedToPause = false; else userPaused = true;
    }
  }

  // A modern ring while the player loads (the thumbnail stays visible underneath), so the reader can see something is happening.
  var spinner = null;
  var giveUp = 0;
  var SPIN = '<svg class="video-spin" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><circle class="vs-track" cx="24" cy="24" r="19"/><circle class="vs-arc" cx="24" cy="24" r="19"/></svg><span class="visually-hidden">Loading video</span>';
  function stopSpinner() {
    clearTimeout(giveUp);
    if (spinner && spinner.parentNode) spinner.parentNode.removeChild(spinner);
    spinner = null;
  }

  function mount(muted) {
    if (iframe || !box) return;
    spinner = document.createElement("div");
    spinner.className = "video-loading";
    spinner.setAttribute("role", "status");
    spinner.innerHTML = SPIN;
    box.appendChild(spinner);
    giveUp = setTimeout(stopSpinner, 20000); // a stalled connection: stop promising, the thumbnail link still works
    iframe = document.createElement("iframe");
    iframe.src = provider.src(id, { muted: muted, pageOrigin: location.origin });
    iframe.title = title;
    iframe.setAttribute("allow", "autoplay; encrypted-media; picture-in-picture; fullscreen");
    iframe.setAttribute("allowfullscreen", "");
    iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
    iframe.addEventListener("load", function () {
      loaded = true;
      stopSpinner();
      if (figure.className.indexOf("video-ready") < 0) figure.className += " video-ready";
      provider.hello().forEach(send);
      if (queued) { var next = queued; queued = null; command(next); }
    });
    window.addEventListener("message", onMessage);
    box.appendChild(iframe);
    figure.className += " video-live";
  }

  var api = {
    figure: figure,
    isPlaying: function () { return playing; },
    // The browser refused the player frame: no spinner left spinning, the thumbnail link works as an ordinary link.
    failed: stopSpinner,
    // On screen: start it (creating the player the first time), unless the reader paused it.
    show: function (autoplayAllowed) {
      if (userPaused) return;
      if (!iframe) { if (autoplayAllowed) mount(true); return; }
      command("play");
    },
    // Off screen: pause it, remembering that WE did, so it is not mistaken for the reader's own pause.
    hide: function () {
      if (!iframe || !playing) { if (queued === "play") queued = "pause"; return; }
      weAskedToPause = true;
      command("pause");
    },
    // The reader tapped the thumbnail: play with sound right away.
    start: function () { userPaused = false; if (!iframe) mount(false); else command("play"); },
  };
  return api;
}
