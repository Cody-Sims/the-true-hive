import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("login explains an unavailable sign-in with a next step and no security jargon", async () => {
  const shell = await source("src/components/admin/LoginShell.astro");
  assert.match(shell, /data-login-unavailable/);
  assert.match(shell, /Administrator sign-in is unavailable/);
  assert.match(shell, /Try\s+again/);
  assert.doesNotMatch(shell, /enrollment\s+bypass/);
  assert.doesNotMatch(shell, /A private place to keep things moving/);
});

test("supplies setup checklist shows no developer issue numbers", async () => {
  const checklist = await source(
    "src/components/admin/SuppliesOnboardingChecklist.astro",
  );
  assert.doesNotMatch(checklist, /(^|[\s(])#\d{2,}\b/m);
});
