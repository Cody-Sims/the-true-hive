import { createHash, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { AdminError, adminError } from "../admin/errors.ts";
import { isRecordKey } from "./rules.ts";
import { toMilligrams } from "../../domain/mass.ts";
import {
  batchConsumptions,
  recipeCapacity,
  validateBatchOutputs,
  type Recipe,
} from "../../domain/recipes.ts";
import { normalizeCustomerEmail } from "../../domain/referrals.ts";
import { awardStandSaleLoyaltyPoints } from "../growth/loyalty.ts";

type DB = Pool | PoolClient;
type Value = Record<string, unknown>;
export interface Supply {
  key: string;
  name: string;
  category: string;
  preferredUnit: "g" | "oz";
  onHandMg: number;
  reorderThresholdMg: number;
  notes: string;
  active: boolean;
  archived: boolean;
  revision: number;
}
export interface MakerVariant {
  key: string;
  productKey: string;
  title: string;
  label: string;
  sku: string;
  recipeBarEquivalent: number;
}
export interface MakerRecipe extends Recipe {
  standardBarOz: number;
  notes: string;
  capacity: ReturnType<typeof recipeCapacity>;
}
export interface MakerBatch {
  id: string;
  /** ISO instant the batch was recorded. */
  createdAt?: string;
  code: string;
  productKey: string;
  productTitle: string;
  locationKey: string;
  loaves: number;
  totalUnits: number;
  curingStatus: string;
  cureTargetDate: string | null;
  revision: number;
  outputs: {
    variantKey: string;
    label: string;
    quantity: number;
    remaining: number;
  }[];
}
export interface MakerWorkspace {
  supplies: Supply[];
  variants: MakerVariant[];
  products: { key: string; title: string }[];
  locations: { key: string; name: string }[];
  recipes: MakerRecipe[];
  batches: MakerBatch[];
  curingBatches?: MakerBatch[];
  /** Product keys that have a recipe; set instead of `recipes` on the supplies scope. */
  recipeProductKeys?: string[];
  /** Batches still curing; set on the supplies scope, which does not load batches. */
  curingBatchCount?: number;
  sales: {
    id: string;
    channel: string;
    soldAt: string;
    source: string;
    totalUnits: number;
    lines: { title: string; label: string; quantity: number }[];
  }[];
}

function invalid(message: string): never {
  throw new AdminError(400, "INVALID_INPUT", message);
}
function obj(input: unknown): Value {
  if (!input || typeof input !== "object" || Array.isArray(input))
    invalid("A JSON object is required.");
  return input as Value;
}
function only(value: Value, allowed: string[]) {
  if (Object.keys(value).some((k) => !allowed.includes(k)))
    invalid("The request contains unsupported fields.");
}
function text(
  value: unknown,
  label: string,
  max = 1000,
  empty = false,
): string {
  if (
    typeof value !== "string" ||
    (!empty && !value.trim()) ||
    value.length > max ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)
  )
    invalid(
      `${label} must be ${empty ? "" : "nonempty "}text of at most ${max} characters.`,
    );
  return value.trim();
}
function key(value: unknown): string {
  if (!isRecordKey(value)) invalid("A valid stable record key is required.");
  return value;
}
function int(value: unknown, label = "Quantity", min = 1, max = 10000): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  )
    invalid(`${label} must be a whole number from ${min} to ${max}.`);
  return value;
}
function choice<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== "string" || !choices.includes(value as T))
    invalid(`Choose ${choices.join(", ")}.`);
  return value as T;
}
function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    invalid("A UUID operation ID is required.");
  return value.toLowerCase();
}
function list(value: unknown, max = 40): Value[] {
  if (!Array.isArray(value) || !value.length || value.length > max)
    invalid(`Provide between 1 and ${max} lines.`);
  return value.map(obj);
}
function unique(values: string[]) {
  if (new Set(values).size !== values.length)
    invalid("Duplicate lines are not allowed.");
}
function mass(quantity: unknown, unit: unknown, allowZero = false): number {
  if (typeof quantity !== "string" && typeof quantity !== "number")
    invalid("A decimal mass quantity is required.");
  try {
    const mg = toMilligrams(
      quantity,
      choice(unit, ["g", "oz", "lb", "kg"] as const),
    );
    if (mg < (allowZero ? 0 : 1))
      invalid("Mass must be positive and at least one milligram.");
    return mg;
  } catch (error) {
    if (error instanceof AdminError) throw error;
    invalid("Use a bounded positive mass in g, oz, lb or kg.");
  }
}
function date(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    invalid("Use a valid YYYY-MM-DD date.");
  return value;
}
function revision(expected: unknown, actual: number) {
  if (int(expected, "Expected revision", 0, 2147483646) !== actual)
    throw new AdminError(
      409,
      "REVISION_CONFLICT",
      "This record changed. Reload and review current balances before retrying.",
    );
}
function conflict(code: string, message: string, details?: Value): never {
  throw new AdminError(409, code, message, undefined, details);
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
function movementId(operationId: string, line: string): string {
  const hash = createHash("sha256")
    .update(`${operationId}:${line}`)
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
async function transaction<T>(
  pool: Pool,
  work: (db: PoolClient) => Promise<T>,
  readOnly = false,
): Promise<T> {
  const db = await pool.connect();
  let discard = false;
  try {
    await db.query(
      readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
    );
    const result = await work(db);
    await db.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await db.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw adminError(error);
  } finally {
    db.release(discard);
  }
}
const supplyFields = `supply_key AS key,name,category,preferred_unit AS "preferredUnit",on_hand_mg::float8 AS "onHandMg",reorder_threshold_mg::float8 AS "reorderThresholdMg",notes,active,archived,revision`;
async function supplies(db: DB): Promise<Supply[]> {
  return (
    await db.query<Supply>(
      `SELECT ${supplyFields} FROM supply_items ORDER BY supply_key COLLATE "C"`,
    )
  ).rows;
}
async function readRecipe(
  db: DB,
  productKey: string,
  stock: Supply[],
  lock = false,
): Promise<MakerRecipe | null> {
  const header = (
    await db.query(
      `SELECT product_key AS "productKey",yield_bars_per_loaf AS "yieldBarsPerLoaf",standard_bar_oz::float8 AS "standardBarOz",revision,notes FROM product_recipes WHERE product_key=$1 ${lock ? "FOR SHARE" : ""}`,
      [productKey],
    )
  ).rows[0];
  if (!header) return null;
  const ingredients = (
    await db.query(
      `SELECT supply_key AS "supplyKey",quantity_mg::float8 AS "quantityMg",entered_quantity::text AS "enteredQuantity",entered_unit AS "enteredUnit" FROM recipe_ingredients WHERE product_key=$1 ORDER BY position,supply_key`,
      [productKey],
    )
  ).rows;
  const recipe = { ...header, ingredients } as Omit<MakerRecipe, "capacity">;
  return { ...recipe, capacity: recipeCapacity(recipe, stock) };
}
/**
 * "supplies" loads only what the supplies page needs (stock, the product and
 * location counts for the setup checklist, and which products have a recipe),
 * so recipe formulas, batches and sales are not read or sent to that page.
 */
export type MakerScope = "all" | "supplies";
export async function getMakerWorkspace(
  pool: Pool,
  scope: MakerScope = "all",
): Promise<MakerWorkspace> {
  return transaction(
    pool,
    async (db) => {
      const stock = await supplies(db);
      const products = (
        await db.query(
          `SELECT product_key AS key,title FROM products WHERE NOT archived AND category='soap' ORDER BY display_order,product_key`,
        )
      ).rows;
      const locations = (
        await db.query(
          `SELECT location_key AS key,name FROM inventory_locations WHERE active ORDER BY name,location_key`,
        )
      ).rows;
      if (scope === "supplies") {
        return {
          supplies: stock,
          variants: [],
          products,
          recipes: [],
          recipeProductKeys: (
            await db.query(
              `SELECT product_key FROM product_recipes ORDER BY product_key`,
            )
          ).rows.map((row) => row.product_key as string),
          curingBatchCount: (
            await db.query(
              `SELECT count(*)::int AS total FROM production_batches WHERE curing_status='curing'`,
            )
          ).rows[0].total as number,
          locations,
          batches: [],
          sales: [],
        };
      }
      const variants = (
        await db.query<MakerVariant>(
          `SELECT v.variant_key AS key,v.product_key AS "productKey",p.title,v.label,v.sku,v.recipe_bar_equivalent::float8 AS "recipeBarEquivalent" FROM product_variants v JOIN products p USING(product_key) WHERE NOT p.archived AND v.active ORDER BY p.display_order,v.display_order,v.variant_key`,
        )
      ).rows;
      const recipes: MakerRecipe[] = [];
      for (const product of products) {
        const recipe = await readRecipe(db, product.key, stock);
        if (recipe) recipes.push(recipe);
      }
      return {
        supplies: stock,
        variants,
        products,
        recipes,
        locations,
        batches: await readBatches(db),
        curingBatches: await readBatches(db, undefined, "curing"),
        sales: await readSales(db),
      };
    },
    true,
  );
}
const BATCHES_PAGE_LIMIT = 50;
async function readBatches(
  db: DB,
  id?: string,
  curingStatus?: string,
): Promise<MakerBatch[]> {
  const where = id
    ? "WHERE b.batch_id=$1"
    : curingStatus
      ? "WHERE b.curing_status=$1"
      : "";
  const limitClause = curingStatus ? "" : `LIMIT ${BATCHES_PAGE_LIMIT}`;
  const params = id ? [uuid(id)] : curingStatus ? [curingStatus] : [];
  const rows = (
    await db.query(
      `SELECT b.batch_id AS id,b.batch_code AS code,b.product_key AS "productKey",p.title AS "productTitle",b.location_key AS "locationKey",b.loaves::float8 AS loaves,b.total_units AS "totalUnits",b.curing_status AS "curingStatus",to_char(b.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",b.cure_target_date::text AS "cureTargetDate",b.revision FROM production_batches b JOIN products p USING(product_key) ${where} ORDER BY b.created_at DESC,b.batch_id DESC ${limitClause}`,
      params,
    )
  ).rows;
  for (const row of rows) {
    row.outputs = (
      await db.query(
        `SELECT o.variant_key AS "variantKey",v.label,o.quantity,(o.quantity-COALESCE((SELECT sum(r.released_units+r.discarded_units) FROM production_batch_releases r WHERE r.batch_id=o.batch_id AND r.variant_key=o.variant_key),0))::int AS remaining FROM production_batch_outputs o JOIN product_variants v USING(variant_key) WHERE o.batch_id=$1 ORDER BY o.variant_key`,
        [row.id],
      )
    ).rows;
    row.consumptions = (
      await db.query(
        `SELECT supply_key AS "supplyKey",quantity_mg::float8 AS "quantityMg",supply_name_snapshot AS name FROM production_batch_consumptions WHERE batch_id=$1 ORDER BY supply_key`,
        [row.id],
      )
    ).rows;
  }
  return rows as MakerBatch[];
}
async function readSales(
  db: DB,
  id?: string,
): Promise<MakerWorkspace["sales"]> {
  const rows = (
    await db.query(
      `SELECT sale_id AS id,channel,sold_at AS "soldAt",source FROM stand_sales ${id ? "WHERE sale_id=$1" : ""} ORDER BY sold_at DESC,created_at DESC,sale_id DESC LIMIT 50`,
      id ? [uuid(id)] : [],
    )
  ).rows;
  for (const row of rows) {
    row.lines = (
      await db.query(
        `SELECT variant_key AS "variantKey",title,label,quantity FROM stand_sale_lines WHERE sale_id=$1 ORDER BY variant_key`,
        [row.id],
      )
    ).rows;
    row.totalUnits = row.lines.reduce(
      (sum: number, line: { quantity: number }) => sum + line.quantity,
      0,
    );
  }
  return rows as MakerWorkspace["sales"];
}
export interface SupplyHistoryMovement {
  id: string;
  operationId: string;
  supplyKey: string;
  supplyName: string;
  movementType: string;
  deltaMg: number;
  beforeMg: number;
  afterMg: number;
  reason: string;
  actorId: string;
  createdAt: string;
  batchId: string | null;
  batchCode: string | null;
  /** Total paid in minor units on restocks; null when none was entered. */
  unitCostMinor: number | null;
  enteredQuantity: number | null;
  enteredUnit: string | null;
  /** False when the batch is older than the batches page lists, so a link would miss. */
  batchListed: boolean;
}
export interface SupplyHistoryPage {
  movements: SupplyHistoryMovement[];
  total: number;
}
const SUPPLY_MOVEMENT_TYPES = [
  "initial_stock",
  "restock",
  "correction",
  "waste",
  "batch_consumption",
] as const;
async function readSupplyHistory(
  db: DB,
  query: Value,
): Promise<SupplyHistoryPage> {
  only(query, ["supplyKey", "movementType", "limit", "offset"]);
  const supplyKey = query.supplyKey === undefined ? null : key(query.supplyKey);
  const type =
    query.movementType === undefined
      ? null
      : choice(query.movementType, SUPPLY_MOVEMENT_TYPES);
  const limit = int(query.limit ?? 25, "Limit", 1, 100);
  const offset = int(query.offset ?? 0, "Offset", 0, 1000000);
  const where = `WHERE ($1::text IS NULL OR m.supply_key=$1) AND ($2::text IS NULL OR m.movement_type=$2)`;
  const total = (
    await db.query(
      `SELECT count(*)::int AS total FROM supply_movements m ${where}`,
      [supplyKey, type],
    )
  ).rows[0].total as number;
  const movements = (
    await db.query<SupplyHistoryMovement>(
      `SELECT m.movement_id AS id,m.operation_id AS "operationId",m.supply_key AS "supplyKey",s.name AS "supplyName",m.movement_type AS "movementType",m.delta_mg::float8 AS "deltaMg",m.before_mg::float8 AS "beforeMg",m.after_mg::float8 AS "afterMg",m.reason,m.actor_id AS "actorId",to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",m.batch_id AS "batchId",b.batch_code AS "batchCode",m.unit_cost_minor AS "unitCostMinor",m.entered_quantity::float8 AS "enteredQuantity",m.entered_unit AS "enteredUnit",(b.batch_id IS NOT NULL AND (b.curing_status='curing' OR b.batch_id IN (SELECT batch_id FROM production_batches ORDER BY created_at DESC,batch_id DESC LIMIT ${BATCHES_PAGE_LIMIT}))) AS "batchListed" FROM supply_movements m JOIN supply_items s USING(supply_key) LEFT JOIN production_batches b USING(batch_id) ${where} ORDER BY m.created_at DESC,m.movement_id DESC LIMIT $3 OFFSET $4`,
      [supplyKey, type, limit, offset],
    )
  ).rows;
  return { movements, total };
}
export async function listSupplyHistory(
  pool: Pool,
  query: Value = {},
): Promise<SupplyHistoryPage> {
  return transaction(pool, (db) => readSupplyHistory(db, query), true);
}
/** Supplies offered in the history filter, archived ones included because their ledgers persist. */
export async function listSupplyHistorySupplies(
  pool: Pool,
): Promise<{ key: string; name: string; archived: boolean }[]> {
  return transaction(
    pool,
    async (db) =>
      (
        await db.query(
          `SELECT supply_key AS key,name,archived FROM supply_items ORDER BY archived,name,supply_key LIMIT 500`,
        )
      ).rows,
    true,
  );
}
export async function makerRead(
  pool: Pool,
  resource: string,
  recordKey?: string,
  query: Value = {},
): Promise<Value> {
  return transaction(
    pool,
    async (db) => {
      if (resource === "supplies") {
        const stock = await supplies(db);
        if (recordKey) {
          const supply = stock.find((s) => s.key === key(recordKey));
          if (!supply)
            throw new AdminError(404, "NOT_FOUND", "Supply not found.");
          const recentMovements = (
            await db.query(
              `SELECT * FROM supply_movements WHERE supply_key=$1 ORDER BY created_at DESC,movement_id DESC LIMIT 20`,
              [recordKey],
            )
          ).rows;
          return { supply, recentMovements };
        }
        only(query, ["search", "category", "status", "limit", "offset"]);
        const search = text(
          query.search ?? "",
          "Search",
          160,
          true,
        ).toLowerCase();
        const status = choice(query.status ?? "all", [
          "all",
          "low",
          "out",
          "archived",
        ] as const);
        const category =
          query.category === undefined || query.category === "all"
            ? "all"
            : choice(query.category, [
                "oil",
                "wax",
                "additive",
                "butter",
                "lye",
                "liquid",
                "other",
              ] as const);
        const filtered = stock.filter(
          (s) =>
            (status === "archived" ? s.archived : !s.archived) &&
            (!search || `${s.name} ${s.key}`.toLowerCase().includes(search)) &&
            (category === "all" || s.category === category) &&
            (status !== "low" || s.onHandMg <= s.reorderThresholdMg) &&
            (status !== "out" || s.onHandMg === 0),
        );
        const offset = int(query.offset ?? 0, "Offset", 0, 1000000);
        const limit = int(query.limit ?? 25, "Limit", 1, 100);
        return {
          supplies: filtered.slice(offset, offset + limit).map((s) => ({
            ...s,
            isLowStock: s.onHandMg <= s.reorderThresholdMg,
          })),
          total: filtered.length,
          summary: {
            totalActive: stock.filter((s) => !s.archived).length,
            lowStockCount: stock.filter(
              (s) => !s.archived && s.onHandMg <= s.reorderThresholdMg,
            ).length,
            outOfStockCount: stock.filter((s) => !s.archived && !s.onHandMg)
              .length,
          },
        };
      }
      if (resource === "supply-history") {
        return { ...(await readSupplyHistory(db, query)) };
      }
      if (resource === "recipe") {
        const productKey = key(recordKey);
        if (
          !(
            await db.query("SELECT 1 FROM products WHERE product_key=$1", [
              productKey,
            ])
          ).rowCount
        )
          throw new AdminError(404, "NOT_FOUND", "Product not found.");
        return {
          productKey,
          recipe: await readRecipe(db, productKey, await supplies(db)),
          variants: (
            await db.query(
              `SELECT variant_key AS key,label,sku,recipe_bar_equivalent::float8 AS "recipeBarEquivalent" FROM product_variants WHERE product_key=$1 ORDER BY display_order,variant_key`,
              [productKey],
            )
          ).rows,
        };
      }
      if (resource === "capacity") {
        const stock = await supplies(db);
        const recipes = [];
        for (const row of (
          await db.query(
            "SELECT product_key FROM product_recipes ORDER BY product_key",
          )
        ).rows)
          recipes.push(await readRecipe(db, row.product_key, stock));
        return { recipes };
      }
      if (resource === "batches") {
        const batches = await readBatches(db, recordKey);
        if (recordKey && !batches.length)
          throw new AdminError(404, "NOT_FOUND", "Batch not found.");
        return recordKey ? { batch: batches[0] } : { batches };
      }
      if (resource === "sales") {
        const sales = await readSales(db, recordKey);
        if (recordKey && !sales.length)
          throw new AdminError(404, "NOT_FOUND", "Sale not found.");
        return recordKey ? { sale: sales[0] } : { sales };
      }
      invalid("Unsupported inventory resource.");
    },
    true,
  );
}

async function supplyMovement(
  db: PoolClient,
  input: {
    operationId: string;
    supplyKey: string;
    type: string;
    delta: number;
    before: number;
    after: number;
    revision: number;
    quantity: string | number;
    unit: string;
    reason: string;
    actorId: string;
    batchId?: string;
    cost?: number | null;
  },
) {
  await db.query(
    `INSERT INTO supply_movements(movement_id,operation_id,supply_key,movement_type,delta_mg,before_mg,after_mg,before_revision,after_revision,entered_quantity,entered_unit,reason,actor_id,batch_id,unit_cost_minor) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
    [
      randomUUID(),
      input.operationId,
      input.supplyKey,
      input.type,
      input.delta,
      input.before,
      input.after,
      input.revision,
      input.revision + 1,
      input.quantity,
      input.unit,
      input.reason,
      input.actorId,
      input.batchId ?? null,
      input.cost ?? null,
    ],
  );
}
async function stockMovement(
  db: PoolClient,
  operationId: string,
  variantKey: string,
  locationKey: string,
  delta: number,
  before: number,
  rev: number,
  actor: string,
  reason: string,
  batchId: string | null,
  saleId: string | null,
) {
  const movementType = saleId
    ? "stand_sale"
    : batchId
      ? delta < 0
        ? "curing_discard"
        : "batch_output"
      : "adjustment";
  await db.query(
    `INSERT INTO inventory_movements(operation_id,variant_key,location_key,delta,actor_id,reason,movement_type,before_on_hand,after_on_hand,before_revision,after_revision,batch_id,sale_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      movementId(operationId, variantKey),
      variantKey,
      locationKey,
      delta,
      actor,
      reason,
      movementType,
      before,
      before + delta,
      rev,
      rev + 1,
      batchId,
      saleId,
    ],
  );
}
function supplyFieldsInput(input: unknown) {
  const s = obj(input);
  only(s, [
    "key",
    "name",
    "category",
    "preferredUnit",
    "reorderThreshold",
    "notes",
  ]);
  const threshold = obj(s.reorderThreshold ?? { quantity: 0, unit: "oz" });
  only(threshold, ["quantity", "unit"]);
  return {
    name: text(s.name, "Supply name", 160),
    category: choice(s.category, [
      "oil",
      "wax",
      "additive",
      "butter",
      "lye",
      "liquid",
      "other",
    ] as const),
    preferredUnit: choice(s.preferredUnit, ["g", "oz"] as const),
    threshold: mass(threshold.quantity, threshold.unit, true),
    notes: text(s.notes ?? "", "Notes", 1000, true),
  };
}
async function mutateSupply(
  db: PoolClient,
  action: string,
  input: Value,
  actorId: string,
  operationId: string,
  recordKey?: string,
): Promise<Value> {
  if (action === "create_supply") {
    only(input, ["operationId", "supply", "initialStock"]);
    const raw = obj(input.supply),
      k = key(raw.key),
      s = supplyFieldsInput(raw);
    await db.query(
      `INSERT INTO supply_items(supply_key,name,category,preferred_unit,reorder_threshold_mg,notes) VALUES($1,$2,$3,$4,$5,$6)`,
      [k, s.name, s.category, s.preferredUnit, s.threshold, s.notes],
    );
    if (input.initialStock !== undefined) {
      const opening = obj(input.initialStock);
      only(opening, ["quantity", "unit", "reason", "unitCostMinor"]);
      const mg = mass(opening.quantity, opening.unit, true);
      const reason = text(opening.reason, "Opening reason", 500);
      if (mg > 0) {
        await db.query(
          "UPDATE supply_items SET on_hand_mg=$2,revision=2 WHERE supply_key=$1",
          [k, mg],
        );
        await supplyMovement(db, {
          operationId,
          supplyKey: k,
          type: "initial_stock",
          delta: mg,
          before: 0,
          after: mg,
          revision: 1,
          quantity: opening.quantity as string | number,
          unit: String(opening.unit),
          reason,
          actorId,
          cost:
            opening.unitCostMinor === undefined
              ? null
              : int(opening.unitCostMinor, "Cost", 0, 2147483647),
        });
      }
    }
    return { supply: (await supplies(db)).find((s) => s.key === k) };
  }
  const k = key(recordKey);
  const row = (
    await db.query(
      `SELECT ${supplyFields} FROM supply_items WHERE supply_key=$1 FOR UPDATE`,
      [k],
    )
  ).rows[0] as Supply | undefined;
  if (!row) throw new AdminError(404, "NOT_FOUND", "Supply not found.");
  revision(input.expectedRevision, row.revision);
  if (action === "update_supply") {
    only(input, ["operationId", "expectedRevision", "action", "supply"]);
    const mode = choice(input.action, ["save", "archive", "restore"] as const);
    if (mode === "archive") {
      if (
        (
          await db.query(
            "SELECT 1 FROM recipe_ingredients WHERE supply_key=$1 LIMIT 1",
            [k],
          )
        ).rowCount
      )
        conflict(
          "ARCHIVE_BLOCKED",
          "Remove this supply from saved recipes before archiving it.",
        );
      await db.query(
        "UPDATE supply_items SET active=false,archived=true,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE supply_key=$1",
        [k],
      );
    } else if (mode === "restore") {
      await db.query(
        "UPDATE supply_items SET active=true,archived=false,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE supply_key=$1",
        [k],
      );
    } else {
      const s = supplyFieldsInput(input.supply);
      await db.query(
        "UPDATE supply_items SET name=$2,category=$3,preferred_unit=$4,reorder_threshold_mg=$5,notes=$6,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE supply_key=$1",
        [k, s.name, s.category, s.preferredUnit, s.threshold, s.notes],
      );
    }
  } else {
    only(input, [
      "operationId",
      "expectedRevision",
      "movementType",
      "quantity",
      "unit",
      "direction",
      "unitCostMinor",
      "reason",
    ]);
    if (row.archived)
      conflict(
        "SUPPLY_ARCHIVED",
        "Restore this supply before changing its count.",
      );
    const type = choice(input.movementType, [
      "restock",
      "initial_stock",
      "waste",
      "correction",
    ] as const);
    const direction = choice(input.direction, ["add", "subtract"] as const);
    if (
      (["restock", "initial_stock"].includes(type) && direction !== "add") ||
      (type === "waste" && direction !== "subtract")
    )
      invalid("Movement type and direction do not agree.");
    const amount = mass(input.quantity, input.unit),
      delta = direction === "add" ? amount : -amount;
    const after = row.onHandMg + delta;
    if (!Number.isSafeInteger(after))
      invalid("The resulting mass exceeds the supported range.");
    if (after < 0)
      conflict(
        "INSUFFICIENT_SUPPLY",
        "This deduction would make the supply negative.",
        {
          availableMg: row.onHandMg,
          requestedDeductionMg: amount,
          shortageMg: -after,
        },
      );
    const reason = text(input.reason, "Reason", 500);
    await db.query(
      "UPDATE supply_items SET on_hand_mg=$2,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE supply_key=$1",
      [k, after],
    );
    await supplyMovement(db, {
      operationId,
      supplyKey: k,
      type,
      delta,
      before: row.onHandMg,
      after,
      revision: row.revision,
      quantity: input.quantity as string | number,
      unit: String(input.unit),
      reason,
      actorId,
      cost:
        input.unitCostMinor === undefined
          ? null
          : int(input.unitCostMinor, "Cost", 0, 2147483647),
    });
  }
  return { supply: (await supplies(db)).find((s) => s.key === k) };
}
async function saveRecipe(
  db: PoolClient,
  input: Value,
  productKey: string,
): Promise<Value> {
  only(input, [
    "operationId",
    "expectedRevision",
    "recipe",
    "variantEquivalents",
  ]);
  const product = (
    await db.query(
      "SELECT category,archived FROM products WHERE product_key=$1 FOR UPDATE",
      [productKey],
    )
  ).rows[0];
  if (!product) throw new AdminError(404, "NOT_FOUND", "Product not found.");
  if (product.archived || product.category !== "soap")
    conflict("RECIPE_REQUIRED", "Recipes require an active soap product.");
  const old = (
    await db.query(
      "SELECT revision FROM product_recipes WHERE product_key=$1 FOR UPDATE",
      [productKey],
    )
  ).rows[0];
  revision(input.expectedRevision, old?.revision ?? 0);
  const recipe = obj(input.recipe);
  only(recipe, [
    "yieldBarsPerLoaf",
    "standardBarWeight",
    "notes",
    "ingredients",
  ]);
  const yieldBars = int(recipe.yieldBarsPerLoaf, "Bars per loaf", 1, 1000);
  const weight = obj(recipe.standardBarWeight ?? { quantity: 4, unit: "oz" });
  only(weight, ["quantity", "unit"]);
  const standardBarMg = mass(weight.quantity, weight.unit);
  const ingredients = list(recipe.ingredients).map((entry) => {
    only(entry, ["supplyKey", "quantity", "unit"]);
    return {
      supplyKey: key(entry.supplyKey),
      quantity: entry.quantity as number | string,
      unit: choice(entry.unit, ["g", "oz"] as const),
      mg: mass(entry.quantity, entry.unit),
    };
  });
  unique(ingredients.map((i) => i.supplyKey));
  const locked = (
    await db.query(
      'SELECT supply_key,archived FROM supply_items WHERE supply_key=ANY($1::text[]) ORDER BY supply_key COLLATE "C" FOR SHARE',
      [ingredients.map((i) => i.supplyKey)],
    )
  ).rows;
  if (locked.length !== ingredients.length)
    invalid("Every ingredient must map to an existing supply.");
  if (locked.some((s) => s.archived))
    conflict(
      "SUPPLY_ARCHIVED",
      "Restore archived ingredients before saving this recipe.",
    );
  if (input.variantEquivalents !== undefined) {
    const equivalents = list(input.variantEquivalents, 50);
    unique(equivalents.map((v) => key(v.variantKey)));
    for (const variant of equivalents) {
      only(variant, ["variantKey", "recipeBarEquivalent"]);
      const equivalent = variant.recipeBarEquivalent;
      if (
        typeof equivalent !== "number" ||
        !Number.isFinite(equivalent) ||
        equivalent <= 0 ||
        equivalent > 1000 ||
        Math.round(equivalent * 1000) / 1000 !== equivalent
      )
        invalid(
          "Bar equivalents require positive values with at most 3 decimal places.",
        );
      const result = await db.query(
        "UPDATE product_variants SET recipe_bar_equivalent=$3 WHERE variant_key=$1 AND product_key=$2",
        [variant.variantKey, productKey, equivalent],
      );
      if (!result.rowCount)
        invalid("Every variant must belong to this product.");
    }
  }
  await db.query(
    `INSERT INTO product_recipes(product_key,yield_bars_per_loaf,standard_bar_oz,notes) VALUES($1,$2,$3,$4) ON CONFLICT(product_key) DO UPDATE SET yield_bars_per_loaf=EXCLUDED.yield_bars_per_loaf,standard_bar_oz=EXCLUDED.standard_bar_oz,notes=EXCLUDED.notes,revision=product_recipes.revision+1,updated_at=CURRENT_TIMESTAMP`,
    [
      productKey,
      yieldBars,
      standardBarMg / 28349.523125,
      text(recipe.notes ?? "", "Notes", 1000, true),
    ],
  );
  await db.query("DELETE FROM recipe_ingredients WHERE product_key=$1", [
    productKey,
  ]);
  for (const [position, i] of ingredients.entries())
    await db.query(
      "INSERT INTO recipe_ingredients(product_key,supply_key,quantity_mg,entered_quantity,entered_unit,position) VALUES($1,$2,$3,$4,$5,$6)",
      [productKey, i.supplyKey, i.mg, i.quantity, i.unit, position],
    );
  return { recipe: await readRecipe(db, productKey, await supplies(db)) };
}

async function batchPreview(db: PoolClient, input: Value, lock = false) {
  const productKey = key(input.productKey),
    locationKey = key(input.locationKey);
  const stock = await supplies(db);
  const recipe = await readRecipe(db, productKey, stock, lock);
  if (!recipe)
    conflict(
      "RECIPE_REQUIRED",
      "Save a private recipe before recording production.",
    );
  if (input.expectedRecipeRevision !== undefined)
    revision(input.expectedRecipeRevision, recipe.revision);
  const product = (
    await db.query("SELECT archived FROM products WHERE product_key=$1", [
      productKey,
    ])
  ).rows[0];
  if (product?.archived)
    conflict("RECIPE_REQUIRED", "Restore the product before production.");
  const loaves = input.loavesCount;
  if (
    typeof loaves !== "number" ||
    !Number.isFinite(loaves) ||
    loaves <= 0 ||
    loaves > 10000 ||
    Math.round(loaves * 1000) / 1000 !== loaves
  )
    invalid("Loaves require a positive count with at most 3 decimal places.");
  if (
    input.barsPerLoaf !== undefined &&
    int(input.barsPerLoaf, "Bars per loaf", 1, 1000) !== recipe.yieldBarsPerLoaf
  )
    invalid("Bars per loaf must match the saved recipe.");
  const outputs = list(input.outputs, 50).map((o) => {
    only(o, ["variantKey", "barsProduced", "expectedRevision"]);
    return {
      variantKey: key(o.variantKey),
      quantity: int(o.barsProduced, "Bars produced"),
      expectedRevision: o.expectedRevision,
    };
  });
  unique(outputs.map((o) => o.variantKey));
  const variants = (
    await db.query(
      `SELECT variant_key,product_key,label,recipe_bar_equivalent::float8 AS equivalent,active FROM product_variants WHERE variant_key=ANY($1::text[]) ORDER BY variant_key COLLATE "C"`,
      [outputs.map((o) => o.variantKey)],
    )
  ).rows;
  if (
    variants.length !== outputs.length ||
    variants.some((v) => v.product_key !== productKey || !v.active)
  )
    invalid("Outputs must be active variants of the selected soap.");
  try {
    validateBatchOutputs(
      recipe,
      loaves,
      outputs.map((o) => ({
        ...o,
        barEquivalent: variants.find((v) => v.variant_key === o.variantKey)!
          .equivalent,
      })),
    );
  } catch {
    invalid(
      "Output bar equivalents must exactly match loaves multiplied by the saved recipe yield.",
    );
  }
  if (
    !(
      await db.query(
        "SELECT 1 FROM inventory_locations WHERE location_key=$1 AND active",
        [locationKey],
      )
    ).rowCount
  )
    invalid("Choose an active storage location.");
  const curing = obj(input.curing ?? { enabled: false });
  only(curing, ["enabled", "cureTargetDate"]);
  if (typeof curing.enabled !== "boolean")
    invalid("Curing must be explicitly enabled or disabled.");
  const cureTargetDate = curing.cureTargetDate
    ? date(curing.cureTargetDate)
    : null;
  const deductions = batchConsumptions(recipe, loaves);
  const supplyRows = (
    await db.query(
      `SELECT ${supplyFields} FROM supply_items WHERE supply_key=ANY($1::text[]) ORDER BY supply_key COLLATE "C" ${lock ? "FOR UPDATE" : ""}`,
      [deductions.map((d) => d.supplyKey)],
    )
  ).rows as Supply[];
  if (
    supplyRows.length !== deductions.length ||
    supplyRows.some((s) => s.archived)
  )
    conflict(
      "SUPPLY_ARCHIVED",
      "Every ingredient must map to an active, unarchived supply.",
    );
  const supplyDeductions = deductions.map((d) => {
    const s = supplyRows.find((s) => s.key === d.supplyKey)!;
    return {
      supplyKey: s.key,
      supplyName: s.name,
      beforeMg: s.onHandMg,
      deductedMg: d.quantityMg,
      afterMg: s.onHandMg - d.quantityMg,
      shortageMg: Math.max(0, d.quantityMg - s.onHandMg),
      lowStockAfter: s.onHandMg - d.quantityMg <= s.reorderThresholdMg,
      supplyRevision: s.revision,
    };
  });
  const levels = (
    await db.query(
      `SELECT * FROM inventory_levels WHERE location_key=$1 AND variant_key=ANY($2::text[]) ORDER BY variant_key COLLATE "C" ${lock ? "FOR UPDATE" : ""}`,
      [locationKey, outputs.map((o) => o.variantKey)],
    )
  ).rows;
  if (levels.length !== outputs.length)
    invalid("A stock location balance is required for every output.");
  const variantOutputs = outputs.map((o) => {
    const level = levels.find((l) => l.variant_key === o.variantKey)!;
    if (o.expectedRevision !== undefined)
      revision(o.expectedRevision, level.revision);
    if (level.on_hand + o.quantity > 2147483647 || level.revision >= 2147483647)
      conflict("STOCK_LIMIT", "The stock record limit was reached.");
    return {
      variantKey: o.variantKey,
      label: variants.find((v) => v.variant_key === o.variantKey)!.label,
      barsProduced: o.quantity,
      beforeOnHand: level.on_hand,
      afterOnHand: level.on_hand + o.quantity,
      beforeUnavailable: level.unavailable,
      afterUnavailable: level.unavailable + (curing.enabled ? o.quantity : 0),
      beforeSellable:
        level.on_hand - level.held - level.committed - level.unavailable,
      afterSellable:
        level.on_hand -
        level.held -
        level.committed -
        level.unavailable +
        (curing.enabled ? 0 : o.quantity),
      levelRevision: level.revision,
    };
  });
  return {
    productKey,
    locationKey,
    recipeRevision: recipe.revision,
    recipe,
    loaves,
    curing: { enabled: curing.enabled, cureTargetDate },
    totalBars: outputs.reduce((s, o) => s + o.quantity, 0),
    supplyDeductions,
    shortages: supplyDeductions.filter((d) => d.shortageMg > 0),
    variantOutputs,
    canCommit: supplyDeductions.every((d) => !d.shortageMg),
    variants,
  };
}
const batchAllowed = [
  "operationId",
  "productKey",
  "locationKey",
  "loavesCount",
  "barsPerLoaf",
  "outputs",
  "curing",
  "expectedRecipeRevision",
  "batchCode",
  "notes",
];
async function recordBatch(
  db: PoolClient,
  input: Value,
  actorId: string,
  operationId: string,
): Promise<Value> {
  only(input, batchAllowed);
  const p = await batchPreview(db, input, true);
  if (!p.canCommit)
    conflict(
      "INSUFFICIENT_SUPPLY",
      "Restock the missing supplies before recording this batch.",
      { shortages: p.shortages },
    );
  const id = randomUUID(),
    code =
      input.batchCode === undefined
        ? `SOAP-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${id.slice(0, 8).toUpperCase()}`
        : text(input.batchCode, "Batch code", 60);
  await db.query(
    `INSERT INTO production_batches(batch_id,operation_id,batch_code,product_key,location_key,loaves,total_units,recipe_revision,recipe_snapshot,curing_status,cure_target_date,notes,actor_id,curing_units,released_units) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15)`,
    [
      id,
      operationId,
      code,
      p.productKey,
      p.locationKey,
      p.loaves,
      p.totalBars,
      p.recipeRevision,
      JSON.stringify(p.recipe),
      p.curing.enabled ? "curing" : "immediate",
      p.curing.cureTargetDate,
      text(input.notes ?? "", "Notes", 1000, true),
      actorId,
      p.curing.enabled ? p.totalBars : 0,
      p.curing.enabled ? 0 : p.totalBars,
    ],
  );
  for (const d of p.supplyDeductions) {
    await db.query(
      "UPDATE supply_items SET on_hand_mg=$2,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE supply_key=$1",
      [d.supplyKey, d.afterMg],
    );
    await db.query(
      "INSERT INTO production_batch_consumptions(batch_id,supply_key,quantity_mg,supply_name_snapshot,per_loaf_mg_snapshot) VALUES($1,$2,$3,$4,$5)",
      [
        id,
        d.supplyKey,
        d.deductedMg,
        d.supplyName,
        p.recipe.ingredients.find((i) => i.supplyKey === d.supplyKey)!
          .quantityMg,
      ],
    );
    await supplyMovement(db, {
      operationId,
      supplyKey: d.supplyKey,
      type: "batch_consumption",
      delta: -d.deductedMg,
      before: d.beforeMg,
      after: d.afterMg,
      revision: d.supplyRevision,
      quantity: d.deductedMg / 1000,
      unit: "g",
      reason: `Production batch ${code}`,
      actorId,
      batchId: id,
    });
  }
  for (const o of p.variantOutputs.sort((a, b) =>
    a.variantKey < b.variantKey ? -1 : 1,
  )) {
    await db.query(
      "INSERT INTO production_batch_outputs(batch_id,variant_key,quantity,bar_equivalent) VALUES($1,$2,$3,$4)",
      [
        id,
        o.variantKey,
        o.barsProduced,
        p.variants.find((v) => v.variant_key === o.variantKey)!.equivalent,
      ],
    );
    await db.query(
      "UPDATE inventory_levels SET on_hand=$3,unavailable=$4,revision=revision+1 WHERE variant_key=$1 AND location_key=$2",
      [o.variantKey, p.locationKey, o.afterOnHand, o.afterUnavailable],
    );
    await stockMovement(
      db,
      operationId,
      o.variantKey,
      p.locationKey,
      o.barsProduced,
      o.beforeOnHand,
      o.levelRevision,
      actorId,
      `Production batch ${code}${p.curing.enabled ? " (curing hold)" : ""}`,
      id,
      null,
    );
  }
  return {
    batch: (await readBatches(db, id))[0],
    supplies: p.supplyDeductions,
    levels: p.variantOutputs,
  };
}
async function releaseBatch(
  db: PoolClient,
  input: Value,
  actorId: string,
  operationId: string,
  id: string,
): Promise<Value> {
  only(input, ["operationId", "expectedRevision", "variantReleases", "reason"]);
  const batch = (
    await db.query(
      "SELECT * FROM production_batches WHERE batch_id=$1 FOR UPDATE",
      [uuid(id)],
    )
  ).rows[0];
  if (!batch) throw new AdminError(404, "NOT_FOUND", "Batch not found.");
  revision(input.expectedRevision, batch.revision);
  if (batch.curing_status !== "curing")
    conflict("ALREADY_RELEASED", "This batch has no curing hold to release.");
  const reason = text(input.reason, "Reason", 500);
  const releases = list(input.variantReleases, 50)
    .map((r) => {
      only(r, ["variantKey", "releasedUnits", "discardedUnits"]);
      const released = int(r.releasedUnits, "Released units", 0),
        discarded = int(r.discardedUnits, "Discarded units", 0);
      if (!released && !discarded)
        invalid("Each release line must release or discard at least one unit.");
      return { variantKey: key(r.variantKey), released, discarded };
    })
    .sort((a, b) => (a.variantKey < b.variantKey ? -1 : 1));
  unique(releases.map((r) => r.variantKey));
  const details = (await readBatches(db, id))[0]!;
  const levels = (
    await db.query(
      `SELECT * FROM inventory_levels WHERE location_key=$1 AND variant_key=ANY($2::text[]) ORDER BY variant_key COLLATE "C" FOR UPDATE`,
      [batch.location_key, releases.map((r) => r.variantKey)],
    )
  ).rows;
  for (const r of releases) {
    const output = details.outputs.find((o) => o.variantKey === r.variantKey),
      level = levels.find((l) => l.variant_key === r.variantKey),
      count = r.released + r.discarded;
    if (
      !output ||
      count > output.remaining ||
      !level ||
      level.unavailable < count
    )
      conflict(
        "CURING_CONFLICT",
        "The release exceeds this batch's remaining curing units. Review current stock.",
      );
    await db.query(
      "UPDATE inventory_levels SET on_hand=on_hand-$3,unavailable=unavailable-$4,revision=revision+1 WHERE variant_key=$1 AND location_key=$2",
      [r.variantKey, batch.location_key, r.discarded, count],
    );
    await db.query(
      "INSERT INTO production_batch_releases(release_id,batch_id,operation_id,variant_key,released_units,discarded_units) VALUES($1,$2,$3,$4,$5,$6)",
      [randomUUID(), id, operationId, r.variantKey, r.released, r.discarded],
    );
    if (r.discarded)
      await stockMovement(
        db,
        operationId,
        r.variantKey,
        batch.location_key,
        -r.discarded,
        level.on_hand,
        level.revision,
        actorId,
        `Curing discard ${batch.batch_code}: ${reason}`,
        id,
        null,
      );
  }
  const released = releases.reduce((s, r) => s + r.released, 0),
    discarded = releases.reduce((s, r) => s + r.discarded, 0),
    remaining = batch.curing_units - released - discarded;
  await db.query(
    "UPDATE production_batches SET curing_units=$2,released_units=released_units+$3,discarded_units=discarded_units+$4,curing_status=$5,revision=revision+1,released_at=CASE WHEN $2=0 THEN CURRENT_TIMESTAMP ELSE released_at END,released_by=CASE WHEN $2=0 THEN $6 ELSE released_by END WHERE batch_id=$1",
    [
      id,
      remaining,
      released,
      discarded,
      remaining === 0 ? "released" : "curing",
      actorId,
    ],
  );
  return { batch: (await readBatches(db, id))[0] };
}
async function salePreview(db: PoolClient, input: Value, lock = false) {
  const locationKey = key(input.locationKey);
  if (
    !(
      await db.query(
        "SELECT 1 FROM inventory_locations WHERE location_key=$1 AND active",
        [locationKey],
      )
    ).rowCount
  )
    invalid("Choose an active storage location.");
  const requested = list(input.lines, 50).map((l) => {
    only(l, ["variantKey", "quantity", "expectedRevision", "unitPriceMinor"]);
    return {
      variantKey: key(l.variantKey),
      quantity: int(l.quantity),
      expectedRevision: l.expectedRevision,
      unitPriceMinor: l.unitPriceMinor,
    };
  });
  unique(requested.map((l) => l.variantKey));
  const rows = (
    await db.query(
      `SELECT l.*,v.sku,v.label,v.recipe_bar_equivalent::float8 AS bar_equivalent,p.title,v.active,p.archived FROM inventory_levels l JOIN product_variants v USING(variant_key) JOIN products p USING(product_key) WHERE l.location_key=$1 AND l.variant_key=ANY($2::text[]) ORDER BY l.variant_key COLLATE "C" ${lock ? "FOR UPDATE OF l" : ""}`,
      [locationKey, requested.map((l) => l.variantKey)],
    )
  ).rows;
  if (
    rows.length !== requested.length ||
    rows.some((r) => !r.active || r.archived)
  )
    invalid("Choose active variants with a balance at this location.");
  const lines = rows.map((row) => {
    const l = requested.find((l) => l.variantKey === row.variant_key)!;
    if (l.expectedRevision !== undefined)
      revision(l.expectedRevision, row.revision);
    const sellable = row.on_hand - row.held - row.committed - row.unavailable;
    return {
      variantKey: row.variant_key as string,
      title: row.title as string,
      label: row.label as string,
      sku: row.sku as string,
      barEquivalent: Number(row.bar_equivalent ?? 1),
      quantity: l.quantity,
      beforeOnHand: row.on_hand as number,
      afterOnHand: row.on_hand - l.quantity,
      beforeSellable: sellable,
      afterSellable: sellable - l.quantity,
      held: row.held as number,
      committed: row.committed as number,
      unavailable: row.unavailable as number,
      levelRevision: row.revision as number,
      shortage: Math.max(0, l.quantity - sellable),
      unitPriceMinor:
        l.unitPriceMinor === undefined
          ? null
          : int(l.unitPriceMinor, "Unit price", 0, 2147483647),
    };
  });
  return {
    locationKey,
    lines,
    blockers: lines.filter((l) => l.shortage > 0),
    canCommit: lines.every((l) => !l.shortage),
  };
}
async function recordSale(
  db: PoolClient,
  input: Value,
  actorId: string,
  operationId: string,
): Promise<Value> {
  only(input, [
    "operationId",
    "locationKey",
    "channel",
    "saleDate",
    "sourceType",
    "sourceTranscript",
    "notes",
    "customerEmail",
    "lines",
  ]);
  const channel = choice(input.channel, [
      "farm_stand",
      "farmers_market",
      "in_person",
      "other",
    ] as const),
    saleDate = date(input.saleDate),
    source = choice(input.sourceType ?? "manual", [
      "manual",
      "ai_text",
      "ai_photo",
    ] as const),
    notes = text(input.notes ?? "", "Notes", 1000, true);
  const rawCustomerEmail =
    input.customerEmail === undefined || input.customerEmail === null
      ? ""
      : text(input.customerEmail, "Customer email", 320, true);
  let normalizedCustomerEmail: string | null = null;
  if (rawCustomerEmail) {
    try {
      normalizedCustomerEmail = normalizeCustomerEmail(rawCustomerEmail);
    } catch {
      invalid("Enter a valid customer email address for Hive Points.");
    }
  }
  const p = await salePreview(db, input, true);
  if (!p.canCommit)
    conflict(
      "INSUFFICIENT_STOCK",
      "Stand sales cannot consume held, paid or curing units.",
      { blockers: p.blockers },
    );
  const id = randomUUID();
  await db.query(
    "INSERT INTO stand_sales(sale_id,operation_id,location_key,sold_at,channel,source,notes,actor_id,source_transcript) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
    [
      id,
      operationId,
      p.locationKey,
      saleDate,
      channel,
      source,
      notes,
      actorId,
      input.sourceTranscript == null
        ? null
        : text(input.sourceTranscript, "Transcript", 16000, true),
    ],
  );
  for (const l of p.lines) {
    await db.query(
      "INSERT INTO stand_sale_lines(sale_id,variant_key,quantity,unit_price_minor,sku,title,label) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [id, l.variantKey, l.quantity, l.unitPriceMinor, l.sku, l.title, l.label],
    );
    await db.query(
      "UPDATE inventory_levels SET on_hand=$3,revision=revision+1 WHERE variant_key=$1 AND location_key=$2",
      [l.variantKey, p.locationKey, l.afterOnHand],
    );
    await stockMovement(
      db,
      operationId,
      l.variantKey,
      p.locationKey,
      -l.quantity,
      l.beforeOnHand,
      l.levelRevision,
      actorId,
      `Stand sale (${channel} ${saleDate})${notes ? `: ${notes}` : ""}`,
      null,
      id,
    );
  }
  let loyaltySummary:
    | { status: string; pointsAwarded: number; balanceAfter: number | null }
    | undefined;
  if (normalizedCustomerEmail) {
    const earned = await awardStandSaleLoyaltyPoints(db, {
      saleId: id,
      buyerEmail: normalizedCustomerEmail,
      lines: p.lines.map((l) => ({
        variantKey: l.variantKey,
        quantity: l.quantity,
        barEquivalent: l.barEquivalent,
        priceMinor: l.unitPriceMinor,
      })),
      operationId: movementId(operationId, "stand-sale-loyalty"),
    });
    loyaltySummary = {
      status: earned.status,
      pointsAwarded: earned.pointsAwarded,
      balanceAfter: earned.balanceAfter,
    };
  }
  return {
    sale: (await readSales(db, id))[0],
    levels: p.lines,
    ...(loyaltySummary ? { loyalty: loyaltySummary } : {}),
  };
}

export async function makerWrite(
  pool: Pool,
  action: string,
  raw: unknown,
  actorId: string,
  recordKey?: string,
): Promise<Value> {
  const input = obj(raw);
  if (!/^[a-z0-9._:-]{1,128}$/i.test(actorId))
    invalid("A trusted operator identity is required.");
  if (action === "preview_batch" || action === "preview_sale")
    return transaction(
      pool,
      async (db) => {
        only(
          input,
          action === "preview_batch"
            ? batchAllowed
            : ["operationId", "locationKey", "lines"],
        );
        return action === "preview_batch"
          ? batchPreview(db, input)
          : salePreview(db, input);
      },
      true,
    );
  const operationId = uuid(input.operationId);
  const hash = createHash("sha256")
    .update(canonical({ action, actorId, recordKey: recordKey ?? null, input }))
    .digest("hex");
  return transaction(pool, async (db) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",
      [operationId],
    );
    const previous = (
      await db.query(
        "SELECT request_hash,result FROM admin_operations WHERE operation_id=$1",
        [operationId],
      )
    ).rows[0];
    if (previous) {
      if (previous.request_hash !== hash)
        conflict(
          "OPERATION_CONFLICT",
          "This operation ID was already used for a different request.",
        );
      return { ...previous.result, replayed: true };
    }
    let result: Value;
    if (["create_supply", "update_supply", "adjust_supply"].includes(action))
      result = await mutateSupply(
        db,
        action,
        input,
        actorId,
        operationId,
        recordKey,
      );
    else if (action === "save_recipe")
      result = await saveRecipe(db, input, key(recordKey));
    else if (action === "record_batch")
      result = await recordBatch(db, input, actorId, operationId);
    else if (action === "release_batch_curing")
      result = await releaseBatch(
        db,
        input,
        actorId,
        operationId,
        uuid(recordKey),
      );
    else if (action === "record_stand_sale")
      result = await recordSale(db, input, actorId, operationId);
    else invalid("Unsupported inventory action.");
    result = { ...result, replayed: false };
    await db.query(
      "INSERT INTO admin_operations(operation_id,actor_key,action,resource_key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
      [
        operationId,
        actorId,
        action,
        recordKey ??
          String(
            obj(input.supply ?? {}).key ??
              input.productKey ??
              input.locationKey ??
              "maker",
          ),
        hash,
        JSON.stringify(result),
      ],
    );
    return result;
  });
}
