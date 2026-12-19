import test, { beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  reserveCheckout,
  getCheckoutReservation,
} from "../../src/server/commerce/orders.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(
  connection,
  "TEST_DATABASE_URL must name the isolated PostgreSQL test instance.",
);
const url = new URL(connection);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/true_hive_test");
const admin = new Pool({ connectionString: connection, max: 1 });
let pool: Pool;
let schema: string;

beforeEach(async () => {
  schema = `tax_snapshot_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString: connection,
    options: `-c search_path=${schema}`,
    max: 2,
  });
  await migrateDatabase(pool);
  await pool.query(`
    UPDATE storefront_settings SET purchases_enabled=true;
    INSERT INTO products (product_key,slug,title,summary,category,image_key,kind,published,tax_behavior)
      VALUES ('soap','soap','Test soap','Test-only description','soap','soap','active',true,'inclusive');
    INSERT INTO product_variants (variant_key,product_key,sku,label,price_minor)
      VALUES ('soap-a','soap','TEST-A','Small',800);
    INSERT INTO inventory_locations (location_key,name,active,pickup_enabled)
      VALUES ('pickup','Test-only pickup',true,true);
    INSERT INTO inventory_levels (variant_key,location_key,on_hand)
      VALUES ('soap-a','pickup',5);
  `);
});

afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});
after(async () => {
  await admin.end();
});

const reserve = () =>
  reserveCheckout(
    pool,
    {
      operationId: randomUUID(),
      lines: [{ variantKey: "soap-a", quantity: 1 }],
    },
    "pickup",
  );

test("reserved lines keep the tax behavior used at reservation after the product changes", async () => {
  const reservation = await reserve();
  assert.equal(reservation.lines[0]?.taxBehavior, "inclusive");
  await pool.query("UPDATE products SET tax_behavior='exclusive'");
  const later = await getCheckoutReservation(pool, reservation.id);
  assert.equal(later?.lines[0]?.taxBehavior, "inclusive");
});

test("an unset product tax behavior is snapshotted as exclusive", async () => {
  await pool.query("UPDATE products SET tax_behavior=NULL");
  const reservation = await reserve();
  await pool.query("UPDATE products SET tax_behavior='inclusive'");
  const later = await getCheckoutReservation(pool, reservation.id);
  assert.equal(later?.lines[0]?.taxBehavior, "exclusive");
});

test("legacy lines without a snapshot use the current product value", async () => {
  const reservation = await reserve();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("ALTER TABLE order_lines DISABLE TRIGGER USER");
    await client.query("UPDATE order_lines SET tax_behavior=NULL");
    await client.query("ALTER TABLE order_lines ENABLE TRIGGER USER");
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  await pool.query("UPDATE products SET tax_behavior='exclusive'");
  const later = await getCheckoutReservation(pool, reservation.id);
  assert.equal(later?.lines[0]?.taxBehavior, "exclusive");
});
