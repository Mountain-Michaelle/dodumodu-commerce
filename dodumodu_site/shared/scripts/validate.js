// Convenience layer only. The backend re-validates everything, including the
// same quantity bounds (§6 step 5) — this exists purely so the customer sees
// an error before a round trip.
const PHONE_RE = /^\+?[0-9]{10,14}$/;

// `packages`, when given, is the product's package mode: { selected } is how many packages are ticked. The
// quantity box does not exist then (units come from the packages), so it is not checked.
export function validateOrderForm(formEl, { maxOrderQuantity, packages = null }) {
  const errors = {};
  const get = (name) => formEl.elements[name]?.value?.trim() || "";

  if (get("customerName").length < 2) errors.customerName = "Enter your full name";
  if (!PHONE_RE.test(get("phone"))) errors.phone = "Enter a valid phone number";
  if (!PHONE_RE.test(get("whatsapp"))) errors.whatsapp = "Enter a valid WhatsApp number";
  if (get("address").length < 5) errors.address = "Enter your full delivery address";
  if (get("state").length < 2) errors.state = "Select your state";
  if (!get("deliveryDate")) errors.deliveryDate = "Choose a delivery date";
  if (packages && packages.selected < 1) errors.packages = "Choose at least one package";
  if (!get("paymentMethod")) errors.paymentMethod = "Choose a payment method";

  if (!packages) {
    const quantity = parseInt(get("quantity"), 10);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > maxOrderQuantity) {
      errors.quantity = `Enter a quantity between 1 and ${maxOrderQuantity}`;
    }
  }

  return { valid: Object.keys(errors).length === 0, errors };
}

// `selection` (a Map of package id -> count) is how a product with packages is ordered. The server works the
// units and prices out from it itself; `quantity` is sent only so an older server still understands the order.
export function collectOrderPayload(formEl, productId, selection = null, units = null) {
  const get = (name) => formEl.elements[name]?.value?.trim();
  const items = selection ? [...selection].map(([packageId, count]) => ({ packageId, count })) : null;
  return {
    productId,
    items: items || undefined,
    quantity: items ? units : parseInt(get("quantity"), 10),
    customerName: get("customerName"),
    phone: get("phone"),
    whatsapp: get("whatsapp"),
    address: get("address"),
    state: get("state"),
    deliveryDate: get("deliveryDate"),
    paymentMethod: get("paymentMethod"),
    questionNotes: get("questionNotes") || undefined,
    website: get("website") || undefined, // honeypot: empty for every real customer
  };
}
