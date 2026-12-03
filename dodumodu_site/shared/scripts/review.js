// The compact "review your order" shown above the Place order button. Pure data in, rows out; the DOM part only prints them.
// Every figure comes from the price card's own breakdown (the same numbers the server recomputes), so this adds no pricing rule.
import { formatNaira, formatBps } from "./pricing.js";
import { deliveryKind, FREE_DELIVERY_TEXT, WAYBILL_TEXT } from "./deliveryNote.js";

const PAYMENT_TEXT = { pay_now: "Pay Now (secure online payment)", cod: "Pay on Delivery" };
const NOT_CHOSEN = "Not chosen yet";

/**
 * @param {object} v  product name, package label (or null), quantity, breakdown ({subtotal, discountAmount, discountBps | discountPercent,
 *                    amount}), state, freeStates, deliveryDay (label or ""), paymentMethod.
 * @returns {Array<{label:string, value:string, tone?:string}>} empty when there is nothing to review yet.
 */
export function reviewRows(v) {
  if (!v.breakdown) return [];
  const b = v.breakdown;
  const rows = [{ label: "Product", value: v.productName }];
  if (v.packageLabel) rows.push({ label: "Package", value: v.packageLabel });
  rows.push({ label: "Quantity", value: String(v.quantity) });
  rows.push({ label: "Subtotal", value: formatNaira(b.subtotal) });
  if (b.discountAmount > 0) {
    const pct = b.discountBps != null ? formatBps(b.discountBps) : String(b.discountPercent);
    rows.push({ label: `Discount (${pct}%)`, value: `−${formatNaira(b.discountAmount)}`, tone: "discount" });
  }
  rows.push({ label: "Product amount", value: formatNaira(b.amount), tone: "total" });
  if (Array.isArray(v.freeStates)) { // a page without the backend's delivery rules makes no delivery claim
    const kind = deliveryKind(v.state, v.freeStates);
    rows.push({ label: "Delivery", value: kind === "free" ? FREE_DELIVERY_TEXT : kind ? WAYBILL_TEXT : NOT_CHOSEN });
  }
  rows.push({ label: "Delivery Day", value: v.deliveryDay || NOT_CHOSEN });
  rows.push({ label: "Payment", value: PAYMENT_TEXT[v.paymentMethod] || NOT_CHOSEN });
  return rows;
}

export function renderReview(sectionEl, listEl, rows) {
  if (!sectionEl || !listEl) return;
  sectionEl.hidden = rows.length === 0;
  listEl.replaceChildren(...rows.flatMap((r) => {
    const dt = document.createElement("dt");
    dt.textContent = r.label;
    const dd = document.createElement("dd");
    dd.textContent = r.value; // textContent: a product or package name is admin text, never markup
    if (r.tone) { dt.dataset.tone = r.tone; dd.dataset.tone = r.tone; }
    return [dt, dd];
  }));
}
