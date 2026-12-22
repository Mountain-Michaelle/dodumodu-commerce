import { EMAIL_BRAND } from "../brand";
import { detailList, emailLayout, escapeHtml } from "../layout";

export interface RateLimitAlertData {
  /** Plain-language name of the limit that fired, e.g. "Admin console: too many changes". */
  title: string;
  /** Why it fired, in a sentence. */
  reason: string;
  /** When (epoch ms) the first limited request in this notice happened. */
  at: number;
  /** How many requests were refused since the previous notice for the same source (>= 1). */
  hits: number;
  cooldownMinutes: number;
  ip: string | null;
  country: string | null;
  browser: string | null;
  userAgent: string | null;
  method: string | null;
  path: string | null;
  who: string | null;
  ray: string | null;
  extra: Array<readonly [string, string]>;
  key: string;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** "2026-12-21 14:05:09 UTC" and the same moment in Nigeria (UTC+1, no daylight saving). */
export function stampsFor(ms: number): { utc: string; lagos: string } {
  const f = (d: Date, tag: string) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} ${tag}`;
  return { utc: f(new Date(ms), "UTC"), lagos: f(new Date(ms + 3_600_000), "WAT (Lagos)") };
}

/** One notice for one source hitting one limit. Informational: the request was already refused (429), nothing else changes. */
export function rateLimitAlertTemplate(d: RateLimitAlertData): { subject: string; text: string; html: string; idempotencyKey: string } {
  const t = stampsFor(d.at);
  const subject = `Rate limit reached: ${d.title}${d.who ? ` · ${d.who}` : d.ip ? ` · ${d.ip}` : ""}`.slice(0, 160);
  const facts: Array<readonly [string, string]> = [
    ["Limit", d.title],
    ["Reason", d.reason],
    ["Time", `${t.lagos}  (${t.utc})`],
    ["Refused", d.hits === 1 ? "1 request" : `${d.hits} requests since the last notice`],
    ["IP address", `${d.ip ?? "unknown"}${d.country ? ` (${d.country})` : ""}`],
    ["Browser", d.browser ?? "unknown"],
    ["Request", `${d.method ?? "?"} ${d.path ?? "?"}`],
    ...(d.who ? [["Who / account", d.who] as const] : []),
    ...d.extra,
    ["User agent", d.userAgent ?? "none sent"],
    ["Cloudflare ray", d.ray ?? "none"],
  ];
  const intro = `A request was refused because a rate limit was reached. Nothing is broken and nothing was changed: the limit did its job. ` +
    `You get at most one notice per source every ${d.cooldownMinutes} minutes, with the count of refused requests.`;
  const text = `${intro}\n\n${facts.map(([k, v]) => `${k}: ${v}`).join("\n")}\n`;
  const html = emailLayout({
    title: "Rate limit reached",
    footer: "Automatic notice from the DODUMODU system. To stop these, set RL_ALERT_MODE=off.",
    body: `
      <h1 style="margin:0 0 10px;font-size:22px;font-weight:700;color:${EMAIL_BRAND.text};">Rate limit reached</h1>
      <p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:${EMAIL_BRAND.muted};">${escapeHtml(intro)}</p>
      ${detailList(facts)}`,
  });
  return { subject, text, html, idempotencyKey: d.key };
}
