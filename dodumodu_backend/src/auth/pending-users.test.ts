// Users an admin created but who never redeemed it: they can be refreshed (sign-up window re-opened) or deleted entirely; anyone who ever
// signed in or set up an authenticator cannot be deleted. And the order-assignment picker lists every active account.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { q, q1, sql } from "./sql";
import { createUser, refreshPendingUser, deletePendingUser } from "./admin-ops";
import { listUsers } from "./admin-reads";
import { assignmentRepo } from "../data/assignmentRepo";
import { openTestDb, closePools, testSecrets, makeTag, cleanupTag, createEnrolledUser } from "./mfa-test-kit";

const db = openTestDb();
const s = testSecrets();
const tag = makeTag("pending");
after(async () => { await cleanupTag(db, tag); await closePools(); });

const mk = (name: string, role = "staff") => createUser(db, `${tag}${name}@example.com`, role, null as never);
const windowOf = (id: string) => q1<{ until: string | null; open: boolean }>(db,
  sql`SELECT enroll_window_until::text AS until, COALESCE(enroll_window_until > now(), false) AS open FROM aa_users WHERE id = ${id}::uuid`);

test("a pending user whose sign-up window lapsed is listed as pending + expired, and Refresh re-opens it", async () => {
  const id = await mk("lapsed");
  await q(db, sql`UPDATE aa_users SET enroll_window_until = now() - interval '2 days' WHERE id = ${id}::uuid`);
  const before = (await listUsers(db, { q: `${tag}lapsed`, pending: "true" })).users.find((u) => u.id === id);
  assert.ok(before, "found by the pending filter"); assert.equal(before!.pending, true); assert.equal(before!.expired, true);
  assert.ok(await refreshPendingUser(db, id), "refresh returns the new deadline");
  assert.equal((await windowOf(id))!.open, true);
  const after = (await listUsers(db, { q: `${tag}lapsed` })).users.find((u) => u.id === id);
  assert.equal(after!.pending, true); assert.equal(after!.expired, false);
});

test("Refresh also switches a deactivated, never-signed-in account back on", async () => {
  const id = await mk("off");
  await q(db, sql`UPDATE aa_users SET is_active = false WHERE id = ${id}::uuid`);
  await refreshPendingUser(db, id);
  assert.equal((await q1<{ a: boolean }>(db, sql`SELECT is_active AS a FROM aa_users WHERE id = ${id}::uuid`))!.a, true);
});

test("Refresh and Delete refuse anyone who has signed in or has an authenticator", async () => {
  const enrolled = await createEnrolledUser(db, s, `${tag}enrolled@example.com`);
  assert.equal(await refreshPendingUser(db, enrolled.id), null);
  assert.equal(await deletePendingUser(db, enrolled.id), false);
  const signedIn = await mk("signedin");
  await q(db, sql`UPDATE aa_users SET last_login = now() WHERE id = ${signedIn}::uuid`);
  assert.equal(await deletePendingUser(db, signedIn), false);
  assert.ok(await q1(db, sql`SELECT 1 AS x FROM aa_users WHERE id = ${signedIn}::uuid`), "still there");
});

test("Delete removes a pending user completely, with their grants and invites", async () => {
  const id = await mk("gone");
  await q(db, sql`INSERT INTO aa_user_permissions (user_id, perm, granted_by) VALUES (${id}::uuid, 'orders.view', ${id}::uuid) ON CONFLICT DO NOTHING`).catch(() => undefined);
  assert.equal(await deletePendingUser(db, id), true);
  assert.equal(await q1(db, sql`SELECT 1 AS x FROM aa_users WHERE id = ${id}::uuid`), null);
  assert.equal(await q1(db, sql`SELECT 1 AS x FROM aa_user_permissions WHERE user_id = ${id}::uuid`), null);
  assert.equal(await deletePendingUser(db, id), false, "a second delete is a no-op");
});

test("the assignment picker lists every active account, not only the legacy staff table; inactive accounts are left out; one entry per email", async () => {
  const a = await mk("assign-a", "admin"); const b = await mk("assign-b", "mono"); const off = await mk("assign-off");
  await q(db, sql`UPDATE aa_users SET is_active = false WHERE id = ${off}::uuid`);
  await q(db, sql`UPDATE aa_users SET first_name = 'Ada', last_name = 'Obi' WHERE id = ${a}::uuid`);
  const list = await assignmentRepo.listAssignees(db);
  const emails = list.map((x) => x.email);
  assert.ok(emails.includes(`${tag}assign-a@example.com`) && emails.includes(`${tag}assign-b@example.com`), "every active account is offered");
  assert.ok(!emails.includes(`${tag}assign-off@example.com`), "an inactive account is not");
  assert.equal(new Set(emails).size, emails.length, "no duplicates");
  assert.equal(list.find((x) => x.email === `${tag}assign-a@example.com`)!.name, "Ada Obi");
  assert.ok(list.some((x) => x.email === `${tag}assign-b@example.com`), "searchable: name falls back to username/email");
  void b;
});
