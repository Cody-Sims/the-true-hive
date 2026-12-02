export const MG_PER_GRAM = 1000;
export const MG_PER_OUNCE = 28349.523125;
export const MG_PER_POUND = MG_PER_OUNCE * 16;
export const MG_PER_KILOGRAM = 1_000_000;

export function toMilligrams(quantity, unit) {
  const factors = {
    g: MG_PER_GRAM,
    oz: MG_PER_OUNCE,
    lb: MG_PER_POUND,
    kg: MG_PER_KILOGRAM,
  };
  if (typeof quantity !== "number" || !Number.isFinite(quantity)) {
    throw new RangeError("Quantity must be a finite number.");
  }
  const factor = factors[unit];
  if (!factor) throw new RangeError(`Unsupported mass unit: ${unit}`);
  return Math.round(quantity * factor);
}

export function formatDualMass(mg, primary = "oz", decOz = 2, decG = 1) {
  const sign = mg < 0 ? "-" : "";
  const abs = Math.abs(mg);
  const oz = `${sign}${(abs / MG_PER_OUNCE).toFixed(decOz)} oz`;
  const g = `${sign}${(abs / MG_PER_GRAM).toFixed(decG)} g`;
  return primary === "g" ? { main: g, sub: oz, oz, g } : { main: oz, sub: g, oz, g };
}

export function sellableUnits(variant) {
  return variant.onHand - variant.held - variant.committed - variant.unavailable;
}

export function createPrototypeState() {
  return {
    view: "products",
    histTab: "products",
    unit: "oz",
    prodFilter: "all",
    selectedVariantKey: "the-true-soap-4oz-bar",
    selectedSupplyKey: "coconut-oil",
    supplies: [
      {
        key: "avocado-oil",
        name: "Avocado Oil",
        category: "oil",
        onHandMg: toMilligrams(160, "oz"),
        reorderMg: toMilligrams(40, "oz"),
        revision: 2,
      },
      {
        key: "palm-oil",
        name: "Palm Oil",
        category: "oil",
        onHandMg: toMilligrams(96, "oz"),
        reorderMg: toMilligrams(30, "oz"),
        revision: 2,
      },
      {
        key: "coconut-oil",
        name: "Coconut Oil",
        category: "oil",
        onHandMg: toMilligrams(55, "oz"),
        reorderMg: toMilligrams(60, "oz"),
        revision: 3,
      },
      {
        key: "castor-oil",
        name: "Castor Oil",
        category: "oil",
        onHandMg: toMilligrams(32, "oz"),
        reorderMg: toMilligrams(10, "oz"),
        revision: 1,
      },
      {
        key: "beeswax",
        name: "Beeswax",
        category: "wax",
        onHandMg: toMilligrams(16, "oz"),
        reorderMg: toMilligrams(6, "oz"),
        revision: 1,
      },
    ],
    recipe: {
      productKey: "the-true-soap",
      yieldBarsPerLoaf: 10,
      standardBarOz: 4,
      revision: 1,
      ingredients: [
        { supplyKey: "avocado-oil", enteredQty: 12.6, enteredUnit: "oz", mgPerLoaf: toMilligrams(12.6, "oz") },
        { supplyKey: "palm-oil", enteredQty: 6.72, enteredUnit: "oz", mgPerLoaf: toMilligrams(6.72, "oz") },
        { supplyKey: "coconut-oil", enteredQty: 6.16, enteredUnit: "oz", mgPerLoaf: toMilligrams(6.16, "oz") },
        { supplyKey: "castor-oil", enteredQty: 1.7, enteredUnit: "oz", mgPerLoaf: toMilligrams(1.7, "oz") },
        { supplyKey: "beeswax", enteredQty: 0.84, enteredUnit: "oz", mgPerLoaf: toMilligrams(0.84, "oz") },
      ],
    },
    variants: [
      {
        key: "the-true-soap-4oz-bar",
        productKey: "the-true-soap",
        title: "The True Soap",
        label: "4 oz Bar",
        sku: "TH-THE-TRUE-SOAP-4OZ-BAR",
        hasRecipe: true,
        barEquivalent: 1.0,
        onHand: 82,
        held: 2,
        committed: 3,
        unavailable: 35,
        revision: 6,
      },
      {
        key: "the-true-soap-4oz-wolf",
        productKey: "the-true-soap",
        title: "The True Soap",
        label: "4 oz Wolf",
        sku: "TH-THE-TRUE-SOAP-4OZ-WOLF",
        hasRecipe: true,
        barEquivalent: 1.0,
        onHand: 34,
        held: 0,
        committed: 2,
        unavailable: 15,
        revision: 4,
      },
      {
        key: "coconut-milk-delight-4oz-bar",
        productKey: "coconut-milk-delight",
        title: "Coconut Milk Delight",
        label: "4 oz Bar",
        sku: "TH-COCONUT-MILK-4OZ-BAR",
        hasRecipe: false,
        barEquivalent: 1.0,
        onHand: 28,
        held: 0,
        committed: 1,
        unavailable: 0,
        revision: 3,
      },
      {
        key: "coconut-milk-delight-4oz-wolf",
        productKey: "coconut-milk-delight",
        title: "Coconut Milk Delight",
        label: "4 oz Wolf",
        sku: "TH-COCONUT-MILK-4OZ-WOLF",
        hasRecipe: false,
        barEquivalent: 1.0,
        onHand: 18,
        held: 0,
        committed: 0,
        unavailable: 0,
        revision: 2,
      },
    ],
    batches: [
      {
        id: "b-1",
        code: "TTS-20261118-01",
        productTitle: "The True Soap",
        loaves: 5,
        totalBars: 50,
        curingStatus: "curing",
        curingUnits: 50,
        releasedUnits: 0,
        discardedUnits: 0,
        cureTargetDate: "2026-12-30",
        outputs: [
          { variantKey: "the-true-soap-4oz-bar", label: "4 oz Bar", bars: 35 },
          { variantKey: "the-true-soap-4oz-wolf", label: "4 oz Wolf", bars: 15 },
        ],
        consumptions: [
          { name: "Avocado Oil", mg: toMilligrams(12.6 * 5, "oz") },
          { name: "Palm Oil", mg: toMilligrams(6.72 * 5, "oz") },
          { name: "Coconut Oil", mg: toMilligrams(6.16 * 5, "oz") },
          { name: "Castor Oil", mg: toMilligrams(1.7 * 5, "oz") },
          { name: "Beeswax", mg: toMilligrams(0.84 * 5, "oz") },
        ],
      },
    ],
    productMovements: [
      {
        id: "pm-1",
        variant: "The True Soap · 4 oz Bar",
        delta: 35,
        before: 47,
        after: 82,
        source: "Batch TTS-20261118-01",
        reason: "Production batch poured (held in curing)",
        time: "2026-11-18 10:30",
      },
      {
        id: "pm-2",
        variant: "The True Soap · 4 oz Bar",
        delta: -10,
        before: 57,
        after: 47,
        source: "Stand sale",
        reason: "Farmers Market stand tally",
        time: "2026-11-16 16:05",
      },
    ],
    supplyMovements: [
      {
        id: "sm-1",
        supplyName: "Coconut Oil",
        type: "initial_stock",
        deltaMg: toMilligrams(55, "oz"),
        afterMg: toMilligrams(55, "oz"),
        reason: "Initial scale weigh-in (low stock demonstrates zero-floor check for 10 loaves)",
        time: "2026-11-29 09:15",
      },
      {
        id: "sm-2",
        supplyName: "Avocado Oil",
        type: "restock",
        deltaMg: toMilligrams(160, "oz"),
        afterMg: toMilligrams(160, "oz"),
        reason: "10 lb jug delivery logged on arrival",
        time: "2026-11-28 14:10",
      },
    ],
    standSales: [
      {
        id: "s-1",
        date: "2026-11-29",
        channel: "Farmers Market",
        source: "Manual",
        totalUnits: 14,
        lines: ["10× The True Soap · 4 oz Bar", "4× Coconut Milk Delight · 4 oz Bar"],
      },
    ],
    manualSaleQty: {
      "the-true-soap-4oz-bar": 12,
      "the-true-soap-4oz-wolf": 4,
      "coconut-milk-delight-4oz-bar": 0,
      "coconut-milk-delight-4oz-wolf": 0,
    },
    ocrDraft: [
      { id: "o1", raw: "True Bar (||||/ ×4)", variantKey: "the-true-soap-4oz-bar", qty: 20 },
      { id: "o2", raw: "True Wolf (||||/)", variantKey: "the-true-soap-4oz-wolf", qty: 5 },
      { id: "o3", raw: "True Soap (||||)", variantKey: "", qty: 4 },
      { id: "o4", raw: "[smudged] (||)", variantKey: "", qty: 2 },
    ],
    aiMessages: [],
    aiDraft: null,
  };
}

export function supplyByKey(state, key) {
  return state.supplies.find((item) => item.key === key) ?? null;
}

export function calculateCapacity(state) {
  let maxLoaves = Infinity;
  let limiting = [];
  for (const ingredient of state.recipe.ingredients) {
    const supply = supplyByKey(state, ingredient.supplyKey);
    const possible = supply ? Math.floor(supply.onHandMg / ingredient.mgPerLoaf) : 0;
    if (possible < maxLoaves) {
      maxLoaves = possible;
      limiting = [supply ? supply.name : ingredient.supplyKey];
    } else if (possible === maxLoaves) {
      limiting.push(supply ? supply.name : ingredient.supplyKey);
    }
  }
  if (!Number.isFinite(maxLoaves)) maxLoaves = 0;
  return {
    maxLoaves,
    maxBars: maxLoaves * state.recipe.yieldBarsPerLoaf,
    limiting,
  };
}

export function suggestPublicIngredientNames(state) {
  return [...state.recipe.ingredients]
    .sort((a, b) => b.mgPerLoaf - a.mgPerLoaf)
    .map((ing) => supplyByKey(state, ing.supplyKey)?.name ?? ing.supplyKey);
}

export function previewBatch(state, { loaves, barQty, wolfQty, curing }) {
  const shortages = [];
  const deductions = state.recipe.ingredients.map((ing) => {
    const supply = supplyByKey(state, ing.supplyKey);
    const deductedMg = Math.round(ing.mgPerLoaf * loaves);
    const beforeMg = supply ? supply.onHandMg : 0;
    const afterMg = beforeMg - deductedMg;
    const shortageMg = Math.max(0, -afterMg);
    if (shortageMg > 0) {
      shortages.push({
        key: ing.supplyKey,
        name: supply ? supply.name : ing.supplyKey,
        shortageMg,
      });
    }
    return {
      key: ing.supplyKey,
      name: supply ? supply.name : ing.supplyKey,
      beforeMg,
      deductedMg,
      afterMg,
      shortageMg,
      lowAfter: afterMg >= 0 && supply != null && afterMg <= supply.reorderMg,
    };
  });
  return {
    loaves,
    barQty,
    wolfQty,
    curing,
    deductions,
    shortages,
    canCommit: shortages.length === 0 && barQty + wolfQty > 0,
  };
}

export function adjustSupplyBalance(state, { supplyKey, actionType, quantity, unit, reason }) {
  const supply = supplyByKey(state, supplyKey);
  if (!supply) return { ok: false, error: "Supply not found." };
  if (!(quantity > 0)) return { ok: false, error: "Enter a positive quantity." };
  const isSubtract = actionType === "correction-sub" || actionType === "waste";
  const deltaMg = toMilligrams(quantity, unit) * (isSubtract ? -1 : 1);
  if (supply.onHandMg + deltaMg < 0) {
    return { ok: false, code: "INSUFFICIENT_SUPPLY", error: "409 INSUFFICIENT_SUPPLY: Cannot go below 0 mg." };
  }
  supply.onHandMg += deltaMg;
  supply.revision += 1;
  state.supplyMovements.unshift({
    id: `sm-${state.supplyMovements.length + 1}`,
    supplyName: supply.name,
    type: actionType.startsWith("correction") ? "correction" : actionType,
    deltaMg,
    afterMg: supply.onHandMg,
    reason: `${reason || "Manual update"} (${quantity} ${unit})`,
    time: "2026-12-01 20:34",
  });
  return { ok: true, deltaMg, supply };
}

export function recordBatch(state, { loaves, barQty, wolfQty, curing, cureTargetDate, note = "" }) {
  const preview = previewBatch(state, { loaves, barQty, wolfQty, curing });
  if (!preview.canCommit) {
    return { ok: false, code: "INSUFFICIENT_SUPPLY", shortages: preview.shortages };
  }
  const code = `TTS-20261201-0${state.batches.length + 1}`;
  for (const line of preview.deductions) {
    const supply = supplyByKey(state, line.key);
    supply.onHandMg -= line.deductedMg;
    supply.revision += 1;
    state.supplyMovements.unshift({
      id: `sm-${state.supplyMovements.length + 1}`,
      supplyName: supply.name,
      type: "batch_consumption",
      deltaMg: -line.deductedMg,
      afterMg: supply.onHandMg,
      reason: `Batch ${code} (${loaves} loaves The True Soap)${note ? ` · ${note}` : ""}`,
      time: "2026-12-01 20:30",
    });
  }
  const barVariant = state.variants[0];
  const wolfVariant = state.variants[1];
  if (barQty > 0) {
    const before = barVariant.onHand;
    barVariant.onHand += barQty;
    if (curing) barVariant.unavailable += barQty;
    barVariant.revision += 1;
    state.productMovements.unshift({
      id: `pm-${state.productMovements.length + 1}`,
      variant: "The True Soap · 4 oz Bar",
      delta: barQty,
      before,
      after: barVariant.onHand,
      source: `Batch ${code}`,
      reason: curing ? "Poured into curing hold" : "Poured into sellable stock",
      time: "2026-12-01 20:30",
    });
  }
  if (wolfQty > 0) {
    const before = wolfVariant.onHand;
    wolfVariant.onHand += wolfQty;
    if (curing) wolfVariant.unavailable += wolfQty;
    wolfVariant.revision += 1;
    state.productMovements.unshift({
      id: `pm-${state.productMovements.length + 1}`,
      variant: "The True Soap · 4 oz Wolf",
      delta: wolfQty,
      before,
      after: wolfVariant.onHand,
      source: `Batch ${code}`,
      reason: curing ? "Poured into curing hold" : "Poured into sellable stock",
      time: "2026-12-01 20:30",
    });
  }
  const batch = {
    id: `b-${state.batches.length + 1}`,
    code,
    productTitle: "The True Soap",
    loaves,
    totalBars: barQty + wolfQty,
    curingStatus: curing ? "curing" : "immediate",
    curingUnits: curing ? barQty + wolfQty : 0,
    releasedUnits: curing ? 0 : barQty + wolfQty,
    discardedUnits: 0,
    cureTargetDate: curing ? cureTargetDate || null : null,
    outputs: [
      ...(barQty ? [{ variantKey: barVariant.key, label: barVariant.label, bars: barQty }] : []),
      ...(wolfQty ? [{ variantKey: wolfVariant.key, label: wolfVariant.label, bars: wolfQty }] : []),
    ],
    consumptions: preview.deductions.map((line) => ({ name: line.name, mg: line.deductedMg })),
  };
  state.batches.unshift(batch);
  return { ok: true, batch };
}

export function releaseCuringBatch(state, batchId, discardedUnits = 0) {
  const batch = state.batches.find((item) => item.id === batchId);
  if (!batch || batch.curingStatus !== "curing") {
    return { ok: false, error: "Batch is not held in curing." };
  }
  const totalDiscarded = Math.min(batch.curingUnits, Math.max(0, Math.round(discardedUnits)));
  let remainingDiscard = totalDiscarded;
  for (const out of batch.outputs) {
    const variant = state.variants.find((item) => item.key === out.variantKey);
    if (!variant) continue;
    const take = Math.min(out.bars, remainingDiscard);
    remainingDiscard -= take;
    variant.unavailable = Math.max(0, variant.unavailable - out.bars);
    if (take > 0) {
      const before = variant.onHand;
      variant.onHand -= take;
      state.productMovements.unshift({
        id: `pm-${state.productMovements.length + 1}`,
        variant: `${variant.title} · ${variant.label}`,
        delta: -take,
        before,
        after: variant.onHand,
        source: `Batch ${batch.code}`,
        reason: "Damaged/discarded during curing release",
        time: "2026-12-01 20:31",
      });
    }
    variant.revision += 1;
  }
  batch.releasedUnits = batch.curingUnits - totalDiscarded;
  batch.discardedUnits = totalDiscarded;
  batch.curingUnits = 0;
  batch.curingStatus = "released";
  return { ok: true, batch };
}

export function recordStandSale(state, { lines, channel, date, source }) {
  const merged = new Map();
  for (const line of lines) {
    if (!line.variantKey || !(line.qty > 0)) continue;
    merged.set(line.variantKey, (merged.get(line.variantKey) ?? 0) + Math.round(line.qty));
  }
  if (!merged.size) {
    return { ok: false, code: "EMPTY", error: "Select at least one mapped variant with quantity > 0." };
  }
  for (const [variantKey, qty] of merged) {
    const variant = state.variants.find((item) => item.key === variantKey);
    if (!variant || sellableUnits(variant) < qty) {
      return {
        ok: false,
        code: "INSUFFICIENT_STOCK",
        error: `409 INSUFFICIENT_STOCK: ${variant ? variant.label : variantKey} exceeds unallocated sellable stock (online holds and curing protected).`,
      };
    }
  }
  const summary = [];
  let totalUnits = 0;
  for (const [variantKey, qty] of merged) {
    const variant = state.variants.find((item) => item.key === variantKey);
    const before = variant.onHand;
    variant.onHand -= qty;
    variant.revision += 1;
    totalUnits += qty;
    summary.push(`${qty}× ${variant.title} · ${variant.label}`);
    state.productMovements.unshift({
      id: `pm-${state.productMovements.length + 1}`,
      variant: `${variant.title} · ${variant.label}`,
      delta: -qty,
      before,
      after: variant.onHand,
      source: `Stand sale (${source})`,
      reason: `${channel} tally`,
      time: "2026-12-01 20:32",
    });
  }
  const sale = {
    id: `s-${state.standSales.length + 1}`,
    date: date || "2026-12-01",
    channel,
    source,
    totalUnits,
    lines: summary,
  };
  state.standSales.unshift(sale);
  return { ok: true, sale };
}

export function buildAiEntryDraft(state, rawText) {
  const text = String(rawText ?? "").trim();
  if (!text) return null;
  if (/\bnew\b|honey oat/i.test(text)) {
    return {
      assistantText:
        "Drafted unpublished product 'Honey Oat Soap' (10 bars/loaf). 'Olive Oil' is missing from Supplies — create it before committing.",
      draft: {
        type: "new",
        title: "Honey Oat Soap",
        slug: "honey-oat-soap",
        sku: "TH-HONEY-OAT-4OZ-BAR-7A3F91C2",
      },
    };
  }
  const match = /(\d+(?:\.\d+)?)\s*loav/i.exec(text);
  const loaves = match ? Math.max(0.5, Number(match[1])) : 10;
  const total = Math.round(loaves * state.recipe.yieldBarsPerLoaf);
  const wolfQty = /wolf/i.test(text) ? Math.min(total, 10) : 0;
  const curing = /\bcur(?:e|ing|ed)\b/i.test(text);
  return {
    assistantText: `Matched 'The True Soap' (${loaves} loaves = ${total} bars). Deterministic server math calculated exact milligram deductions below. Confirm Bar/Wolf split and curing before committing.`,
    draft: {
      type: "batch",
      loaves,
      barQty: total - wolfQty,
      wolfQty,
      curing,
    },
  };
}
