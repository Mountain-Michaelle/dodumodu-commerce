import { test } from "node:test";
import assert from "node:assert/strict";
import { fromForEnv, fromDomain } from "./provider";

const all = { AUTH_FROM_EMAIL: "Dodumo Login <login@dodumo.com>", ORDERS_FROM_EMAIL: "Dodumo Orders <orders@dodumo.com>", ALERTS_FROM_EMAIL: "Dodumo Alerts <alerts@dodumo.com>" };

test("each stream uses its own sender", () => {
  assert.equal(fromForEnv(all), all.AUTH_FROM_EMAIL);
  assert.equal(fromForEnv(all, "auth"), all.AUTH_FROM_EMAIL);
  assert.equal(fromForEnv(all, "orders"), all.ORDERS_FROM_EMAIL);
  assert.equal(fromForEnv(all, "alerts"), all.ALERTS_FROM_EMAIL);
});
test("a stream that is not configured (or blank) falls back to the auth sender; nothing at all falls back to the default", () => {
  const only = { AUTH_FROM_EMAIL: "login@dodumo.com", ORDERS_FROM_EMAIL: "  " };
  assert.equal(fromForEnv(only, "orders"), "login@dodumo.com");
  assert.equal(fromForEnv(only, "alerts"), "login@dodumo.com");
  assert.equal(fromForEnv({}, "orders"), "auth@example.com");
});
test("the logged domain works for plain and display-name forms and never includes the local part", () => {
  assert.equal(fromDomain("login@dodumo.com"), "dodumo.com");
  assert.equal(fromDomain("Dodumo Login <login@dodumo.com>"), "dodumo.com");
  assert.equal(fromDomain("nonsense"), null);
});
