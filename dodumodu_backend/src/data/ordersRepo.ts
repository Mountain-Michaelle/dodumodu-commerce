import { recordPaymentEvent } from "../services/paymentAudit";
import { eq, and, asc, sql, like, lt, lte, gte, ne, inArray, or, desc, count, type SQL } from "drizzle-orm";
import type { Db } from "../db";
import { categories, orders, orderStatusHistory, products, spamFlags, paymentAttempts, paymentAuditEvents, paymentWebhookEvents } from "../schema";
import { updatedAtBucketCondition } from "../shared/versionGuard";
import { likePattern } from "../shared/listQuery";
import { lagosDayStart } from "../abuse/orderEvidence";

// §5.4b — the only transitions legal in V1. Checked here, not trusted from callers.
// Phase 7a additions: cancelled and not_picking are terminal except for reversal,
// which restores the pre_cancellation_status atomically in one statement.
const LEGAL_TRANSITIONS: Record<string, string[]> = {
  awaiting_payment: ["paid", "failed", "cancelled"],
  paid: ["delivered", "cancelled"],
  confirmed_cod: ["delivered", "cancelled"],
  failed: ["awaiting_payment", "paid", "cancelled"],
  delivered: [],
  cancelled: [],
  not_picking: [],
};

export type OrderRow = typeof orders.$inferSelect;

function updatedAtVersionCondition(expectedUpdatedAt: Date): SQL {
  // PostgreSQL timestamps retain microseconds, while Date/JSON preserve only
  // milliseconds. Match the millisecond bucket sent to the browser instead of
  // comparing against a timestamp whose remaining precision was truncated.
  // The bucket binds naive wall-clock strings rather than this Date directly —
  // see shared/versionGuard for why a Date parameter lands hours away from the
  // stored value and turned every guarded write into a spurious conflict.
  return updatedAtBucketCondition(orders.updatedAt, expectedUpdatedAt);
}

export const ordersRepo = {
  async findByIdempotencyKey(db: Db, idempotencyKey: string): Promise<OrderRow | null> {
    const [row] = await db.select().from(orders)
      .where(eq(orders.idempotencyKey, idempotencyKey)).limit(1);
    return row ?? null;
  },

  /**
   * Deliberately case-insensitive, and this is load-bearing rather than tidy.
   *
   * The only caller is the payment webhook, which looks the order up by the
   * reference the payment provider echoed back. That value can differ in case
   * from what we stored — every reference written before the lowercase format
   * is uppercase, and a provider is free to normalise what it echoes — and a
   * plain `eq()` comparison in Postgres is case-sensitive. Missing here means
   * `order_not_found`, which means a paid order is never marked paid.
   *
   * Cost: this can no longer use the UNIQUE index on `reference`, so it is a
   * scan of the orders table. That is one scan per webhook on a table we
   * control, and it only happens after a signature check has already passed.
   */
  async findByReference(db: Db, reference: string): Promise<OrderRow | null> {
    const [row] = await db.select().from(orders)
      .where(sql`lower(${orders.reference}) = lower(${reference})`).limit(1);
    return row ?? null;
  },

  /** The product's display name and slug for an order's detail screen (the detail row itself only carries productId). */
  async productLabelFor(db: Db, productId: number): Promise<{ productName: string; productSlug: string }> {
    const [row] = await db.select({ productName: products.name, productSlug: products.slug })
      .from(products).where(eq(products.id, productId)).limit(1);
    return row ?? { productName: "", productSlug: "" };
  },

  async findById(db: Db, id: number): Promise<OrderRow | null> {
    const [row] = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
    return row ?? null;
  },

  /**
   * Insert a new order. If two requests race with the same idempotency key,
   * the UNIQUE constraint on idempotency_key rejects the loser — the caller
   * (orderService) catches that and re-fetches the winner's row.
   */
  /** A flagged order whose bot check later succeeded (same idempotency key): upgrade it. Never downgrades. */
  async setBotCheck(db: Db, id: number, status: "verified"): Promise<void> {
    await db.update(orders).set({ botCheck: status }).where(eq(orders.id, id));
  },

  /**
   * Record what Cloudflare said, but ONLY while the order still carries one of the states it could have been stored with.
   * A late or repeated answer therefore cannot overwrite a more authoritative state (a verified order is never downgraded,
   * a result that arrives after another has landed changes nothing).
   */
  async setBotCheckIf(db: Db, id: number, status: "verified" | "failed", onlyFrom: string[]): Promise<void> {
    await db.update(orders).set({ botCheck: status })
      .where(and(eq(orders.id, id), inArray(orders.botCheck, onlyFrom)));
  },

  /**
   * Internal review labels for an order. Adds to what is there, never removes, and never touches anything the customer sees.
   * `duplicateRefs` is written only when given (a probable-duplicate pointer), so a later flag cannot erase an earlier one.
   */
  async addRisk(
    db: Db, id: number,
    risk: { flags: string[]; duplicateRefs?: Array<{ id: number; reference: string; reason: string; minutesApart: number }> },
  ): Promise<void> {
    if (risk.flags.length === 0 && !risk.duplicateRefs?.length) return;
    await db.update(orders).set({
      // array_cat then de-duplicate, so replays and races cannot pile the same flag up
      riskFlags: sql`(SELECT COALESCE(array_agg(DISTINCT f), '{}') FROM unnest(${orders.riskFlags} || ARRAY[${sql.join(risk.flags.map((f) => sql`${f}`), sql`, `)}]::text[]) AS f)`,
      ...(risk.duplicateRefs?.length ? { duplicateRefs: risk.duplicateRefs } : {}),
    }).where(eq(orders.id, id));
  },

  /**
   * Open orders that might be the same purchase as one just placed: same product, last 24h, not deleted, and sharing a
   * phone/WhatsApp number or the same name and address. Candidates only - src/abuse/duplicateOrders.ts decides.
   */
  async duplicateCandidates(db: Db, input: {
    productId: number; excludeId: number; since: Date; ip?: string | null; numbers: string[]; rawNumbers: string[]; nameLower: string; addressLower: string;
  }): Promise<OrderRow[]> {
    const identity: SQL[] = [];
    if (input.numbers.length) identity.push(inArray(orders.phoneNorm, input.numbers));
    if (input.rawNumbers.length) identity.push(inArray(orders.whatsapp, input.rawNumbers), inArray(orders.phone, input.rawNumbers));
    if (input.nameLower && input.addressLower) {
      identity.push(and(sql`lower(${orders.customerName}) = ${input.nameLower}`, sql`lower(${orders.address}) = ${input.addressLower}`)!);
    }
    // Same product and the same person - or ANY recent order from the same address (a label for a person, never a refusal), in the SAME query.
    const sameIp = input.ip ? eq(orders.createdFromIp, input.ip) : undefined;
    const samePerson = identity.length ? and(eq(orders.productId, input.productId), or(...identity)) : undefined;
    const either = or(samePerson, sameIp);
    if (!either) return [];
    return db.select().from(orders).where(and(
      ne(orders.id, input.excludeId),
      gte(orders.createdAt, input.since),
      sql`${orders.deletedAt} IS NULL`,
      sql`${orders.status} NOT IN ('delivered','cancelled')`,
      either,
)).orderBy(desc(orders.createdAt)).limit(25);
  },

  /**
   * The same order sent again within `seconds` from the same address: same product, package, quantity, payment method,
   * phone and name. A reload, a second tab or a double tap produces this; it is the SAME order, so the caller reuses it
   * instead of storing a second row. The window is measured in SQL so it uses the same clock as created_at.
   */
  async findRecentSameOrder(db: Db, q: {
    ip: string; productId: number; packageId: string | null; quantity: number; paymentMethod: string;
    phone: string; nameLower: string; seconds: number;
  }): Promise<OrderRow | null> {
    const [row] = await db.select().from(orders).where(and(
      eq(orders.createdFromIp, q.ip),
      eq(orders.productId, q.productId),
      sql`${orders.packageId} IS NOT DISTINCT FROM ${q.packageId}`,
      eq(orders.quantity, q.quantity),
      sql`${orders.paymentMethod} = ${q.paymentMethod}`,
      eq(orders.phone, q.phone),
      sql`lower(${orders.customerName}) = ${q.nameLower}`,
      sql`${orders.deletedAt} IS NULL`,
      // A payment that failed or was cancelled is not "the same order" to place again: the customer is allowed to try once more.
      sql`${orders.status} <> 'failed'`,
      sql`${orders.createdAt} >= now() - make_interval(secs => ${q.seconds})`,
    )).orderBy(asc(orders.createdAt)).limit(1);
    return row ?? null;
  },

  /** When this address or phone last had a Pay now payment cancelled/declined AFTER reaching Paystack's page (newest first, at most `limit`, last 24h). */
  async recentFailedPayments(db: Db, q: { ip: string | null; phoneNorm: string | null; limit: number }): Promise<Date[]> {
    const who: SQL[] = [];
    if (q.ip) who.push(eq(orders.createdFromIp, q.ip));
    if (q.phoneNorm) who.push(eq(orders.phoneNorm, q.phoneNorm));
    if (who.length === 0) return [];
    const rows = await db.select({ at: orders.createdAt }).from(orders).where(and(
      eq(orders.status, "failed"), eq(orders.paymentMethod, "pay_now"), sql`${orders.deletedAt} IS NULL`,
      // Only payments the customer actually reached Paystack's page for (a checkout link was made). A failure on OUR side - Paystack not set up,
      // Paystack down, a refused initialize - never reached the customer's hands and is never counted against them.
      sql`EXISTS (SELECT 1 FROM payment_attempts a WHERE a.order_id = ${orders.id} AND a.checkout_url IS NOT NULL)`,
      sql`${orders.createdAt} >= now() - interval '24 hours'`, or(...who),
    )).orderBy(desc(orders.createdAt)).limit(q.limit);
    return rows.map((r) => r.at);
  },

  /** Orders from this address in the last hour that went through without a verified bot check. */
  async unverifiedFromIpInLastHour(db: Db, ip: string): Promise<number> {
    const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(orders)
      .where(and(eq(orders.createdFromIp, ip), inArray(orders.botCheck, ["missing", "unverified", "failed"]),
        // In SQL, so the window and created_at (defaultNow) are measured by the same clock.
        sql`${orders.createdAt} >= now() - interval '1 hour'`));
    return row?.n ?? 0;
  },

  async insert(db: Db, input: typeof orders.$inferInsert): Promise<OrderRow> {
    const [row] = await db.insert(orders).values(input).returning();
    return row;
  },

  async writeStatusHistory(
    db: Db,
    orderId: number,
    oldStatus: string | null,
    newStatus: string,
    changedBy: string,
    reason?: string,
  ) {
    await db.insert(orderStatusHistory).values({
      orderId, oldStatus, newStatus, changedBy, reason: reason ?? null,
    });
  },

  /**
   * §5.4b — atomic, conditional status transition. Never read-then-write:
   * the WHERE clause is what makes concurrent callers (webhook + reconcile,
   * or two webhook deliveries) safe. Exactly one caller ever sees `applied: true`
   * for a given fromStatus->toStatus pair on one order.
   */
  async applyStatusTransition(
    db: Db,
    orderId: number,
    fromStatus: string,
    toStatus: string,
    changedBy: string,
    reason?: string,
  ): Promise<{ applied: boolean; order: OrderRow | null; illegal?: boolean }> {
    const allowed = LEGAL_TRANSITIONS[fromStatus] ?? [];
    if (!allowed.includes(toStatus)) {
      return { applied: false, order: await this.findById(db, orderId), illegal: true };
    }

    const updated = await db.update(orders)
      .set({ status: toStatus as OrderRow["status"], updatedAt: new Date() })
      .where(and(eq(orders.id, orderId), eq(orders.status, fromStatus as OrderRow["status"])))
      .returning();

    if (updated.length === 0) {
      // Someone else already transitioned this order first. No-op, not an error.
      return { applied: false, order: await this.findById(db, orderId) };
    }

    await this.writeStatusHistory(db, orderId, fromStatus, toStatus, changedBy, reason);
    return { applied: true, order: updated[0] };
  },

  async applyPaymentResult(
    db: Db,
    input: {
      attemptId: number | null;
      orderId: number;
      provider: string;
      reference: string;
      amountKobo: number;
      currency: string;
      target: "paid" | "failed";
      transactionId: string | null;
      providerDomain: "test" | "live" | null;
      source: string;
      currentOrderStatus: string;
      failureCode?: string | null;
      /** The provider's own word for the outcome ("success", "failed", "abandoned"...), kept in the trail. */
      providerStatus?: string | null;
    },
  ): Promise<{ applied: boolean; order: OrderRow | null }> {
    // One PostgreSQL function call atomically updates the attempt, legacy order
    // status projection, history and durable notification outbox. This works
    // with Neon HTTP, where an interactive transaction is not available.
    await db.execute(sql`SELECT apply_payment_result(
      ${input.attemptId}, ${input.orderId}, ${input.provider}, ${input.reference},
      ${input.amountKobo}, ${input.currency}, ${input.target}, ${input.transactionId},
      ${input.providerDomain}, ${input.source}, ${input.failureCode ?? null}
    )`);
    const order = await this.findById(db, input.orderId);
    const applied = Boolean(order && order.status !== input.currentOrderStatus);
    // The trail: every confirmation is recorded with where it came from, so a webhook, the browser callback and the reconciler that
    // all report the same payment show up as separate lines (only the first one changes the order: applied = true).
    const abandoned = input.target === "failed" && input.providerStatus === "abandoned";
    await recordPaymentEvent(db, {
      orderId: input.orderId, attemptId: input.attemptId, provider: input.provider,
      eventType: input.target === "paid" ? "payment_succeeded" : abandoned ? "payment_abandoned_by_customer" : "payment_failed",
      outcome: input.target === "paid" ? "paid" : abandoned ? "cancelled" : "failed",
      detail: {
        source: input.source, reference: input.reference, transactionId: input.transactionId, providerDomain: input.providerDomain,
        amountKobo: input.amountKobo, currency: input.currency, providerStatus: input.providerStatus ?? null, failureCode: input.failureCode ?? null,
        applied, orderStatusBefore: input.currentOrderStatus, orderStatusAfter: order?.status ?? null,
      },
    });
    return { applied, order };
  },

  async reservePaymentAttempt(
    db: Db,
    input: {
      orderId: number;
      provider: string;
      reference: string;
      idempotencyKey: string;
      amountKobo: number;
      currency: string;
      retry: boolean;
      /** false: only reserve; the caller claims the row itself and does not need it read back (one round trip fewer). */
      readBack?: boolean;
    },
  ) {
    // The function locks the order row and serializes attempt creation against
    // a late webhook/callback success. The partial unique index remains a
    // second line of defence for one active attempt per order.
    await db.execute(sql`SELECT reserve_payment_attempt(
      ${input.orderId}, ${input.provider}, ${input.reference}, ${input.idempotencyKey},
      ${input.amountKobo}, ${input.currency}, ${input.retry}
    )`);
    if (input.readBack === false) return undefined;
    const [attempt] = await db.select().from(paymentAttempts)
      .where(eq(paymentAttempts.orderId, input.orderId))
      .orderBy(desc(paymentAttempts.id)).limit(1);
    if (!attempt) throw new Error("Payment attempt reservation did not produce a row.");
    return attempt;
  },

  async incrementRetryCount(db: Db, orderId: number) {
    const [row] = await db.update(orders)
      .set({ retryCount: sql`${orders.retryCount} + 1`, lastCheckedAt: new Date() })
      .where(eq(orders.id, orderId))
      .returning();
    return row;
  },

  async findStalePending(db: Db, olderThanMinutes: number): Promise<OrderRow[]> {
    const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);
    return db.select().from(orders)
      .where(and(eq(orders.status, "awaiting_payment"), lt(orders.createdAt, cutoff)))
      .orderBy(asc(orders.createdAt), asc(orders.id))
      .limit(25);
  },

  /**
   * The admin listing. Everything about it is server-side on purpose: a table of
   * a few thousand orders cannot be fetched whole and filtered in a browser
   * without the browser first downloading every order, including the ones it was
   * never asked to show, each of which is somebody's name, phone number and
   * address.
   *
   * The joins exist because the alternative is worse. Returning product_id and
   * letting the panel resolve names is an N+1 on the page an operator stares at
   * all day; selecting just the order columns loses the product and category, so
   * "orders for the serum in Skin Cares" could not be filtered at all. Both joins
   * are on primary keys behind non-null foreign keys, so the row count cannot
   * change and no order can be dropped or duplicated by the join.
   *
   * `search` is the normalised term (lower-cased, trimmed - see normalizeSearch), NOT a LIKE
   * pattern: buildOrderWhere escapes it and wraps it itself. (The routes used to pre-wrap it, so the
   * repo wrapped it a second time and compared the reference to a '%term%' string.)
   * The count does not repeat the joins: they cannot change the number, and only the category
   * filter reads a joined column. It runs alongside the page query rather than after it.
   */
  async listForAdmin(
    db: Db,
    opts: {
      search: string | null;
      filters: OrderListFilters;
      sort: { field: string; direction: "asc" | "desc" };
      limit: number;
      offset: number;
      // Row-level scope (Phase 6); undefined for admin/general and every v1 caller.
      scope?: SQL;
    },
  ): Promise<{ rows: OrderListItem[]; total: number }> {
    const where = buildOrderWhere(opts.search, opts.filters, opts.scope);
    const ordered = opts.sort.direction === "asc"
      ? asc(orderSortColumn(opts.sort.field))
      : desc(orderSortColumn(opts.sort.field));

    const rowsQuery = db
      .select({
        order: orders,
        productName: products.name,
        productSlug: products.slug,
        categoryName: categories.name,
      })
      .from(orders)
      .innerJoin(products, eq(orders.productId, products.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .where(where)
      // The tie-break is what makes the page boundary stable. Ordered by
      // created_at alone, two orders in the same second can appear on page 1 and
      // again on page 2, and an operator marking the second copy delivered is
      // acting on a row they already acted on.
      .orderBy(ordered, desc(orders.id))
      .limit(opts.limit)
      .offset(opts.offset);

    // Same WHERE, one number. A count that drifted from the page query shows pagination that
    // lies: a next button to a page with nothing on it. The WHERE only reads a column of a
    // joined table for the category filter, so products is joined for that and nothing else
    // (the old count joined products AND categories on every request, ~90% of the list's DB time).
    const countQuery = db.select({ total: count() }).from(orders).$dynamic();
    const [rows, [{ total }]] = await Promise.all([
      rowsQuery,
      (opts.filters.categoryId
        ? countQuery.innerJoin(products, eq(orders.productId, products.id))
        : countQuery
      ).where(where),
    ]);

    return {
      rows: rows.map((row) => ({
        ...row.order,
        productName: row.productName,
        productSlug: row.productSlug,
        categoryName: row.categoryName,
      })),
      total,
    };
  },

  /**
   * Edits to the fulfilment record: what the deliverer was told, and the internal
   * note. Deliberately not the money fields - amount, unit price, discount and
   * status are a receipt of what was quoted and agreed, and editing them after the
   * fact rewrites history without leaving a trace. Payment state moves through
   * orderCrmService, which writes history and says who did it.
   *
   * expectedUpdatedAt is part of the WHERE rather than checked afterwards: a read
   * then a write is a window, and two admins editing the same customer details
   * would silently end with one of their edits gone.
   */
  async updateEditableFields(
    db: Db,
    id: number,
    patch: Partial<Pick<OrderRow, "customerName" | "phone" | "whatsapp" | "address" | "state" | "questionNotes" | "deliveredAt">>,
    expectedUpdatedAt: Date | null,
  ): Promise<OrderRow | null> {
    const where = expectedUpdatedAt === null
      ? eq(orders.id, id)
      : and(eq(orders.id, id), updatedAtVersionCondition(expectedUpdatedAt));
    const [row] = await db.update(orders).set({ ...patch, updatedAt: new Date() }).where(where).returning();
    return row ?? null;
  },

  /**
   * A status change guarded on BOTH the status and the version the caller was
   * shown. One statement, so it is atomic on its own without needing a
   * transaction - the Neon HTTP driver does not offer multi-statement ones.
   *
   * It writes no history, because history is the caller's decision: the webhook
   * path and an admin override record different things and must not share a
   * helper that decides for them. Returning null means "the row moved", which the
   * caller turns into a 409 with the current row attached.
   *
   * expectedUpdatedAt null is for a caller that has just re-read the row and is
   * racing only another transition, not another edit - which is exactly what the
   * bulk actions do, having read the status in the same request.
   */
  async guardedStatusUpdate(
    db: Db,
    id: number,
    expectedStatus: string,
    toStatus: string,
    extraPatch: Partial<typeof orders.$inferInsert> = {},
    expectedUpdatedAt: Date | null = null,
  ): Promise<OrderRow | null> {
    const conditions: ReturnType<typeof sql>[] = [
      sql`${orders.id} = ${id}`,
      sql`${orders.status} = ${expectedStatus}`,
    ];
    if (expectedUpdatedAt !== null) conditions.push(updatedAtVersionCondition(expectedUpdatedAt));
    const [row] = await db.update(orders)
      .set({ ...extraPatch, status: toStatus as OrderRow["status"], updatedAt: new Date() })
      .where(and(...conditions))
      .returning();
    return row ?? null;
  },

  /**
   * Marks delivered and stamps delivered_at in ONE statement.
   *
   * This is the single most important atomicity decision in the admin, so it is
   * worth being explicit about why it is one statement rather than a
   * read-then-write. The two columns are a fact about the same event: either the
   * order is delivered AND has a delivery time, or it is not delivered AND has
   * none. Two statements leave a window in which a crash, or a concurrent
   * reader, observes "delivered, never delivered at" or the reverse - and the
   * second of those is indistinguishable from a bug that loses money.
   *
   * The WHERE carries both the current status and the version the operator was
   * shown, so a lost update is a 409 rather than a silent overwrite.
   */
  async markDelivered(
    db: Db,
    id: number,
    expectedStatus: string,
    expectedUpdatedAt: Date | null = null,
    deliveredAt: Date = new Date(),
  ): Promise<OrderRow | null> {
    const conditions: SQL[] = [
      sql`${orders.id} = ${id}`,
      sql`${orders.status} = ${expectedStatus}`,
    ];
    if (expectedUpdatedAt !== null) conditions.push(updatedAtVersionCondition(expectedUpdatedAt));
    const [row] = await db.update(orders)
      .set({ status: "delivered", deliveredAt, updatedAt: new Date() })
      .where(and(...conditions))
      .returning();
    return row ?? null;
  },

  /**
   * Undoes a delivery: status back to whatever it was before, delivered_at NULL.
   *
   * The caller passes the status to return to rather than this hardcoding one,
   * because "revert pending" means "undo the delivery", and a pay-now order that
   * was delivered goes back to paid, not to awaiting_payment. Reverting to a
   * hardcoded status would quietly claim money that was in fact collected.
   */
  async revertDelivery(
    db: Db,
    id: number,
    toStatus: string,
    expectedUpdatedAt: Date | null = null,
  ): Promise<OrderRow | null> {
    const conditions: SQL[] = [
      sql`${orders.id} = ${id}`,
      sql`${orders.status} = 'delivered'`,
    ];
    if (expectedUpdatedAt !== null) conditions.push(updatedAtVersionCondition(expectedUpdatedAt));
    const [row] = await db.update(orders)
      .set({ status: toStatus as OrderRow["status"], deliveredAt: null, updatedAt: new Date() })
      .where(and(...conditions))
      .returning();
    return row ?? null;
  },

  /**
   * Cancel an order. Stores the current status so reversal can restore it.
   * Cancellation is allowed from any non-terminal state.
   */
  async cancel(
    db: Db,
    id: number,
    expectedStatus: string,
    expectedUpdatedAt: Date | null = null,
  ): Promise<OrderRow | null> {
    const conditions: SQL[] = [
      sql`${orders.id} = ${id}`,
      sql`${orders.status} = ${expectedStatus}`,
    ];
    if (expectedUpdatedAt !== null) conditions.push(updatedAtVersionCondition(expectedUpdatedAt));
    const [row] = await db.update(orders)
      .set({
        status: "cancelled" as OrderRow["status"],
        preCancellationStatus: expectedStatus,
        updatedAt: new Date(),
      })
      .where(and(...conditions))
      .returning();
    return row ?? null;
  },

  /**
   * Revert a cancellation: restore the status that was current when cancelled.
   * This is the only way to undo a cancellation - it restores exactly what came before.
   */
  async revertCancellation(
    db: Db,
    id: number,
    expectedUpdatedAt: Date | null = null,
  ): Promise<OrderRow | null> {
    const conditions: SQL[] = [
      sql`${orders.id} = ${id}`,
      sql`${orders.status} = 'cancelled'`,
      sql`${orders.preCancellationStatus} IS NOT NULL`,
    ];
    if (expectedUpdatedAt !== null) conditions.push(updatedAtVersionCondition(expectedUpdatedAt));
    const [row] = await db.update(orders)
      .set({
        status: sql`${orders.preCancellationStatus}::order_status`,
        preCancellationStatus: null,
        updatedAt: new Date(),
      })
      .where(and(...conditions))
      .returning();
    return row ?? null;
  },

  /**
   * Mark an order as Not Picking. This is a terminal fulfilment state, distinct
   * from cancellation. Once set, it stays unless admin explicitly reverts it.
   */
  async markNotPicking(
    db: Db,
    id: number,
    expectedStatus: string,
    expectedUpdatedAt: Date | null = null,
  ): Promise<OrderRow | null> {
    const conditions: SQL[] = [
      sql`${orders.id} = ${id}`,
      sql`${orders.status} = ${expectedStatus}`,
    ];
    if (expectedUpdatedAt !== null) conditions.push(updatedAtVersionCondition(expectedUpdatedAt));
    const [row] = await db.update(orders)
      .set({
        status: "not_picking" as OrderRow["status"],
        preNotPickingStatus: expectedStatus,
        updatedAt: new Date(),
      })
      .where(and(...conditions))
      .returning();
    return row ?? null;
  },

  /**
   * Revert Not Picking back to the previous state. Unlike cancellation reversal,
   * this requires explicit knowledge of the previous status because Not Picking
   * does not store it (it is a permanent mark, not a suspension).
   */
  async revertNotPicking(
    db: Db,
    id: number,
    expectedUpdatedAt: Date | null = null,
  ): Promise<OrderRow | null> {
    const conditions: SQL[] = [
      sql`${orders.id} = ${id}`,
      sql`${orders.status} = 'not_picking'`,
      sql`${orders.preNotPickingStatus} IS NOT NULL`,
    ];
    if (expectedUpdatedAt !== null) conditions.push(updatedAtVersionCondition(expectedUpdatedAt));
    const [row] = await db.update(orders)
      .set({
        status: sql`${orders.preNotPickingStatus}::order_status`,
        preNotPickingStatus: null,
        updatedAt: new Date(),
      })
      .where(and(...conditions))
      .returning();
    return row ?? null;
  },

  /** Ids only, newest first, for the bulk action preview: what would this affect. */
  async matchingIds(
    db: Db,
    search: string | null,
    filters: OrderListFilters,
    cap: number,
    scope?: SQL,
  ): Promise<number[]> {
    const rows = await db.select({ id: orders.id }).from(orders)
      .innerJoin(products, eq(orders.productId, products.id))
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .where(buildOrderWhere(search, filters, scope))
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(cap);
    return rows.map((row) => row.id);
  },
  async findPotentialDuplicates(db: Db, order: OrderRow, windowMinutes = 30): Promise<OrderRow[]> {
    const windowStart = new Date(order.createdAt.getTime() - windowMinutes * 60_000);
    const windowEnd = new Date(order.createdAt.getTime() + windowMinutes * 60_000);
    return db.select().from(orders).where(and(
      eq(orders.phone, order.phone),
      eq(orders.address, order.address),
      eq(orders.productId, order.productId),
      ne(orders.id, order.id),
      gte(orders.createdAt, windowStart),
      lt(orders.createdAt, windowEnd),
    ));
  },
 /**
   * The rows behind an id set, in one read. A bulk action reads the ids it is
   * about to touch rather than trusting what the browser believes they contain:
   * the statuses a page rendered two minutes ago are not a statement about the
   * database now, and every transition is checked against what is actually there.
   */
  /**
   * Every order created inside a window. Used once per page to find duplicates,
   * rather than once per row - see the note in routes/admin/orders.ts.
   *
   * It returns whole rows because the grouping is done in memory and needs phone,
   * address and product_id off each one. The window is bounded by the page being
   * displayed plus the duplicate threshold on each side, so it cannot become a
   * full-table scan however large the orders table grows.
   */
  async ordersCreatedBetween(db: Db, from: Date, to: Date): Promise<OrderRow[]> {
    return db.select().from(orders)
      .where(and(gte(orders.createdAt, from), lte(orders.createdAt, to)));
  },

  /** The audit trail for one order, newest first. Two columns plus the reason. */
  async statusHistoryForOrder(db: Db, orderId: number) {
    return db.select({
      id: orderStatusHistory.id,
      oldStatus: orderStatusHistory.oldStatus,
      newStatus: orderStatusHistory.newStatus,
      changedBy: orderStatusHistory.changedBy,
      reason: orderStatusHistory.reason,
      createdAt: orderStatusHistory.createdAt,
    })
      .from(orderStatusHistory)
      .where(eq(orderStatusHistory.orderId, orderId))
      .orderBy(desc(orderStatusHistory.id));
  },

  async findByIds(db: Db, ids: number[], scope?: SQL): Promise<OrderRow[]> {
    if (ids.length === 0) return [];
    const byId = inArray(orders.id, ids);
    // A scoped caller (mono) only ever reads their own orders out of the id set,
    // so an id they do not own silently does not exist — the same concealment a
    // scoped list gives. Admin/general pass no scope and read the set as-is.
    return db.select().from(orders).where(scope ? and(byId, scope) : byId);
  },

  /**
   * Soft-deletes one order by stamping deleted_at. Reversible and non-
   * destructive: the row, its status history and its payment record all survive,
   * because a delivered order is the only evidence a parcel arrived and a hard
   * DELETE would erase it. The list hides a soft-deleted order unless an
   * operator filters for it (see buildOrderWhere). Idempotent: deleting an
   * already-deleted order is a no-op that still reports success.
   */
  async softDelete(db: Db, id: number): Promise<boolean> {
    const deleted = await db.update(orders)
      .set({ deletedAt: sql`now()` })
      .where(and(eq(orders.id, id), sql`${orders.deletedAt} IS NULL`))
      .returning();
    return deleted.length !== 0;
  },

  /** Restores a soft-deleted order (clears deleted_at). Idempotent. */
  async restore(db: Db, id: number): Promise<boolean> {
    const restored = await db.update(orders)
      .set({ deletedAt: null })
      .where(and(eq(orders.id, id), sql`${orders.deletedAt} IS NOT NULL`))
      .returning();
    return restored.length !== 0;
  },
};
// ---------------------------------------------------------------------------
// The admin listing: filters, search and sorting, assembled here rather than
// passed through from a query string.
//
// Three rules are what make this safe instead of merely convenient:
//   - sort fields come from an allowlist, so a caller chooses an ordering and can
//     never name a column;
//   - every filter is typed and bounded before it reaches SQL;
//   - the search term is bound as a value and never spliced into text.
// ---------------------------------------------------------------------------

export const ORDER_SORT_FIELDS = [
  "createdAt", "updatedAt", "status", "amount", "reference", "phone", "deliveredAt",
] as const;

export type OrderListFilters = {
  status: string | null;
  availableAction: QuickDateKey | null;
  paymentMethod: "pay_now" | "cod" | null;
  phone: string | null;
  from: Date | null;
  to: Date | null;
  productId: number | null;
  categoryId: number | null;
  // Assignment (fulfilment routing). assignedTo = one staff member's orders;
  // unassigned = the assignment-mode view of ownerless orders.
  assignedTo: string | null;
  unassigned: boolean;
  // Soft-delete visibility. false (the default) hides deleted orders from the
  // list; true shows ONLY deleted orders (the "Deleted" filter). Never both in
  // one result - the WHERE enforces whichever is set.
  deleted: boolean;
  /** "rpf_suspect" shows only orders tagged by a rotating-phone-flood alert. Absent/null = no filter. */
  abuseTag?: "rpf_suspect" | null;
  /** Pay Now only: where the money side of the order stands. Absent/null = no filter. */
  paymentState?: PaymentStateFilter | null;
};

export type PaymentStateFilter = "awaiting" | "paid" | "failed" | "cancelled" | "needs_review";

/**
 * Turns validated query-string filters into the shape the repository wants.
 *
 * The one interesting decision is the date range. The panel sends YYYY-MM-DD
 * because that is what a person picks, and "the 3rd" means the WHOLE 3rd - so
 * 	o is pushed to 23:59:59.999 of its own day. Without that,
 * created_at <= '2026-01-03' compares against midnight and excludes nearly the
 * entire day the operator selected, which reads as a broken filter rather than as
 * a boundary condition, and is why date filters get abandoned.
 */
export function filtersFromQuery(input: {
  status?: string;
  availableAction?: QuickDateKey;
  paymentMethod?: "pay_now" | "cod";
  phone?: string;
  productId?: number;
  categoryId?: number;
  from?: string;
  to?: string;
  assignedTo?: string;
  unassigned?: "true" | "false";
  deleted?: "true" | "false";
  abuseTag?: "rpf_suspect";
  paymentState?: PaymentStateFilter;
}): OrderListFilters {
  return {
    status: input.status ?? null,
    availableAction: input.availableAction ?? null,
    paymentMethod: input.paymentMethod ?? null,
    phone: input.phone?.trim() || null,
    productId: input.productId ?? null,
    categoryId: input.categoryId ?? null,
    from: input.from ? new Date(input.from + 'T00:00:00.000') : null,
    to: input.to ? new Date(input.to + 'T23:59:59.999') : null,
    assignedTo: input.assignedTo ?? null,
    unassigned: input.unassigned === "true",
    deleted: input.deleted === "true",
    abuseTag: input.abuseTag ?? null,
    paymentState: input.paymentState ?? null,
  };
}

// ---- Quick Date presets (Africa/Lagos wall-clock) -------------------------
// The operator's "today" is Lagos, not the server's clock. Workers run in UTC,
// and a UTC midnight boundary splits every Lagos morning: an order placed
// 00:30 WAT lands on 23:30 UTC the previous day and would vanish from "today".
// lagosDayStart is the single source of truth for the day boundary; weeks are
// Monday-based (the business week) and months are calendar months. Every range
// is half-open [from, to) so a day/week/month never double-counts a boundary
// instant, which matters because createdAt carries second/microsecond stamps.
const LAGOS_OFFSET_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export type QuickDateKey =
  | "today"
  | "yesterday"
  | "this-week"
  | "last-week"
  | "this-month"
  | "last-month";

export function quickDateRange(
  key: QuickDateKey,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const startOfToday = lagosDayStart(now);
  // Lagos wall-clock fields, used for weekday and month arithmetic.
  const shifted = new Date(now.getTime() + LAGOS_OFFSET_MS);
  switch (key) {
    case "today":
      return { from: startOfToday, to: new Date(startOfToday.getTime() + DAY_MS) };
    case "yesterday":
      return { from: new Date(startOfToday.getTime() - DAY_MS), to: startOfToday };
    case "this-week":
    case "last-week": {
      // getUTCDay(): 0=Sun..6=Sat; (day+6)%7 maps Mon->0 .. Sun->6.
      const daysSinceMonday = (shifted.getUTCDay() + 6) % 7;
      const thisMonday = new Date(startOfToday.getTime() - daysSinceMonday * DAY_MS);
      if (key === "this-week") {
        return { from: thisMonday, to: new Date(thisMonday.getTime() + 7 * DAY_MS) };
      }
      return { from: new Date(thisMonday.getTime() - 7 * DAY_MS), to: thisMonday };
    }
    case "this-month":
    case "last-month": {
      const y = shifted.getUTCFullYear();
      const m = shifted.getUTCMonth();
      // First day of a Lagos calendar month, as an absolute instant.
      const monthStart = (year: number, month: number) =>
        new Date(Date.UTC(year, month, 1) - LAGOS_OFFSET_MS);
      if (key === "this-month") {
        return { from: monthStart(y, m), to: monthStart(y, m + 1) };
      }
      return { from: monthStart(y, m - 1), to: monthStart(y, m) };
    }
  }
}

export type OrderListItem = OrderRow & {
  productName: string;
  productSlug: string;
  categoryName: string | null;
};

const orderSortColumn = (field: string) => {
  switch (field) {
    case "updatedAt": return orders.updatedAt;
    case "status": return orders.status;
    case "amount": return orders.amount;
    case "reference": return orders.reference;
    case "phone": return orders.phone;
    case "deliveredAt": return orders.deliveredAt;
    default: return orders.createdAt;
  }
};

/**
 * Built once and handed to both the page query and the count query, because the
 * two drifting is how a listing ends up with a page 3 that does not exist.
 */
/**
 * Statuses whose label ("not picking") contains the term - the same match the old SQL text
 * comparison made, done here so the condition is `status IN (...)`. "not-picking" and "not_picking"
 * both find it. A term made only of separators ("_", "--") is not a status search: it would turn into
 * a lone space and match every label that has one.
 */
function statusesMatching(term: string): OrderRow["status"][] {
  const label = term.replace(/[_-]+/g, " ");
  if (label.trim() === "") return [];
  return orders.status.enumValues.filter((status) => status.replace(/_/g, " ").includes(label));
}

/**
 * Orders placed from one IP address (spam observation). A complete IPv4 address is an equality match; a partial one ("102.89.",
 * "102.89.12", an IPv6 prefix) is a prefix match, so a whole range can be pulled up. A complete address uses
 * idx_orders_ip_created; a prefix search may scan under a non-C collation (not measured at scale). Anything that does not look like an address (no dot or colon, other characters) is
 * left to the ordinary reference/phone/name search.
 */
const IP_TERM = /^[0-9a-f:.]{3,45}$/;
function ipMatch(search: string): SQL | undefined {
  const term = search.trim().toLowerCase();
  if (!IP_TERM.test(term) || !/[.:]/.test(term)) return undefined;
  const fullV4 = /^(\d{1,3}\.){3}\d{1,3}$/.test(term);
  return fullV4 ? sql`${orders.createdFromIp} = ${term}` : sql`${orders.createdFromIp} like ${term.replace(/[\\%_]/g, "\\$&") + "%"}`;
}

/**
 * Finds an order by any id its payments carry: our payment reference (every retry has its own), Paystack's reference, Paystack's
 * transaction id, the checkout access code, the idempotency key, or the webhook event id. These are exact matches (Paystack ids are
 * pasted whole from a dashboard or a support email), so they stay exact (no wildcard scan of text). Under 6
 * characters is not an id, and is left to the reference/phone/name search.
 */
function paymentIdMatch(search: string): SQL | undefined {
  // The list search arrives already lower-cased (normalizeSearch), so the ids are compared case-insensitively.
  const term = search.trim().toLowerCase();
  if (term.length < 6) return undefined;
  return sql`(
    exists (select 1 from ${paymentAttempts} pa where pa.order_id = ${orders.id} and (
      lower(pa.reference) = ${term} or lower(pa.provider_reference) = ${term} or lower(pa.provider_transaction_id) = ${term}
      or lower(pa.access_code) = ${term} or lower(pa.idempotency_key) = ${term}))
    or exists (select 1 from ${paymentWebhookEvents} we join ${paymentAttempts} pa2 on pa2.reference = we.payment_reference
      where pa2.order_id = ${orders.id} and lower(we.event_id) = ${term})
  )`;
}

/**
 * The Pay Now state filter. It is always Pay Now only (COD has no payment attempts). "paid" and "failed" read the attempts, not the
 * order status, because a paid order moves on to delivered and must still count as paid.
 */
function paymentStateCondition(state: PaymentStateFilter): SQL {
  const attempt = (statuses: string[]) => sql`exists (select 1 from ${paymentAttempts} pa where pa.order_id = ${orders.id}
    and pa.status in (${sql.join(statuses.map((x) => sql`${x}`), sql`, `)}))`;
  const noSuccess = sql`not ${attempt(["succeeded", "overpaid"])}`;
  const payNow = sql`${orders.paymentMethod} = 'pay_now'`;
  switch (state) {
    case "awaiting": return sql`(${payNow} and ${orders.status} = 'awaiting_payment')`;
    case "paid": return sql`(${payNow} and ${attempt(["succeeded", "overpaid"])})`;
    case "failed": return sql`(${payNow} and ${noSuccess} and ${attempt(["failed"])})`;
    case "cancelled": return sql`(${payNow} and ${noSuccess} and (${attempt(["cancelled"])}
      or exists (select 1 from ${paymentAuditEvents} pae where pae.order_id = ${orders.id} and pae.event_type = 'payment_abandoned_by_customer')))`;
    case "needs_review": return sql`(${payNow} and (${attempt(["unknown", "overpaid"])}
      or exists (select 1 from ${paymentAuditEvents} pae where pae.order_id = ${orders.id} and pae.outcome in ('manual_review', 'rejected'))))`;
  }
}

function buildOrderWhere(search: string | null, filters: OrderListFilters, scope?: SQL) {
  const conditions = [];

  if (search) {
    // Three ways a person finds one order among thousands: they have the reference, they have
    // the phone number, or they remember the name. Each is a substring match, so a fragment from
    // anywhere in a reference or a number (the last four digits) finds it. A leading-wildcard LIKE
    // cannot use a btree, so each field has a trigram index (migration 0038) and Postgres answers
    // the OR with a bitmap union. Terms under three characters cannot use a trigram index and
    // scan, as they always did. Status is resolved to the matching enum values here, so it is
    // `status IN (...)` and not a text comparison on every row.
    const pattern = likePattern(search);
    conditions.push(or(
      sql`lower(${orders.reference}) like ${pattern}`,
      sql`${orders.phone} like ${pattern}`,
      sql`lower(${orders.customerName}) like ${pattern}`,
      statusesMatching(search).length ? inArray(orders.status, statusesMatching(search)) : undefined,
      paymentIdMatch(search),
      ipMatch(search),
    ));
  }
  if (filters.status) conditions.push(eq(orders.status, filters.status as OrderRow["status"]));
  // Quick Date presets resolve to a half-open Lagos-calendar range against the
  // placed-date column (created_at). Uses createdAt (the placed timestamp) and a
  // Lagos boundary - not a UTC server boundary - see quickDateRange for why.
  if (filters.availableAction) {
    const { from, to } = quickDateRange(filters.availableAction);
    conditions.push(gte(orders.createdAt, from));
    conditions.push(lt(orders.createdAt, to));
  }
  if (filters.paymentMethod) conditions.push(eq(orders.paymentMethod, filters.paymentMethod));
  if (filters.abuseTag) conditions.push(eq(orders.abuseTag, filters.abuseTag));
  if (filters.paymentState) conditions.push(paymentStateCondition(filters.paymentState));
  if (filters.phone) conditions.push(like(orders.phone, filters.phone + "%"));
  if (filters.from) conditions.push(gte(orders.createdAt, filters.from));
  if (filters.to) conditions.push(lte(orders.createdAt, filters.to));
  if (filters.productId) conditions.push(eq(orders.productId, filters.productId));
  // The only condition that reaches outside the orders table, and the reason the
  // count query has to repeat the joins rather than skip them.
  if (filters.categoryId) conditions.push(eq(products.categoryId, filters.categoryId));
  // Assignment filters (fulfilment routing). assignedTo is one staff member's
  // orders; unassigned is the assignment-mode queue: ownerless orders that are
  // still actionable - delivered and spam-flagged orders are finished or toxic,
  // so they never appear there and cannot be pulled back in by assignment.
  // Both are direct equality/IS NULL on an indexed column - never a function
  // on the column - so idx_orders_scope (assigned_to, status, created_at) serves them.
  if (filters.assignedTo) conditions.push(eq(orders.assignedTo, filters.assignedTo));
  if (filters.unassigned) conditions.push(and(
    sql`${orders.assignedTo} IS NULL`,
    ne(orders.status, "delivered"),
    sql`${orders.phoneNorm} NOT IN (SELECT ${spamFlags.phoneNorm} FROM ${spamFlags} WHERE ${spamFlags.revertedAt} IS NULL)`,
  )!);
  // Soft-delete visibility. Default (deleted=false) hides deleted orders from
  // the list entirely; the explicit "Deleted" filter (deleted=true) shows ONLY
  // them. This is why the list query, not the UI, owns the rule: a deleted order
  // must be invisible unless an operator asks for it, and asking is one filter.
  if (filters.deleted) conditions.push(sql`${orders.deletedAt} IS NOT NULL`);
  else conditions.push(sql`${orders.deletedAt} IS NULL`);

  // Row-level scope (Phase 6). A mono operator only ever sees their own
  // assigned orders; admin/general pass no scope and are untouched, so the v1
  // console (which never passes one) behaves exactly as before. Folded in last
  // and ANDed with everything above — it can only ever narrow the result set.
  if (scope) conditions.push(scope);

  return conditions.length === 0 ? undefined : and(...conditions);
}
