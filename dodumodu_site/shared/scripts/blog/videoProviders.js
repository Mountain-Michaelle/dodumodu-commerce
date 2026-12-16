// Video providers, as data. To support another site, add ONE entry here: how to build its embed address, how to tell its player to
// play or pause, and how to read what its player reports back. Nothing else in the player knows a provider by name.
//
// Every message is sent to, and accepted from, the provider's own origin only. Players start MUTED (browsers only allow muted
// autoplay) and the reader can unmute with the player's own controls.

function query(params) {
  var out = [];
  for (var key in params) if (params[key] !== undefined) out.push(key + "=" + encodeURIComponent(params[key]));
  return out.join("&");
}

function parse(data) {
  if (typeof data !== "string") return data && typeof data === "object" ? data : null;
  try { return JSON.parse(data); } catch (e) { return null; }
}

export var PROVIDERS = {
  youtube: {
    origin: "https://www.youtube-nocookie.com",
    // The privacy-enhanced domain: no tracking cookie until the reader actually plays.
    src: function (id, o) {
      return "https://www.youtube-nocookie.com/embed/" + encodeURIComponent(id) + "?" + query({
        autoplay: 1, mute: o.muted ? 1 : 0, playsinline: 1, rel: 0, modestbranding: 1, enablejsapi: 1, origin: o.pageOrigin,
      });
    },
    // Sent once the frame has loaded, so the player starts reporting its state.
    hello: function () { return [{ event: "listening", id: 1, channel: "widget" }]; },
    play: function () { return { event: "command", func: "playVideo", args: [] }; },
    pause: function () { return { event: "command", func: "pauseVideo", args: [] }; },
    // -> "playing" | "paused" | "ended" | null
    read: function (data) {
      var m = parse(data);
      if (!m) return null;
      var state = m.event === "onStateChange" ? m.info : m.info && m.event === "infoDelivery" ? m.info.playerState : undefined;
      return state === 1 ? "playing" : state === 2 ? "paused" : state === 0 ? "ended" : null;
    },
  },
  vimeo: {
    origin: "https://player.vimeo.com",
    src: function (id, o) {
      return "https://player.vimeo.com/video/" + encodeURIComponent(id) + "?" + query({ autoplay: 1, muted: o.muted ? 1 : 0, playsinline: 1, dnt: 1 });
    },
    hello: function () {
      return ["play", "pause", "ended"].map(function (name) { return { method: "addEventListener", value: name }; });
    },
    play: function () { return { method: "play" }; },
    pause: function () { return { method: "pause" }; },
    read: function (data) {
      var m = parse(data);
      return m && (m.event === "play" ? "playing" : m.event === "pause" ? "paused" : m.event === "ended" ? "ended" : null);
    },
  },
};
