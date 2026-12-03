// Checkout UX: wording, the delivery note, the order review, optional WhatsApp and the Delivery Day labels. Pure modules + the built page.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { deliveryNote, deliveryKind, FREE_DELIVERY_TEXT, WAYBILL_TEXT } from "../shared/scripts/deliveryNote.js";
import { reviewRows } from "../shared/scripts/review.js";
import { validateOrderForm, collectOrderPayload } from "../shared/scripts/validate.js";
import { deliveryLabel, deliveryChoices } from "../shared/scripts/deliveryOptions.js";
import { NIGERIA_STATES, stateLabel } from "../shared/scripts/nigeriaStates.js";

const ok = (name) => console.log(`PASS: ${name}`);
const FREE = ["Lagos", "Ogun"]; // what the backend publishes (deliveryService.freeDeliveryStates)

/* ---- delivery responsibility: from the backend's list only ---- */
for (const s of ["Lagos", "lagos", "Lagos State", " Ogun ", "Ogun State"]) assert.equal(deliveryNote(s, FREE), FREE_DELIVERY_TEXT, s);
for (const s of NIGERIA_STATES.filter((x) => x !== "Lagos" && x !== "Ogun")) assert.equal(deliveryNote(s, FREE), WAYBILL_TEXT, s);
assert.equal(deliveryNote("", FREE), "", "no state, no sentence");
assert.equal(deliveryNote("Kano", null), "", "a page without the backend's delivery rules makes no claim");
assert.equal(deliveryKind("Kano", undefined), null);
assert.equal(FREE_DELIVERY_TEXT, "Free delivery.");
assert.equal(WAYBILL_TEXT, "Waybill is paid separately to the delivery rider on arrival.");
assert.equal(deliveryNote("Kano", ["Kano"]), FREE_DELIVERY_TEXT, "the list is the authority: change it on the backend and the note follows");
ok("delivery note: Lagos/Ogun free, all other states waybill, from the backend list only");

/* ---- all 36 states + FCT ---- */
assert.equal(NIGERIA_STATES.length, 37);
assert.equal(new Set(NIGERIA_STATES).size, 37);
assert.equal(stateLabel("Abuja"), "Abuja (FCT)");
assert.equal(stateLabel("Kano"), "Kano");
ok("state list: 36 states and the FCT, unique, FCT labelled");

/* ---- Delivery Day labels and the 3 PM WAT cutoff are unchanged ---- */
assert.equal(deliveryLabel("today"), "Today");
assert.equal(deliveryLabel("tomorrow"), "Tomorrow");
assert.equal(deliveryLabel("next_tomorrow"), "Next Tomorrow");
const wat = (h, m = 0) => new Date(Date.UTC(2026, 8, 9, h - 1, m));
assert.deepEqual(deliveryChoices(wat(14, 59)), ["today", "tomorrow", "next_tomorrow"]);
assert.deepEqual(deliveryChoices(wat(15, 0)), ["tomorrow", "next_tomorrow"]);
ok("Delivery Day: Today / Tomorrow / Next Tomorrow, today withdrawn at 15:00 WAT");

/* ---- review rows: the price card's numbers, nothing recomputed ---- */
const base = { productName: "Glow Serum", packageLabel: "", quantity: 2, state: "Lagos", freeStates: FREE, deliveryDay: "Tomorrow", paymentMethod: "pay_now" };
assert.deepEqual(reviewRows({ ...base, breakdown: null }), [], "nothing priced, nothing to review");
const plain = reviewRows({ ...base, breakdown: { subtotal: 3000000, discountAmount: 0, discountPercent: 0, amount: 3000000 } });
assert.deepEqual(plain.map((r) => r.label), ["Product", "Quantity", "Price per item", "Subtotal", "Discount saved", "Delivery", "Delivery Day", "Payment"]);
assert.equal(plain.find((r) => r.label === "Price per item").value, "₦15,000");
assert.equal(plain.find((r) => r.label === "Discount saved").value, "None");
assert.ok(!plain.some((r) => r.label === "Product amount"), "no Product amount row");
assert.equal(plain.find((r) => r.label === "Delivery").value, FREE_DELIVERY_TEXT);
assert.equal(plain.find((r) => r.label === "Payment").value, "Pay Now (secure online payment)");
const pkg = reviewRows({ ...base, packageLabel: "Glow Duo", state: "Kano", paymentMethod: "cod", breakdown: { subtotal: 3000000, discountAmount: 600000, discountBps: 2000, amount: 2400000 } });
assert.equal(pkg.find((r) => r.label === "Package").value, "Glow Duo");
assert.equal(pkg.find((r) => r.label === "Discount saved").value, "−₦6,000 (20%)");
assert.equal(pkg.find((r) => r.label === "Price per item").value, "₦15,000");
assert.equal(pkg.find((r) => r.label === "Delivery").value, WAYBILL_TEXT);
assert.equal(pkg.find((r) => r.label === "Payment").value, "Pay on Delivery");
const early = reviewRows({ ...base, state: "", deliveryDay: "", paymentMethod: "", breakdown: { subtotal: 100, discountAmount: 0, amount: 100 } });
assert.equal(early.find((r) => r.label === "Delivery").value, "Not chosen yet");
assert.equal(early.find((r) => r.label === "Delivery Day").value, "Not chosen yet");
assert.equal(early.find((r) => r.label === "Payment").value, "Not chosen yet");
assert.ok(!reviewRows({ ...base, freeStates: null, breakdown: { subtotal: 1, discountAmount: 0, amount: 1 } }).some((r) => r.label === "Delivery"), "no delivery claim without the backend list");
ok("order review: product, package, quantity, price per item, subtotal, discount saved, delivery, day, payment");

/* ---- WhatsApp optional: validated only when supplied, never copied from the phone ---- */
const formWith = (values) => ({ elements: Object.fromEntries(Object.entries({ customerName: "Ada Obi", phone: "08012345678", whatsapp: "", address: "12 Allen Avenue", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "pay_now", quantity: "1", ...values }).map(([k, v]) => [k, { value: v }])) });
const opts = { maxOrderQuantity: 10, requirePackage: false };
assert.equal(validateOrderForm(formWith({}), opts).valid, true, "no WhatsApp number is fine");
assert.equal(validateOrderForm(formWith({ whatsapp: "   " }), opts).valid, true, "blank spaces count as none");
assert.equal(validateOrderForm(formWith({ whatsapp: "12ab" }), opts).errors.whatsapp, "Enter a valid WhatsApp number");
assert.equal(validateOrderForm(formWith({ whatsapp: "08098765432" }), opts).valid, true);
assert.equal(validateOrderForm(formWith({ phone: "" }), opts).errors.phone, "Enter a valid phone number", "the phone number stays required");
const none = collectOrderPayload(formWith({}), 1);
assert.ok(!("whatsapp" in JSON.parse(JSON.stringify(none))), "an absent WhatsApp number is not sent at all");
assert.notEqual(none.whatsapp, none.phone, "the phone number is never copied into WhatsApp");
assert.equal(collectOrderPayload(formWith({ whatsapp: "08098765432" }), 1).whatsapp, "08098765432");
assert.equal(validateOrderForm(formWith({ deliveryDate: "" }), opts).errors.deliveryDate, "Choose a delivery day");
ok("WhatsApp: optional, validated only when given, never copied, omitted from the payload");

/* ---- the built page: wording ---- */
const html = readFileSync(new URL("../dist/products/glow-serum/index.html", import.meta.url), "utf8");
assert.ok(html.includes("Complete the form below with your delivery details, review your order and choose how you would like to pay."));
assert.ok(!/Pay cash or transfer when your package arrives/.test(html), "the old intro is gone");
assert.ok(/<label for="deliveryDate">Delivery Day<\/label>/.test(html) && !/Delivery date/.test(html));
assert.ok(html.includes('<option value="next_tomorrow">Next Tomorrow</option>') && !html.includes("Day after tomorrow"));
assert.ok(/<option value="today">Today<\/option>/.test(html) && /<option value="tomorrow">Tomorrow<\/option>/.test(html));
assert.ok(/<input id="whatsapp"[^>]*>/.test(html) && !/<input id="whatsapp"[^>]*required/.test(html), "WhatsApp is not required");
assert.ok(/<input id="phone"[^>]*required/.test(html), "phone stays required");
assert.ok(!/<input id="whatsapp"[^>]*autocomplete="tel"/.test(html), "the browser is not invited to fill WhatsApp from the phone number");
assert.ok(html.includes("Secure online payment. Your order is confirmed only after we verify the payment."));
assert.ok(html.includes("Pay when the package arrives, if your state and quantity are eligible."));
assert.ok(/id="order-review"/.test(html) && !/id="order-review"[^>]*hidden/.test(html) && html.includes("order-review-clip") && html.includes('id="delivery-note"'));
ok("built page: intro, Delivery Day, optional WhatsApp, payment explainer, review and delivery note");

console.log("\nAll checkout UX checks passed.");
