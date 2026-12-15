import { createHash } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type {
  AdminInventoryLevel,
  AdminLineDeletionReceipt,
  AdminLocation,
  AdminMovement,
  AdminProduct,
  AdminProductLine,
  AdminVariant,
  AdminDeletionReceipt,
  BaseRecipeTemplate,
  BaseRecipeTemplateIngredient,
  StripeTaxBehavior,
} from "../../domain/admin.ts";
import type { ProductMerchandising } from "../../domain/catalog.ts";
import { adjustStock, type AdjustmentResult } from "../inventory/adjust.ts";
import { isRecordKey, validateAdjustment } from "../inventory/rules.ts";
import { AdminError, adminError } from "./errors.ts";
import { projectProductPhoto } from "../media/photo.ts";

type ProductFields = Omit<
  AdminProduct,
  "status" | "revision" | "variants" | "photo"
>;
type VariantFields = Omit<AdminVariant, "levels">;
type ProductReceipt = Omit<AdminProduct, "variants"> & {
  variants: VariantFields[];
};
type LineFields = Omit<
  AdminProductLine,
  "revision" | "productCount" | "baseRecipeTemplate"
> & {
  baseRecipeTemplate?: BaseRecipeTemplate | null;
};
type LineReceipt = Omit<AdminProductLine, "productCount">;
type LocationFields = Omit<AdminLocation, "revision">;
type Database = Pool | PoolClient;
type ProductRow = AdminProduct & QueryResultRow;
type LineRow = AdminProductLine & QueryResultRow;
type LocationRow = AdminLocation & QueryResultRow;
type LevelRow = AdminInventoryLevel & QueryResultRow;
type MovementRow = AdminMovement & QueryResultRow;

function invalid(field: string, message: string): never {
  throw new AdminError(400, "INVALID_INPUT", message, { [field]: message });
}

function object(input: unknown, field: string): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    invalid(field, "A JSON object is required.");
  return input as Record<string, unknown>;
}

function only(
  value: Record<string, unknown>,
  allowed: string[],
  field: string,
) {
  if (Object.keys(value).some((key) => !allowed.includes(key)))
    invalid(field, "The request contains unsupported fields.");
}

function key(value: unknown, field: string): string {
  if (!isRecordKey(value))
    invalid(field, "A valid stable record key is required.");
  return value;
}

function text(value: unknown, field: string, max: number): string {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    [...value].length > max ||
    value.includes("\0") ||
    /[\ud800-\udfff]/u.test(value)
  )
    invalid(field, `Nonempty text of at most ${max} characters is required.`);
  return value;
}

function bool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean")
    invalid(field, "An explicit boolean is required.");
  return value;
}

function integer(
  value: unknown,
  field: string,
  min = 1,
  max = 2147483647,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  )
    invalid(field, `A whole number from ${min} to ${max} is required.`);
  return value;
}

function choice<T extends string>(
  value: unknown,
  choices: readonly T[],
  field: string,
): T {
  if (typeof value !== "string" || !choices.includes(value as T))
    invalid(field, "Choose a supported value.");
  return value as T;
}

function operation(input: Record<string, unknown>, actorId: string) {
  const id = input["operationId"];
  if (
    typeof id !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      id,
    )
  )
    invalid("operationId", "A UUID operation ID is required.");
  if (typeof actorId !== "string" || !/^[a-z0-9._:-]{1,128}$/i.test(actorId))
    invalid("actorId", "A trusted operator key is required.");
  return { operationId: id.toLowerCase(), actorId };
}

function optionalTaxCode(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string")
    invalid(
      "product.stripeTaxCode",
      "Enter a canonical Stripe tax code like txcd_35010000 or leave blank.",
    );
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!/^txcd_[0-9]{8}$/.test(trimmed))
    invalid(
      "product.stripeTaxCode",
      "Enter a canonical Stripe tax code like txcd_35010000 or leave blank.",
    );
  return trimmed;
}

function optionalTaxBehavior(
  value: unknown,
): StripeTaxBehavior | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string")
    invalid("product.taxBehavior", "Choose exclusive, inclusive, or blank.");
  const trimmed = value.trim();
  if (!trimmed) return null;
  return choice<StripeTaxBehavior>(
    trimmed,
    ["exclusive", "inclusive"],
    "product.taxBehavior",
  );
}

function optionalLineKey(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string")
    invalid("product.lineKey", "Choose a valid soap line key or leave blank.");
  const trimmed = value.trim();
  if (!trimmed) return null;
  return key(trimmed, "product.lineKey");
}

function optionalScentLabel(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string")
    invalid(
      "product.scentLabel",
      "Enter a single-line scent label of at most 120 characters or leave blank.",
    );
  const trimmed = value.trim();
  if (!trimmed) return null;
  if ([...trimmed].length > 120 || /[\r\n\0\ud800-\udfff]/u.test(trimmed))
    invalid(
      "product.scentLabel",
      "Scent label must be single-line plain text of at most 120 characters.",
    );
  return trimmed;
}

function optionalMerchandising(
  value: unknown,
): ProductMerchandising | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const raw = object(value, "product.merchandising");
  only(
    raw,
    ["badge", "hook", "story", "notes", "scores"],
    "product.merchandising",
  );
  const merchandising: ProductMerchandising = {};
  if (raw["badge"] !== undefined) {
    const badge = text(raw["badge"], "product.merchandising.badge", 80).trim();
    if (/[\r\n]/.test(badge))
      invalid(
        "product.merchandising.badge",
        "Badge must be single-line plain text.",
      );
    merchandising.badge = badge;
  }
  if (raw["hook"] !== undefined) {
    merchandising.hook = text(
      raw["hook"],
      "product.merchandising.hook",
      300,
    ).trim();
  }
  if (raw["story"] !== undefined) {
    merchandising.story = text(
      raw["story"],
      "product.merchandising.story",
      2000,
    ).trim();
  }
  if (raw["notes"] !== undefined) {
    if (!Array.isArray(raw["notes"]) || raw["notes"].length > 10)
      invalid(
        "product.merchandising.notes",
        "At most 10 scent notes are allowed.",
      );
    merchandising.notes = (raw["notes"] as unknown[]).map((entry) => {
      const note = text(entry, "product.merchandising.notes", 100).trim();
      if (/[\r\n]/.test(note))
        invalid(
          "product.merchandising.notes",
          "Each scent note must be single-line plain text.",
        );
      return note;
    });
  }
  if (raw["scores"] !== undefined) {
    if (!Array.isArray(raw["scores"]) || raw["scores"].length !== 3)
      invalid(
        "product.merchandising.scores",
        "Provide exactly three whole-number sensory scores from 0 to 100.",
      );
    const scores = (raw["scores"] as unknown[]).map((score) =>
      integer(score, "product.merchandising.scores", 0, 100),
    );
    merchandising.scores = [scores[0]!, scores[1]!, scores[2]!];
  }
  if (Buffer.byteLength(JSON.stringify(merchandising), "utf8") > 8192)
    invalid(
      "product.merchandising",
      "Merchandising content exceeds the 8 KiB budget.",
    );
  return Object.keys(merchandising).length > 0 ? merchandising : null;
}

function boundedText(
  value: unknown,
  field: string,
  max: number,
  defaultValue?: string,
): string {
  const actual =
    value === undefined && defaultValue !== undefined ? defaultValue : value;
  if (
    typeof actual !== "string" ||
    [...actual].length > max ||
    actual.includes("\0") ||
    /[\ud800-\udfff]/u.test(actual)
  )
    invalid(field, `Text of at most ${max} characters is required.`);
  return actual;
}

function optionalBaseRecipeTemplate(
  value: unknown,
  creating: boolean,
): BaseRecipeTemplate | null | undefined {
  if (value === undefined) return creating ? null : undefined;
  if (value === null) return null;
  const raw = object(value, "line.baseRecipeTemplate");
  only(
    raw,
    ["yieldBarsPerLoaf", "standardBarOz", "notes", "ingredients"],
    "line.baseRecipeTemplate",
  );
  const template: BaseRecipeTemplate = {};
  if (raw["yieldBarsPerLoaf"] !== undefined) {
    template.yieldBarsPerLoaf = integer(
      raw["yieldBarsPerLoaf"],
      "line.baseRecipeTemplate.yieldBarsPerLoaf",
      1,
      1000,
    );
  }
  if (raw["standardBarOz"] !== undefined) {
    const oz = raw["standardBarOz"];
    if (typeof oz !== "number" || !Number.isFinite(oz) || oz <= 0 || oz > 1000)
      invalid(
        "line.baseRecipeTemplate.standardBarOz",
        "Standard bar weight must be a positive number up to 1000 oz.",
      );
    template.standardBarOz = oz;
  }
  if (raw["notes"] !== undefined) {
    template.notes = boundedText(
      raw["notes"],
      "line.baseRecipeTemplate.notes",
      1000,
    );
  }
  if (raw["ingredients"] !== undefined) {
    if (!Array.isArray(raw["ingredients"]) || raw["ingredients"].length > 40)
      invalid(
        "line.baseRecipeTemplate.ingredients",
        "At most 40 base recipe template ingredients are allowed.",
      );
    const seen = new Set<string>();
    const ingredients: BaseRecipeTemplateIngredient[] = [];
    for (const item of raw["ingredients"]) {
      const entry = object(item, "line.baseRecipeTemplate.ingredients");
      only(
        entry,
        ["supplyKey", "quantity", "unit"],
        "line.baseRecipeTemplate.ingredients",
      );
      const supplyKey = key(
        entry["supplyKey"],
        "line.baseRecipeTemplate.ingredients.supplyKey",
      );
      if (seen.has(supplyKey))
        invalid(
          "line.baseRecipeTemplate.ingredients",
          "Base template supply keys must be unique.",
        );
      seen.add(supplyKey);
      const quantity = entry["quantity"];
      if (
        typeof quantity !== "number" ||
        !Number.isFinite(quantity) ||
        quantity <= 0 ||
        quantity > 1000000
      )
        invalid(
          "line.baseRecipeTemplate.ingredients.quantity",
          "Each template ingredient requires a positive quantity.",
        );
      const unit = choice(
        entry["unit"],
        ["oz", "g"],
        "line.baseRecipeTemplate.ingredients.unit",
      );
      ingredients.push({ supplyKey, quantity, unit });
    }
    template.ingredients = ingredients;
  }
  if (Buffer.byteLength(JSON.stringify(template), "utf8") > 32768)
    invalid(
      "line.baseRecipeTemplate",
      "Base recipe template exceeds the 32 KiB limit.",
    );
  return template;
}

function lineFields(input: unknown, creating = false): LineFields {
  const value = object(input, "line");
  only(
    value,
    [
      "key",
      "slug",
      "title",
      "baseSummary",
      "baseDescription",
      "category",
      "baseRecipeTemplate",
      "displayOrder",
      "active",
      "published",
    ],
    "line",
  );
  const baseRecipeTemplate = optionalBaseRecipeTemplate(
    value["baseRecipeTemplate"],
    creating,
  );
  return {
    key: key(value["key"], "line.key"),
    slug: key(value["slug"], "line.slug"),
    title: text(value["title"], "line.title", 160).trim(),
    baseSummary: boundedText(
      value["baseSummary"],
      "line.baseSummary",
      500,
      creating ? "" : undefined,
    ),
    baseDescription: boundedText(
      value["baseDescription"],
      "line.baseDescription",
      4000,
      creating ? "" : undefined,
    ),
    category: choice(
      value["category"] === undefined && creating ? "soap" : value["category"],
      ["soap", "honey", "candles", "gifts"],
      "line.category",
    ),
    ...(baseRecipeTemplate === undefined ? {} : { baseRecipeTemplate }),
    displayOrder: integer(
      value["displayOrder"] === undefined && creating
        ? 0
        : value["displayOrder"],
      "line.displayOrder",
      0,
    ),
    active: bool(
      value["active"] === undefined && creating ? true : value["active"],
      "line.active",
    ),
    published: bool(
      value["published"] === undefined && creating ? false : value["published"],
      "line.published",
    ),
  };
}

function productFields(input: unknown, creating = false): ProductFields {
  const value = object(input, "product");
  only(
    value,
    [
      "key",
      "slug",
      "title",
      "summary",
      "details",
      "ingredients",
      "category",
      "imageKey",
      "kind",
      "stripeTaxCode",
      "taxBehavior",
      "lineKey",
      "scentLabel",
      "merchandising",
    ],
    "product",
  );
  const details =
    value["details"] === undefined && creating ? [] : value["details"];
  if (!Array.isArray(details) || details.length > 12)
    invalid("product.details", "At most 12 text details are required.");
  const ingredients = value["ingredients"];
  if (
    ingredients !== undefined &&
    (!Array.isArray(ingredients) || ingredients.length > 40)
  )
    invalid(
      "product.ingredients",
      "At most 40 plain-text ingredients are allowed.",
    );
  const validatedIngredients =
    ingredients === undefined
      ? undefined
      : (ingredients as unknown[]).map((ingredient) => {
          const entry = text(ingredient, "product.ingredients", 200).trim();
          if (/[\r\n]/.test(entry))
            invalid(
              "product.ingredients",
              "Each ingredient must be a single line of plain text.",
            );
          return entry;
        });
  const stripeTaxCode = optionalTaxCode(value["stripeTaxCode"]);
  const taxBehavior = optionalTaxBehavior(value["taxBehavior"]);
  const lineKey = optionalLineKey(value["lineKey"]);
  const scentLabel = optionalScentLabel(value["scentLabel"]);
  const merchandising = optionalMerchandising(value["merchandising"]);
  return {
    key: key(value["key"], "product.key"),
    slug: key(value["slug"], "product.slug"),
    title: text(value["title"], "product.title", 160),
    summary: text(value["summary"], "product.summary", 1000),
    details: details.map((detail) => text(detail, "product.details", 2000)),
    ...(validatedIngredients === undefined
      ? {}
      : { ingredients: validatedIngredients }),
    ...(stripeTaxCode === undefined ? {} : { stripeTaxCode }),
    ...(taxBehavior === undefined ? {} : { taxBehavior }),
    ...(lineKey === undefined ? {} : { lineKey }),
    ...(scentLabel === undefined ? {} : { scentLabel }),
    ...(merchandising === undefined ? {} : { merchandising }),
    category: choice(
      value["category"],
      ["soap", "honey", "candles", "gifts"],
      "product.category",
    ),
    imageKey: choice(
      value["imageKey"],
      ["soap", "honey", "candle"],
      "product.imageKey",
    ),
    kind: choice(
      value["kind"] === undefined && creating ? "draft" : value["kind"],
      ["draft", "concept", "active"],
      "product.kind",
    ),
  };
}

function variantFields(input: unknown): VariantFields[] {
  if (!Array.isArray(input) || input.length > 50)
    invalid("variants", "A complete list of at most 50 variants is required.");
  const variants = input.map((entry) => {
    const value = object(entry, "variants");
    only(
      value,
      ["key", "sku", "label", "priceMinor", "currency", "active"],
      "variants",
    );
    return {
      key: key(value["key"], "variants.key"),
      sku: text(value["sku"], "variants.sku", 128),
      label: text(value["label"], "variants.label", 160),
      priceMinor:
        value["priceMinor"] === null
          ? null
          : integer(value["priceMinor"], "variants.priceMinor"),
      currency: choice(value["currency"], ["USD"], "variants.currency"),
      active: bool(value["active"], "variants.active"),
    };
  });
  if (
    new Set(variants.map((variant) => variant.key)).size !== variants.length ||
    new Set(variants.map((variant) => variant.sku)).size !== variants.length
  )
    invalid("variants", "Variant keys and SKUs must be unique.");
  return variants;
}

function locationFields(input: unknown, creating = false): LocationFields {
  const value = object(input, "location");
  only(
    value,
    ["key", "name", "publicLabel", "active", "pickupEnabled"],
    "location",
  );
  const publicLabel =
    value["publicLabel"] === undefined && creating
      ? null
      : value["publicLabel"];
  return {
    key: key(value["key"], "location.key"),
    name: text(value["name"], "location.name", 160),
    publicLabel:
      publicLabel === null
        ? null
        : text(publicLabel, "location.publicLabel", 160),
    active: bool(
      value["active"] === undefined && creating ? false : value["active"],
      "location.active",
    ),
    pickupEnabled: bool(
      value["pickupEnabled"] === undefined && creating
        ? false
        : value["pickupEnabled"],
      "location.pickupEnabled",
    ),
  };
}

function publishable(product: ProductFields, variants: VariantFields[]) {
  if (
    product.kind !== "active" ||
    !variants.some(
      (variant) =>
        variant.active &&
        variant.currency === "USD" &&
        variant.priceMinor !== null &&
        variant.priceMinor > 0,
    )
  )
    invalid(
      "product",
      "Publication requires an active product and an active positive-price USD variant.",
    );
}

function page(input: unknown, extra: string[]) {
  const value = input === undefined ? {} : object(input, "query");
  only(value, ["limit", "offset", ...extra], "query");
  return {
    value,
    limit: integer(
      value["limit"] === undefined ? 25 : value["limit"],
      "limit",
      1,
      100,
    ),
    offset: integer(
      value["offset"] === undefined ? 0 : value["offset"],
      "offset",
      0,
      1000000,
    ),
  };
}

async function safe<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw adminError(error);
  }
}

async function transaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
  readOnly = false,
): Promise<T> {
  return safe(async () => {
    const client = await pool.connect();
    let discard = false;
    try {
      await client.query(
        readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
      );
      const result = await work(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
      }
      throw error;
    } finally {
      client.release(discard);
    }
  });
}

const levelFields = `
  s.variant_key AS "variantKey", s.location_key AS "locationKey",
  s.on_hand AS "onHand", s.held, s.committed, s.unavailable,
  s.on_hand - s.held - s.committed - s.unavailable AS sellable, s.revision
`;
const locationQuery = `
  SELECT location_key AS key, name, public_label AS "publicLabel",
    active, pickup_enabled AS "pickupEnabled", revision
  FROM inventory_locations ORDER BY location_key
`;
const lineQuery = `
  SELECT l.line_key AS key, l.slug, l.title,
    l.base_summary AS "baseSummary",
    l.base_description AS "baseDescription",
    l.category,
    l.base_recipe_template AS "baseRecipeTemplate",
    l.display_order AS "displayOrder",
    l.active,
    l.published,
    l.revision,
    (SELECT count(*)::int FROM products p WHERE p.line_key = l.line_key) AS "productCount"
  FROM product_lines l
`;
const productQuery = `
  SELECT p.product_key AS key, p.slug, p.title, p.summary, p.details, p.ingredients,
    p.category, p.image_key AS "imageKey", p.kind, p.revision, p.photo,
    to_jsonb(p)->>'stripe_tax_code' AS "stripeTaxCode",
    to_jsonb(p)->>'tax_behavior' AS "taxBehavior",
    to_jsonb(p)->>'line_key' AS "lineKey",
    to_jsonb(p)->>'scent_label' AS "scentLabel",
    to_jsonb(p)->'merchandising' AS merchandising,
    CASE WHEN p.archived THEN 'archived' WHEN p.published THEN 'published' ELSE 'draft' END AS status,
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'key', v.variant_key, 'sku', v.sku, 'label', v.label,
        'priceMinor', v.price_minor, 'currency', v.currency, 'active', v.active,
        'levels', COALESCE((
          SELECT jsonb_agg(to_jsonb(level) ORDER BY level."locationKey")
          FROM (SELECT ${levelFields} FROM inventory_levels s WHERE s.variant_key=v.variant_key) level
        ), '[]'::jsonb)
      ) ORDER BY v.display_order, v.variant_key)
      FROM product_variants v WHERE v.product_key=p.product_key
    ), '[]'::jsonb) AS variants
  FROM products p
`;

async function readLine(
  database: Database,
  lineKey: string,
): Promise<AdminProductLine | null> {
  const result = await database.query<LineRow>(
    `${lineQuery} WHERE l.line_key=$1`,
    [lineKey],
  );
  const row = result.rows[0] ?? null;
  return row
    ? {
        ...row,
        baseRecipeTemplate: row.baseRecipeTemplate ?? null,
      }
    : null;
}

function lineReceipt(line: AdminProductLine): LineReceipt {
  const { productCount: _count, ...rest } = line;
  return rest;
}

async function readProduct(
  database: Database,
  productKey: string,
): Promise<AdminProduct | null> {
  const result = await database.query<ProductRow>(
    `${productQuery} WHERE p.product_key=$1`,
    [productKey],
  );
  const product = result.rows[0] ?? null;
  if (
    product &&
    (!Array.isArray(product.details) ||
      !product.details.every((detail) => typeof detail === "string") ||
      !Array.isArray(product.ingredients) ||
      !product.ingredients.every(
        (ingredient) => typeof ingredient === "string",
      ))
  )
    throw new AdminError(
      503,
      "ADMIN_UNAVAILABLE",
      "The catalog record requires maintenance.",
    );
  return product ? projectPhoto(product) : null;
}

function projectPhoto(product: AdminProduct): AdminProduct {
  const {
    photo: stored,
    stripeTaxCode,
    taxBehavior,
    lineKey,
    scentLabel,
    merchandising,
    ...rest
  } = product;
  const photo = projectProductPhoto(stored);
  return {
    ...rest,
    stripeTaxCode: stripeTaxCode ?? null,
    taxBehavior: taxBehavior ?? null,
    lineKey: lineKey ?? null,
    scentLabel: scentLabel ?? null,
    merchandising: merchandising ?? null,
    ...(photo ? { photo } : {}),
  };
}

export async function listAdminProductLines(
  pool: Pool,
): Promise<AdminProductLine[]> {
  return safe(async () =>
    (
      await pool.query<LineRow>(
        `${lineQuery} ORDER BY l.display_order, l.line_key`,
      )
    ).rows.map((row) => ({
      ...row,
      baseRecipeTemplate: row.baseRecipeTemplate ?? null,
    })),
  );
}

export async function getAdminProductLine(
  pool: Pool,
  lineKey: unknown,
): Promise<AdminProductLine | null> {
  const recordKey = key(lineKey, "key");
  return safe(() => readLine(pool, recordKey));
}

export async function getAdminProduct(
  pool: Pool,
  productKey: unknown,
): Promise<AdminProduct | null> {
  const recordKey = key(productKey, "key");
  return safe(() => readProduct(pool, recordKey));
}

export async function listAdminProducts(
  pool: Pool,
  query?: unknown,
): Promise<{
  products: AdminProduct[];
  total: number;
  locations: AdminLocation[];
  locationKey: string | null;
}> {
  const { value, limit, offset } = page(query, [
    "search",
    "locationKey",
    "category",
    "stock",
  ]);
  const requestedLocation =
    value["locationKey"] === undefined || value["locationKey"] === ""
      ? null
      : key(value["locationKey"], "locationKey");
  const category = choice(
    value["category"] ?? "all",
    ["all", "soap", "honey", "candles", "gifts"],
    "category",
  );
  const stock = choice(
    value["stock"] ?? "all",
    ["all", "in", "out", "untracked"],
    "stock",
  );
  const search =
    value["search"] === undefined || value["search"] === ""
      ? null
      : text(value["search"], "search", 160);
  const pattern =
    search === null ? null : `%${search.replace(/[\\%_]/g, "\\$&")}%`;
  const filter = `WHERE ($1::text IS NULL OR p.title ILIKE $1 OR p.slug ILIKE $1 OR EXISTS (
    SELECT 1 FROM product_variants v WHERE v.product_key=p.product_key AND v.sku ILIKE $1
  ))
  AND ($2::text='all' OR p.category=$2)
  AND ($3::text='all' OR EXISTS (
    SELECT 1 FROM product_variants v
    LEFT JOIN inventory_levels s ON s.variant_key=v.variant_key AND s.location_key=$4::text
    WHERE v.product_key=p.product_key
      AND ($1::text IS NULL OR p.title ILIKE $1 OR p.slug ILIKE $1 OR v.sku ILIKE $1)
      AND (
        ($3='untracked' AND s.variant_key IS NULL)
        OR ($3='in' AND s.on_hand-s.held-s.committed-s.unavailable > 0)
        OR ($3='out' AND s.on_hand-s.held-s.committed-s.unavailable = 0)
      )
  ))`;
  return transaction(
    pool,
    async (client) => {
      const locations = await client.query<LocationRow>(locationQuery);
      if (
        requestedLocation &&
        !locations.rows.some((location) => location.key === requestedLocation)
      )
        invalid("locationKey", "Choose a listed inventory location.");
      const locationKey =
        requestedLocation ??
        locations.rows.find((location) => location.active)?.key ??
        locations.rows[0]?.key ??
        null;
      const parameters = [pattern, category, stock, locationKey];
      const products = await client.query<ProductRow>(
        `${productQuery} ${filter} ORDER BY p.display_order,p.product_key LIMIT $5 OFFSET $6`,
        [...parameters, limit, offset],
      );
      const count = await client.query<{ total: number }>(
        `SELECT count(*)::int AS total FROM products p ${filter}`,
        parameters,
      );
      return {
        products: products.rows.map(projectPhoto),
        total: count.rows[0]!.total,
        locations: locations.rows,
        locationKey,
      };
    },
    true,
  );
}

export async function listAdminLocations(pool: Pool): Promise<AdminLocation[]> {
  return safe(async () => (await pool.query<LocationRow>(locationQuery)).rows);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => compareKeys(a, b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

interface OperationResult extends QueryResultRow {
  actor_key: string;
  action: string;
  resource_key: string;
  request_hash: string;
  result: {
    product?: ProductReceipt;
    line?: LineReceipt;
    location?: AdminLocation;
    deleted?: AdminDeletionReceipt;
    deletedLine?: AdminLineDeletionReceipt;
  };
}

async function beginOperation(
  client: PoolClient,
  identity: { operationId: string; actorId: string },
  action: string,
  resourceKey: string,
  intent: unknown,
) {
  const hash = createHash("sha256")
    .update(
      canonical({ actorId: identity.actorId, action, resourceKey, intent }),
    )
    .digest("hex");
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",
    [identity.operationId],
  );
  const recorded = (
    await client.query<OperationResult>(
      "SELECT actor_key,action,resource_key,request_hash,result FROM admin_operations WHERE operation_id=$1",
      [identity.operationId],
    )
  ).rows[0];
  if (recorded) {
    if (
      recorded.actor_key !== identity.actorId ||
      recorded.action !== action ||
      recorded.resource_key !== resourceKey ||
      recorded.request_hash !== hash
    )
      throw new AdminError(
        409,
        "OPERATION_CONFLICT",
        "This operation ID was already used for another intent.",
      );
    return { hash, result: recorded.result };
  }
  // Product/variant and location creation share this lock so neither can miss a new zero pair.
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('admin-catalog-structure',0))",
  );
  return { hash, result: null };
}

async function recordOperation(
  client: PoolClient,
  identity: { operationId: string; actorId: string },
  action: string,
  resourceKey: string,
  hash: string,
  before: ProductReceipt | LineReceipt | AdminLocation | null,
  after: ProductReceipt | LineReceipt | AdminLocation | null,
  result: OperationResult["result"],
) {
  // PostgreSQL measures the actual JSONB text budget; any failure rolls back the mutation.
  await client.query(
    "INSERT INTO admin_operations (operation_id,actor_key,action,resource_key,request_hash,before_data,after_data,result) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb)",
    [
      identity.operationId,
      identity.actorId,
      action,
      resourceKey,
      hash,
      before === null ? null : JSON.stringify(before),
      after === null ? null : JSON.stringify(after),
      JSON.stringify(result),
    ],
  );
}

function receipt(product: AdminProduct): ProductReceipt {
  return {
    ...product,
    variants: product.variants.map(
      ({ levels: _levels, ...variant }) => variant,
    ),
  };
}

async function replayProduct(
  client: PoolClient,
  original: ProductReceipt,
): Promise<AdminProduct> {
  const levels = await client.query<LevelRow>(
    `SELECT ${levelFields} FROM inventory_levels s WHERE s.variant_key=ANY($1::text[]) ORDER BY s.variant_key,s.location_key`,
    [original.variants.map((variant) => variant.key)],
  );
  // Content/revision are the original operation receipt; precise stock is always refreshed.
  return {
    ...original,
    variants: original.variants.map((variant) => ({
      ...variant,
      levels: levels.rows.filter((level) => level.variantKey === variant.key),
    })),
  };
}

async function assertKeyNotDeleted(
  client: PoolClient,
  type: "product" | "variant",
  recordKey: string,
) {
  const used = (
    await client.query<{ used: boolean }>(
      `SELECT EXISTS(SELECT 1 FROM admin_operations WHERE
      ($1='product' AND action='delete_product' AND resource_key=$2)
      OR ($1='variant' AND action='delete_variant' AND result#>>'{deleted,key}'=$2)
      OR ($1='variant' AND action='delete_product' AND EXISTS(
        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(before_data->'variants')='array'
          THEN before_data->'variants' ELSE '[]'::jsonb END) v WHERE v->>'key'=$2))) AS used`,
      [type, recordKey],
    )
  ).rows[0]!.used;
  if (used)
    throw new AdminError(
      409,
      "DUPLICATE_RECORD",
      "A deleted stable record key cannot be reused. Choose a new key.",
      { key: "Choose an unused stable key." },
    );
}

async function writeVariants(
  client: PoolClient,
  productKey: string,
  variants: VariantFields[],
  existing: AdminVariant[] = [],
) {
  const known = new Map(existing.map((variant) => [variant.key, variant]));
  if (
    existing.some(
      (variant) => !variants.some((next) => next.key === variant.key),
    )
  )
    throw new AdminError(
      409,
      "STABLE_VARIANT_REQUIRED",
      "Existing variants must be retained. Deactivate them instead of removing them.",
    );
  for (const [index, variant] of variants
    .map((variant, index) => [index, variant] as const)
    .sort(([, a], [, b]) => compareKeys(a.key, b.key))) {
    const previous = known.get(variant.key);
    if (previous) {
      if (previous.sku !== variant.sku)
        throw new AdminError(
          409,
          "STABLE_SKU_REQUIRED",
          "An existing variant's SKU cannot be replaced.",
        );
      await client.query(
        "UPDATE product_variants SET label=$2,price_minor=$3,currency=$4,active=$5,display_order=$6 WHERE variant_key=$1",
        [
          variant.key,
          variant.label,
          variant.priceMinor,
          variant.currency,
          variant.active,
          index,
        ],
      );
    } else {
      await assertKeyNotDeleted(client, "variant", variant.key);
      await client.query(
        "INSERT INTO product_variants (variant_key,product_key,sku,label,price_minor,currency,active,display_order) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          variant.key,
          productKey,
          variant.sku,
          variant.label,
          variant.priceMinor,
          variant.currency,
          variant.active,
          index,
        ],
      );
      await client.query(
        'INSERT INTO inventory_levels (variant_key,location_key) SELECT $1,location_key FROM inventory_locations ORDER BY location_key COLLATE "C"',
        [variant.key],
      );
    }
  }
}

async function assertLineExists(
  client: PoolClient,
  lineKey: string | null | undefined,
) {
  if (!lineKey) return;
  const exists = (
    await client.query<{ exists: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM product_lines WHERE line_key=$1) AS exists",
      [lineKey],
    )
  ).rows[0]!.exists;
  if (!exists) invalid("product.lineKey", "Choose an existing soap line.");
}

export async function createAdminProductLine(
  pool: Pool,
  input: unknown,
  actorId: string,
): Promise<{ line: AdminProductLine; replayed: boolean }> {
  const value = object(input, "request");
  only(value, ["operationId", "line", "actorId"], "request");
  const identity = operation(value, actorId);
  const line = lineFields(value["line"], true);
  return transaction(pool, async (client) => {
    const op = await beginOperation(client, identity, "line_create", line.key, {
      line,
    });
    if (op.result?.line) {
      const current = await readLine(client, line.key);
      return {
        line: {
          ...op.result.line,
          productCount: current?.productCount ?? 0,
        },
        replayed: true,
      };
    }
    await client.query(
      `INSERT INTO product_lines (
         line_key, slug, title, base_summary, base_description,
         category, base_recipe_template, display_order, active, published
       ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10)`,
      [
        line.key,
        line.slug,
        line.title,
        line.baseSummary,
        line.baseDescription,
        line.category,
        line.baseRecipeTemplate === null ||
        line.baseRecipeTemplate === undefined
          ? null
          : JSON.stringify(line.baseRecipeTemplate),
        line.displayOrder,
        line.active,
        line.published,
      ],
    );
    const created = (await readLine(client, line.key))!;
    const after = lineReceipt(created);
    await recordOperation(
      client,
      identity,
      "line_create",
      line.key,
      op.hash,
      null,
      after,
      { line: after },
    );
    return { line: created, replayed: false };
  });
}

export async function updateAdminProductLine(
  pool: Pool,
  lineKey: unknown,
  input: unknown,
  actorId: string,
): Promise<{ line: AdminProductLine; replayed: boolean }> {
  const resourceKey = key(lineKey, "key");
  const value = object(input, "request");
  only(
    value,
    ["operationId", "expectedRevision", "line", "actorId"],
    "request",
  );
  const identity = operation(value, actorId);
  const revision = integer(value["expectedRevision"], "expectedRevision");
  const line = lineFields(value["line"], false);
  if (line.key !== resourceKey)
    invalid("line.key", "The soap line key cannot be replaced.");
  return transaction(pool, async (client) => {
    const op = await beginOperation(
      client,
      identity,
      "line_update",
      resourceKey,
      { expectedRevision: revision, line },
    );
    if (op.result?.line) {
      const current = await readLine(client, resourceKey);
      return {
        line: {
          ...op.result.line,
          productCount: current?.productCount ?? 0,
        },
        replayed: true,
      };
    }
    const locked = (
      await client.query<{ revision: number }>(
        "SELECT revision FROM product_lines WHERE line_key=$1 FOR UPDATE",
        [resourceKey],
      )
    ).rows[0];
    if (!locked)
      throw new AdminError(404, "NOT_FOUND", "The soap line does not exist.");
    if (locked.revision !== revision || revision >= 2147483647)
      throw new AdminError(
        409,
        "REVISION_CONFLICT",
        "The soap line revision changed. Review the current record.",
      );
    const before = (await readLine(client, resourceKey))!;
    await client.query(
      `UPDATE product_lines
       SET slug=$2, title=$3, base_summary=$4, base_description=$5, category=$6,
           base_recipe_template=CASE WHEN $7::boolean THEN $8::jsonb ELSE base_recipe_template END,
           display_order=$9, active=$10, published=$11,
           revision=revision+1, updated_at=CURRENT_TIMESTAMP
       WHERE line_key=$1`,
      [
        resourceKey,
        line.slug,
        line.title,
        line.baseSummary,
        line.baseDescription,
        line.category,
        line.baseRecipeTemplate !== undefined,
        line.baseRecipeTemplate === null ||
        line.baseRecipeTemplate === undefined
          ? null
          : JSON.stringify(line.baseRecipeTemplate),
        line.displayOrder,
        line.active,
        line.published,
      ],
    );
    const updated = (await readLine(client, resourceKey))!;
    const after = lineReceipt(updated);
    await recordOperation(
      client,
      identity,
      "line_update",
      resourceKey,
      op.hash,
      lineReceipt(before),
      after,
      { line: after },
    );
    return { line: updated, replayed: false };
  });
}

export async function deleteAdminProductLine(
  pool: Pool,
  lineKey: unknown,
  input: unknown,
  actorId: string,
): Promise<{ deleted: AdminLineDeletionReceipt; replayed: boolean }> {
  const resourceKey = key(lineKey, "key");
  const value = object(input, "request");
  only(value, ["operationId", "expectedRevision", "actorId"], "request");
  const identity = operation(value, actorId);
  const revision = integer(value["expectedRevision"], "expectedRevision");
  return transaction(pool, async (client) => {
    const op = await beginOperation(
      client,
      identity,
      "line_delete",
      resourceKey,
      { expectedRevision: revision },
    );
    if (op.result?.deletedLine)
      return { deleted: op.result.deletedLine, replayed: true };
    const locked = (
      await client.query<{ revision: number }>(
        "SELECT revision FROM product_lines WHERE line_key=$1 FOR UPDATE",
        [resourceKey],
      )
    ).rows[0];
    if (!locked)
      throw new AdminError(404, "NOT_FOUND", "The soap line does not exist.");
    if (locked.revision !== revision || revision >= 2147483647)
      throw new AdminError(
        409,
        "REVISION_CONFLICT",
        "The soap line revision changed. Review the current record.",
      );
    const before = (await readLine(client, resourceKey))!;
    const refs = (
      await client.query<{ products: number; promotions: number }>(
        `SELECT
           (SELECT count(*)::int FROM products WHERE line_key=$1) AS products,
           (SELECT count(*)::int FROM promotions WHERE eligible_line_key=$1) AS promotions`,
        [resourceKey],
      )
    ).rows[0]!;
    if (refs.products > 0)
      throw new AdminError(
        409,
        "DELETE_BLOCKED",
        "Reassign or unlink products from this soap line before deleting it.",
      );
    if (refs.promotions > 0)
      throw new AdminError(
        409,
        "DELETE_BLOCKED",
        "Remove promotion references to this soap line before deleting it.",
      );
    try {
      await client.query("DELETE FROM product_lines WHERE line_key=$1", [
        resourceKey,
      ]);
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "23503"
      )
        throw new AdminError(
          409,
          "DELETE_BLOCKED",
          "This soap line is still referenced and cannot be deleted.",
        );
      throw error;
    }
    const deleted: AdminLineDeletionReceipt = {
      type: "line",
      key: resourceKey,
      revision: revision + 1,
    };
    await recordOperation(
      client,
      identity,
      "line_delete",
      resourceKey,
      op.hash,
      lineReceipt(before),
      null,
      { deletedLine: deleted },
    );
    return { deleted, replayed: false };
  });
}

export async function createAdminProduct(
  pool: Pool,
  input: unknown,
  actorId: string,
): Promise<{ product: AdminProduct; replayed: boolean }> {
  const value = object(input, "request");
  only(value, ["operationId", "product", "variants", "actorId"], "request");
  const identity = operation(value, actorId);
  const product = productFields(value["product"], true);
  const variants = variantFields(value["variants"]);
  return transaction(pool, async (client) => {
    const op = await beginOperation(
      client,
      identity,
      "create_product",
      product.key,
      { product, variants },
    );
    if (op.result?.product)
      return {
        product: await replayProduct(client, op.result.product),
        replayed: true,
      };
    await assertKeyNotDeleted(client, "product", product.key);
    await assertLineExists(client, product.lineKey);
    const columns = [
      "product_key",
      "slug",
      "title",
      "summary",
      "details",
      "category",
      "image_key",
      "kind",
      "ingredients",
    ];
    const placeholders = [
      "$1",
      "$2",
      "$3",
      "$4",
      "$5::jsonb",
      "$6",
      "$7",
      "$8",
      "$9::jsonb",
    ];
    const params: unknown[] = [
      product.key,
      product.slug,
      product.title,
      product.summary,
      JSON.stringify(product.details),
      product.category,
      product.imageKey,
      product.kind,
      JSON.stringify(product.ingredients ?? []),
    ];
    const appendColumn = (name: string, val: unknown, cast = "") => {
      columns.push(name);
      params.push(val);
      placeholders.push(`$${params.length}${cast}`);
    };
    if (
      product.stripeTaxCode !== undefined ||
      product.taxBehavior !== undefined
    ) {
      appendColumn("stripe_tax_code", product.stripeTaxCode ?? null);
      appendColumn("tax_behavior", product.taxBehavior ?? null);
    }
    if (product.lineKey !== undefined)
      appendColumn("line_key", product.lineKey);
    if (product.scentLabel !== undefined)
      appendColumn("scent_label", product.scentLabel);
    if (product.merchandising !== undefined)
      appendColumn(
        "merchandising",
        product.merchandising === null
          ? null
          : JSON.stringify(product.merchandising),
        "::jsonb",
      );
    await client.query(
      `INSERT INTO products (${columns.join(",")}) VALUES (${placeholders.join(",")})`,
      params,
    );
    await writeVariants(client, product.key, variants);
    const created = (await readProduct(client, product.key))!;
    const after = receipt(created);
    await recordOperation(
      client,
      identity,
      "create_product",
      product.key,
      op.hash,
      null,
      after,
      { product: after },
    );
    return { product: created, replayed: false };
  });
}

export async function updateAdminProduct(
  pool: Pool,
  productKey: unknown,
  input: unknown,
  actorId: string,
): Promise<{ product: AdminProduct; replayed: boolean }> {
  const resourceKey = key(productKey, "key");
  const value = object(input, "request");
  only(
    value,
    [
      "operationId",
      "expectedRevision",
      "action",
      "product",
      "variants",
      "actorId",
    ],
    "request",
  );
  const identity = operation(value, actorId);
  const revision = integer(value["expectedRevision"], "expectedRevision");
  const action = choice(
    value["action"],
    ["save", "publish", "archive", "restore"],
    "action",
  );
  if (
    action === "restore" &&
    (value["product"] !== undefined || value["variants"] !== undefined)
  )
    invalid(
      "action",
      "Restore the saved product separately from content edits.",
    );
  const hasContent =
    (action !== "archive" && action !== "restore") ||
    value["product"] !== undefined ||
    value["variants"] !== undefined;
  const product = hasContent ? productFields(value["product"]) : null;
  const variants = hasContent ? variantFields(value["variants"]) : null;
  if (product && product.key !== resourceKey)
    invalid("product.key", "The product key cannot be replaced.");
  if (action === "publish") publishable(product!, variants!);
  const auditAction =
    action === "publish"
      ? "publish_product"
      : action === "archive"
        ? "archive_product"
        : action === "restore"
          ? "restore_product"
          : "update_product";
  return transaction(pool, async (client) => {
    const op = await beginOperation(
      client,
      identity,
      auditAction,
      resourceKey,
      { expectedRevision: revision, action, product, variants },
    );
    if (op.result?.product)
      return {
        product: await replayProduct(client, op.result.product),
        replayed: true,
      };
    const locked = (
      await client.query<{
        revision: number;
        published: boolean;
        archived: boolean;
      }>(
        "SELECT revision,published,archived FROM products WHERE product_key=$1 FOR UPDATE",
        [resourceKey],
      )
    ).rows[0];
    if (!locked)
      throw new AdminError(404, "NOT_FOUND", "The product does not exist.");
    if (locked.revision !== revision || revision >= 2147483647)
      throw new AdminError(
        409,
        "REVISION_CONFLICT",
        "The product revision changed. Review the current record.",
      );
    if (action === "publish" && locked.archived)
      throw new AdminError(
        409,
        "RESTORE_REQUIRED",
        "Restore the archived product to draft before publishing.",
      );
    if (action === "restore" && !locked.archived)
      throw new AdminError(
        409,
        "RESTORE_NOT_NEEDED",
        "Only an archived product can be restored to draft.",
      );
    await client.query(
      'SELECT variant_key FROM product_variants WHERE product_key=$1 ORDER BY variant_key COLLATE "C" FOR UPDATE',
      [resourceKey],
    );
    const before = (await readProduct(client, resourceKey))!;
    const published =
      action === "publish" || (action === "save" && locked.published);
    const archived =
      action === "archive" || (action === "save" && locked.archived);
    if (product && variants) {
      if (published) publishable(product, variants);
      await assertLineExists(client, product.lineKey);
      const sets = [
        "slug=$2",
        "title=$3",
        "summary=$4",
        "details=$5::jsonb",
        "category=$6",
        "image_key=$7",
        "kind=$8",
        "ingredients=COALESCE($9::jsonb,ingredients)",
      ];
      const params: unknown[] = [
        resourceKey,
        product.slug,
        product.title,
        product.summary,
        JSON.stringify(product.details),
        product.category,
        product.imageKey,
        product.kind,
        product.ingredients === undefined
          ? null
          : JSON.stringify(product.ingredients),
      ];
      const appendSet = (name: string, val: unknown, cast = "") => {
        params.push(val);
        sets.push(`${name}=$${params.length}${cast}`);
      };
      if (product.stripeTaxCode !== undefined)
        appendSet("stripe_tax_code", product.stripeTaxCode, "::text");
      if (product.taxBehavior !== undefined)
        appendSet("tax_behavior", product.taxBehavior, "::text");
      if (product.lineKey !== undefined)
        appendSet("line_key", product.lineKey, "::text");
      if (product.scentLabel !== undefined)
        appendSet("scent_label", product.scentLabel, "::text");
      if (product.merchandising !== undefined)
        appendSet(
          "merchandising",
          product.merchandising === null
            ? null
            : JSON.stringify(product.merchandising),
          "::jsonb",
        );
      await client.query(
        `UPDATE products SET ${sets.join(",")} WHERE product_key=$1`,
        params,
      );
      await writeVariants(client, resourceKey, variants, before.variants);
    }
    await client.query(
      "UPDATE products SET published=$2,archived=$3,revision=revision+1 WHERE product_key=$1",
      [resourceKey, published, archived],
    );
    const updated = (await readProduct(client, resourceKey))!;
    const after = receipt(updated);
    await recordOperation(
      client,
      identity,
      auditAction,
      resourceKey,
      op.hash,
      receipt(before),
      after,
      { product: after },
    );
    return { product: updated, replayed: false };
  });
}

export async function createAdminLocation(
  pool: Pool,
  input: unknown,
  actorId: string,
): Promise<{ location: AdminLocation; replayed: boolean }> {
  const value = object(input, "request");
  only(value, ["operationId", "location", "actorId"], "request");
  const identity = operation(value, actorId);
  const location = locationFields(value["location"], true);
  return transaction(pool, async (client) => {
    const op = await beginOperation(
      client,
      identity,
      "create_location",
      location.key,
      { location },
    );
    if (op.result?.location)
      return { location: op.result.location, replayed: true };
    const created = (
      await client.query<LocationRow>(
        'INSERT INTO inventory_locations (location_key,name,public_label,active,pickup_enabled) VALUES ($1,$2,$3,$4,$5) RETURNING location_key AS key,name,public_label AS "publicLabel",active,pickup_enabled AS "pickupEnabled",revision',
        [
          location.key,
          location.name,
          location.publicLabel,
          location.active,
          location.pickupEnabled,
        ],
      )
    ).rows[0]!;
    await client.query(
      'INSERT INTO inventory_levels (variant_key,location_key) SELECT variant_key,$1 FROM product_variants ORDER BY variant_key COLLATE "C"',
      [location.key],
    );
    await recordOperation(
      client,
      identity,
      "create_location",
      location.key,
      op.hash,
      null,
      created,
      { location: created },
    );
    return { location: created, replayed: false };
  });
}

export async function updateAdminLocation(
  pool: Pool,
  locationKey: unknown,
  input: unknown,
  actorId: string,
): Promise<{ location: AdminLocation; replayed: boolean }> {
  const resourceKey = key(locationKey, "key");
  const value = object(input, "request");
  only(
    value,
    ["operationId", "expectedRevision", "location", "actorId"],
    "request",
  );
  const identity = operation(value, actorId);
  const revision = integer(value["expectedRevision"], "expectedRevision");
  const location = locationFields(value["location"]);
  if (location.key !== resourceKey)
    invalid("location.key", "The location key cannot be replaced.");
  return transaction(pool, async (client) => {
    const op = await beginOperation(
      client,
      identity,
      "update_location",
      resourceKey,
      { expectedRevision: revision, location },
    );
    if (op.result?.location)
      return { location: op.result.location, replayed: true };
    const before = (
      await client.query<LocationRow>(
        'SELECT location_key AS key,name,public_label AS "publicLabel",active,pickup_enabled AS "pickupEnabled",revision FROM inventory_locations WHERE location_key=$1 FOR UPDATE',
        [resourceKey],
      )
    ).rows[0];
    if (!before)
      throw new AdminError(404, "NOT_FOUND", "The location does not exist.");
    if (before.revision !== revision || revision >= 2147483647)
      throw new AdminError(
        409,
        "REVISION_CONFLICT",
        "The location revision changed. Review the current record.",
      );
    const updated = (
      await client.query<LocationRow>(
        'UPDATE inventory_locations SET name=$2,public_label=$3,active=$4,pickup_enabled=$5,revision=revision+1 WHERE location_key=$1 RETURNING location_key AS key,name,public_label AS "publicLabel",active,pickup_enabled AS "pickupEnabled",revision',
        [
          resourceKey,
          location.name,
          location.publicLabel,
          location.active,
          location.pickupEnabled,
        ],
      )
    ).rows[0]!;
    await recordOperation(
      client,
      identity,
      "update_location",
      resourceKey,
      op.hash,
      before,
      updated,
      { location: updated },
    );
    return { location: updated, replayed: false };
  });
}

export async function adjustAdminStock(
  pool: Pool,
  input: unknown,
  actorId: string,
): Promise<{ adjustment: AdjustmentResult; level: AdminInventoryLevel }> {
  const value = object(input, "request");
  only(
    value,
    [
      "operationId",
      "variantKey",
      "locationKey",
      "delta",
      "reason",
      "expectedRevision",
      "actorId",
    ],
    "request",
  );
  const identity = operation(value, actorId);
  integer(value["expectedRevision"], "expectedRevision");
  const reason = text(
    typeof value["reason"] === "string"
      ? value["reason"].trim()
      : value["reason"],
    "reason",
    500,
  );
  return safe(async () => {
    const change = validateAdjustment({ ...value, ...identity, reason });
    const adjustment = await adjustStock(pool, change);
    const level = (
      await pool.query<LevelRow>(
        `SELECT ${levelFields} FROM inventory_levels s WHERE s.variant_key=$1 AND s.location_key=$2`,
        [change.variantKey, change.locationKey],
      )
    ).rows[0];
    if (!level)
      throw new AdminError(
        503,
        "ADMIN_UNAVAILABLE",
        "The authoritative stock record is unavailable.",
      );
    return { adjustment, level };
  });
}

const HISTORY_MOVEMENT_TYPES = new Set([
  "adjustment",
  "order_pickup",
  "stand_sale",
  "batch_output",
  "curing_discard",
  "gifted_sample",
  "referral_redemption",
  "loyalty_redemption",
]);

export async function listAdminHistory(
  pool: Pool,
  query?: unknown,
): Promise<AdminMovement[]> {
  const { value, limit, offset } = page(query, [
    "variantKey",
    "locationKey",
    "movementType",
  ]);
  const variantKey =
    value["variantKey"] === undefined
      ? null
      : key(value["variantKey"], "variantKey");
  const locationKey =
    value["locationKey"] === undefined
      ? null
      : key(value["locationKey"], "locationKey");
  let movementType: string | null = null;
  if (value["movementType"] !== undefined) {
    if (
      typeof value["movementType"] !== "string" ||
      !HISTORY_MOVEMENT_TYPES.has(value["movementType"])
    ) {
      throw new AdminError(
        400,
        "INVALID_HISTORY_FILTER",
        "Choose a valid movement type filter.",
      );
    }
    movementType = value["movementType"];
  }
  return safe(async () => {
    let result;
    try {
      result = await pool.query<MovementRow>(
        `
        SELECT operation_id AS "operationId",variant_key AS "variantKey",location_key AS "locationKey",
          delta,actor_id AS "actorId",reason,movement_type AS "movementType",before_on_hand AS "beforeOnHand",after_on_hand AS "onHand",created_at AS "createdAt"
        FROM inventory_movements
        WHERE ($1::text IS NULL OR variant_key=$1)
          AND ($2::text IS NULL OR location_key=$2)
          AND ($3::text IS NULL OR movement_type=$3)
        ORDER BY created_at DESC,operation_id DESC LIMIT $4 OFFSET $5
      `,
        [variantKey, locationKey, movementType, limit, offset],
      );
    } catch (error) {
      if ((error as { code?: string })?.code !== "42703") throw error;
      if (movementType !== null && movementType !== "adjustment") {
        return [];
      }
      result = await pool.query<MovementRow>(
        `
        SELECT operation_id AS "operationId",variant_key AS "variantKey",location_key AS "locationKey",
          delta,actor_id AS "actorId",reason,before_on_hand AS "beforeOnHand",after_on_hand AS "onHand",created_at AS "createdAt"
        FROM inventory_movements
        WHERE ($1::text IS NULL OR variant_key=$1) AND ($2::text IS NULL OR location_key=$2)
        ORDER BY created_at DESC,operation_id DESC LIMIT $3 OFFSET $4
      `,
        [variantKey, locationKey, limit, offset],
      );
    }
    return result.rows.map((row) => ({
      ...row,
      createdAt: new Date(row.createdAt).toISOString(),
    }));
  });
}

type DeletionResult = {
  deleted: AdminDeletionReceipt;
  product?: AdminProduct;
  replayed: boolean;
};

async function deleteCatalogRecord(
  pool: Pool,
  productKey: unknown,
  variantKey: string | null,
  input: unknown,
  actorId: string,
): Promise<DeletionResult> {
  const resourceKey = key(productKey, "key");
  const value = object(input, "request");
  only(value, ["operationId", "expectedRevision"], "request");
  const identity = operation(value, actorId);
  const revision = integer(value["expectedRevision"], "expectedRevision");
  const action = variantKey === null ? "delete_product" : "delete_variant";
  return transaction(pool, async (client) => {
    const op = await beginOperation(client, identity, action, resourceKey, {
      expectedRevision: revision,
      variantKey,
    });
    if (op.result?.deleted)
      return {
        deleted: op.result.deleted,
        ...(op.result.product
          ? { product: await replayProduct(client, op.result.product) }
          : {}),
        replayed: true,
      };
    const locked = (
      await client.query<{ revision: number; has_photo: boolean }>(
        "SELECT revision,photo IS NOT NULL AS has_photo FROM products WHERE product_key=$1 FOR UPDATE",
        [resourceKey],
      )
    ).rows[0];
    if (!locked)
      throw new AdminError(404, "NOT_FOUND", "The product does not exist.");
    if (locked.revision !== revision || revision >= 2147483647)
      throw new AdminError(
        409,
        "REVISION_CONFLICT",
        "The product revision changed. Review its current record.",
      );
    await client.query(
      'SELECT variant_key FROM product_variants WHERE product_key=$1 ORDER BY variant_key COLLATE "C" FOR UPDATE',
      [resourceKey],
    );
    const before = (await readProduct(client, resourceKey))!;
    if (
      variantKey !== null &&
      !before.variants.some((variant) => variant.key === variantKey)
    )
      throw new AdminError(
        404,
        "NOT_FOUND",
        "The variant does not exist on this product.",
      );
    const blocked = (reason: string): never => {
      throw new AdminError(
        409,
        "DELETE_BLOCKED",
        `${reason} Archive instead to retain the records.`,
      );
    };
    if (
      variantKey !== null &&
      before.status === "published" &&
      !before.variants.some(
        (variant) =>
          variant.key !== variantKey &&
          variant.active &&
          variant.currency === "USD" &&
          variant.priceMinor !== null &&
          variant.priceMinor > 0,
      )
    )
      blocked(
        "A published product needs an active positive-price USD variant.",
      );
    if (
      variantKey === null &&
      (locked.has_photo ||
        (
          await client.query<{ used: boolean }>(
            "SELECT EXISTS(SELECT 1 FROM admin_operations WHERE resource_key=$1 AND action IN ('attach_product_photo','remove_product_photo')) AS used",
            [resourceKey],
          )
        ).rows[0]!.used)
    )
      blocked("A current photo or photo history prevents permanent deletion.");
    const keys = before.variants
      .filter((variant) => variantKey === null || variant.key === variantKey)
      .map((variant) => variant.key);
    const levels = await client.query<LevelRow>(
      `SELECT ${levelFields} FROM inventory_levels s WHERE s.variant_key=ANY($1::text[])
       ORDER BY s.variant_key COLLATE "C",s.location_key COLLATE "C" FOR UPDATE`,
      [keys],
    );
    const locations = Number(
      (await client.query("SELECT count(*) FROM inventory_locations")).rows[0]
        .count,
    );
    if (levels.rows.length !== keys.length * locations)
      blocked("Missing inventory balances cannot be verified as zero.");
    if (
      levels.rows.some(
        (level) =>
          level.onHand !== 0 ||
          level.held !== 0 ||
          level.committed !== 0 ||
          level.unavailable !== 0,
      )
    )
      blocked("Inventory balances and allocations must all be zero.");
    let used = (
      await client.query<{ used: boolean }>(
        `SELECT EXISTS(SELECT 1 FROM inventory_movements WHERE variant_key=ANY($1::text[]))
        OR EXISTS(SELECT 1 FROM order_lines WHERE variant_key=ANY($1::text[])) AS used`,
        [keys],
      )
    ).rows[0]!.used;
    if (!used) {
      try {
        used = (
          await client.query<{ used: boolean }>(
            `SELECT EXISTS(
               SELECT 1 FROM sample_feedback
               WHERE ($1::text IS NOT NULL AND product_key=$1)
                  OR variant_key=ANY($2::text[])
             )
             OR EXISTS(
               SELECT 1 FROM sample_distributions WHERE variant_key=ANY($2::text[])
             ) AS used`,
            [variantKey === null ? resourceKey : null, keys],
          )
        ).rows[0]!.used;
      } catch (error) {
        if ((error as { code?: string })?.code !== "42P01") throw error;
      }
    }
    if (used)
      blocked(
        "Movement history, order, or sample feedback references prevent permanent deletion.",
      );
    await client.query(
      "DELETE FROM inventory_levels WHERE variant_key=ANY($1::text[])",
      [keys],
    );
    await client.query(
      "DELETE FROM product_variants WHERE variant_key=ANY($1::text[])",
      [keys],
    );
    let updated: AdminProduct | undefined;
    if (variantKey === null)
      await client.query("DELETE FROM products WHERE product_key=$1", [
        resourceKey,
      ]);
    else {
      await client.query(
        "UPDATE products SET revision=revision+1 WHERE product_key=$1",
        [resourceKey],
      );
      updated = (await readProduct(client, resourceKey))!;
    }
    const deleted: AdminDeletionReceipt = {
      type: variantKey === null ? "product" : "variant",
      key: variantKey ?? resourceKey,
      productKey: resourceKey,
      revision: revision + 1,
    };
    const after = updated ? receipt(updated) : null;
    await recordOperation(
      client,
      identity,
      action,
      resourceKey,
      op.hash,
      receipt(before),
      after,
      { deleted, ...(after ? { product: after } : {}) },
    );
    return {
      deleted,
      ...(updated ? { product: updated } : {}),
      replayed: false,
    };
  });
}

export async function deleteAdminProduct(
  pool: Pool,
  productKey: unknown,
  input: unknown,
  actorId: string,
): Promise<{ deleted: AdminDeletionReceipt; replayed: boolean }> {
  const result = await deleteCatalogRecord(
    pool,
    productKey,
    null,
    input,
    actorId,
  );
  return { deleted: result.deleted, replayed: result.replayed };
}

export async function deleteAdminVariant(
  pool: Pool,
  productKey: unknown,
  variantKey: unknown,
  input: unknown,
  actorId: string,
): Promise<{
  deleted: AdminDeletionReceipt;
  product: AdminProduct;
  replayed: boolean;
}> {
  const result = await deleteCatalogRecord(
    pool,
    productKey,
    key(variantKey, "variantKey"),
    input,
    actorId,
  );
  return { ...result, product: result.product! };
}
