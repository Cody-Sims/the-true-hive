import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { Pool } from "pg";
import {
  getMakerWorkspace,
  listSupplyHistory,
  listSupplyHistorySupplies,
  makerRead,
  makerWrite,
} from "../../src/server/inventory/maker.ts";
import {
  createAdminLocation,
  createAdminProduct,
} from "../../src/server/admin/catalog.ts";
import { AdminError } from "../../src/server/admin/errors.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(connection, "Use an isolated TEST_DATABASE_URL.");
const url = new URL(connection);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/true_hive_test");
const admin = new Pool({ connectionString: connection, max: 1 });
let pool: Pool;
let schema: string;
const actor = "operator:maker-test";
const write = (action: string, input: object, key?: string) =>
  makerWrite(pool, action, { operationId: randomUUID(), ...input }, actor, key);
const failure = (code: string) => (error: unknown) =>
  error instanceof AdminError && error.code === code;

beforeEach(async () => {
  schema = `maker_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString: connection,
    options: `-c search_path=${schema}`,
  });
  for (const file of (
    await readdir(new URL("../../migrations/", import.meta.url))
  )
    .filter((f) => /^\d+.*\.sql$/.test(f))
    .sort()) {
    await pool.query(
      await readFile(
        new URL(`../../migrations/${file}`, import.meta.url),
        "utf8",
      ),
    );
  }
  await createAdminProduct(
    pool,
    {
      operationId: randomUUID(),
      product: {
        key: "the-true-soap",
        slug: "the-true-soap",
        title: "The True Soap",
        summary: "Synthetic proof",
        details: [],
        category: "soap",
        imageKey: "soap",
        kind: "draft",
      },
      variants: [
        {
          key: "true-bar",
          sku: "TRUE-BAR",
          label: "4 oz Bar",
          priceMinor: 800,
          currency: "USD",
          active: true,
        },
        {
          key: "true-wolf",
          sku: "TRUE-WOLF",
          label: "4 oz Wolf",
          priceMinor: 800,
          currency: "USD",
          active: true,
        },
      ],
    },
    actor,
  );
  await createAdminLocation(
    pool,
    {
      operationId: randomUUID(),
      location: { key: "studio", name: "Madisonville Studio", active: true },
    },
    actor,
  );
});
afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});
after(async () => {
  await admin.end();
});

test("supply opening count is durable, replay-safe and never silently rounded to a negative balance", async () => {
  const input = {
    operationId: randomUUID(),
    supply: {
      key: "coconut-oil",
      name: "Coconut Oil",
      category: "oil",
      preferredUnit: "oz",
      reorderThreshold: { quantity: 60, unit: "oz" },
      notes: "",
    },
    initialStock: {
      quantity: 55,
      unit: "oz",
      reason: "Opening scale weigh-in",
    },
  };
  const first = await makerWrite(pool, "create_supply", input, actor);
  assert.equal(first.replayed, false);
  const replay = await makerWrite(pool, "create_supply", input, actor);
  assert.equal(replay.replayed, true);
  const result = await makerRead(pool, "supplies");
  const supplies = result.supplies as {
    key: string;
    onHandMg: number;
    revision: number;
  }[];
  assert.equal(supplies.length, 1);
  assert.equal(supplies[0]!.onHandMg, 1559224);
  assert.equal(supplies[0]!.revision, 2);
  await assert.rejects(
    makerWrite(
      pool,
      "create_supply",
      { ...input, initialStock: { ...input.initialStock, quantity: 99 } },
      actor,
    ),
    failure("OPERATION_CONFLICT"),
  );
  await assert.rejects(
    write(
      "adjust_supply",
      {
        expectedRevision: 2,
        movementType: "waste",
        direction: "subtract",
        quantity: 56,
        unit: "oz",
        reason: "Invalid overdraw",
      },
      "coconut-oil",
    ),
    failure("INSUFFICIENT_SUPPLY"),
  );
  await assert.rejects(
    write(
      "adjust_supply",
      {
        expectedRevision: 1,
        movementType: "restock",
        direction: "add",
        quantity: 1,
        unit: "oz",
        reason: "Stale count",
      },
      "coconut-oil",
    ),
    failure("REVISION_CONFLICT"),
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS count FROM supply_movements"))
      .rows[0].count,
    1,
  );
});

async function seedRecipe() {
  const amounts = [
    ["avocado-oil", "Avocado Oil", 12.6, 160],
    ["palm-oil", "Palm Oil", 6.72, 96],
    ["coconut-oil", "Coconut Oil", 6.16, 55],
    ["castor-oil", "Castor Oil", 1.7, 32],
    ["beeswax", "Beeswax", 0.84, 16],
  ] as const;
  for (const [key, name, , opening] of amounts) {
    await write("create_supply", {
      supply: {
        key,
        name,
        category: key === "beeswax" ? "wax" : "oil",
        preferredUnit: "oz",
        reorderThreshold: { quantity: 6, unit: "oz" },
      },
      initialStock: {
        quantity: opening,
        unit: "oz",
        reason: "Initial scale weigh-in",
      },
    });
  }
  await write(
    "save_recipe",
    {
      expectedRevision: 0,
      recipe: {
        yieldBarsPerLoaf: 10,
        standardBarWeight: { quantity: 4, unit: "oz" },
        ingredients: amounts.map(([supplyKey, , quantity]) => ({
          supplyKey,
          quantity,
          unit: "oz",
        })),
      },
      variantEquivalents: [
        { variantKey: "true-bar", recipeBarEquivalent: 1 },
        { variantKey: "true-wolf", recipeBarEquivalent: 1 },
      ],
    },
    "the-true-soap",
  );
}
const batch = () => ({
  productKey: "the-true-soap",
  locationKey: "studio",
  loavesCount: 10,
  barsPerLoaf: 10,
  expectedRecipeRevision: 1,
  outputs: [
    { variantKey: "true-bar", barsProduced: 70 },
    { variantKey: "true-wolf", barsProduced: 30 },
  ],
  curing: { enabled: true },
  notes: "Synthetic production",
});

test("True Soap lifecycle blocks shortages, deducts supplies atomically, releases curing and protects reserved stock from sales", async () => {
  await seedRecipe();
  const preview = await write("preview_batch", batch());
  assert.equal(preview.canCommit, false);
  assert.equal((preview.shortages as object[]).length, 1);
  await assert.rejects(
    write("record_batch", batch()),
    failure("INSUFFICIENT_SUPPLY"),
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS count FROM production_batches"))
      .rows[0].count,
    0,
  );
  await write(
    "adjust_supply",
    {
      expectedRevision: 2,
      movementType: "restock",
      direction: "add",
      quantity: 64,
      unit: "oz",
      reason: "New jug delivery",
    },
    "coconut-oil",
  );
  const request = { ...batch(), operationId: randomUUID() };
  const recorded = await makerWrite(pool, "record_batch", request, actor);
  assert.equal(recorded.replayed, false);
  assert.equal(
    (await makerWrite(pool, "record_batch", request, actor)).replayed,
    true,
  );
  const batchId = (recorded.batch as { id: string }).id;
  let stock = (
    await pool.query(
      "SELECT * FROM inventory_levels WHERE variant_key='true-bar'",
    )
  ).rows[0];
  assert.equal(stock.on_hand, 70);
  assert.equal(stock.unavailable, 70);
  await assert.rejects(
    write("record_stand_sale", {
      locationKey: "studio",
      channel: "farm_stand",
      saleDate: "2026-12-03",
      lines: [{ variantKey: "true-bar", quantity: 1 }],
    }),
    failure("INSUFFICIENT_STOCK"),
  );
  await write(
    "release_batch_curing",
    {
      expectedRevision: 1,
      variantReleases: [
        { variantKey: "true-bar", releasedUnits: 68, discardedUnits: 2 },
        { variantKey: "true-wolf", releasedUnits: 30, discardedUnits: 0 },
      ],
      reason: "Cure complete; two damaged bars",
    },
    batchId,
  );
  await pool.query(
    "UPDATE inventory_levels SET held=2,committed=3 WHERE variant_key='true-bar'",
  );
  await assert.rejects(
    write("record_stand_sale", {
      locationKey: "studio",
      channel: "farm_stand",
      saleDate: "2026-12-03",
      lines: [
        { variantKey: "true-bar", quantity: 64 },
        { variantKey: "true-wolf", quantity: 2 },
      ],
    }),
    failure("INSUFFICIENT_STOCK"),
  );
  assert.equal(
    (
      await pool.query(
        "SELECT on_hand FROM inventory_levels WHERE variant_key='true-wolf'",
      )
    ).rows[0].on_hand,
    30,
  );
  const sale = {
    operationId: randomUUID(),
    locationKey: "studio",
    channel: "farm_stand",
    saleDate: "2026-12-03",
    lines: [
      { variantKey: "true-bar", quantity: 20 },
      { variantKey: "true-wolf", quantity: 5 },
    ],
  };
  await makerWrite(pool, "record_stand_sale", sale, actor);
  assert.equal(
    (await makerWrite(pool, "record_stand_sale", sale, actor)).replayed,
    true,
  );
  stock = (
    await pool.query(
      "SELECT * FROM inventory_levels WHERE variant_key='true-bar'",
    )
  ).rows[0];
  assert.deepEqual(
    [stock.on_hand, stock.held, stock.committed, stock.unavailable],
    [48, 2, 3, 0],
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS count FROM stand_sales")).rows[0]
      .count,
    1,
  );
  assert.equal(
    (await pool.query("SELECT curing_status FROM production_batches")).rows[0]
      .curing_status,
    "released",
  );
  await assert.rejects(
    pool.query("DELETE FROM supply_movements"),
    /append.only/i,
  );
  await assert.rejects(
    write(
      "update_supply",
      { expectedRevision: 4, action: "archive" },
      "coconut-oil",
    ),
    failure("ARCHIVE_BLOCKED"),
  );
});

test("concurrent stand tallies cannot oversell the same physical bars", async () => {
  await pool.query(
    "UPDATE inventory_levels SET on_hand=10 WHERE variant_key='true-bar'",
  );
  const sale = {
    locationKey: "studio",
    channel: "farm_stand",
    saleDate: "2026-12-03",
    lines: [{ variantKey: "true-bar", quantity: 7 }],
  };
  const results = await Promise.allSettled([
    write("record_stand_sale", sale),
    write("record_stand_sale", sale),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    (
      await pool.query(
        "SELECT on_hand FROM inventory_levels WHERE variant_key='true-bar'",
      )
    ).rows[0].on_hand,
    3,
  );
});

test("supply history is filterable, paged, counted and joins supply names and batch codes", async () => {
  await seedRecipe();
  await write(
    "adjust_supply",
    {
      expectedRevision: 2,
      movementType: "restock",
      direction: "add",
      quantity: 64,
      unit: "oz",
      reason: "New jug delivery",
    },
    "coconut-oil",
  );
  await write(
    "adjust_supply",
    {
      expectedRevision: 3,
      movementType: "waste",
      direction: "subtract",
      quantity: 1,
      unit: "oz",
      reason: "Spilled jug",
    },
    "coconut-oil",
  );
  const recorded = await write("record_batch", batch());
  const batchId = (recorded.batch as { id: string }).id;
  const batchCode = (recorded.batch as { code: string }).code;

  const all = await listSupplyHistory(pool, {});
  assert.equal(all.total, 5 + 2 + 5);
  assert.equal(all.movements.length, 12);
  assert.ok(
    all.movements.every(
      (m, i, rows) => i === 0 || rows[i - 1]!.createdAt >= m.createdAt,
    ),
    "newest first",
  );
  assert.match(all.movements[0]!.createdAt, /^\d{4}-\d\d-\d\dT.*Z$/);

  const paged = await listSupplyHistory(pool, { limit: 5, offset: 10 });
  assert.equal(paged.total, 12);
  assert.equal(paged.movements.length, 2);

  const coconut = await listSupplyHistory(pool, { supplyKey: "coconut-oil" });
  assert.equal(coconut.total, 4);
  assert.ok(coconut.movements.every((m) => m.supplyName === "Coconut Oil"));

  const use = await listSupplyHistory(pool, {
    supplyKey: "coconut-oil",
    movementType: "batch_consumption",
  });
  assert.equal(use.total, 1);
  assert.equal(use.movements[0]!.batchId, batchId);
  assert.equal(use.movements[0]!.batchCode, batchCode);
  assert.equal(use.movements[0]!.batchListed, true);
  assert.equal(
    use.movements[0]!.beforeMg - use.movements[0]!.afterMg,
    -use.movements[0]!.deltaMg,
  );

  const waste = await listSupplyHistory(pool, { movementType: "waste" });
  assert.equal(waste.total, 1);
  assert.equal(waste.movements[0]!.batchCode, null);
  assert.equal(waste.movements[0]!.batchListed, false);

  assert.equal(
    (await makerRead(pool, "supply-history", undefined, { limit: 1 })).total,
    12,
  );
  await assert.rejects(
    listSupplyHistory(pool, { movementType: "bogus" }),
    failure("INVALID_INPUT"),
  );
  await assert.rejects(
    listSupplyHistory(pool, { supplyKey: "Bad Key" }),
    failure("INVALID_INPUT"),
  );
  await assert.rejects(
    listSupplyHistory(pool, { limit: 101 }),
    failure("INVALID_INPUT"),
  );
  assert.deepEqual(
    (await listSupplyHistorySupplies(pool)).map((s) => s.key).sort(),
    ["avocado-oil", "beeswax", "castor-oil", "coconut-oil", "palm-oil"],
  );
});

test("the supplies workspace scope reads stock and recipe keys only, never formulas, batches or sales", async () => {
  await seedRecipe();
  await write(
    "adjust_supply",
    {
      expectedRevision: 2,
      movementType: "restock",
      direction: "add",
      quantity: 64,
      unit: "oz",
      reason: "New jug delivery",
    },
    "coconut-oil",
  );
  await write("record_batch", batch());
  assert.equal((await getMakerWorkspace(pool)).batches.length, 1);
  const light = await getMakerWorkspace(pool, "supplies");
  assert.equal(light.supplies.length, 5);
  assert.deepEqual(light.recipeProductKeys, ["the-true-soap"]);
  assert.equal(
    light.curingBatchCount,
    (await getMakerWorkspace(pool)).curingBatches?.length,
  );
  assert.deepEqual(
    [light.recipes, light.batches, light.sales, light.variants],
    [[], [], [], []],
  );
  assert.deepEqual(light.products, [
    { key: "the-true-soap", title: "The True Soap" },
  ]);
  assert.equal(light.locations.length, 1);
  const full = await getMakerWorkspace(pool);
  assert.equal(full.recipes.length, 1);
  assert.equal(full.recipeProductKeys, undefined);
});

test("a restock's cost field is the total paid: stored as entered, independent of quantity and unit, and summed as totals like older rows", async () => {
  await write("create_supply", {
    supply: {
      key: "olive-oil",
      name: "Olive Oil",
      category: "oil",
      preferredUnit: "oz",
      reorderThreshold: { quantity: 8, unit: "oz" },
    },
    initialStock: {
      quantity: 10,
      unit: "oz",
      reason: "Opening",
      unitCostMinor: 3000,
    },
  });
  const restock = (revision: number, quantity: number, unit: string) =>
    write(
      "adjust_supply",
      {
        expectedRevision: revision,
        movementType: "restock",
        direction: "add",
        quantity,
        unit,
        reason: "Delivery",
        unitCostMinor: 4800,
      },
      "olive-oil",
    );
  await restock(2, 64, "oz");
  await restock(3, 1, "kg");
  // A row as written before this change: the old form sent the same Math.round(dollars * 100).
  await pool.query(
    `INSERT INTO supply_movements(movement_id,operation_id,supply_key,movement_type,
       delta_mg,before_mg,after_mg,before_revision,after_revision,reason,actor_id,unit_cost_minor)
     SELECT $1,$2,'olive-oil','restock',1000,s.on_hand_mg,s.on_hand_mg+1000,s.revision,s.revision+1,'Legacy','operator:legacy',2500
       FROM supply_items s WHERE s.supply_key='olive-oil'`,
    [randomUUID(), randomUUID()],
  );
  const rows = (
    await pool.query(
      `SELECT reason, unit_cost_minor FROM supply_movements WHERE supply_key='olive-oil' ORDER BY created_at, reason`,
    )
  ).rows;
  assert.deepEqual(rows.map((r) => [r.reason, r.unit_cost_minor]).sort(), [
    ["Delivery", 4800],
    ["Delivery", 4800],
    ["Legacy", 2500],
    ["Opening", 3000],
  ]);
  assert.equal(
    (
      await pool.query(
        `SELECT sum(unit_cost_minor)::int AS total FROM supply_movements WHERE supply_key='olive-oil'`,
      )
    ).rows[0].total,
    3000 + 4800 + 4800 + 2500,
    "the only reader (sampling COGS) sums the column as totals",
  );
});

test("batches carry their recorded time and stand sales list by sale date, then entry time", async () => {
  await seedRecipe();
  await pool.query(
    "UPDATE inventory_levels SET on_hand=50 WHERE variant_key='true-bar'",
  );
  const sale = (saleDate: string) =>
    write("record_stand_sale", {
      locationKey: "studio",
      channel: "farm_stand",
      saleDate,
      lines: [{ variantKey: "true-bar", quantity: 1 }],
    });
  // Entered newest-sale-date first, so created_at order would list them the other way round.
  await sale("2026-12-10");
  await sale("2026-12-03");
  await sale("2026-12-07");
  const { sales } = await getMakerWorkspace(pool);
  const times = sales.map((s) => new Date(s.soldAt).getTime());
  assert.equal(times.length, 3);
  assert.deepEqual(
    times,
    [...times].sort((x, y) => y - x),
    "newest sale date first",
  );
  assert.equal(new Set(times).size, 3);
  await write(
    "adjust_supply",
    {
      expectedRevision: 2,
      movementType: "restock",
      direction: "add",
      quantity: 64,
      unit: "oz",
      reason: "New jug delivery",
    },
    "coconut-oil",
  );
  await write("record_batch", batch());
  const { batches } = await getMakerWorkspace(pool);
  assert.equal(batches.length, 1);
  assert.match(
    String(batches[0]!.createdAt),
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/,
  );
  assert.ok(
    Math.abs(Date.now() - Date.parse(String(batches[0]!.createdAt))) < 60000,
  );
});
