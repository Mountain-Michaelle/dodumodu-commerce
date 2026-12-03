// Who pays for delivery, in words, for the state the customer picked. It decides nothing and carries no state names of its own:
// `freeStates` is the backend's own list (deliveryService.freeDeliveryStates), printed into the page data, so the sentence can never
// disagree with how the order is classified. No list in the page (a page published before this existed) means no claim at all.
// Delivery is never a price here: nothing is added to the product amount or to what Paystack is asked to charge.
import { isStateInList } from "./codRules.js";

export const FREE_DELIVERY_TEXT = "Free delivery.";
export const WAYBILL_TEXT = "Waybill is paid separately to the delivery rider on arrival.";

/** "free" | "waybill" | null (no state chosen, or the page carries no delivery rules). */
export function deliveryKind(state, freeStates) {
  if (!state || !Array.isArray(freeStates)) return null;
  return isStateInList(state, freeStates) ? "free" : "waybill";
}

export function deliveryNote(state, freeStates) {
  const kind = deliveryKind(state, freeStates);
  return kind === "free" ? FREE_DELIVERY_TEXT : kind === "waybill" ? WAYBILL_TEXT : "";
}
