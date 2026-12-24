// No database needed: the copy of every order goes to ORDER_BACKUP_EMAIL, else to the active admin, else nowhere (skipped).
import test from "node:test";
import assert from "node:assert/strict";
import { sendOrderBackup, resetOrderMailCache } from "./orderBackupMailer";
const sent: string[] = [];
globalThis.fetch = (async (_u: unknown, init?: RequestInit) => { sent.push(JSON.parse(String(init?.body)).to); return new Response(JSON.stringify({ id: "x" }), { status: 200 }); }) as typeof fetch;
const db = { execute: async () => ({ rows: [{ email: "admin@example.com" }] }) } as never;
const order = { idempotencyKey: "k1", customerName: "Ada", quantity: "2", productId: "1", state: "Lagos" } as never;
const env = (o = {}) => ({ RESEND_API_KEY: "re_x", AUTH_FROM_EMAIL: "o@example.com", ...o }) as never;
test("falls back to admin", async () => {
  resetOrderMailCache();
  assert.equal(await sendOrderBackup(env(), order, { ip: null, clientKind: null }, db), "sent");
  assert.deepEqual(sent.flat(), ["admin@example.com"]);
});
test("configured address wins", async () => {
  resetOrderMailCache(); sent.length = 0;
  await sendOrderBackup(env({ ORDER_BACKUP_EMAIL: "box@example.com" }), order, { ip: null, clientKind: null }, db);
  assert.deepEqual(sent.flat(), ["box@example.com"]);
});
test("nothing configured and no db: skipped", async () => {
  resetOrderMailCache(); sent.length = 0;
  assert.equal(await sendOrderBackup(env(), order, { ip: null, clientKind: null }, null), "skipped");
});
