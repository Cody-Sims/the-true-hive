import assert from "node:assert/strict";
import test from "node:test";
import {
  batchConsumptions,
  recipeCapacity,
  validateBatchOutputs,
  type Recipe,
} from "../../src/domain/recipes.ts";

const recipe: Recipe = {
  productKey: "true-soap",
  revision: 1,
  yieldBarsPerLoaf: 10,
  ingredients: [
    ["avocado", 357204, "12.60"],
    ["palm", 190509, "6.72"],
    ["coconut", 174633, "6.16"],
    ["castor", 48194, "1.70"],
    ["beeswax", 23814, "0.84"],
  ].map(([supplyKey, quantityMg, enteredQuantity]) => ({
    supplyKey: supplyKey as string,
    quantityMg: quantityMg as number,
    enteredQuantity: enteredQuantity as string,
    enteredUnit: "oz",
  })),
};

test("batches multiply each canonical ingredient without reconverting rounded input", () => {
  assert.deepEqual(batchConsumptions(recipe, 10), [
    { supplyKey: "avocado", quantityMg: 3572040 },
    { supplyKey: "palm", quantityMg: 1905090 },
    { supplyKey: "coconut", quantityMg: 1746330 },
    { supplyKey: "castor", quantityMg: 481940 },
    { supplyKey: "beeswax", quantityMg: 238140 },
  ]);
  assert.equal(batchConsumptions(recipe, 0.5)[0]?.quantityMg, 178602);
  assert.equal(batchConsumptions(recipe, 2.5)[0]?.quantityMg, 893010);
  assert.equal(
    batchConsumptions(
      {
        ...recipe,
        ingredients: [{ ...recipe.ingredients[0]!, quantityMg: 1 }],
      },
      0.1,
    )[0]?.quantityMg,
    1,
  );
});

test("capacity floors exact stock ratios, includes missing/archived stock and breaks ties by recipe order", () => {
  const supplies = recipe.ingredients.map((ingredient) => ({
    key: ingredient.supplyKey,
    onHandMg: ingredient.quantityMg * 3,
  }));
  assert.deepEqual(recipeCapacity(recipe, supplies), {
    maxLoaves: 3,
    maxBars: 30,
    limitingSupplyKey: "avocado",
  });
  supplies[1]!.onHandMg--;
  assert.deepEqual(recipeCapacity(recipe, supplies), {
    maxLoaves: 2,
    maxBars: 20,
    limitingSupplyKey: "palm",
  });
  assert.equal(recipeCapacity(recipe, supplies.slice(1)).maxLoaves, 0);
  assert.equal(
    recipeCapacity(
      recipe,
      supplies.map((s) => ({ ...s, archived: true })),
    ).maxLoaves,
    0,
  );
  assert.deepEqual(recipeCapacity({ ...recipe, ingredients: [] }, []), {
    maxLoaves: 0,
    maxBars: 0,
    limitingSupplyKey: null,
  });
});

test("batch outputs match exact equivalent yield for mixed formats and decimal equivalents", () => {
  validateBatchOutputs(recipe, 10, [
    { variantKey: "bar", quantity: 70, barEquivalent: 1 },
    { variantKey: "wolf", quantity: 30, barEquivalent: 1 },
  ]);
  validateBatchOutputs(recipe, 1, [
    { variantKey: "loaf", quantity: 1, barEquivalent: 10 },
  ]);
  validateBatchOutputs(recipe, 1, [
    { variantKey: "mini", quantity: 100, barEquivalent: 0.1 },
  ]);
  validateBatchOutputs({ ...recipe, yieldBarsPerLoaf: 8 }, 1, [
    { variantKey: "sample", quantity: 16, barEquivalent: 0.5 },
  ]);
  for (const outputs of [
    [],
    [{ variantKey: "bar", quantity: 9, barEquivalent: 1 }],
    [{ variantKey: "bar", quantity: 10.1, barEquivalent: 1 }],
    [{ variantKey: "bar", quantity: 0, barEquivalent: 1 }],
    [{ variantKey: "bar", quantity: 10, barEquivalent: -1 }],
    [{ variantKey: "bar", quantity: 10, barEquivalent: 1.0000000000000002 }],
    [{ variantKey: "", quantity: 10, barEquivalent: 1 }],
    [
      { variantKey: "bar", quantity: 5, barEquivalent: 1 },
      { variantKey: "bar", quantity: 5, barEquivalent: 1 },
    ],
  ]) {
    assert.throws(() => validateBatchOutputs(recipe, 1, outputs));
  }
});

test("fractional-loaf batches validate exact decimal yield and reject mismatched counts", () => {
  validateBatchOutputs(recipe, 0.5, [
    { variantKey: "true-bar", quantity: 5, barEquivalent: 1 },
  ]);
  validateBatchOutputs(recipe, 1.5, [
    { variantKey: "true-bar", quantity: 10, barEquivalent: 1 },
    { variantKey: "true-wolf", quantity: 5, barEquivalent: 1 },
  ]);
  assert.throws(() =>
    validateBatchOutputs(recipe, 0.5, [
      { variantKey: "true-bar", quantity: 6, barEquivalent: 1 },
    ]),
  );
});

test("invalid recipes, scales, stock and arithmetic overflow fail closed", () => {
  for (const loaves of [0, -1, NaN, Infinity, 10001]) {
    assert.throws(() => batchConsumptions(recipe, loaves));
    assert.throws(() => validateBatchOutputs(recipe, loaves, []));
  }
  for (const bad of [
    { ...recipe, yieldBarsPerLoaf: 0 },
    { ...recipe, revision: 0 },
    {
      ...recipe,
      ingredients: [recipe.ingredients[0]!, recipe.ingredients[0]!],
    },
    {
      ...recipe,
      ingredients: [{ ...recipe.ingredients[0]!, quantityMg: 0.1 }],
    },
  ]) {
    assert.throws(() => batchConsumptions(bad, 1));
    assert.throws(() => recipeCapacity(bad, []));
  }
  assert.throws(() =>
    batchConsumptions(
      {
        ...recipe,
        ingredients: [
          { ...recipe.ingredients[0]!, quantityMg: Number.MAX_SAFE_INTEGER },
        ],
      },
      2,
    ),
  );
  assert.throws(() =>
    recipeCapacity(recipe, [{ key: "avocado", onHandMg: -1 }]),
  );
});
