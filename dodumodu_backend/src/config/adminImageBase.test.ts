import { test } from "node:test";
import assert from "node:assert/strict";
import { withImageBase } from "./adminBase";
import { ADMIN_CONSOLE_HTML } from "../generated/adminPages";

test("the console uses the production image domain, where the watermark rule runs", () => {
  assert.match(ADMIN_CONSOLE_HTML, /window\.IMAGE_DELIVERY_BASE="\/media"/, "the built default");
  const html = withImageBase(ADMIN_CONSOLE_HTML, "https://media.example.com");
  assert.match(html, /window\.IMAGE_DELIVERY_BASE="https:\/\/media\.example\.com"/);
  assert.doesNotMatch(html, /window\.IMAGE_DELIVERY_BASE="\/media"/);
});

test("local development (/media) and an unset value leave the page alone", () => {
  assert.equal(withImageBase(ADMIN_CONSOLE_HTML, "/media"), ADMIN_CONSOLE_HTML);
  assert.equal(withImageBase(ADMIN_CONSOLE_HTML, undefined), ADMIN_CONSOLE_HTML);
});
