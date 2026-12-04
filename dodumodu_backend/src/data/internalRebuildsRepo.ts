import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../db";
import { storefrontInternalRebuilds as t } from "../schema";

export type RebuildStatus = "pending" | "running" | "done" | "failed" | "baked";

// State of the automatic rebuild, per Worker code version. Postgres on purpose (see the migration): the cron may touch
// this every five minutes for ever, which a KV namespace on the free plan could not afford.
export const internalRebuildsRepo = {
  /** Records a version the first time it is seen. Returns the row only for the caller that inserted it. */
  async insertIfNew(db: Db, input: { versionId: string; versionTag: string; status: RebuildStatus; note?: string }) {
    const [row] = await db.insert(t).values({
      versionId: input.versionId, versionTag: input.versionTag, status: input.status, note: input.note ?? null,
    }).onConflictDoNothing().returning();
    return row ?? null;
  },

  async get(db: Db, versionId: string) {
    const [row] = await db.select().from(t).where(eq(t.versionId, versionId)).limit(1);
    return row ?? null;
  },

  /** Atomic: only one caller can move a version out of `from`, so two cron ticks can never both queue a build. */
  async claim(db: Db, versionId: string, from: RebuildStatus[], now = new Date()) {
    const [row] = await db.update(t)
      .set({ status: "running", attempts: sql`${t.attempts} + 1`, lastAttemptAt: now })
      .where(and(eq(t.versionId, versionId), inArray(t.status, from)))
      .returning();
    return row ?? null;
  },

  async setBuild(db: Db, versionId: string, buildId: string) {
    await db.update(t).set({ buildId }).where(eq(t.versionId, versionId));
  },

  async setStatus(db: Db, versionId: string, status: RebuildStatus, note: string | null = null) {
    await db.update(t).set({ status, note }).where(eq(t.versionId, versionId));
  },
};
