// Emails the admin when something is refused by a rate limit (HTTP 429): the reason, the time, the IP address, the browser and the request.
//
// WHAT FIRES IT (each is a "kind" below): the public API limit, the admin console's read and write limits, sign-in lockouts, the
// "too many unfinished payments" wait, an order refused by the burst / block rules, and a cart refused for too many open carts.
//
// SAFETY (an alert must never make an attack worse, slow a customer down or change the 429):
//   - Fire-and-forget: it runs after the response, never throws, never delays anything.
//   - One notice per source (kind + who/ip) per COOLDOWN; the refused requests in between are counted and reported in the next notice. A
//     flood of 10,000 requests is therefore a handful of emails, not 10,000.
//   - A hard ceiling on emails per hour per Worker instance, whatever the sources.
//   - The cooldown lives in this instance's memory and in KV (so two instances do not both mail). KV is read only when the in-memory
//     check passed, and written only when a mail is actually sent.
//   - RL_ALERT_MODE=off turns the emails off. Recipients: RATE_LIMIT_ALERT_EMAIL (comma separated), else every active admin (max 5).
import type { Context } from "hono";
import type { Env } from "../env";
import { createDb } from "../db";
import { q, sql } from "../auth/sql";
import { emailList } from "../abuse/spamConfig";
import { browserLabel } from "../abuse/spamDetect";
import { resendProvider, fromForEnv } from "../email/provider";
import { rateLimitAlertTemplate } from "../email/templates/rate-limit-alert";

export type RateLimitKind =
  | "api" | "admin_read" | "admin_write" | "sign_in" | "admin_orders" | "payment_attempts" | "order_blocked" | "cart_open";

const TITLES: Record<RateLimitKind, string> = {
  api: "Public API limit",
  admin_read: "Admin console: too many requests",
  admin_write: "Admin console: too many changes",
  sign_in: "Sign-in locked after too many attempts",
  admin_orders: "Admin orders: too many attempts",
  payment_attempts: "Checkout: too many unfinished payments",
  order_blocked: "Order refused by the abuse rules",
  cart_open: "Cart: too many unpaid carts",
};

export const COOLDOWN_MS = 15 * 60 * 1000;
export const MAX_MAILS_PER_HOUR = 12;
const MAX_TRACKED = 2000;
const ADMIN_RECIPIENTS = 5;
const ADMIN_CACHE_MS = 10 * 60 * 1000;

export interface RateLimitEvent {
  kind: RateLimitKind;
  /** One sentence: which limit and what the caller did to reach it. */
  reason: string;
  ip: string | null;
  userAgent: string | null;
  country?: string | null;
  method?: string | null;
  path?: string | null;
  /** Operator email, or the account that was being signed in to. */
  who?: string | null;
  ray?: string | null;
  extra?: Array<readonly [string, string]>;
}

type Slot = { lastMailAt: number; pending: number };
const slots = new Map<string, Slot>();
let sentThisHour: number[] = [];
let adminCache: { to: string[]; at: number } | null = null;

/** Test helper: forget everything this instance remembers. */
export function resetRateLimitAlerts(): void { slots.clear(); sentThisHour = []; adminCache = null; }

const raw = (env: Env) => env as unknown as Record<string, string | undefined>;
const clip = (v: unknown, n: number): string => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, n);

async function recipients(env: Env, now: number): Promise<string[]> {
  const configured = emailList(raw(env).RATE_LIMIT_ALERT_EMAIL);
  if (configured.length > 0) return configured;
  if (adminCache && now - adminCache.at < ADMIN_CACHE_MS) return adminCache.to;
  try {
    const rows = await q<{ email: string }>(createDb(env.DATABASE_URL), sql`
      SELECT email FROM aa_users WHERE is_active AND role = 'admin' ORDER BY is_primary DESC, created_at LIMIT ${ADMIN_RECIPIENTS}`);
    const to = rows.map((r) => r.email);
    if (to.length > 0) adminCache = { to, at: now };
    return to;
  } catch { return adminCache?.to ?? []; }
}

async function sha(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d).slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Records one refused request and, when this source is not in its cooldown, emails the admin.
 * Resolves to what happened (for tests and logs); never rejects.
 */
export async function reportRateLimited(env: Env, ev: RateLimitEvent, now = Date.now()): Promise<"sent" | "counted" | "skipped" | "failed"> {
  try {
    if ((raw(env).RL_ALERT_MODE ?? "on").trim().toLowerCase() === "off") return "skipped";
    const apiKey = (env.RESEND_API_KEY ?? "").trim();
    if (!apiKey) return "skipped";

    const source = `${ev.kind}|${(ev.who ?? ev.ip ?? "unknown").toLowerCase()}`;
    if (slots.size >= MAX_TRACKED) for (const [k, s] of slots) if (now - s.lastMailAt > COOLDOWN_MS) slots.delete(k);
    if (slots.size >= MAX_TRACKED) slots.clear();
    const slot = slots.get(source);
    if (slot && now - slot.lastMailAt < COOLDOWN_MS) { slot.pending += 1; return "counted"; }

    sentThisHour = sentThisHour.filter((t) => now - t < 3_600_000);
    if (sentThisHour.length >= MAX_MAILS_PER_HOUR) {
      // Over the hourly ceiling: remember the hit so the next notice still reports it, but send nothing.
      if (slot) slot.pending += 1; else slots.set(source, { lastMailAt: now - COOLDOWN_MS + 60_000, pending: 1 });
      return "counted";
    }

    const hits = (slot?.pending ?? 0) + 1;
    // Claim the slot BEFORE any await so concurrent requests from the same source cannot all pass.
    slots.set(source, { lastMailAt: now, pending: 0 });
    sentThisHour.push(now);

    const bucket = Math.floor(now / COOLDOWN_MS);
    const keyHash = await sha(source);
    const kvKey = `ops:rl-alert:${keyHash}`;
    try {
      if (env.RATE_LIMIT_KV && await env.RATE_LIMIT_KV.get(kvKey)) return "counted"; // another instance already mailed this source
      await env.RATE_LIMIT_KV?.put(kvKey, String(now), { expirationTtl: Math.max(60, Math.round(COOLDOWN_MS / 1000)) });
    } catch { /* KV unavailable: the in-memory cooldown still holds */ }

    const to = await recipients(env, now);
    if (to.length === 0) return "skipped";
    const mail = rateLimitAlertTemplate({
      title: TITLES[ev.kind], reason: clip(ev.reason, 300), at: now, hits, cooldownMinutes: COOLDOWN_MS / 60000,
      ip: ev.ip ? clip(ev.ip, 64) : null, country: ev.country ? clip(ev.country, 8) : null,
      browser: browserLabel(ev.userAgent), userAgent: ev.userAgent ? clip(ev.userAgent, 300) : null,
      method: ev.method ? clip(ev.method, 10) : null, path: ev.path ? clip(ev.path, 200) : null,
      who: ev.who ? clip(ev.who, 120) : null, ray: ev.ray ? clip(ev.ray, 40) : null,
      extra: (ev.extra ?? []).slice(0, 6).map(([k, v]) => [clip(k, 40), clip(v, 200)] as const),
      key: `rl-alert:${keyHash}:${bucket}`,
    });
    const provider = resendProvider(apiKey, fromForEnv(raw(env), "alerts"));
    const results = await Promise.all(to.map((addr, i) =>
      provider.send(addr, mail.subject, mail.text, `${mail.idempotencyKey}:${i}`, mail.html).catch(() => false)));
    const ok = results.some(Boolean);
    if (!ok) console.error(JSON.stringify({ event: "rate_limit_alert_mail_failed", kind: ev.kind }));
    return ok ? "sent" : "failed";
  } catch (err) {
    console.error(JSON.stringify({ event: "rate_limit_alert_error", kind: ev.kind, detail: err instanceof Error ? err.message : String(err) }));
    return "failed";
  }
}

/** The request facts every notice carries, read from a Hono context. */
export function eventFromContext(c: Context, kind: RateLimitKind, reason: string, more: Partial<RateLimitEvent> = {}): RateLimitEvent {
  let path: string | null = null;
  try { path = new URL(c.req.url).pathname; } catch { /* leave it out */ }
  return {
    kind, reason, path, method: c.req.method,
    ip: c.req.header("cf-connecting-ip") ?? null,
    userAgent: c.req.header("user-agent") ?? null,
    country: c.req.header("cf-ipcountry") ?? null,
    ray: c.req.header("cf-ray") ?? null,
    ...more,
  };
}

/** Fire-and-forget from a request handler: sends after the response, and is a no-op if there is no execution context. */
export function alertRateLimited(c: Context, kind: RateLimitKind, reason: string, more: Partial<RateLimitEvent> = {}): void {
  try {
    const p = reportRateLimited(c.env as Env, eventFromContext(c, kind, reason, more));
    try { c.executionCtx.waitUntil(p); } catch { void p; }
  } catch { /* an alert can never change the response */ }
}
