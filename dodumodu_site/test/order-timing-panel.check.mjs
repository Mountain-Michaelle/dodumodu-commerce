// The order modal's "Order speed" rows split a request into connection / network / server so a slow order can be understood.
//   node test/order-timing-panel.check.mjs
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><body></body>");
globalThis.document = dom.window.document; globalThis.window = dom.window; globalThis.Node = dom.window.Node; globalThis.HTMLElement = dom.window.HTMLElement;
const { timingRows, speedVerdict } = await import("../shared/scripts/admin/views/orderTiming.js");
let failures = 0;
const ok = (l, c, d = "") => { if (!c) failures++; console.log(`${c ? "PASS" : "FAIL"}  ${l}${c ? "" : "  " + d}`); };
const text = (v) => (typeof v === "string" ? v : v.textContent);
const map = (rows) => Object.fromEntries(rows.map(([k, v]) => [k, text(v)]));

const cold = map(timingRows({ attempts: 1, dnsMs: 2, connectMs: 930, tlsMs: 889, ttfbMs: 787, totalMs: 1754, serverMs: 187, protocol: "h3", netType: "3g", rttMs: 250, downlink: 0.4, saveData: false, colo: "LHR", country: "NG", warm: null }));
ok("a cold order: 'Fair' with the total in seconds", cold["Order speed"] === "Fair · 1.75 s in total", cold["Order speed"]);
ok("it names the connection cost and its secure handshake", cold["Opening the connection"] === "930 ms (secure handshake 889 ms)", cold["Opening the connection"]);
ok("network travel is first byte minus server work (787 - 187)", cold["Network travel"] === "600 ms", cold["Network travel"]);
ok("server work, tries, unknown warm-up (older page)", cold["Server work"] === "187 ms" && cold["Tries"] === "1 (first try)" && cold["Connection warm-up"].startsWith("Unknown"));
ok("phone network and entry point", cold["Phone network"] === "3G · 250 ms round trip · H3" && cold["Entered Cloudflare at"] === "LHR · NG", `${cold["Phone network"]} | ${cold["Entered Cloudflare at"]}`);

const warm = map(timingRows({ attempts: 1, dnsMs: 0, connectMs: 0, tlsMs: 0, ttfbMs: 470, totalMs: 492, serverMs: 70, protocol: "h3", netType: "4g", rttMs: 250, downlink: 9, saveData: false, colo: "LHR", country: "NG", warm: true }));
ok("a warmed order: 'Fast', connection reused, warm-up sent", warm["Order speed"] === "Fast · 492 ms in total" && warm["Opening the connection"].startsWith("None needed") && warm["Connection warm-up"] === "Sent before the order", JSON.stringify(warm));

const retry = map(timingRows({ attempts: 3, connectMs: 0, tlsMs: 0, ttfbMs: 100, totalMs: 4000, serverMs: null, warm: false, saveData: true }));
ok("retries are spelled out, a slow order is 'Slow', missing server time is a dash, data saver is shown", retry["Tries"].startsWith("3 ") && retry["Order speed"].startsWith("Slow") && retry["Network travel"] === "—" && retry["Phone network"] === "DATA SAVER ON".toLowerCase() || /data saver on/.test(retry["Phone network"]), JSON.stringify(retry));
ok("no report: one honest line, never an empty or broken panel", timingRows(null).length === 1 && /Not reported/.test(text(timingRows(null)[0][1])));
ok("verdict thresholds: <800 good, <2000 fair, else slow, none for no data", speedVerdict(799)[0] === "good" && speedVerdict(800)[0] === "fair" && speedVerdict(2000)[0] === "slow" && speedVerdict(null) === null);
const split = map(timingRows({ attempts: 1, connectMs: 0, tlsMs: 0, ttfbMs: 400, totalMs: 5375, serverMs: 61, stallMs: 4600, downloadMs: 30, warm: true }));
ok("stall and download are shown when reported, so a 5 s order can be explained", split["Browser wait before sending"] === "4.60 s" && split["Receiving the answer"] === "30 ms", JSON.stringify(split));
ok("and left out for older reports", !("Browser wait before sending" in warm) && !("Receiving the answer" in warm));
console.log(failures ? `\n${failures} FAILED` : "\nORDER TIMING PANEL OK"); process.exit(failures ? 1 : 0);
