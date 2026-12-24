import test from "node:test";
import assert from "node:assert/strict";
import {
  parseRecipeSheet,
  suggestSupplyKey,
} from "../../src/domain/recipe-import.ts";

const sheet = [
  "Synthetic recipe",
  "Total oil weight 300 g",
  "Pounds Ounces Grams",
  "Water 0.110 1.76 50.00",
  "Lye - NaOH 0.055 0.88 25.00",
  "Oils 0.661 10.58 300.00",
  "Fragrance 0.022 0.35 10.00",
  "Soap weight before CP cure or HP cook 0.848 13.58 385.00",
  "# Oil/Fat % Pounds Ounces Grams",
  "1 Sample Oil A 40.00 0.264 4.23 120.00",
  "2 Sample Oil B 60.00 0.397 6.35 180.00",
  "Totals 100.00 0.661 10.58 300.00",
  "Soap Bar Quality Range Your Recipe",
].join("\n");

test("recipe sheet reads the grams column and does not import totals or quality scores", () => {
  const recipe = parseRecipeSheet(sheet);
  assert.equal(recipe.title, "Synthetic recipe");
  assert.deepEqual(recipe.lines, [
    { name: "Sample Oil A", grams: 120 },
    { name: "Sample Oil B", grams: 180 },
    { name: "Water", grams: 50 },
    { name: "Lye - NaOH", grams: 25 },
    { name: "Fragrance", grams: 10 },
  ]);
});

test("unreadable, incomplete, duplicate, or inconsistent rows fail closed", () => {
  for (const input of [
    "",
    sheet.replace("120.00", "12.00"),
    sheet.replace("120.00", "not a mass"),
    sheet.replace("Sample Oil B", "Sample Oil A"),
    sheet.replace("Lye - NaOH", "Unrecognized"),
    sheet.replace("Fragrance", "Unrecognized"),
    sheet.replace("Sample Oil B", "<unknown>"),
  ])
    assert.throws(() => parseRecipeSheet(input));
});

test("supply suggestions require a unique normalized exact name", () => {
  const supplies = [
    { key: "a", name: "Sample Oil A" },
    { key: "b", name: "Sample Oil B" },
  ];
  assert.equal(suggestSupplyKey(" sample   oil A ", supplies), "a");
  assert.equal(suggestSupplyKey("Sample Oil", supplies), "");
  assert.equal(
    suggestSupplyKey("Sample Oil A", [
      ...supplies,
      { key: "another", name: "sample oil a" },
    ]),
    "",
  );
});
