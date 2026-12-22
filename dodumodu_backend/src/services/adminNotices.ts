// One entry point for "tell the admin" emails about operations and security (payments that failed or need review, a payment job that gave
// up, a build that failed, a new device or user, the background jobs being paused). Plain notices, sent from the alerts address.
//
// Same safety rules as the rate-limit alerts: fire-and-forget and never throws into the caller; a per-event idempotency key (a retried
// event cannot mail twice); an optional cooldown per key for noisy kinds; and a hard ceiling per hour so nothing can flood the inbox.
// Recipients: ADMIN_NOTICE_EMAIL (comma separated, optional), else every active admin. ADMIN_NOTICE_MODE=off silences them.
import type { Context } from "hono";
import type { Env } from "../env";
import { resendProvider, fromForEnv } from "../email/provider";
import { noticeTemplate, type NoticeData } from "../email/templates/notice";
import { adminRecipients } from "./adminRecipients";

export const NOTICE_MAX_PER_HOUR = 40;

export interface AdminNotice extends Omit<NoticeData, "key"> {
  /** Identifies THIS event, e.g. "payment:ref123" or "build-failed:<id>". The same key never mails twice within the cooldown/idempotency window. */
  key: string;
  /** Minimum gap before the same key may mail again. 0 (default) = once per key per Worker instance, relying on Resend's idempotency for the rest. */
  cooldownMs?: number;
  /** Subject; defaults to the heading. */
  subject?: string;
}

const seen = new Map<string, number>();
let sentThisHour: number[] = [];
export function resetAdminNotices(): void { seen.clear(); sentThisHour = []; }

async function keyHash(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}
const raw = (env: Env) => env as unknown as Record<string, string | undefined>;

export async function sendAdminNotice(env: Env, n: AdminNotice, now = Date.now()): Promise<"sent" | "counted" | "skipped" | "failed"> {
  try {
    if ((raw(env).ADMIN_NOTICE_MODE ?? "on").trim().toLowerCase() === "off") return "skipped";
    const apiKey = (env.RESEND_API_KEY ?? "").trim();
    if (!apiKey) return "skipped";
    const last = seen.get(n.key);
    if (last !== undefined && (n.cooldownMs ?? 0) >= 0 && now - last < Math.max(n.cooldownMs ?? 0, 60_000)) return "counted";
    sentThisHour = sentThisHour.filter((t) => now - t < 3_600_000);
    if (sentThisHour.length >= NOTICE_MAX_PER_HOUR) return "counted";
    if (seen.size > 2000) seen.clear();
    seen.set(n.key, now); sentThisHour.push(now);
    // A cooldown must hold across Worker instances (every cron run can land on a fresh one), so it is also a short-lived KV marker.
    if ((n.cooldownMs ?? 0) > 0 && env.RATE_LIMIT_KV) {
      const k = `ops:notice:${await keyHash(n.key)}`;
      try {
        if (await env.RATE_LIMIT_KV.get(k)) return "counted";
        await env.RATE_LIMIT_KV.put(k, String(now), { expirationTtl: Math.max(60, Math.round(n.cooldownMs! / 1000)) });
      } catch { /* KV unavailable: the in-memory gap above still holds */ }
    }

    const to = await adminRecipients(env, raw(env).ADMIN_NOTICE_EMAIL, now);
    if (to.length === 0) return "skipped";
    const mail = noticeTemplate({ ...n, key: `notice:${n.key}` });
    const provider = resendProvider(apiKey, fromForEnv(raw(env), "alerts"));
    const results = await Promise.all(to.map((addr, i) =>
      provider.send(addr, n.subject ?? mail.subject, mail.text, `${mail.idempotencyKey}:${i}`, mail.html).catch(() => false)));
    const ok = results.some(Boolean);
    if (!ok) console.error(JSON.stringify({ event: "admin_notice_mail_failed", key: n.key.slice(0, 60) }));
    return ok ? "sent" : "failed";
  } catch (err) {
    console.error(JSON.stringify({ event: "admin_notice_error", detail: err instanceof Error ? err.message : String(err) }));
    return "failed";
  }
}

/** Fire-and-forget from a request handler or the scheduled run: it goes out after the response and can never change it. */
export function noticeInBackground(c: Context | null, env: Env, n: AdminNotice): void {
  const p = sendAdminNotice(env, n);
  try { if (c) { c.executionCtx.waitUntil(p); return; } } catch { /* no execution context: detach */ }
  void p;
}
