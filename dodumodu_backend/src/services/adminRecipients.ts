// Who an operational mail goes to: an explicit comma-separated override when one is set, otherwise every active admin (max 5), cached so a
// burst of events does not query the database each time. Never throws: an unreadable database means the last known list (or none).
import type { Env } from "../env";
import { createDb } from "../db";
import { q, sql } from "../auth/sql";
import { emailList } from "../abuse/spamConfig";

const MAX_ADMINS = 5;
const CACHE_MS = 10 * 60 * 1000;
let cache: { to: string[]; at: number } | null = null;

/** Test hook. */
export function resetAdminRecipients(): void { cache = null; }

export async function adminRecipients(env: Env, override: string | undefined, now = Date.now()): Promise<string[]> {
  const configured = emailList(override);
  if (configured.length > 0) return configured;
  if (cache && now - cache.at < CACHE_MS) return cache.to;
  try {
    const rows = await q<{ email: string }>(createDb(env.DATABASE_URL), sql`
      SELECT email FROM aa_users WHERE is_active AND role = 'admin' ORDER BY is_primary DESC, created_at LIMIT ${MAX_ADMINS}`);
    const to = rows.map((r) => r.email);
    if (to.length > 0) cache = { to, at: now };
    return to;
  } catch { return cache?.to ?? []; }
}
