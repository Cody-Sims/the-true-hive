import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const page = await readFile(
  new URL("../../src/pages/rewards.astro", import.meta.url),
  "utf8",
);

test("public rewards copy hides staff names and admin sign-in wording", () => {
  assert.doesNotMatch(page, /administrators|2FA|Cody|Logan/);
});

test("disabled sign-up explains why and offers call and contact paths", () => {
  assert.match(page, /\{!firebaseWeb\.enabled && \(/);
  assert.match(page, /data-rewards-signup-unavailable/);
  assert.match(page, /config\.contact\.phoneHref/);
  assert.match(page, /href="\/contact"/);
});

test("signed-out rewards copy does not show a placeholder referral URL", () => {
  assert.doesNotMatch(page, /\/r\/your-code|HIVE-/);
});
