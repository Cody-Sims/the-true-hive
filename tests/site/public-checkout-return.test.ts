import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

test("buyer-less 401 on the pickup read is a calm, actionable message", () => {
  const state = readFileSync("src/client/pickup-state.ts", "utf8");
  const page = readFileSync("src/pages/checkout/return.astro", "utf8");
  assert.doesNotMatch(state, /Buyer access is unavailable/);
  assert.match(state, /NO_BUYER_SESSION_MESSAGE/);
  assert.match(page, /dataset\["tone"\] = "normal"/);
});
