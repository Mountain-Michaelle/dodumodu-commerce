import { EMAIL_BRAND } from "../brand";
import { detailList, emailLayout, escapeHtml } from "../layout";

export interface NoticeData {
  heading: string;
  intro: string;
  facts: ReadonlyArray<readonly [string, string | null | undefined]>;
  /** What to do about it, when there is something to do. */
  action?: string;
  /** Used for the Resend idempotency key, so a retry never mails twice. */
  key: string;
}

/** The one plain notice used for operational and security events: a heading, a sentence, a short fact list. Deliberately minimal. */
export function noticeTemplate(d: NoticeData): { subject: string; text: string; html: string; idempotencyKey: string } {
  const facts = d.facts.filter(([, v]) => v !== null && v !== undefined && String(v) !== "") as Array<readonly [string, string]>;
  const text = `${d.intro}\n${d.action ? `\n${d.action}\n` : ""}\n${facts.map(([k, v]) => `${k}: ${v}`).join("\n")}\n`;
  const html = emailLayout({
    title: d.heading,
    footer: "Automatic notice from the DODUMODU system.",
    body: `
      <h1 style="margin:0 0 10px;font-size:20px;font-weight:700;color:${EMAIL_BRAND.text};">${escapeHtml(d.heading)}</h1>
      <p style="margin:0 0 ${d.action ? "10" : "20"}px;font-size:15px;line-height:1.5;color:${EMAIL_BRAND.muted};">${escapeHtml(d.intro)}</p>
      ${d.action ? `<p style="margin:0 0 20px;font-size:15px;line-height:1.5;color:${EMAIL_BRAND.text};">${escapeHtml(d.action)}</p>` : ""}
      ${detailList(facts)}`,
  });
  return { subject: d.heading, text, html, idempotencyKey: d.key };
}
