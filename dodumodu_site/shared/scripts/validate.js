// Convenience layer only. The backend re-validates everything, including the
// same quantity bounds (§6 step 5) — this exists purely so the customer sees
// an error before a round trip.
const PHONE_RE = /^\+?[0-9]{10,14}$/;
// People type 0801 234 5678, 0801-234-5678 or +234 (801) 234 5678: the separators are dropped before the check and before sending
// (the server rule is unchanged: digits with an optional leading +).
export const cleanPhone = (v) => String(v || "").replace(/[\s\-().]/g, "");

export function validateOrderForm(formEl, { maxOrderQuantity, requirePackage }) {
  const errors = {};
  const get = (name) => formEl.elements[name]?.value?.trim() || "";
  const phone = cleanPhone(get("phone")), whatsapp = cleanPhone(get("whatsapp"));

  if (get("customerName").length < 2) errors.customerName = "Enter your full name";
  if (!PHONE_RE.test(phone)) errors.phone = "Enter a valid phone number";
  // Optional: checked only when something is typed. Never copied from the phone number.
  if (whatsapp && !PHONE_RE.test(whatsapp)) errors.whatsapp = "Enter a valid WhatsApp number";
  if (get("address").length < 5) errors.address = "Enter your full delivery address";
  if (get("state").length < 2) errors.state = "Select your state";
  if (!get("deliveryDate")) errors.deliveryDate = "Choose a delivery day";
  if (requirePackage && !get("packageId")) errors.packageId = "Choose a package";
  if (!get("paymentMethod")) errors.paymentMethod = "Please choose how you'd like to pay";

  const quantity = parseInt(get("quantity"), 10);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxOrderQuantity) {
    errors.quantity = `Enter a quantity between 1 and ${maxOrderQuantity}`;
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

export function collectOrderPayload(formEl, productId) {
  const get = (name) => formEl.elements[name]?.value?.trim();
  const packageId = get("packageId");
  return {
    productId,
    packageId: packageId || undefined,
    quantity: parseInt(get("quantity"), 10),
    customerName: get("customerName"),
    phone: cleanPhone(get("phone")),
    whatsapp: cleanPhone(get("whatsapp")) || undefined, // absent, not empty, when the customer gave none
    address: get("address"),
    state: get("state"),
    deliveryDate: get("deliveryDate"),
    paymentMethod: get("paymentMethod"),
    questionNotes: get("questionNotes") || undefined,
    website: get("website") || undefined, // honeypot: empty for every real customer
  };
}
