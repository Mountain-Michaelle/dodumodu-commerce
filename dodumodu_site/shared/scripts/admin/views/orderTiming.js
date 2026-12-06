// "Order speed" on the order modal: how this order's request really went on the customer's phone, split so a slow one can be
// understood (new connection? slow network? slow server?). Numbers measured by the browser itself and reported once after the
// order was accepted; nothing here is customer data. Rows are [label, value] pairs for definitionList.
import { el } from "../dom.js";

const ms = (n) => (n === null || n === undefined ? "—" : n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${n} ms`);

/** "good" under 800 ms, "fair" under 2 s, otherwise "slow" (the whole request, tap to answer). */
export function speedVerdict(total) {
  if (total === null || total === undefined) return null;
  return total < 800 ? ["good", "Fast"] : total < 2000 ? ["fair", "Fair"] : ["slow", "Slow"];
}

export function timingRows(t) {
  if (!t) return [["Order speed", el("span", { class: "muted", text: "Not reported (older page, or the phone blocked the report)" })]];
  const v = speedVerdict(t.totalMs);
  // Network = time to first byte minus the Worker's own time: the part spent travelling, not computing.
  const network = t.ttfbMs !== null && t.serverMs !== null ? Math.max(0, t.ttfbMs - t.serverMs) : null;
  const reused = t.connectMs === 0;
  return [
    ["Order speed", el("span", { class: v ? `strong speed-${v[0]}` : "", text: v ? `${v[1]} · ${ms(t.totalMs)} in total` : "—" })],
    ["Opening the connection", t.connectMs === null ? "—" : reused ? "None needed (connection was reused)" : `${ms(t.connectMs)} (secure handshake ${ms(t.tlsMs)})`],
    ...(t.stallMs !== null && t.stallMs !== undefined ? [["Browser wait before sending", ms(t.stallMs)]] : []),
    ["Network travel", network === null ? "—" : ms(network)],
    ["Server work", ms(t.serverMs)],
    ...(t.downloadMs !== null && t.downloadMs !== undefined ? [["Receiving the answer", ms(t.downloadMs)]] : []),
    ["Tries", t.attempts > 1 ? `${t.attempts} (the first ${t.attempts - 1} failed or timed out)` : "1 (first try)"],
    ["Connection warm-up", t.warm === true ? "Sent before the order" : t.warm === false ? "Not sent" : "Unknown (older page)"],
    ["Phone network", [t.netType ? t.netType.toUpperCase() : null, t.rttMs ? `${t.rttMs} ms round trip` : null, t.protocol ? t.protocol.toUpperCase() : null, t.saveData ? "data saver on" : null].filter(Boolean).join(" · ") || "—"],
    ["Entered Cloudflare at", [t.colo, t.country].filter(Boolean).join(" · ") || "—"],
  ];
}
