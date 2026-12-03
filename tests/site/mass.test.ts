import assert from "node:assert/strict";
import test from "node:test";
import {
  formatDualMass,
  fromMilligrams,
  toMilligrams,
  type MassUnit,
} from "../../src/domain/mass.ts";

test("exact decimal mass conversion rounds once, half away from zero", () => {
  for (const [quantity, unit, expected] of [
    ["12.60", "oz", 357204],
    ["6.72", "oz", 190509],
    ["6.16", "oz", 174633],
    ["1.70", "oz", 48194],
    ["0.84", "oz", 23814],
    [1, "lb", 453592],
    [1, "kg", 1000000],
    ["0.0005", "g", 1],
    ["-0.0005", "g", -1],
    ["1.2345", "g", 1235],
    ["-1.2345", "g", -1235],
    ["1.0004999999999999999999999", "g", 1000],
    ["800", "oz", 22679619],
    ["-800", "oz", -22679619],
    ["5e-4", "g", 1],
    [0, "oz", 0],
    ["9007199254740.991", "g", Number.MAX_SAFE_INTEGER],
    ["-9007199254740.991", "g", -Number.MAX_SAFE_INTEGER],
    ["9007199254740.9905", "g", Number.MAX_SAFE_INTEGER],
  ] as const) {
    assert.equal(toMilligrams(quantity, unit), expected, `${quantity} ${unit}`);
  }
});

test("conversion rejects invalid decimals, unsupported units and unsafe canonical mass", () => {
  for (const quantity of [
    NaN,
    Infinity,
    -Infinity,
    "",
    " ",
    "0x10",
    "1/2",
    "1,000",
    "Infinity",
    "1e100000",
    "9007199254740.9915",
    "-9007199254740.9915",
  ]) {
    assert.throws(() => toMilligrams(quantity, "g"), Error, String(quantity));
  }
  assert.throws(() => toMilligrams(1, "stone" as MassUnit));
});

test("mass displays are deterministic dual units with bounded canonical input", () => {
  assert.deepEqual(formatDualMass(357204), {
    main: "12.60 oz",
    sub: "357.2 g",
  });
  assert.deepEqual(formatDualMass(357204, "g"), {
    main: "357.2 g",
    sub: "12.60 oz",
  });
  assert.deepEqual(formatDualMass(-5, "g"), {
    main: "-0.0 g",
    sub: "-0.00 oz",
  });
  assert.equal(fromMilligrams(1000000, "kg"), 1);
  assert.equal(fromMilligrams(1000, "g"), 1);
  assert.ok(Math.abs(fromMilligrams(357204, "oz") - 12.6) < 0.00002);
  for (const mg of [NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => fromMilligrams(mg, "g"));
    assert.throws(() => formatDualMass(mg));
  }
});
