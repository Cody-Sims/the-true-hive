import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { after, afterEach, beforeEach } from "node:test";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import { checkAdminDatabaseAccess } from "../../src/server/auth/persistence.ts";

const connectionString = process.env["TEST_DATABASE_URL"];
assert(connectionString, "Use an isolated local true_hive_test database.");
const target = new URL(connectionString);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/true_hive_test");
const operator = new Pool({ connectionString, max: 1 });
let pool: Pool;
let schema: string;
let batchId: string;
let saleId: string;

const ledgers = [
  "supply_movements",
  "production_batch_outputs",
  "production_batch_consumptions",
  "production_batch_releases",
  "stand_sales",
  "stand_sale_lines",
];

beforeEach(async () => {
  schema = `maker_${randomUUID().replaceAll("-", "")}`;
  await operator.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString,
    max: 1,
    options: `-c search_path=${schema}`,
  });
  await migrateDatabase(pool);
  batchId = randomUUID();
  saleId = randomUUID();
});

afterEach(async () => {
  await pool?.end();
  await operator.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await operator.end();
});

async function fixture() {
  await pool.query(`
    INSERT INTO products(product_key,slug,title,summary,category,image_key)
      VALUES ('soap','soap','Soap','Fixture soap','soap','soap');
    INSERT INTO product_variants(variant_key,product_key,sku,label)
      VALUES ('bar','soap','SOAP','Bar');
    INSERT INTO inventory_locations(location_key,name) VALUES ('stand','Stand');
    INSERT INTO inventory_levels(variant_key,location_key) VALUES ('bar','stand');
    INSERT INTO supply_items(supply_key,name,on_hand_mg) VALUES ('oil','Oil',1000);
    INSERT INTO product_recipes(product_key) VALUES ('soap');
    INSERT INTO recipe_ingredients(product_key,supply_key,quantity_mg,entered_quantity,entered_unit,position)
      VALUES ('soap','oil',100,0.1,'g',0);
  `);
  await pool.query(
    `INSERT INTO production_batches(batch_id,operation_id,batch_code,product_key,location_key,
       loaves,total_units,recipe_revision,recipe_snapshot,curing_status,released_units,actor_id)
     VALUES ($1,$2,'TH-001','soap','stand',1,10,1,'{}','immediate',10,'operator:test')`,
    [batchId, randomUUID()],
  );
  await pool.query(
    `INSERT INTO stand_sales(sale_id,operation_id,location_key,sold_at,channel,source,actor_id)
     VALUES ($1,$2,'stand',CURRENT_TIMESTAMP,'farm_stand','manual','operator:test')`,
    [saleId, randomUUID()],
  );
}

test("010 installs the maker schema once, preserves its checksum and denies implicit public access", async () => {
  const expected = [
    "supply_items",
    "product_recipes",
    "recipe_ingredients",
    "production_batches",
    ...ledgers,
  ];
  for (const table of expected) {
    const result = await pool.query(
      `SELECT c.relname, NOT EXISTS (
         SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
         WHERE a.grantee=0) AS private
       FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname=$1 AND c.relname=$2`,
      [schema, table],
    );
    assert.deepEqual(result.rows, [{ relname: table, private: true }]);
  }
  assert.deepEqual(await migrateDatabase(pool), []);
  const sql = await readFile(
    new URL(
      "../../migrations/010_supplies_recipes_batches.sql",
      import.meta.url,
    ),
    "utf8",
  );
  assert.equal(
    (
      await pool.query(
        "SELECT checksum FROM schema_migrations WHERE name='010_supplies_recipes_batches.sql'",
      )
    ).rows[0].checksum,
    createHash("sha256").update(sql).digest("hex"),
  );
});

test("supply, recipe, movement, curing and cross-ledger constraints reject invalid persisted state", async () => {
  await fixture();
  for (const sql of [
    "UPDATE supply_items SET on_hand_mg=-1",
    "UPDATE supply_items SET on_hand_mg=100000000001",
    "UPDATE supply_items SET archived=true,active=true",
    "UPDATE supply_items SET reorder_threshold_mg=-1",
    "UPDATE product_recipes SET yield_bars_per_loaf=0",
    "UPDATE recipe_ingredients SET quantity_mg=0",
    "UPDATE recipe_ingredients SET entered_unit='stone'",
    "UPDATE product_variants SET recipe_bar_equivalent=0",
    "UPDATE production_batches SET curing_status='curing'",
    "UPDATE production_batches SET curing_status='released'",
    "UPDATE production_batches SET discarded_units=1",
  ]) {
    await assert.rejects(pool.query(sql), { code: "23514" }, sql);
  }
  await assert.rejects(
    pool.query(
      `INSERT INTO production_batches(batch_id,operation_id,batch_code,product_key,location_key,
         loaves,total_units,recipe_revision,recipe_snapshot,curing_status,released_units,actor_id)
       VALUES ($1,$2,'TH-BAD','soap','stand',0,10,1,'{}','immediate',10,'operator:test')`,
      [randomUUID(), randomUUID()],
    ),
    { code: "23514" },
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO supply_movements(movement_id,operation_id,supply_key,movement_type,
         delta_mg,before_mg,after_mg,before_revision,after_revision,reason,actor_id)
       VALUES ($1,$2,'oil','batch_consumption',-100,1000,900,1,2,'Batch','operator:test')`,
      [randomUUID(), randomUUID()],
    ),
    { code: "23514" },
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO inventory_movements(operation_id,variant_key,location_key,delta,
         actor_id,reason,before_on_hand,after_on_hand,batch_id,sale_id)
       VALUES ($1,'bar','stand',1,'operator:test','Fixture',0,1,$2,$3)`,
      [randomUUID(), batchId, saleId],
    ),
    { code: "23514" },
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO recipe_ingredients(product_key,supply_key,quantity_mg,entered_quantity,entered_unit)
       VALUES ('soap','missing',1,1,'g')`,
    ),
    { code: "23503" },
  );
});

test("every maker ledger rejects update, delete and truncate, including batch releases", async () => {
  await fixture();
  await pool.query(
    `INSERT INTO supply_movements(movement_id,operation_id,supply_key,movement_type,
       delta_mg,before_mg,after_mg,before_revision,after_revision,reason,actor_id)
     VALUES ($1,$2,'oil','restock',100,0,100,1,2,'Fixture','operator:test')`,
    [randomUUID(), randomUUID()],
  );
  await pool.query(
    `INSERT INTO production_batch_outputs(batch_id,variant_key,quantity,bar_equivalent)
     VALUES ($1,'bar',10,1)`,
    [batchId],
  );
  await pool.query(
    `INSERT INTO production_batch_consumptions(batch_id,supply_key,quantity_mg,supply_name_snapshot,per_loaf_mg_snapshot)
     VALUES ($1,'oil',100,'Oil',100)`,
    [batchId],
  );
  await pool.query(
    `INSERT INTO production_batch_releases(release_id,batch_id,operation_id,variant_key,released_units,discarded_units)
     VALUES ($1,$2,$3,'bar',1,0)`,
    [randomUUID(), batchId, randomUUID()],
  );
  await pool.query(
    `INSERT INTO stand_sale_lines(sale_id,variant_key,quantity,sku,title,label)
     VALUES ($1,'bar',1,'SOAP','Soap','Bar')`,
    [saleId],
  );
  const identity: Record<string, string> = {
    supply_movements: "movement_id",
    production_batch_outputs: "batch_id",
    production_batch_consumptions: "batch_id",
    production_batch_releases: "release_id",
    stand_sales: "sale_id",
    stand_sale_lines: "sale_id",
  };
  for (const table of ledgers) {
    for (const sql of [
      `UPDATE ${table} SET ${identity[table]}=${identity[table]}`,
      `DELETE FROM ${table}`,
      `TRUNCATE ${table} CASCADE`,
    ]) {
      await assert.rejects(pool.query(sql), { code: "55000" }, sql);
    }
    assert.equal(
      (await pool.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0]
        .count,
      1,
    );
  }
});

test("curing changes preserve the immutable original production recipe and provenance", async () => {
  await fixture();
  for (const sql of [
    "UPDATE production_batches SET recipe_snapshot='{\"changed\":true}'",
    "UPDATE production_batches SET recipe_revision=2",
    "UPDATE production_batches SET loaves=2",
  ]) {
    await assert.rejects(pool.query(sql), { code: "55000" });
  }
  await pool.query(`
    UPDATE production_batches SET curing_status='curing',curing_units=10,released_units=0,revision=2;
    UPDATE production_batches SET curing_status='released',curing_units=0,released_units=9,
      discarded_units=1,released_at=CURRENT_TIMESTAMP,released_by='operator:test',revision=3;
  `);
  assert.deepEqual(
    (
      await pool.query(
        "SELECT recipe_snapshot,recipe_revision,loaves,released_units,discarded_units FROM production_batches",
      )
    ).rows,
    [
      {
        recipe_snapshot: {},
        recipe_revision: 1,
        loaves: "1.000",
        released_units: 9,
        discarded_units: 1,
      },
    ],
  );
});

test("the admin access guard accepts exact maker grants and rejects table and column escalation", async () => {
  const role = `maker_role_${randomUUID().replaceAll("-", "")}`;
  let runtime: Pool | undefined;
  let migrated = false;
  try {
    await operator.query("SET search_path=public");
    await migrateDatabase(operator);
    migrated = true;
    await operator.query(`CREATE ROLE "${role}" NOLOGIN NOINHERIT`);
    await operator.query(`GRANT "${role}" TO CURRENT_USER WITH SET TRUE`);
    await operator.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    for (const [privileges, tables] of [
      ["SELECT", "admin_memberships,team_tasks"],
      [
        "SELECT,INSERT,UPDATE",
        "admin_sessions,inventory_locations,orders,pickup_sites,pickup_bookings,pickup_help_requests,supply_items,production_batches,customer_accounts,customer_sessions,promotions,reward_vouchers,referral_attributions",
      ],
      [
        "SELECT,INSERT,UPDATE,DELETE",
        "products,product_variants,inventory_levels,product_recipes,recipe_ingredients",
      ],
      [
        "SELECT,INSERT",
        "inventory_movements,admin_operations,order_lines,payment_events,supply_movements,production_batch_outputs,production_batch_consumptions,production_batch_releases,stand_sales,stand_sale_lines,sample_distributions,sample_feedback,loyalty_ledger",
      ],
      ["SELECT,UPDATE", "storefront_settings,pickup_settings,growth_settings"],
      ["SELECT,INSERT,DELETE", "pickup_site_stock_locations"],
      ["UPDATE(assignee,status,revision,updated_at,updated_by)", "team_tasks"],
    ]) {
      await operator.query(`GRANT ${privileges} ON ${tables} TO "${role}"`);
    }
    runtime = new Pool({ connectionString: connectionString!, max: 1 });
    await runtime.query(`SET ROLE "${role}"`);
    await runtime.query("SET search_path=public");
    await checkAdminDatabaseAccess(runtime);
    for (const [privilege, table] of [
      ["DELETE", "supply_items"],
      ["UPDATE", "stand_sales"],
      ["UPDATE(released_units)", "production_batch_releases"],
      ["TRUNCATE", "production_batch_outputs"],
      ["REFERENCES(supply_key)", "recipe_ingredients"],
    ]) {
      await operator.query(`GRANT ${privilege} ON ${table} TO "${role}"`);
      await assert.rejects(checkAdminDatabaseAccess(runtime));
      await operator.query(`REVOKE ${privilege} ON ${table} FROM "${role}"`);
      await checkAdminDatabaseAccess(runtime);
    }
    await operator.query(
      `REVOKE INSERT ON production_batch_consumptions FROM "${role}"`,
    );
    await assert.rejects(checkAdminDatabaseAccess(runtime));
  } finally {
    await runtime?.end();
    if (migrated) {
      await operator.query(`
        DROP TABLE public.pickup_lookup_attempts,public.loyalty_ledger,public.referral_attributions,public.reward_vouchers,
          public.promotions,public.sample_feedback,public.sample_distributions,
          public.customer_sessions,public.customer_accounts,public.growth_settings,
          public.stand_sale_lines,public.stand_sales,public.production_batch_releases,
          public.production_batch_consumptions,public.production_batch_outputs,public.production_batches,
          public.recipe_ingredients,public.product_recipes,public.supply_movements,public.supply_items,
          public.pickup_help_requests,public.pickup_bookings,public.pickup_site_stock_locations,
          public.pickup_sites,public.pickup_settings,public.admin_sessions,public.admin_memberships,public.admin_operations,
          public.payment_events,public.order_lines,public.orders,public.inventory_movements,
          public.inventory_levels,public.inventory_locations,public.product_variants,
          public.products,public.storefront_settings,public.team_tasks,public.schema_migrations CASCADE;
        DROP FUNCTION public.prevent_inventory_history_changes(),
          public.prevent_admin_commerce_history_changes(),
          public.valid_product_ingredients(jsonb),
          public.valid_product_merchandising(jsonb),
          public.prevent_pickup_buyer_rebinding(),
          public.prevent_two_tier_history_changes(),
          public.preserve_production_batch_provenance(),
          public.preserve_order_reserved_totals(),
          public.prevent_growth_history_changes();
      `);
    }
    await operator
      .query(`REVOKE ALL ON SCHEMA public FROM "${role}"`)
      .catch(() => {});
    await operator.query(`DROP ROLE IF EXISTS "${role}"`);
  }
});
