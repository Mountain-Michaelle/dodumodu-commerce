import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../env";
import { logWarn, scrub } from "../shared/logger";

/**
 * POST /client-error: where the storefront reports a script error that happened on a customer's phone.
 *
 * What it is for: seeing real-world failures that no test can (an odd browser, a dropped connection mid-script) in the Worker
 * logs, so they can be fixed. What it is careful NOT to be:
 *   - A way to learn anything. The answer is ALWAYS an empty 204, whatever happened to the report (kept, dropped, refused), so
 *     nothing about the logging, the limits or the schema can be probed from outside.
 *   - A way to flood the logs. Body capped at 2 KB, strict schema (unknown keys drop the whole report), per-visitor and
 *     per-instance rate limits, and the same scrubbing the rest of the server uses (emails, tokens, long digit runs).
 *   - A place for customer data. The page never sends form values; the server still scrubs and caps every field, and writes
 *     no IP address and no cookies. Reports go to Workers Logs only: nothing here is stored in the database.
 *   - Cross-site. An Origin that is present and not on ALLOWED_ORIGINS / SITE_URL is dropped (sendBeacon sends one).
 */
export const clientErrorRoute = new Hono<{ Bindings: Env }>();

const MAX_BYTES = 2048;
const PER_VISITOR_PER_MINUTE = 6;
const PER_INSTANCE_PER_MINUTE = 120;
const noContent = (c: { body: (d: null, s: 204, h: Record<string, string>) => Response }) => c.body(null, 204, { "Cache-Control": "no-store" });

const text = (max: number) => z.string().max(max);
const reportSchema = z.object({
  kind: z.enum(["error", "promise", "stage"]),
  message: text(200),
  stage: text(40).optional(),
  critical: z.boolean().optional(),
  file: text(80).optional(),
  line: z.number().int().min(0).max(1_000_000).optional(),
  col: z.number().int().min(0).max(1_000_000).optional(),
  path: text(80).optional(),
  build: text(40).optional(),
  ref: text(40).optional(),
  trail: text(400).optional(),
}).strict();

const visitors = new Map<string, { n: number; reset: number }>();
let instance = { n: 0, reset: 0 };

/** True when this report may be kept. Visitors are keyed by a short hash of IP + user agent, held in memory only. */
function allow(visitor: string, now: number): boolean {
  if (now >= instance.reset) instance = { n: 0, reset: now + 60_000 };
  if (instance.n >= PER_INSTANCE_PER_MINUTE) return false;
  if (visitors.size > 5000) visitors.clear(); // bounded memory
  const v = visitors.get(visitor);
  if (!v || now >= v.reset) visitors.set(visitor, { n: 1, reset: now + 60_000 });
  else if (v.n >= PER_VISITOR_PER_MINUTE) return false;
  else v.n += 1;
  instance.n += 1;
  return true;
}

export async function visitorKey(ip: string, ua: string): Promise<string> {
  const data = new TextEncoder().encode(`${ip}|${ua}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(digest.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function boundedText(request: Request, maxBytes = MAX_BYTES): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) >= 0 && Number(declared) <= maxBytes)) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) { await reader.cancel(); return null; }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.byteLength; }
  return new TextDecoder().decode(bytes);
}

const clean = (v: string | undefined, max: number) => (v === undefined ? undefined : scrub(v.replace(/[\u0000-\u001f\u007f]/g, " "), max));

clientErrorRoute.post("/client-error", async (c) => {
  try {
    const origin = c.req.header("origin");
    if (origin) {
      const site = (c.env.SITE_URL ?? "").replace(/\/+$/, "");
      const allowed = (c.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean);
      const sameHost = (() => { try { return new URL(c.req.url).origin === origin; } catch { return false; } })();
      if (!sameHost && origin !== site && !allowed.includes(origin)) return noContent(c);
    }
    const raw = await boundedText(c.req.raw);
    if (raw === null) return noContent(c);
    const ip = c.req.header("cf-connecting-ip") ?? "";
    const ua = c.req.header("user-agent") ?? "";
    if (!allow(await visitorKey(ip, ua), Date.now())) return noContent(c);

    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return noContent(c); }
    const report = reportSchema.safeParse(parsed);
    if (!report.success) return noContent(c);
    const r = report.data;
    logWarn("client_error", {
      kind: r.kind,
      message: clean(r.message, 200),
      stage: clean(r.stage, 40),
      critical: r.critical,
      file: clean(r.file, 80),
      line: r.line,
      col: r.col,
      path: clean(r.path, 80),
      build: clean(r.build, 40),
      ref: clean(r.ref, 40),
      trail: clean(r.trail, 400),
      ua: clean(ua, 120),
    });
  } catch { /* a report that cannot be read is just dropped */ }
  return noContent(c);
});
