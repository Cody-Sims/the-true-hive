import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { Pool } from "pg";
import { createAdminProduct } from "../../src/server/admin/catalog.ts";
import { getStandSaleStock } from "../../src/server/inventory/stand-sale-stock.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(connection, "Use an isolated TEST_DATABASE_URL.");
const url = new URL(connection);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/true_hive_test");
const admin = new Pool({ connectionString: connection, max: 1 });
let pool: Pool;
let schema: string;

beforeEach(async () => {
  schema = `sale_stock_${randomUUID().replaceAll("-", "")}`;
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
});
afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});
after(async () => {
  await admin.end();
});

test("stand-sale stock reports sellable units and price per variant and active location", async () => {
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
          priceMinor: 1200,
          currency: "USD",
          active: true,
        },
        {
          key: "true-wolf",
          sku: "TRUE-WOLF",
          label: "4 oz Wolf",
          priceMinor: 1300,
          currency: "USD",
          active: true,
        },
      ],
    },
    "operator:sale-stock-test",
  );
  await pool.query(
    `INSERT INTO inventory_locations(location_key, name, active)
     VALUES ('studio', 'Madisonville Studio', true), ('closed', 'Closed shelf', false)`,
  );
  await pool.query(
    `INSERT INTO inventory_levels(variant_key, location_key, on_hand, held, committed, unavailable)
     VALUES ('true-bar', 'studio', 11, 2, 1, 3),
            ('true-bar', 'closed', 9, 0, 0, 0),
            ('true-wolf', 'studio', 0, 0, 0, 0)`,
  );
  const stock = await getStandSaleStock(pool);
  assert.deepEqual(stock["true-bar"], {
    priceMinor: 1200,
    levels: { studio: { onHand: 11, sellable: 5 } },
  });
  assert.deepEqual(stock["true-wolf"], {
    priceMinor: 1300,
    levels: { studio: { onHand: 0, sellable: 0 } },
  });
});
