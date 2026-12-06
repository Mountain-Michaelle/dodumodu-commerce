import { eq } from "drizzle-orm";
import type { Db } from "../db";
import { orderTimings } from "../schema";

/** The measured speed of one order's request (numbers only), or null when the browser sent none (older storefront, blocked beacon). */
export const orderTimingsRepo = {
  async findByReference(db: Db, reference: string) {
    const [row] = await db.select({
      attempts: orderTimings.attempts, dnsMs: orderTimings.dnsMs, connectMs: orderTimings.connectMs, tlsMs: orderTimings.tlsMs,
      ttfbMs: orderTimings.ttfbMs, totalMs: orderTimings.totalMs, serverMs: orderTimings.serverMs, protocol: orderTimings.protocol,
      netType: orderTimings.netType, rttMs: orderTimings.rttMs, downlink: orderTimings.downlink, saveData: orderTimings.saveData,
      colo: orderTimings.colo, country: orderTimings.country, warm: orderTimings.warm, stallMs: orderTimings.stallMs, downloadMs: orderTimings.downloadMs,
    }).from(orderTimings).where(eq(orderTimings.reference, reference)).limit(1);
    return row ?? null;
  },
};
