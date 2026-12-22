import { EMAIL_BRAND } from "../brand";
import { emailLayout, escapeHtml, sectionTables, type TableSection } from "../layout";
import { stampsFor } from "./rate-limit-alert";

const SKIP = new Set(["turnstileToken", "website", "checkSignal", "idempotencyKey"]);
const LABELS: Record<string, string> = {
  customerName: "Name", phone: "Phone", whatsapp: "WhatsApp", customerEmail: "Email", questionNotes: "Notes",
  productId: "Product", packageId: "Package", quantity: "Quantity", paymentMethod: "Payment", deliveryDate: "Delivery day",
  address: "Address", state: "State",
};
const SECTIONS: Array<[string, string[]]> = [
  ["Customer", ["customerName", "phone", "whatsapp", "customerEmail"]],
  ["Order", ["productId", "packageId", "quantity", "paymentMethod"]],
  ["Delivery", ["deliveryDate", "state", "address"]],
  ["Notes", ["questionNotes"]],
];
const VALUE: Record<string, Record<string, string>> = {
  paymentMethod: { cod: "Pay on delivery", pay_now: "Paid online (card)" },
  deliveryDate: { today: "Today", tomorrow: "Tomorrow", next_tomorrow: "Day after tomorrow" },
};
const clean = (v: unknown, max = 1000): string =>
  String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
const show = (k: string, v: unknown): string => {
  const s = clean(typeof v === "object" && v !== null ? JSON.stringify(v) : v);
  return VALUE[k]?.[s] ?? s;
};

export interface OrderEmailInput {
  /** The order exactly as received (secrets are dropped here too). */
  order: Record<string, unknown>;
  ip: string | null;
  clientKind: string | null;
  receivedAt: number;
  heading: string;
  intro: string;
  /** Extra rows shown first, e.g. the reason an order was not saved. */
  lead?: ReadonlyArray<readonly [string, string]>;
}

/** The order as light tables (Customer / Order / Delivery / Notes / Source), in the same family as every other mail. */
export function orderEmailHtml(d: OrderEmailInput): string {
  const used = new Set<string>();
  const sections: TableSection[] = [];
  if (d.lead?.length) sections.push({ title: "Attention", rows: d.lead });
  for (const [title, keys] of SECTIONS) {
    sections.push({ title, rows: keys.map((k) => { used.add(k); return [LABELS[k] ?? k, show(k, d.order[k])] as const; }) });
  }
  const other = Object.entries(d.order)
    .filter(([k, v]) => !used.has(k) && !SKIP.has(k) && v !== undefined && v !== null && v !== "")
    .map(([k, v]) => [k, show(k, v)] as const);
  if (other.length) sections.push({ title: "Other details", rows: other });
  const t = stampsFor(d.receivedAt);
  sections.push({ title: "Source", rows: [
    ["Received", `${t.lagos}  (${t.utc})`], ["IP address", d.ip ?? "unknown"], ["Device type", d.clientKind ?? "unknown"],
    ["Reference", clean(d.order.idempotencyKey, 60)],
  ] });
  return emailLayout({
    title: d.heading,
    footer: "Automatic copy from the DODUMODU order system.",
    body: `
      <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:${EMAIL_BRAND.text};">${escapeHtml(d.heading)}</h1>
      <p style="margin:0 0 4px;font-size:15px;line-height:1.5;color:${EMAIL_BRAND.muted};">${escapeHtml(d.intro)}</p>
      ${sectionTables(sections)}`,
  });
}
