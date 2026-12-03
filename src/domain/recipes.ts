import {
  decimalRatio,
  roundRatio,
  safeMassInteger,
  type MassUnit,
} from "./mass.ts";

export interface RecipeIngredient {
  supplyKey: string;
  quantityMg: number;
  enteredQuantity: string;
  enteredUnit: MassUnit;
}

export interface Recipe {
  productKey: string;
  yieldBarsPerLoaf: number;
  revision: number;
  ingredients: RecipeIngredient[];
}

function whole(value: number, maximum = Number.MAX_SAFE_INTEGER): void {
  if (!Number.isSafeInteger(value) || value <= 0 || value > maximum)
    throw new Error("Use a positive bounded whole quantity.");
}

function key(value: string): void {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(value))
    throw new Error("Use a valid inventory key.");
}

function validateRecipe(recipe: Recipe): void {
  key(recipe.productKey);
  whole(recipe.revision, 2147483647);
  whole(recipe.yieldBarsPerLoaf, 500);
  if (!Array.isArray(recipe.ingredients))
    throw new Error("Use a list of recipe ingredients.");
  const seen = new Set<string>();
  for (const ingredient of recipe.ingredients) {
    key(ingredient.supplyKey);
    whole(ingredient.quantityMg);
    if (seen.has(ingredient.supplyKey))
      throw new Error("Each supply may occur only once in a recipe.");
    seen.add(ingredient.supplyKey);
  }
}

function scale(loaves: number): [bigint, bigint] {
  if (!Number.isFinite(loaves) || loaves <= 0 || loaves > 10000)
    throw new Error("Use a positive loaf count no greater than 10000.");
  return decimalRatio(loaves);
}

export function batchConsumptions(
  recipe: Recipe,
  loaves: number,
): { supplyKey: string; quantityMg: number }[] {
  validateRecipe(recipe);
  const [numerator, denominator] = scale(loaves);
  if (!recipe.ingredients.length)
    throw new Error("A production recipe must include ingredients.");
  return recipe.ingredients.map((ingredient) => ({
    supplyKey: ingredient.supplyKey,
    quantityMg: safeMassInteger(
      roundRatio(BigInt(ingredient.quantityMg) * numerator, denominator) || 1n,
    ),
  }));
}

export function recipeCapacity(
  recipe: Recipe,
  supplies: { key: string; onHandMg: number; archived?: boolean }[],
): { maxLoaves: number; maxBars: number; limitingSupplyKey: string | null } {
  validateRecipe(recipe);
  const stock = new Map<string, number>();
  for (const supply of supplies) {
    key(supply.key);
    if (!Number.isSafeInteger(supply.onHandMg) || supply.onHandMg < 0)
      throw new Error("Stock must be a nonnegative safe milligram quantity.");
    if (stock.has(supply.key)) throw new Error("Duplicate supply stock.");
    stock.set(supply.key, supply.archived ? 0 : supply.onHandMg);
  }
  if (!recipe.ingredients.length)
    return { maxLoaves: 0, maxBars: 0, limitingSupplyKey: null };
  let minimum: bigint | undefined;
  let limitingSupplyKey: string | null = null;
  for (const ingredient of recipe.ingredients) {
    const possible =
      BigInt(stock.get(ingredient.supplyKey) ?? 0) /
      BigInt(ingredient.quantityMg);
    if (minimum === undefined || possible < minimum) {
      minimum = possible;
      limitingSupplyKey = ingredient.supplyKey;
    }
  }
  const maxLoaves = minimum!;
  return {
    maxLoaves: safeMassInteger(maxLoaves),
    maxBars: safeMassInteger(maxLoaves * BigInt(recipe.yieldBarsPerLoaf)),
    limitingSupplyKey,
  };
}

export function validateBatchOutputs(
  recipe: Recipe,
  loaves: number,
  outputs: { variantKey: string; quantity: number; barEquivalent: number }[],
): void {
  validateRecipe(recipe);
  const [loafNumerator, loafDenominator] = scale(loaves);
  if (!recipe.ingredients.length || !Array.isArray(outputs) || !outputs.length)
    throw new Error("A batch needs a recipe and at least one output.");
  const seen = new Set<string>();
  let numerator = 0n;
  let denominator = 1n;
  let totalUnits = 0;
  for (const output of outputs) {
    key(output.variantKey);
    whole(output.quantity, 1000000);
    if (
      !Number.isFinite(output.barEquivalent) ||
      output.barEquivalent <= 0 ||
      output.barEquivalent > 1000 ||
      seen.has(output.variantKey)
    )
      throw new Error("Use unique outputs with positive bounded equivalents.");
    seen.add(output.variantKey);
    totalUnits += output.quantity;
    if (totalUnits > 1000000)
      throw new Error("Batch output quantity exceeds the batch limit.");
    const [equivalent, divisor] = decimalRatio(output.barEquivalent);
    const commonDenominator = denominator > divisor ? denominator : divisor;
    numerator =
      numerator * (commonDenominator / denominator) +
      equivalent * BigInt(output.quantity) * (commonDenominator / divisor);
    denominator = commonDenominator;
  }
  if (
    totalUnits > 1000000 ||
    numerator * loafDenominator !==
      loafNumerator * BigInt(recipe.yieldBarsPerLoaf) * denominator
  )
    throw new Error("Batch outputs must exactly match the recipe yield.");
}
