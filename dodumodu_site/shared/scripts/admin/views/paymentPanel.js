// The "Payment" part of the order detail modal: what state the money is in, in plain words, and the references an auditor needs.
//
// Two rules, same as the rest of the admin:
//   * Nothing here decides anything. The server sends the order, its payment attempts and its audit trail; this file only words them.
//   * The wording lives in the tables below, so a new state or event is one line of data, not a code change. An id this file has not
//     heard of still renders (humanised), never blank and never as a class name built from server text.

import { el, formatNaira, formatDateTime } from "../dom.js";
import { definitionList, copyToClipboard, toast } from "../ui.js";

/* ------------------------------------------------------------------ wording */

/** What each ORDER state means for a Pay now order. `awaiting_payment` is the one people ask about, so it says what it is NOT. */
const ORDER_STATE = {
  awaiting_payment: {
    label: "Awaiting customer payment", tone: "warn",
    text: "The customer was sent to Paystack and Paystack has not confirmed a payment yet. This is not about money waiting to reach your bank: no payment has been confirmed. It changes to Paid by itself.",
  },
  paid: {
    label: "Paid", tone: "ok",
    text: "Paystack confirmed this payment and the amount and currency match the order. When Paystack pays out to your bank is Paystack's own schedule and is not tracked here.",
  },
  failed: {
    label: "Payment failed", tone: "bad",
    text: "The payment did not go through: the customer cancelled, the card was declined or the session expired, or Paystack could not start it. The customer can try again from the order page.",
  },
};
const COD_STATE = {
  label: "Pay on delivery", tone: "info",
  text: "No online payment was asked for. The rider collects the money when the order is delivered.",
};

/** One payment attempt = one trip to Paystack's checkout. A failed order can have several. */
const ATTEMPT_STATUS = {
  pending: { label: "Waiting for customer", tone: "warn" },
  succeeded: { label: "Paid", tone: "ok" },
  failed: { label: "Failed", tone: "bad" },
  cancelled: { label: "Cancelled", tone: "bad" },
};

/** What a timeline row means to the person reading it. */
const EVENT_LABEL = {
  checkout_created: "Sent to Paystack checkout",
  checkout_resumed: "Existing checkout reopened",
  checkout_init_unknown: "Paystack did not answer when starting checkout",
  retry_checkout_created: "New checkout started for a retry",
  callback_returned: "Customer came back from Paystack",
  webhook_received: "Paystack sent a payment notice",
  payment_succeeded: "Payment confirmed",
  payment_failed: "Payment failed",
  payment_abandoned_by_customer: "Customer left without paying",
  payment_review_required: "Needs a person to check",
  payment_verification_mismatch: "Paystack's answer did not match the order",
  callback_verification_mismatch: "Paystack's answer did not match the order",
  reconciliation_verification_mismatch: "Paystack's answer did not match the order",
  attempt_provider_mismatch: "Payment came from a different provider",
  unsupported_webhook_event: "Paystack notice ignored (not a payment)",
};

/** How a payment got settled, from the audit detail's `source`. */
const SETTLED_BY = {
  paystack_webhook: "Paystack webhook (instant)",
  paystack_webhook_retry: "Paystack webhook (retried by the background job)",
  paystack_callback_verify: "Customer's return from Paystack, checked with Paystack",
  payment_reconcile: "Background check (every 5 minutes)",
  payment_attempt_recovery: "Background recovery of a stuck attempt",
  provider_initialization_failed: "Paystack could not start the payment",
  manual: "Admin override",
};

const OUTCOME_TONE = { ok: "ok", paid: "ok", failed: "bad", rejected: "bad", manual_review: "warn", cancelled: "bad", info: "neutral", ignored: "neutral" };
const OUTCOME_LABEL = { ok: "OK", paid: "Paid", failed: "Failed", rejected: "Rejected", manual_review: "Needs review", cancelled: "Cancelled", info: "Info", ignored: "Ignored" };

const humanise = (id) => String(id ?? "").replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) || "—";
const badge = (tone, text) => el("span", { class: `badge badge-${["ok", "warn", "bad", "info"].includes(tone) ? tone : "neutral"}`, text });

/* ------------------------------------------------------------------ pieces */

/** A reference an auditor will paste into Paystack's dashboard: monospaced, selectable in one tap, with a copy button. */
function reference(value, what) {
  if (!value) return el("span", { class: "muted", text: "Not returned" });
  const copy = el("button", { type: "button", class: "button button-small", text: "Copy", "aria-label": `Copy ${what}` });
  copy.addEventListener("click", async () => {
    const ok = await copyToClipboard(String(value));
    toast(ok ? `${what} copied` : "Could not copy: your browser blocked the clipboard", ok ? "success" : "error");
  });
  return el("span", { class: "payment-ref" }, el("code", { class: "reference", text: String(value) }), copy);
}

const environmentLabel = (domain) =>
  domain === "test" ? badge("warn", "Test mode (no real money)")
    : domain === "live" ? badge("ok", "Live")
      : el("span", { class: "muted", text: "Not known yet" });

const byNewest = (a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || ""));

function settledBy(audit) {
  const done = (audit || []).filter((e) => e.eventType === "payment_succeeded" || e.eventType === "payment_failed").sort(byNewest)[0];
  const source = done && done.detail && done.detail.source;
  return source ? (SETTLED_BY[source] || humanise(source)) : null;
}

/* ------------------------------------------------------------------ sections */

/** The summary an operator reads first: state in words, the amount, and the references. */
function summary(order, attempts, audit) {
  const isCod = order.paymentMethod === "cod";
  const state = isCod ? COD_STATE : (ORDER_STATE[order.status] || { label: humanise(order.status), tone: "neutral", text: "" });
  const latest = [...attempts].sort(byNewest)[0] || null;
  const done = settledBy(audit);

  return el("div", { class: "payment-summary" },
    el("div", { class: "payment-state" }, badge(state.tone, state.label)),
    state.text ? el("p", { class: "muted payment-state-text", text: state.text }) : null,
    definitionList([
      ["Order reference", reference(order.reference, "Order reference")],
      ["Amount", el("span", { class: "strong", text: formatNaira(order.amount) })],
      ...(isCod ? [] : [
        ["Payment reference", reference(latest && latest.reference, "Payment reference")],
        ["Paystack transaction", reference(latest && latest.providerTransactionId, "Paystack transaction ID")],
        ["Paystack environment", environmentLabel(latest && latest.providerDomain)],
        ["Last checked with Paystack", latest && latest.lastVerifiedAt ? formatDateTime(latest.lastVerifiedAt) : el("span", { class: "muted", text: "Not yet" })],
        ["Settled by", done || el("span", { class: "muted", text: order.status === "awaiting_payment" ? "Not settled yet" : "—" })],
        ["Attempts", String(attempts.length)],
      ]),
    ]));
}

function attemptBlock(attempt, index, total) {
  const status = ATTEMPT_STATUS[attempt.status] || { label: humanise(attempt.status), tone: "neutral" };
  return el("div", { class: "detail-block" },
    el("div", { class: "payment-attempt-head" },
      el("strong", { text: `Attempt ${total - index} of ${total}` }),
      badge(status.tone, status.label)),
    definitionList([
      ["Payment reference", reference(attempt.reference, "Payment reference")],
      ["Amount", `${formatNaira(attempt.amountKobo)} ${attempt.currency || ""}`.trim()],
      ["Paystack transaction", reference(attempt.providerTransactionId, "Paystack transaction ID")],
      ["Paystack access code", reference(attempt.accessCode, "Access code")],
      ["Started", attempt.createdAt ? formatDateTime(attempt.createdAt) : "—"],
      ["Last checked with Paystack", attempt.lastVerifiedAt ? formatDateTime(attempt.lastVerifiedAt) : el("span", { class: "muted", text: "Not yet" })],
      ["Environment", environmentLabel(attempt.providerDomain)],
      ["Failure code", attempt.failureCode || el("span", { class: "muted", text: "None" })],
      ["Idempotency key", el("code", { class: "reference", text: attempt.idempotencyKey || "—" })],
    ]));
}

function eventBlock(event) {
  const detail = event.detail && typeof event.detail === "object" ? event.detail : {};
  const via = detail.source ? (SETTLED_BY[detail.source] || humanise(detail.source)) : null;
  return el("div", { class: "detail-block" },
    el("div", { class: "payment-attempt-head" },
      el("strong", { text: EVENT_LABEL[event.eventType] || humanise(event.eventType) }),
      badge(OUTCOME_TONE[event.outcome], OUTCOME_LABEL[event.outcome] || humanise(event.outcome))),
    definitionList([
      ["When", event.createdAt ? formatDateTime(event.createdAt) : "—"],
      ["Attempt", event.paymentAttemptId ? `#${event.paymentAttemptId}` : el("span", { class: "muted", text: "Whole order" })],
      ...(detail.reference ? [["Payment reference", reference(detail.reference, "Payment reference")]] : []),
      ...(detail.transactionId ? [["Paystack transaction", reference(detail.transactionId, "Paystack transaction ID")]] : []),
      ...(via ? [["Through", via]] : []),
      ["Event code", el("code", { class: "reference", text: event.eventType || "—" })],
    ]),
    // The full record stays one tap away: nothing the old view showed is lost, it is just no longer the first thing read.
    el("details", { class: "payment-raw" },
      el("summary", { class: "muted", text: "Full record" }),
      el("pre", { class: "mono", text: JSON.stringify(detail, null, 2) })));
}

/**
 * The whole payment part of the order modal, as an array of nodes to spread into it.
 * `attempts` and `audit` are what GET /orders/:id already returns (paymentAttempts, paymentAudit).
 */
export function paymentSection(order, attemptsIn, auditIn) {
  const attempts = Array.isArray(attemptsIn) ? attemptsIn : [];
  const audit = Array.isArray(auditIn) ? auditIn : [];
  const sortedAttempts = [...attempts].sort(byNewest);
  return [
    el("h3", { class: "detail-heading", text: "Payment" }),
    summary(order, attempts, audit),

    ...(order.paymentMethod === "cod" ? [] : [
      el("h3", { class: "detail-heading", text: "Payment attempts" }),
      sortedAttempts.length === 0
        ? el("p", { class: "muted", text: "No recorded payment attempts. Historical OPay payments may predate the attempt ledger." })
        : sortedAttempts.map((attempt, index) => attemptBlock(attempt, index, sortedAttempts.length)),

      el("h3", { class: "detail-heading", text: "What happened (newest first)" }),
      audit.length === 0
        ? el("p", { class: "muted", text: "No payment events recorded." })
        : audit.map(eventBlock),
    ]),
  ].flat();
}
