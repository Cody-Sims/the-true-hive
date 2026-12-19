import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  formatCentsAsCurrency,
  formatCentsAsDollars,
  parseDollarsToCents,
} from "../../src/components/admin/money-input.ts";

test("parses dollar entry into integer cents", () => {
  assert.equal(parseDollarsToCents("4.50"), 450);
  assert.equal(parseDollarsToCents("4.5"), 450);
  assert.equal(parseDollarsToCents("12"), 1200);
  assert.equal(parseDollarsToCents("$1,234.05"), 123405);
  assert.equal(parseDollarsToCents(".5"), 50);
  assert.equal(parseDollarsToCents("0.07"), 7);
  assert.equal(parseDollarsToCents(" 3. "), 300);
});

test("rejects invalid dollar entry", () => {
  for (const bad of [
    "",
    ".",
    "abc",
    "1.234",
    "-1",
    "1e3",
    "1.2.3",
    "9".repeat(20),
  ])
    assert.equal(parseDollarsToCents(bad), null, bad);
});

test("formats cents as dollars and round-trips", () => {
  assert.equal(formatCentsAsDollars(450), "4.50");
  assert.equal(formatCentsAsDollars(5), "0.05");
  assert.equal(formatCentsAsCurrency(123405), "$1234.05");
  for (const cents of [0, 1, 99, 100, 1500, 99999])
    assert.equal(parseDollarsToCents(formatCentsAsDollars(cents)), cents);
});

test("variant form stores cents in a hidden priceMinor field", () => {
  const source = readFileSync(
    new URL("../../src/components/admin/VariantFields.astro", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(source, /USD cents/);
  assert.match(source, /type="hidden"\s+name="priceMinor"/);
  assert.match(source, /inputmode="decimal"/);
});
