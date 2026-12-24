import test from "node:test";
import assert from "node:assert/strict";
import {
  centsToDollarsText,
  formatPercent,
  formatUsd,
  parseOptionalUsdInput,
  parsePercentInput,
  parseUsdInput,
  percentToText,
} from "../../src/domain/money-input.ts";
import {
  formatDateInput,
  isDateInput,
  shiftDateInput,
  storeDateOf,
  todayInStoreZone,
} from "../../src/domain/store-date.ts";

const cents = (text: string) => {
  const result = parseUsdInput(text);
  assert.ok(result.ok, `${text} should parse`);
  return result.value;
};

test("dollar text parses to exact integer cents", () => {
  assert.equal(cents("4.50"), 450);
  assert.equal(cents("12"), 1200);
  assert.equal(cents("12.5"), 1250);
  assert.equal(cents("$1,234.50"), 123450);
  assert.equal(cents(" $0.10 "), 10);
  assert.equal(cents(".5"), 50);
  assert.equal(cents("5."), 500);
  assert.equal(cents("0"), 0);
});

test("no binary float drift for values float math gets wrong", () => {
  // 0.1 + 0.2 and 1.005 * 100 style values must stay exact.
  assert.equal(cents("0.30"), 30);
  assert.equal(cents("1.15"), 115);
  assert.equal(cents("19.99"), 1999);
  assert.equal(cents("8.20"), 820);
  assert.equal(cents("0.07"), 7);
  assert.equal(cents("99999.99"), 9999999);
  assert.equal(cents("0.10") + cents("0.20"), cents("0.30"));
  const percent = parsePercentInput("0.29");
  assert.ok(percent.ok && percent.value === 29);
});

test("rejects negatives, junk, extra decimals and overflow with a message", () => {
  for (const text of [
    "",
    "   ",
    "-1",
    "-0.50",
    "+5",
    "abc",
    "NaN",
    "Infinity",
    "1e3",
    "1.234",
    "4.505",
    "1,23",
    "12,34.00",
    "$",
    ".",
    "1.2.3",
    "1 000",
    "99999999999999999999",
    "1000000.00",
  ]) {
    const result = parseUsdInput(text);
    assert.equal(result.ok, false, `${JSON.stringify(text)} must be rejected`);
    if (!result.ok) assert.ok(result.error.length > 0);
  }
  assert.equal(parseUsdInput("1,000.00").ok, true);
  assert.equal(parseUsdInput("999999.99").ok, true);
});

test("min and max are enforced in cents and named in the message", () => {
  const low = parseUsdInput("0.25", { min: 50, label: "the bundle price" });
  assert.deepEqual(low, {
    ok: false,
    error: "The bundle price must be at least $0.50.",
  });
  const high = parseUsdInput("50.01", { max: 5000 });
  assert.equal(high.ok, false);
  assert.equal(parseUsdInput("50.00", { max: 5000 }).ok, true);
});

test("optional dollar fields treat blank as null, not zero", () => {
  assert.deepEqual(parseOptionalUsdInput("  "), { ok: true, value: null });
  assert.deepEqual(parseOptionalUsdInput("5"), { ok: true, value: 500 });
  assert.equal(parseOptionalUsdInput("x").ok, false);
});

test("formatUsd and edit text round-trip", () => {
  assert.equal(formatUsd(450), "$4.50");
  assert.equal(formatUsd(5), "$0.05");
  assert.equal(formatUsd(123450), "$1,234.50");
  assert.equal(formatUsd(0), "$0.00");
  assert.equal(formatUsd(null), "");
  assert.equal(formatUsd(1.5), "");
  assert.equal(centsToDollarsText(1200), "12.00");
  assert.equal(centsToDollarsText(7), "0.07");
  assert.equal(centsToDollarsText(-1), "");
  for (const value of [0, 1, 99, 100, 101, 2500, 99999999])
    assert.equal(cents(centsToDollarsText(value)), value);
});

test("percent text maps to basis points and back", () => {
  const bps = (text: string) => {
    const result = parsePercentInput(text);
    assert.ok(result.ok, `${text} should parse`);
    return result.value;
  };
  assert.equal(bps("25"), 2500);
  assert.equal(bps("25%"), 2500);
  assert.equal(bps("12.5"), 1250);
  assert.equal(bps("12.25"), 1225);
  assert.equal(bps("100"), 10000);
  assert.equal(bps("0.01"), 1);
  for (const text of ["0", "100.01", "-5", "12.345", "abc", "", "1e2"])
    assert.equal(parsePercentInput(text).ok, false, text);
  assert.equal(percentToText(2500), "25");
  assert.equal(percentToText(1250), "12.5");
  assert.equal(percentToText(1225), "12.25");
  assert.equal(percentToText(1), "0.01");
  assert.equal(formatPercent(2500), "25%");
  assert.equal(formatPercent(null), "");
  for (const value of [1, 5, 99, 100, 1250, 2500, 10000])
    assert.equal(bps(percentToText(value)), value);
});

test("today in the store zone does not jump to tomorrow in the evening", () => {
  // 9 PM EST on Dec 18 is already Dec 19 in UTC.
  const evening = new Date("2026-12-19T02:00:00Z");
  assert.equal(evening.toISOString().slice(0, 10), "2026-12-19");
  assert.equal(todayInStoreZone(evening), "2026-12-18");
  // Just before and after local midnight.
  assert.equal(
    todayInStoreZone(new Date("2026-12-19T04:59:59Z")),
    "2026-12-18",
  );
  assert.equal(
    todayInStoreZone(new Date("2026-12-19T05:00:00Z")),
    "2026-12-19",
  );
  // Daylight time (UTC-4): midnight local is 04:00 UTC.
  assert.equal(
    todayInStoreZone(new Date("2026-07-04T03:59:00Z")),
    "2026-07-03",
  );
  assert.equal(
    todayInStoreZone(new Date("2026-07-04T04:00:00Z")),
    "2026-07-04",
  );
  assert.equal(
    todayInStoreZone(new Date("2026-12-19T02:00:00Z"), "Asia/Tokyo"),
    "2026-12-19",
  );
  assert.equal(storeDateOf("2026-12-19T02:30:00Z"), "2026-12-18");
  assert.equal(storeDateOf("not a date"), "");
});

test("date input helpers validate and shift calendar days", () => {
  assert.equal(isDateInput("2026-12-18"), true);
  assert.equal(isDateInput("0001-01-01"), true);
  assert.equal(isDateInput("0000-12-31"), false);
  assert.equal(isDateInput("2026-12-18\n"), false);
  assert.equal(isDateInput("2026-02-30"), false);
  assert.equal(isDateInput("2026-2-3"), false);
  assert.equal(isDateInput(null), false);
  assert.equal(shiftDateInput("2026-12-31", 1), "2027-01-01");
  assert.equal(shiftDateInput("2026-03-01", -1), "2026-02-28");
  assert.equal(shiftDateInput("0099-12-31", 1), "0100-01-01");
  assert.equal(shiftDateInput("0001-01-01", -1), "");
  assert.equal(shiftDateInput("bad", 1), "");
  assert.equal(formatDateInput("2026-12-18"), "Dec 18, 2026");
  assert.equal(formatDateInput("nope"), "");
});
