import test from "node:test";
import assert from "node:assert/strict";
import {
  adjustSupplyBalance,
  buildAiEntryDraft,
  calculateCapacity,
  createPrototypeState,
  formatDualMass,
  previewBatch,
  recordBatch,
  recordStandSale,
  releaseCuringBatch,
  sellableUnits,
  suggestPublicIngredientNames,
  toMilligrams,
} from "../two-tier-inventory/model.mjs";

test("baseline The True Soap recipe converts oz and g accurately per loaf and per bar", () => {
  const state = createPrototypeState();
  const expected = [
    ["avocado-oil", "12.60 oz", "1.260 oz", "357.2 g", "35.72 g"],
    ["palm-oil", "6.72 oz", "0.672 oz", "190.5 g", "19.05 g"],
    ["coconut-oil", "6.16 oz", "0.616 oz", "174.6 g", "17.46 g"],
    ["castor-oil", "1.70 oz", "0.170 oz", "48.2 g", "4.82 g"],
    ["beeswax", "0.84 oz", "0.084 oz", "23.8 g", "2.38 g"],
  ];
  for (const [key, loafOz, barOz, loafG, barG] of expected) {
    const ing = state.recipe.ingredients.find((entry) => entry.supplyKey === key);
    assert.ok(ing, key);
    const loaf = formatDualMass(ing.mgPerLoaf, "oz", 2, 1);
    const bar = formatDualMass(ing.mgPerLoaf / 10, "oz", 3, 2);
    assert.equal(loaf.oz, loafOz, `${key} loaf oz`);
    assert.equal(bar.oz, barOz, `${key} bar oz`);
    assert.equal(loaf.g, loafG, `${key} loaf g`);
    assert.equal(bar.g, barG, `${key} bar g`);
  }
  assert.deepEqual(suggestPublicIngredientNames(state), [
    "Avocado Oil",
    "Palm Oil",
    "Coconut Oil",
    "Castor Oil",
    "Beeswax",
  ]);
});

test("strict zero-floor blocks a 10-loaf batch until Coconut Oil is restocked, then deducts and cures accurately", () => {
  const state = createPrototypeState();
  const capBefore = calculateCapacity(state);
  assert.equal(capBefore.maxLoaves, 8);
  assert.deepEqual(capBefore.limiting, ["Coconut Oil"]);

  const blocked = recordBatch(state, { loaves: 10, barQty: 70, wolfQty: 30, curing: true });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "INSUFFICIENT_SUPPLY");
  assert.equal(blocked.shortages[0].key, "coconut-oil");

  const restock = adjustSupplyBalance(state, {
    supplyKey: "coconut-oil",
    actionType: "restock",
    quantity: 64,
    unit: "oz",
    reason: "Supplier delivery",
  });
  assert.equal(restock.ok, true);

  const preview = previewBatch(state, { loaves: 10, barQty: 70, wolfQty: 30, curing: true });
  assert.equal(preview.canCommit, true);

  const barBefore = sellableUnits(state.variants[0]);
  const recorded = recordBatch(state, {
    loaves: 10,
    barQty: 70,
    wolfQty: 30,
    curing: true,
    cureTargetDate: "2027-01-12",
  });
  assert.equal(recorded.ok, true);
  assert.equal(sellableUnits(state.variants[0]), barBefore, "curing hold keeps storefront sellable unchanged");

  const released = releaseCuringBatch(state, recorded.batch.id, 2);
  assert.equal(released.ok, true);
  assert.equal(released.batch.releasedUnits, 98);
  assert.equal(released.batch.discardedUnits, 2);
  assert.equal(sellableUnits(state.variants[0]), barBefore + 68);
});

test("stand sales protect online holds and curing stock while AI entry drafts remain non-mutating", () => {
  const state = createPrototypeState();
  const bar = state.variants[0];
  const sellable = sellableUnits(bar);

  const tooMany = recordStandSale(state, {
    lines: [{ variantKey: bar.key, qty: sellable + 1 }],
    channel: "Farm Stand",
    date: "2026-12-01",
    source: "Manual",
  });
  assert.equal(tooMany.ok, false);
  assert.equal(tooMany.code, "INSUFFICIENT_STOCK");

  const ok = recordStandSale(state, {
    lines: [
      { variantKey: bar.key, qty: 10 },
      { variantKey: bar.key, qty: 5 },
    ],
    channel: "Farm Stand",
    date: "2026-12-01",
    source: "AI Photo OCR",
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.sale.totalUnits, 15);
  assert.equal(sellableUnits(bar), sellable - 15);

  const beforeBatches = state.batches.length;
  const draft = buildAiEntryDraft(state, "I just made 4 loaves of True Soap (wolf), curing");
  assert.equal(draft.draft.type, "batch");
  assert.equal(draft.draft.loaves, 4);
  assert.equal(draft.draft.curing, true);
  assert.equal(state.batches.length, beforeBatches, "AI draft never writes state directly");
  assert.equal(toMilligrams(1, "lb"), Math.round(16 * 28349.523125));
});
