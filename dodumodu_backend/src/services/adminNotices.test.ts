import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { sendAdminNotice, resetAdminNotices, NOTICE_MAX_PER_HOUR, type AdminNotice } from "./adminNotices";
import { resetAdminRecipients } from "./adminRecipients";
import { sendOrderBackup, sendOrderFailureAlert, resetOrderMailCache } from "./orderBackupMailer";
import { orderEmailHtml } from "../email/templates/order-details";
import { noticeTemplate } from "../email/templates/notice";

type Mail = { from: string; to: string; subject: string; text: string; html?: string };
let mails: Mail[] = []; const realFetch = globalThis.fetch;
beforeEach(() => {
  mails = []; resetAdminNotices(); resetAdminRecipients(); resetOrderMailCache();
  globalThis.fetch = (async (_u: unknown, init?: RequestInit) => { mails.push(JSON.parse(String(init?.body))); return new Response("{}", { status: 200 }); }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });
const kv = () => { const m = new Map<string, string>(); return { m, get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } }; };
const env = (x: Record<string, unknown> = {}) => ({ RESEND_API_KEY: "re_x", AUTH_FROM_EMAIL: "Dodumo Login <login@dodumo.com>", ALERTS_FROM_EMAIL: "Dodumo Alerts <alerts@dodumo.com>",
  ORDERS_FROM_EMAIL: "Dodumo Orders <orders@dodumo.com>", ADMIN_NOTICE_EMAIL: "boss@example.com", ORDER_BACKUP_EMAIL: "orders-box@example.com", RATE_LIMIT_KV: kv(), DATABASE_URL: "postgresql://u:p@127.0.0.1:1/none", ...x }) as never;
const note = (o: Partial<AdminNotice> = {}): AdminNotice => ({ key: "k1", heading: "Payment failed", intro: "A card payment did not complete.", action: "Open the order.", facts: [["Reference", "ref_<b>1</b>"], ["Amount", "5000 NGN"], ["Empty", ""]], ...o });

test("a notice is a minimal mail from the alerts sender: heading, sentence, action, facts; html escaped; empty facts dropped", async () => {
  assert.equal(await sendAdminNotice(env(), note()), "sent");
  const m = mails[0];
  assert.equal(m.from, "Dodumo Alerts <alerts@dodumo.com>"); assert.equal(m.to, "boss@example.com"); assert.equal(m.subject, "Payment failed");
  assert.match(m.text, /Reference: ref_<b>1<\/b>/); assert.ok(!m.text.includes("Empty:"));
  assert.ok(m.html!.includes("ref_&lt;b&gt;1&lt;/b&gt;") && !m.html!.includes("<b>1</b>"));
  assert.ok(m.html!.includes("Open the order."));
});
test("the same event never mails twice; a cooldown holds across instances through KV; an hourly ceiling applies", async () => {
  const e = env();
  assert.equal(await sendAdminNotice(e, note({ cooldownMs: 3600_000 }), 1_000_000), "sent");
  assert.equal(await sendAdminNotice(e, note({ cooldownMs: 3600_000 }), 1_000_500), "counted");
  resetAdminNotices();                                       // another instance: empty memory, same KV
  assert.equal(await sendAdminNotice(e, note({ cooldownMs: 3600_000 }), 1_000_900), "counted");
  assert.equal(mails.length, 1);
  resetAdminNotices();
  for (let i = 0; i < NOTICE_MAX_PER_HOUR + 5; i++) await sendAdminNotice(env(), note({ key: `e${i}` }), 5_000_000 + i);
  assert.equal(mails.length, 1 + NOTICE_MAX_PER_HOUR);
});
test("off switch, no key, no recipients, failing provider: nothing thrown", async () => {
  assert.equal(await sendAdminNotice(env({ ADMIN_NOTICE_MODE: "off" }), note()), "skipped");
  assert.equal(await sendAdminNotice(env({ RESEND_API_KEY: "" }), note({ key: "a" })), "skipped");
  assert.equal(await sendAdminNotice(env({ ADMIN_NOTICE_EMAIL: "" }), note({ key: "b" })), "skipped");
  globalThis.fetch = (async () => new Response("no", { status: 500 })) as typeof fetch;
  assert.equal(await sendAdminNotice(env(), note({ key: "c" })), "failed");
  assert.equal(mails.length, 0);
});
test("noticeTemplate keeps the subject plain and carries a stable idempotency key", () => {
  const t = noticeTemplate({ heading: "H", intro: "i", facts: [["a", "b"]], key: "x" });
  assert.equal(t.subject, "H"); assert.equal(t.idempotencyKey, "x");
});

const order = { idempotencyKey: "11111111-1111-4111-8111-111111111111", turnstileToken: "SECRET-TOKEN", productId: 7, packageId: "trio", quantity: 2, customerName: "Ada Obi <script>", phone: "08031234567",
  address: "12 Allen Ave, Ikeja", state: "Lagos", deliveryDate: "tomorrow", paymentMethod: "cod", questionNotes: "Call before coming", extraField: "x" };
test("the order copy is a set of light tables: Customer / Order / Delivery / Notes / Source, readable values, escaped, no secrets", async () => {
  assert.equal(await sendOrderBackup(env(), order, { ip: "102.89.1.5", clientKind: "mobile" }), "sent");
  const m = mails[0];
  assert.equal(m.from, "Dodumo Orders <orders@dodumo.com>"); assert.equal(m.to, "orders-box@example.com"); assert.match(m.subject, /^New order: Ada Obi/);
  const h = m.html!;
  for (const t of ["Customer", "Order", "Delivery", "Notes", "Source", "Other details"]) assert.ok(h.includes(`>${t}</p>`), `section ${t}`);
  for (const v of ["Pay on delivery", "Tomorrow", "12 Allen Ave, Ikeja", "08031234567", "Call before coming", "102.89.1.5", "WAT (Lagos)", "extraField"]) assert.ok(h.includes(v), v);
  assert.ok(h.includes("Ada Obi &lt;script&gt;") && !h.includes("<script>"));
  assert.ok(!h.includes("SECRET-TOKEN") && !m.text.includes("SECRET-TOKEN"));
  assert.match(m.text, /customerName: Ada Obi/);              // the plain-text copy is unchanged
});
test("the order-not-saved alert leads with the reason and error in its own table, same design", async () => {
  assert.equal(await sendOrderFailureAlert(env(), null, order, { ip: null, clientKind: null }, "db_error", "connection refused"), "sent");
  const m = mails[0];
  assert.match(m.subject, /^Action needed, order not saved \(db_error\)/);
  assert.ok(m.html!.includes(">Attention</p>") && m.html!.includes("connection refused") && m.html!.includes(">Customer</p>"));
});
test("orderEmailHtml drops empty sections", () => {
  const h = orderEmailHtml({ order: { customerName: "Ada" }, ip: null, clientKind: null, receivedAt: 0, heading: "H", intro: "i" });
  assert.ok(h.includes(">Customer</p>") && !h.includes(">Delivery</p>") && !h.includes(">Notes</p>"));
});
