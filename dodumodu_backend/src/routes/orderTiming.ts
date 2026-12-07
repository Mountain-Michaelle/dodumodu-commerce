import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../env";
import { createDb } from "../db";
import { orderTimings } from "../schema";
import { logWarn } from "../shared/logger";
import { boundedText, visitorKey } from "./clientError";

/**
 * POST /order-timing: the storefront tells us how the order request really went on the customer's phone (new connection or reused,
 * time to first byte, tries, connection quality), so speed work can be decided from real orders instead of guesses.
 *
 * Numbers only: no name, phone, address, IP, cookie or token is accepted (a strict schema drops anything else) and none is stored.
 * Like /client-error the answer is ALWAYS an empty 204, whatever happened, and it can never touch an order: it only inserts one
 * row into order_timings (first report per reference wins). Body capped at 1 KB, rate-limited per visitor and per instance, and
 * a foreign Origin is dropped. Colo and country come from Cloudflare's own request data (where the request entered the network).
 */
export const orderTimingRoute = new Hono<{ Bindings: Env }>();

const MAX_BYTES = 1024;
const PER_VISITOR_PER_MINUTE = 4;
const PER_INSTANCE_PER_MINUTE = 120;
const noContent = (c: { body: (d: null, s: 204, h: Record<string, string>) => Response }) => c.body(null, 204, { "Cache-Control": "no-store" });

const ms = z.number().int().min(0).max(600_000);
const schema = z.object({
  ref: z.string().min(3).max(40).regex(/^[A-Za-z0-9_-]+$/),
  attempts: z.number().int().min(1).max(10),
  dns: ms.optional(), connect: ms.optional(), tls: ms.optional(), ttfb: ms.optional(), total: ms.optional(), server: ms.optional(),
  proto: z.string().max(12).regex(/^[A-Za-z0-9./-]*$/).optional(),
  net: z.string().max(12).regex(/^[a-z0-9-]*$/).optional(),
  rtt: z.number().int().min(0).max(60_000).optional(),
  down: z.number().min(0).max(10_000).optional(),
  stall: ms.optional(), dl: ms.optional(),
  save: z.boolean().optional(),
  warm: z.boolean().optional(),
  pay: z.enum(["cod", "pay_now"]).optional(),
  pv: z.enum(["i", "e"]).optional(), pr: ms.optional(), pd: ms.optional(), pb: z.number().int().min(0).max(5_000_000).optional(), rv: z.boolean().optional(),
}).strict();

const visitors = new Map<string, { n: number; reset: number }>();
let instance = { n: 0, reset: 0 };
function allow(visitor: string, now: number): boolean {
  if (now >= instance.reset) instance = { n: 0, reset: now + 60_000 };
  if (instance.n >= PER_INSTANCE_PER_MINUTE) return false;
  if (visitors.size > 5000) visitors.clear();
  const v = visitors.get(visitor);
  if (!v || now >= v.reset) visitors.set(visitor, { n: 1, reset: now + 60_000 });
  else if (v.n >= PER_VISITOR_PER_MINUTE) return false;
  else v.n += 1;
  instance.n += 1;
  return true;
}

orderTimingRoute.post("/order-timing", async (c) => {
  try {
    const origin = c.req.header("origin");
    if (origin) {
      const site = (c.env.SITE_URL ?? "").replace(/\/+$/, "");
      const allowed = (c.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
      const sameHost = (() => { try { return new URL(c.req.url).origin === origin; } catch { return false; } })();
      if (!sameHost && origin !== site && !allowed.includes(origin)) return noContent(c);
    }
    const raw = await boundedText(c.req.raw, MAX_BYTES);
    if (raw === null) return noContent(c);
    if (!allow(await visitorKey(c.req.header("cf-connecting-ip") ?? "", c.req.header("user-agent") ?? ""), Date.now())) return noContent(c);
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return noContent(c); }
    const r = schema.safeParse(parsed);
    if (!r.success) return noContent(c);
    const d = r.data;
    const cf = (c.req.raw as unknown as { cf?: { colo?: unknown; country?: unknown } }).cf;
    const tag = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9]{1,8}$/.test(v) ? v : null);
    const db = createDb(c.env.DATABASE_URL);
    const core = {
      reference: d.ref, attempts: d.attempts, dnsMs: d.dns ?? null, connectMs: d.connect ?? null, tlsMs: d.tls ?? null, ttfbMs: d.ttfb ?? null,
      totalMs: d.total ?? null, serverMs: d.server ?? null, protocol: d.proto || null, netType: d.net || null, rttMs: d.rtt ?? null,
      downlink: d.down ?? null, saveData: d.save ?? null, colo: tag(cf?.colo), country: tag(cf?.country), payment: d.pay ?? null, warm: d.warm ?? null, stallMs: d.stall ?? null, downloadMs: d.dl ?? null,
    };
    const page = { pageVariant: d.pv ?? null, pageReadyMs: d.pr ?? null, pageDclMs: d.pd ?? null, pageBytes: d.pb ?? null, repeatVisit: d.rv ?? null };
    // Needs migrations/0051 (the page-load columns) applied BEFORE this build is deployed: an insert naming a missing column fails (and is logged, never shown).
    await db.insert(orderTimings).values({ ...core, ...page }).onConflictDoNothing();
  } catch (e) {
    logWarn("order_timing_failed", { message: e instanceof Error ? e.message.slice(0, 120) : "unknown" });
  }
  return noContent(c);
});
