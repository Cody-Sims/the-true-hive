import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const login = readFileSync("src/pages/inventory/login.astro", "utf8");
const client = readFileSync("src/client/admin-login.ts", "utf8");

test("login page exposes a single page-level h1 from the shared page header", () => {
  // AdminLayout renders the only h1 from its title; a second one breaks the heading outline.
  assert.equal(login.match(/<h1[\s>]/g), null);
  assert.match(
    login,
    /<AdminLayout title="Administrator sign in" publicShell>/,
  );
});

test("enrollment groups the secret, offers copy, and moves focus", () => {
  assert.match(client, /replace\(\/\(\.\{4\}\)\(\?=\.\)\/g, "\$1 "\)/);
  assert.match(client, /writeText\(rawKey\)/);
  assert.match(client, /\[name="enrollmentCode"\]'?"?\)?\s*\?\.focus\(\)/);
  assert.match(client, /\[data-admin-copy-secret\]"\)\?\.remove\(\)/);
});

test("secret grouping keeps the original characters", () => {
  const grouped = "ABCDEFGHIJ".replace(/(.{4})(?=.)/g, "$1 ");
  assert.equal(grouped, "ABCD EFGH IJ");
  assert.equal(grouped.replaceAll(" ", ""), "ABCDEFGHIJ");
});
