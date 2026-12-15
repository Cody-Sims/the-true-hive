import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  createAdminProduct,
  createAdminProductLine,
  deleteAdminProductLine,
  getAdminProduct,
  getAdminProductLine,
  listAdminProductLines,
  updateAdminProduct,
  updateAdminProductLine,
} from "../../src/server/admin/catalog.ts";
import { AdminError } from "../../src/server/admin/errors.ts";
import { getCatalog, getProduct } from "../../src/server/catalog.ts";
import { readConfig } from "../../src/server/config.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(
  connection,
  "TEST_DATABASE_URL must identify the isolated true_hive_test database.",
);
const target = new URL(connection);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/true_hive_test");

const operator = new Pool({ connectionString: connection, max: 1 });
let schema: string;
let pool: Pool;
const actor = "operator:lines-test";

const status = (expected: number, code?: string) => (error: unknown) =>
  error instanceof AdminError &&
  error.status === expected &&
  (!code || error.code === code);

const publicConfig = readConfig({
  CATALOG_SOURCE: "database",
  DATABASE_TLS: "disable",
});

const baseLine = {
  key: "the-true-soap",
  slug: "the-true-soap",
  title: "The True Soap",
  baseSummary: "Distilled water & local beeswax base",
  baseDescription:
    "Our original distilled-water formula poured with local beeswax.",
  category: "soap",
  baseRecipeTemplate: {
    yieldBarsPerLoaf: 10,
    standardBarOz: 4,
    notes: "Distilled water base; add scent oil at trace.",
    ingredients: [{ supplyKey: "olive-oil", quantity: 16, unit: "oz" }],
  },
  displayOrder: 1,
  active: true,
  published: true,
};

const baseProduct = {
  key: "the-true-peppermint-soap",
  slug: "the-true-peppermint-soap",
  title: "The True Peppermint Soap",
  summary: "Cooling peppermint pour.",
  details: ["Hand-poured in Madisonville"],
  ingredients: ["Distilled Water", "Local Beeswax", "Peppermint Oil"],
  category: "soap",
  imageKey: "soap",
  kind: "active",
};

const baseVariants = [
  {
    key: "true-peppermint-bar",
    sku: "TRUE-PEP-4OZ",
    label: "4 oz Bar",
    priceMinor: 1200,
    currency: "USD",
    active: true,
  },
];

beforeEach(async () => {
  schema = `product_lines_${randomUUID().replaceAll("-", "")}`;
  await operator.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString: connection,
    options: `-c search_path=${schema}`,
    max: 6,
  });
  await migrateDatabase(pool);
  await pool.query(
    "INSERT INTO inventory_locations(location_key,name,active,pickup_enabled) VALUES ('stand','Farm Stand',true,true)",
  );
});

afterEach(async () => {
  await pool?.end();
  await operator.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await operator.end();
});

test("product_lines CRUD is audited, idempotent, revision-guarded, and enforces unique keys/slugs", async () => {
  const createOp = { operationId: randomUUID(), line: baseLine };
  const created = await createAdminProductLine(pool, createOp, actor);
  assert.equal(created.replayed, false);
  assert.equal(created.line.revision, 1);
  assert.deepEqual(
    created.line.baseRecipeTemplate,
    baseLine.baseRecipeTemplate,
  );

  // Exact replay returns receipt without duplicating row or operation.
  const replayed = await createAdminProductLine(pool, createOp, actor);
  assert.equal(replayed.replayed, true);
  assert.deepEqual(replayed.line, created.line);

  // Reusing operationId for another intent fails 409 OPERATION_CONFLICT.
  await assert.rejects(
    createAdminProductLine(
      pool,
      { ...createOp, line: { ...baseLine, title: "Changed Title" } },
      actor,
    ),
    status(409, "OPERATION_CONFLICT"),
  );

  // Duplicate slug fails 409 DUPLICATE_RECORD.
  await assert.rejects(
    createAdminProductLine(
      pool,
      {
        operationId: randomUUID(),
        line: { ...baseLine, key: "other-key", slug: baseLine.slug },
      },
      actor,
    ),
    status(409, "DUPLICATE_RECORD"),
  );

  const listed = await listAdminProductLines(pool);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.key, "the-true-soap");
  assert.equal(listed[0]?.productCount, 0);

  // Stale expectedRevision fails 409 REVISION_CONFLICT.
  const updateOp = {
    operationId: randomUUID(),
    expectedRevision: 1,
    line: { ...baseLine, title: "The True Soap Line", displayOrder: 2 },
  };
  const updated = await updateAdminProductLine(
    pool,
    baseLine.key,
    updateOp,
    actor,
  );
  assert.equal(updated.replayed, false);
  assert.equal(updated.line.revision, 2);
  assert.equal(updated.line.title, "The True Soap Line");
  assert.deepEqual(
    updated.line.baseRecipeTemplate,
    baseLine.baseRecipeTemplate,
  );

  await assert.rejects(
    updateAdminProductLine(
      pool,
      baseLine.key,
      {
        operationId: randomUUID(),
        expectedRevision: 1,
        line: { ...baseLine, title: "Stale edit" },
      },
      actor,
    ),
    status(409, "REVISION_CONFLICT"),
  );

  // Delete unreferenced line succeeds and is replay-safe.
  const delOp = { operationId: randomUUID(), expectedRevision: 2 };
  const deleted = await deleteAdminProductLine(
    pool,
    baseLine.key,
    delOp,
    actor,
  );
  assert.equal(deleted.replayed, false);
  assert.deepEqual(deleted.deleted, {
    type: "line",
    key: "the-true-soap",
    revision: 3,
  });
  assert.equal(await getAdminProductLine(pool, baseLine.key), null);
  assert.deepEqual(
    await deleteAdminProductLine(pool, baseLine.key, delOp, actor),
    { ...deleted, replayed: true },
  );

  const actions = (
    await pool.query<{ action: string }>(
      "SELECT action FROM admin_operations ORDER BY created_at, operation_id",
    )
  ).rows.map((r) => r.action);
  assert.deepEqual(actions, ["line_create", "line_update", "line_delete"]);
});

test("ON DELETE RESTRICT blocks deleting a line referenced by a product and products preserve lineKey/scentLabel/merchandising across legacy saves", async () => {
  await createAdminProductLine(
    pool,
    { operationId: randomUUID(), line: baseLine },
    actor,
  );

  // Unknown lineKey fails validation with 400 before writing.
  await assert.rejects(
    createAdminProduct(
      pool,
      {
        operationId: randomUUID(),
        product: { ...baseProduct, lineKey: "missing-line" },
        variants: baseVariants,
      },
      actor,
    ),
    status(400),
  );

  const merchandising = {
    badge: "Crisp Mint",
    hook: "Bracing peppermint in our beeswax base.",
    story: "Poured with local beeswax and garden peppermint oil.",
    notes: ["Garden Peppermint", "Local Beeswax"],
    scores: [84, 88, 91] as [number, number, number],
  };
  const created = await createAdminProduct(
    pool,
    {
      operationId: randomUUID(),
      product: {
        ...baseProduct,
        lineKey: baseLine.key,
        scentLabel: "Peppermint",
        merchandising,
      },
      variants: baseVariants,
    },
    actor,
  );
  assert.equal(created.product.lineKey, "the-true-soap");
  assert.equal(created.product.scentLabel, "Peppermint");
  assert.deepEqual(created.product.merchandising, merchandising);

  // Deleting a referenced line is blocked with 409.
  await assert.rejects(
    deleteAdminProductLine(
      pool,
      baseLine.key,
      { operationId: randomUUID(), expectedRevision: 1 },
      actor,
    ),
    status(409),
  );

  // Legacy caller omitting lineKey/scentLabel/merchandising preserves them!
  const legacySaved = await updateAdminProduct(
    pool,
    baseProduct.key,
    {
      operationId: randomUUID(),
      expectedRevision: 1,
      action: "publish",
      product: baseProduct,
      variants: baseVariants,
    },
    actor,
  );
  assert.equal(legacySaved.product.lineKey, "the-true-soap");
  assert.equal(legacySaved.product.scentLabel, "Peppermint");
  assert.deepEqual(legacySaved.product.merchandising, merchandising);
  assert.deepEqual(legacySaved.product.ingredients, baseProduct.ingredients);
  assert.equal(legacySaved.product.variants[0]?.sku, "TRUE-PEP-4OZ");

  // Explicitly clearing lineKey allows line deletion.
  const cleared = await updateAdminProduct(
    pool,
    baseProduct.key,
    {
      operationId: randomUUID(),
      expectedRevision: 2,
      action: "save",
      product: {
        ...baseProduct,
        lineKey: null,
        scentLabel: null,
        merchandising: null,
      },
      variants: baseVariants,
    },
    actor,
  );
  assert.equal(cleared.product.lineKey, null);
  assert.equal(cleared.product.scentLabel, null);
  assert.equal(cleared.product.merchandising, null);
  assert.equal((await getAdminProduct(pool, baseProduct.key))?.lineKey, null);

  const deleted = await deleteAdminProductLine(
    pool,
    baseLine.key,
    { operationId: randomUUID(), expectedRevision: 1 },
    actor,
  );
  assert.equal(deleted.deleted.key, baseLine.key);
});

test("public getCatalog and getProduct hide unpublished lines, never leak base_recipe_template, and tolerate product-only public roles", async () => {
  await createAdminProductLine(
    pool,
    { operationId: randomUUID(), line: baseLine },
    actor,
  );
  await createAdminProductLine(
    pool,
    {
      operationId: randomUUID(),
      line: {
        ...baseLine,
        key: "draft-tallow",
        slug: "draft-tallow",
        title: "Draft Tallow",
        displayOrder: 2,
        published: false,
      },
    },
    actor,
  );

  await createAdminProduct(
    pool,
    {
      operationId: randomUUID(),
      product: {
        ...baseProduct,
        lineKey: baseLine.key,
        scentLabel: "Peppermint",
        merchandising: {
          badge: "Crisp Mint",
          notes: ["Peppermint"],
          scores: [80, 90, 88],
        },
      },
      variants: baseVariants,
    },
    actor,
  );
  await updateAdminProduct(
    pool,
    baseProduct.key,
    {
      operationId: randomUUID(),
      expectedRevision: 1,
      action: "publish",
      product: baseProduct,
      variants: baseVariants,
    },
    actor,
  );

  const catalog = await getCatalog(publicConfig, pool);
  assert.equal(catalog.lines?.length, 1);
  assert.equal(catalog.lines?.[0]?.key, "the-true-soap");
  assert.equal(JSON.stringify(catalog).includes("olive-oil"), false);
  assert.equal(JSON.stringify(catalog).includes("baseRecipeTemplate"), false);
  assert.equal(JSON.stringify(catalog).includes("base_recipe_template"), false);
  assert.equal(catalog.products[0]?.lineSlug, "the-true-soap");
  assert.equal(catalog.products[0]?.lineTitle, "The True Soap");
  assert.equal(catalog.products[0]?.scentLabel, "Peppermint");
  assert.equal(catalog.products[0]?.merchandising?.badge, "Crisp Mint");

  const single = await getProduct(publicConfig, baseProduct.slug, pool);
  assert.equal(single?.lineSlug, "the-true-soap");
  assert.equal(single?.lineTitle, "The True Soap");
  assert.equal(JSON.stringify(single).includes("olive-oil"), false);

  // Verify restricted public PostgreSQL role with SELECT on products ONLY (no product_lines grant) still serves products!
  const readerRole = `public_lines_reader_${randomUUID().replaceAll("-", "")}`;
  let readerPool: Pool | undefined;
  await operator.query(`CREATE ROLE "${readerRole}" NOLOGIN NOINHERIT`);
  await operator.query(`GRANT "${readerRole}" TO CURRENT_USER WITH SET TRUE`);
  await pool.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${readerRole}"`);
  await pool.query(
    `GRANT SELECT ON products, product_variants, inventory_locations, inventory_levels, storefront_settings TO "${readerRole}"`,
  );
  try {
    const client = await pool.connect();
    try {
      await client.query(`SET ROLE "${readerRole}"`);
      const rolePool = {
        query: (...args: Parameters<typeof client.query>) =>
          client.query(...args),
      } as unknown as Pool;
      const degraded = await getCatalog(publicConfig, rolePool);
      assert.equal(degraded.products.length, 1);
      assert.equal(degraded.products[0]?.scentLabel, "Peppermint");
      assert.equal(degraded.products[0]?.merchandising?.badge, "Crisp Mint");
      assert.equal("lines" in degraded, false);

      // Now grant SELECT on product_lines and verify full hierarchy returns without base_recipe_template!
      await client.query("RESET ROLE");
      await pool.query(`GRANT SELECT ON product_lines TO "${readerRole}"`);
      await client.query(`SET ROLE "${readerRole}"`);
      const full = await getCatalog(publicConfig, rolePool);
      assert.equal(full.lines?.length, 1);
      assert.equal(full.products[0]?.lineTitle, "The True Soap");
      assert.equal(JSON.stringify(full).includes("olive-oil"), false);
    } finally {
      await client.query("RESET ROLE");
      client.release();
    }
  } finally {
    await readerPool?.end();
    await pool.query(
      `REVOKE ALL ON ALL TABLES IN SCHEMA "${schema}" FROM "${readerRole}"`,
    );
    await pool.query(`REVOKE ALL ON SCHEMA "${schema}" FROM "${readerRole}"`);
    await operator.query(`DROP ROLE "${readerRole}"`);
  }
});
