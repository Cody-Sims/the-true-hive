import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import test, { after, afterEach, beforeEach } from "node:test";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import { AdminConfigurationError } from "../../src/server/admin/config.ts";
import { checkAdminDatabaseAccess } from "../../src/server/auth/persistence.ts";

const connectionString = process.env["TEST_DATABASE_URL"];
assert(connectionString, "Use an isolated local true_hive_test database.");
const target = new URL(connectionString);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/true_hive_test");

const operator = new Pool({ connectionString, max: 1 });
let pool: Pool;
let schema: string;

const growthTables = [
  "product_lines",
  "customer_accounts",
  "sample_distributions",
  "sample_feedback",
  "promotions",
  "reward_vouchers",
  "referral_attributions",
  "loyalty_ledger",
  "growth_settings",
] as const;

const growthLedgers = [
  "sample_distributions",
  "sample_feedback",
  "loyalty_ledger",
] as const;

const pre013Migrations = [
  "001_inventory.sql",
  "002_admin_commerce.sql",
  "003_product_photos.sql",
  "004_product_ingredients.sql",
  "005_storefront_settings.sql",
  "006_team_board.sql",
  "007_catalog_record_actions.sql",
  "008_pickup_scheduling.sql",
  "009_team_board_editing.sql",
  "010_supplies_recipes_batches.sql",
  "011_fractional_batch_loaves.sql",
  "012_order_totals_tax_refunds.sql",
] as const;

const hashA = "a".repeat(64);
const hashB = "b".repeat(64);
const hashC = "c".repeat(64);
const hashD = "d".repeat(64);

beforeEach(async () => {
  schema = `growth_${randomUUID().replaceAll("-", "")}`;
  await operator.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString,
    max: 1,
    options: `-c search_path=${schema}`,
  });
});

afterEach(async () => {
  await pool?.end();
  await operator.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await operator.end();
});

async function baseFixture() {
  const batchId = randomUUID();
  const saleId = randomUUID();
  const orderId = randomUUID();
  const orderTwoId = randomUUID();
  const customerOneId = randomUUID();
  const customerTwoId = randomUUID();

  await pool.query(`
    INSERT INTO product_lines(line_key,slug,title,base_summary,base_description,category,base_recipe_template,display_order,active,published)
      VALUES ('the-true-soap','the-true-soap','The True Soap','Distilled water & beeswax base','Flagship line','soap','{"yieldBarsPerLoaf":10,"ingredients":[]}'::jsonb,1,true,true);
    INSERT INTO products(product_key,slug,title,summary,category,image_key,kind,published,line_key,scent_label,merchandising)
      VALUES (
        'the-true-soap','the-true-soap','The True Soap','Flagship bar','soap','soap','active',true,
        'the-true-soap','Vanilla & Tonka Bean',
        '{"badge":"The Original Bar","hook":"Warm vanilla and tonka bean with beeswax.","story":"Small-batch beeswax soap.","notes":["Warm Vanilla","Toasted Tonka Bean","Local Beeswax"],"scores":[82,94,92]}'::jsonb
      );
    INSERT INTO product_variants(variant_key,product_key,sku,label,price_minor)
      VALUES ('true-4oz','the-true-soap','TRUE-4OZ','4 oz Bar',1200);
    INSERT INTO inventory_locations(location_key,name,active,pickup_enabled)
      VALUES ('stand','Farm Stand',true,true);
    INSERT INTO inventory_levels(variant_key,location_key,on_hand)
      VALUES ('true-4oz','stand',25);
  `);
  await pool.query(
    `INSERT INTO production_batches(batch_id,operation_id,batch_code,product_key,location_key,
       loaves,total_units,recipe_revision,recipe_snapshot,curing_status,released_units,actor_id)
     VALUES ($1,$2,'TH-2026-01','the-true-soap','stand',1,10,1,'{}','immediate',10,'operator:test')`,
    [batchId, randomUUID()],
  );
  await pool.query(
    `INSERT INTO stand_sales(sale_id,operation_id,location_key,sold_at,channel,source,actor_id)
     VALUES ($1,$2,'stand',CURRENT_TIMESTAMP,'farm_stand','manual','operator:test')`,
    [saleId, randomUUID()],
  );
  await pool.query(
    `INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,display_first_name,referral_code,is_ambassador,points_balance)
     VALUES
       ($1,'alice@example.com',$3,$4,'Alice','HIVE-ALICE',true,100),
       ($2,'bob@example.com',$5,$6,'Bob','HIVE-BOB1',false,0)`,
    [customerOneId, customerTwoId, hashA, hashB, hashC, hashD],
  );
  await pool.query(
    `INSERT INTO orders(order_key,request_hash,location_key,state,subtotal_minor,discount_minor,tax_minor,total_minor,currency)
     VALUES
       ($1,$3,'stand','paid',1200,0,0,1200,'USD'),
       ($2,$4,'stand','paid',2400,600,0,1800,'USD')`,
    [orderId, orderTwoId, hashA, hashB],
  );

  return {
    batchId,
    saleId,
    orderId,
    orderTwoId,
    customerOneId,
    customerTwoId,
  };
}

test("013 installs the growth schema cleanly, preserves checksums and legacy movements, seeds growth_settings, and denies public role access", async () => {
  const preDir = new URL(
    `../../.growth-pre013-${randomUUID()}/`,
    import.meta.url,
  );
  const unprivRole = `growth_public_${randomUUID().replaceAll("-", "")}`;
  let unprivPool: Pool | undefined;
  await mkdir(preDir);
  try {
    for (const file of pre013Migrations) {
      await writeFile(
        new URL(file, preDir),
        await readFile(new URL(`../../migrations/${file}`, import.meta.url)),
      );
    }
    assert.deepEqual(await migrateDatabase(pool, preDir), [
      ...pre013Migrations,
    ]);

    const legacyOp = randomUUID();
    await pool.query(`
      INSERT INTO products(product_key,slug,title,summary,category,image_key,kind,published)
        VALUES ('legacy-soap','legacy-soap','Legacy Soap','Before 013','soap','soap','active',true);
      INSERT INTO product_variants(variant_key,product_key,sku,label,price_minor)
        VALUES ('legacy-bar','legacy-soap','LEG-BAR','4 oz Bar',1000);
      INSERT INTO inventory_locations(location_key,name,active,pickup_enabled)
        VALUES ('legacy-stand','Legacy Stand',true,true);
      INSERT INTO inventory_levels(variant_key,location_key,on_hand)
        VALUES ('legacy-bar','legacy-stand',5);
    `);
    await pool.query(
      `INSERT INTO inventory_movements(operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand)
       VALUES ($1,'legacy-bar','legacy-stand',5,'operator:test','Pre-013 receipt',0,5)`,
      [legacyOp],
    );

    assert.deepEqual(await migrateDatabase(pool), [
      "013_soap_lines_growth_loyalty.sql",
    ]);
    assert.deepEqual(await migrateDatabase(pool), []);

    const sql013 = await readFile(
      new URL(
        "../../migrations/013_soap_lines_growth_loyalty.sql",
        import.meta.url,
      ),
      "utf8",
    );
    assert.equal(
      (
        await pool.query(
          "SELECT checksum FROM schema_migrations WHERE name='013_soap_lines_growth_loyalty.sql'",
        )
      ).rows[0]?.checksum,
      createHash("sha256").update(sql013).digest("hex"),
    );

    // Legacy inventory movement defaults cleanly and keeps its append-only trigger.
    assert.deepEqual(
      (
        await pool.query(
          "SELECT movement_type,sample_id,voucher_id FROM inventory_movements WHERE operation_id=$1",
          [legacyOp],
        )
      ).rows,
      [{ movement_type: "adjustment", sample_id: null, voucher_id: null }],
    );
    for (const sql of [
      "UPDATE inventory_movements SET movement_type='gifted_sample'",
      "DELETE FROM inventory_movements",
      "TRUNCATE inventory_movements CASCADE",
    ]) {
      await assert.rejects(pool.query(sql), { code: "55000" }, sql);
    }

    // Singleton growth_settings is seeded with exact defaults and bounded to id = 1.
    assert.deepEqual(
      (
        await pool.query(
          `SELECT id,loyalty_enabled,points_per_bar,points_for_free_bar,feedback_bonus_points,
                  referrals_enabled,referred_discount_bps,min_qualifying_referral_minor,
                  max_referral_rewards_per_month,free_bar_max_value_minor,revision
           FROM growth_settings`,
        )
      ).rows,
      [
        {
          id: 1,
          loyalty_enabled: false,
          points_per_bar: 100,
          points_for_free_bar: 500,
          feedback_bonus_points: 50,
          referrals_enabled: false,
          referred_discount_bps: 2500,
          min_qualifying_referral_minor: 0,
          max_referral_rewards_per_month: 10,
          free_bar_max_value_minor: 1200,
          revision: 1,
        },
      ],
    );
    await assert.rejects(
      pool.query("INSERT INTO growth_settings(id) VALUES (2)"),
      { code: "23514" },
    );
    await assert.rejects(
      pool.query("INSERT INTO growth_settings(id) VALUES (1)"),
      { code: "23505" },
    );

    // Every new private table denies implicit PUBLIC access both in ACLs and at query runtime.
    for (const table of growthTables) {
      const acl = await pool.query(
        `SELECT c.relname, NOT EXISTS (
           SELECT 1 FROM aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a
           WHERE a.grantee=0) AS private
         FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
         WHERE n.nspname=$1 AND c.relname=$2`,
        [schema, table],
      );
      assert.deepEqual(acl.rows, [{ relname: table, private: true }]);
    }

    await operator.query(`CREATE ROLE "${unprivRole}" NOLOGIN NOINHERIT`);
    await operator.query(`GRANT "${unprivRole}" TO CURRENT_USER WITH SET TRUE`);
    await operator.query(
      `GRANT USAGE ON SCHEMA "${schema}" TO "${unprivRole}"`,
    );
    unprivPool = new Pool({
      connectionString: connectionString!,
      max: 1,
      options: `-c search_path=${schema}`,
    });
    const unprivClient = await unprivPool.connect();
    try {
      await unprivClient.query(`SET ROLE "${unprivRole}"`);
      assert.equal(
        (await unprivClient.query("SELECT current_user AS u")).rows[0]?.u,
        unprivRole,
      );
      for (const table of growthTables) {
        await assert.rejects(
          unprivClient.query(`SELECT 1 FROM ${table} LIMIT 1`),
          { code: "42501" },
          `PUBLIC/unprivileged role must be denied SELECT on ${table}`,
        );
      }
    } finally {
      unprivClient.release(true);
    }
  } finally {
    await unprivPool?.end();
    await operator
      .query(`REVOKE ALL ON SCHEMA "${schema}" FROM "${unprivRole}"`)
      .catch(() => {});
    await operator.query(`DROP ROLE IF EXISTS "${unprivRole}"`);
    await rm(preDir, { recursive: true });
  }
});

test("product_lines, products merchandising, customer_accounts, growth_settings, and admin_operations enforce domain constraints", async () => {
  await migrateDatabase(pool);
  const { customerOneId } = await baseFixture();

  // ON DELETE RESTRICT keeps referenced product_lines intact.
  await assert.rejects(
    pool.query("DELETE FROM product_lines WHERE line_key='the-true-soap'"),
    { code: "23503" },
  );

  // Partial merchandising without scores is valid.
  await pool.query(
    `UPDATE products SET merchandising='{"badge":"Seasonal","hook":"Crisp mint","notes":["Peppermint"]}'::jsonb
     WHERE product_key='the-true-soap'`,
  );

  // Invalid product_lines & products columns.
  for (const sql of [
    "INSERT INTO product_lines(line_key,slug,title) VALUES ('BadKey','bad-key','Bad')",
    "INSERT INTO product_lines(line_key,slug,title) VALUES ('bad-slug','BadSlug','Bad')",
    "INSERT INTO product_lines(line_key,slug,title) VALUES ('blank-title','blank-title','   ')",
    "INSERT INTO product_lines(line_key,slug,title,category) VALUES ('bad-cat','bad-cat','Bad','lotion')",
    "INSERT INTO product_lines(line_key,slug,title,display_order) VALUES ('neg-ord','neg-ord','Bad',-1)",
    "INSERT INTO product_lines(line_key,slug,title,revision) VALUES ('zero-rev','zero-rev','Bad',0)",
    "INSERT INTO product_lines(line_key,slug,title,base_recipe_template) VALUES ('bad-tpl','bad-tpl','Bad','[]'::jsonb)",
    "UPDATE products SET scent_label='   ' WHERE product_key='the-true-soap'",
    `UPDATE products SET scent_label='${"x".repeat(121)}' WHERE product_key='the-true-soap'`,
    "UPDATE products SET merchandising='[]'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"unknown\":1}'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"badge\":\"   \"}'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"notes\":[\"\"]}'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"notes\":\"not-array\"}'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"scores\":[80,90]}'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"scores\":[\"bad\",90,90]}'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"scores\":[80,90,101]}'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"scores\":[80,90,50.5]}'::jsonb WHERE product_key='the-true-soap'",
    "UPDATE products SET merchandising='{\"scores\":[-1,50,50]}'::jsonb WHERE product_key='the-true-soap'",
  ]) {
    await assert.rejects(pool.query(sql), { code: "23514" }, sql);
  }

  // Unique email/hash/code rejected; shared alias_guard_hash allowed for fraud detection across Gmail aliases.
  await pool.query(
    `INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code)
     VALUES ($1,'a.lice+tag@example.com',$2,$3,'HIVE-ALIAS')`,
    [randomUUID(), "1".repeat(64), hashB],
  );
  for (const [sql, params] of [
    [
      "INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code) VALUES ($1,'alice@example.com',$2,$3,'HIVE-DUP1')",
      [randomUUID(), "2".repeat(64), "3".repeat(64)],
    ],
    [
      "INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code) VALUES ($1,'dup-hash@example.com',$2,$3,'HIVE-DUP2')",
      [randomUUID(), hashA, "3".repeat(64)],
    ],
    [
      "INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code) VALUES ($1,'dup-code@example.com',$2,$3,'HIVE-ALICE')",
      [randomUUID(), "4".repeat(64), "3".repeat(64)],
    ],
  ] as const) {
    await assert.rejects(pool.query(sql, [...params]), { code: "23505" }, sql);
  }

  // Invalid customer_accounts values.
  for (const [sql, params] of [
    [
      "INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code) VALUES ($1,'Upper@Example.com',$2,$3,'HIVE-1001')",
      [randomUUID(), "e".repeat(64), "f".repeat(64)],
    ],
    [
      "INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code) VALUES ($1,' spaced@example.com ',$2,$3,'HIVE-1002')",
      [randomUUID(), "e".repeat(64), "f".repeat(64)],
    ],
    [
      "INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code) VALUES ($1,'badhash@example.com','not-hex',$2,'HIVE-1003')",
      [randomUUID(), "f".repeat(64)],
    ],
    [
      "INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code) VALUES ($1,'badcode@example.com',$2,$3,'hive-low')",
      [randomUUID(), "e".repeat(64), "f".repeat(64)],
    ],
    [
      "INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,display_first_name,referral_code) VALUES ($1,'blankname@example.com',$2,$3,'   ','HIVE-1004')",
      [randomUUID(), "e".repeat(64), "f".repeat(64)],
    ],
    [
      "UPDATE customer_accounts SET points_balance=-1 WHERE customer_id=$1",
      [customerOneId],
    ],
    [
      "UPDATE customer_accounts SET revision=0 WHERE customer_id=$1",
      [customerOneId],
    ],
  ] as const) {
    await assert.rejects(pool.query(sql, [...params]), { code: "23514" }, sql);
  }

  // Invalid growth_settings bounds.
  for (const sql of [
    "UPDATE growth_settings SET points_per_bar=0",
    "UPDATE growth_settings SET points_for_free_bar=0",
    "UPDATE growth_settings SET feedback_bonus_points=-1",
    "UPDATE growth_settings SET referred_discount_bps=99",
    "UPDATE growth_settings SET referred_discount_bps=5001",
    "UPDATE growth_settings SET min_qualifying_referral_minor=-1",
    "UPDATE growth_settings SET max_referral_rewards_per_month=0",
    "UPDATE growth_settings SET free_bar_max_value_minor=99",
    "UPDATE growth_settings SET free_bar_max_value_minor=10001",
    "UPDATE growth_settings SET revision=0",
  ]) {
    await assert.rejects(pool.query(sql), { code: "23514" }, sql);
  }

  // Expanded admin_operations.action accepts all 013 actions and preserves prior 010/012 actions.
  for (const action of [
    "create_product",
    "pickup",
    "order_release",
    "record_stand_sale",
    "line_create",
    "line_update",
    "line_delete",
    "sample_distribute",
    "promotion_create",
    "promotion_update",
    "ambassador_create",
    "ambassador_update",
    "growth_settings_update",
    "loyalty_adjust",
  ]) {
    await pool.query(
      `INSERT INTO admin_operations(operation_id,actor_key,action,resource_key,request_hash,result)
       VALUES ($1,'operator:test',$2,'res-key',$3,'{}')`,
      [randomUUID(), action, hashA],
    );
  }
  await assert.rejects(
    pool.query(
      `INSERT INTO admin_operations(operation_id,actor_key,action,resource_key,request_hash,result)
       VALUES ($1,'operator:test','not_a_real_action','res-key',$2,'{}')`,
      [randomUUID(), hashA],
    ),
    { code: "23514" },
  );
});

test("promotions, vouchers, referrals, samples, feedback, loyalty ledger, movements, and orders enforce all invariants", async () => {
  await migrateDatabase(pool);
  const { batchId, saleId, orderId, orderTwoId, customerOneId, customerTwoId } =
    await baseFixture();

  // Promotions: valid kinds and kind-specific rejections.
  await pool.query(`
    INSERT INTO promotions(promo_key,code,title,kind,percent_bps,eligible_category,first_order_only,max_redemptions)
      VALUES ('first-25','FIRST25','25% Off First Bar','percent_off',2500,'soap',true,100);
    INSERT INTO promotions(promo_key,code,title,kind,amount_minor,eligible_line_key)
      VALUES ('save-3','SAVE3','Save $3','fixed_off',300,'the-true-soap');
    INSERT INTO promotions(promo_key,code,title,kind,bundle_qty,bundle_price_minor,eligible_category)
      VALUES ('three-for-25',NULL,'3 Bars for $25','bundle_fixed_price',3,2500,'soap');
  `);
  for (const sql of [
    "INSERT INTO promotions(promo_key,title,kind) VALUES ('bad-pct','Missing bps','percent_off')",
    "INSERT INTO promotions(promo_key,title,kind,percent_bps,amount_minor) VALUES ('mix-pct','Mixed','percent_off',1000,100)",
    "INSERT INTO promotions(promo_key,title,kind,percent_bps) VALUES ('bad-fix','Missing amount','fixed_off',1000)",
    "INSERT INTO promotions(promo_key,title,kind,bundle_qty) VALUES ('bad-bnd','Missing price','bundle_fixed_price',3)",
    "INSERT INTO promotions(promo_key,title,kind,bundle_qty,bundle_price_minor) VALUES ('bad-bnd-q','Qty 1','bundle_fixed_price',1,1000)",
    "INSERT INTO promotions(promo_key,title,kind,bundle_qty,bundle_price_minor) VALUES ('bad-bnd-p','Price < 50','bundle_fixed_price',3,49)",
    "INSERT INTO promotions(promo_key,code,title,kind,percent_bps) VALUES ('bad-code','ab','Short code','percent_off',1000)",
    "INSERT INTO promotions(promo_key,title,kind,percent_bps,starts_at,ends_at) VALUES ('bad-win','Inverted','percent_off',1000,'2026-12-10T00:00:00Z','2026-12-09T00:00:00Z')",
    "UPDATE promotions SET redemption_count=101 WHERE promo_key='first-25'",
  ]) {
    await assert.rejects(pool.query(sql), { code: "23514" }, sql);
  }

  // Reward vouchers: valid free_bar & percent_off and state/kind constraints.
  const freeBarVoucherId = randomUUID();
  const pctVoucherId = randomUUID();
  await pool.query(
    `INSERT INTO reward_vouchers(voucher_id,code,customer_id,source,kind,max_value_minor,source_order_key)
     VALUES ($1,'FREE-7K4M',$2,'referral_reward','free_bar',1200,$3)`,
    [freeBarVoucherId, customerOneId, orderId],
  );
  await pool.query(
    `INSERT INTO reward_vouchers(voucher_id,code,customer_id,source,kind,percent_bps)
     VALUES ($1,'PCT-9Q2W',$2,'feedback_promo','percent_off',2500)`,
    [pctVoucherId, customerTwoId],
  );
  for (const [sql, params] of [
    [
      "INSERT INTO reward_vouchers(voucher_id,code,customer_id,source,kind) VALUES ($1,'BAD-FREE1',$2,'loyalty_500','free_bar')",
      [randomUUID(), customerOneId],
    ],
    [
      "INSERT INTO reward_vouchers(voucher_id,code,customer_id,source,kind,max_value_minor,percent_bps) VALUES ($1,'BAD-FREE2',$2,'loyalty_500','free_bar',1200,2500)",
      [randomUUID(), customerOneId],
    ],
    [
      "INSERT INTO reward_vouchers(voucher_id,code,customer_id,source,kind) VALUES ($1,'BAD-PCT1',$2,'feedback_promo','percent_off')",
      [randomUUID(), customerOneId],
    ],
    [
      "UPDATE reward_vouchers SET state='reserved' WHERE voucher_id=$1",
      [freeBarVoucherId],
    ],
    [
      "UPDATE reward_vouchers SET state='redeemed' WHERE voucher_id=$1",
      [freeBarVoucherId],
    ],
    [
      "UPDATE reward_vouchers SET reserved_order_key=$2 WHERE voucher_id=$1",
      [freeBarVoucherId, orderTwoId],
    ],
  ] as const) {
    await assert.rejects(pool.query(sql, [...params]), { code: "23514" }, sql);
  }
  await pool.query(
    "UPDATE reward_vouchers SET state='reserved',reserved_order_key=$2,revision=2 WHERE voucher_id=$1",
    [freeBarVoucherId, orderTwoId],
  );
  await pool.query(
    "UPDATE reward_vouchers SET state='redeemed',redeemed_order_key=$2,revision=3 WHERE voucher_id=$1",
    [freeBarVoucherId, orderTwoId],
  );

  // Referral attributions: rejects self-referral and duplicate order attribution.
  await assert.rejects(
    pool.query(
      `INSERT INTO referral_attributions(referral_id,referrer_customer_id,referred_customer_id,order_key,referral_code,state)
       VALUES ($1,$2,$2,$3,'HIVE-ALICE','qualified')`,
      [randomUUID(), customerOneId, orderId],
    ),
    { code: "23514" },
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO referral_attributions(referral_id,referrer_customer_id,referred_customer_id,order_key,referral_code,state)
       VALUES ($1,$2,$3,$4,'HIVE-ALICE','reward_issued')`,
      [randomUUID(), customerOneId, customerTwoId, orderId],
    ),
    { code: "23514" },
  );
  await pool.query(
    `INSERT INTO referral_attributions(referral_id,referrer_customer_id,referred_customer_id,order_key,referral_code,state,reward_voucher_id)
     VALUES ($1,$2,$3,$4,'HIVE-ALICE','reward_issued',$5)`,
    [randomUUID(), customerOneId, customerTwoId, orderId, freeBarVoucherId],
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO referral_attributions(referral_id,referrer_customer_id,referred_customer_id,order_key,referral_code,state)
       VALUES ($1,$2,$3,$4,'HIVE-ALICE','qualified')`,
      [randomUUID(), customerOneId, customerTwoId, orderId],
    ),
    { code: "23505" },
  );

  // Sample distributions & feedback constraints + partial uniqueness on sample_id.
  const sampleId = randomUUID();
  await pool.query(
    `INSERT INTO sample_distributions(sample_id,sample_code,variant_key,location_key,batch_id,quantity,unit_cogs_minor,recipient_alias,ambassador_customer_id,actor_key,operation_id)
     VALUES ($1,'SMP-7K4M','true-4oz','stand',$2,2,450,'Neighbor Tester',$3,'operator:test',$4)`,
    [sampleId, batchId, customerOneId, randomUUID()],
  );
  for (const [sql, params] of [
    [
      "INSERT INTO sample_distributions(sample_id,sample_code,variant_key,location_key,quantity,actor_key,operation_id) VALUES ($1,'SMP-BAD1','true-4oz','stand',0,'operator:test',$2)",
      [randomUUID(), randomUUID()],
    ],
    [
      "INSERT INTO sample_distributions(sample_id,sample_code,variant_key,location_key,quantity,actor_key,operation_id) VALUES ($1,'SMP-BAD2','true-4oz','stand',101,'operator:test',$2)",
      [randomUUID(), randomUUID()],
    ],
    [
      "INSERT INTO sample_distributions(sample_id,sample_code,variant_key,location_key,quantity,unit_cogs_minor,actor_key,operation_id) VALUES ($1,'SMP-BAD3','true-4oz','stand',1,-1,'operator:test',$2)",
      [randomUUID(), randomUUID()],
    ],
    [
      "INSERT INTO sample_distributions(sample_id,sample_code,variant_key,location_key,quantity,actor_key,operation_id) VALUES ($1,'SMP-BAD4','true-4oz','stand',1,'   ',$2)",
      [randomUUID(), randomUUID()],
    ],
  ] as const) {
    await assert.rejects(pool.query(sql, [...params]), { code: "23514" }, sql);
  }

  const feedbackId = randomUUID();
  await pool.query(
    `INSERT INTO sample_feedback(feedback_id,sample_id,product_key,variant_key,wash_method,days_lasted,washes_lasted,storage_method,
       comfort_score,lather_score,scent_score,overall_score,would_buy,notes,received_free_sample,public_quote_consent,submitter_customer_id)
     VALUES ($1,$2,'the-true-soap','true-4oz','direct_skin',24,30,'draining_dish',9,10,9,10,'yes','Rich lather',true,true,$3)`,
    [feedbackId, sampleId, customerTwoId],
  );
  // Duplicate feedback for the same sample_id is blocked.
  await assert.rejects(
    pool.query(
      `INSERT INTO sample_feedback(feedback_id,sample_id,product_key,wash_method,days_lasted,washes_lasted,storage_method,
         comfort_score,lather_score,scent_score,overall_score,would_buy)
       VALUES ($1,$2,'the-true-soap','hand_wash',14,20,'sink_edge',8,8,8,8,'yes')`,
      [randomUUID(), sampleId],
    ),
    { code: "23505" },
  );
  // Multiple organic (sample_id IS NULL) feedback submissions are allowed.
  for (let i = 0; i < 2; i += 1) {
    await pool.query(
      `INSERT INTO sample_feedback(feedback_id,product_key,wash_method,days_lasted,washes_lasted,storage_method,
         comfort_score,lather_score,scent_score,overall_score,would_buy)
       VALUES ($1,'the-true-soap','washcloth_rag',20,25,'draining_dish',8,9,8,9,'maybe')`,
      [randomUUID()],
    );
  }
  // Invalid scores, wash/storage enums, days/washes, and notes length fail.
  for (const [col, val] of [
    ["comfort_score", 0],
    ["lather_score", 11],
    ["scent_score", 0],
    ["overall_score", 11],
    ["days_lasted", 0],
    ["days_lasted", 366],
    ["washes_lasted", 0],
    ["washes_lasted", 1001],
    ["wash_method", "pressure_washer"],
    ["storage_method", "pocket"],
    ["would_buy", "definitely"],
    ["notes", "n".repeat(501)],
  ] as const) {
    const base: Record<string, unknown> = {
      wash_method: "direct_skin",
      days_lasted: 20,
      washes_lasted: 25,
      storage_method: "draining_dish",
      comfort_score: 8,
      lather_score: 8,
      scent_score: 8,
      overall_score: 8,
      would_buy: "yes",
      notes: "Good bar",
    };
    base[col] = val;
    await assert.rejects(
      pool.query(
        `INSERT INTO sample_feedback(feedback_id,product_key,wash_method,days_lasted,washes_lasted,storage_method,
           comfort_score,lather_score,scent_score,overall_score,would_buy,notes)
         VALUES ($1,'the-true-soap',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          randomUUID(),
          base["wash_method"],
          base["days_lasted"],
          base["washes_lasted"],
          base["storage_method"],
          base["comfort_score"],
          base["lather_score"],
          base["scent_score"],
          base["overall_score"],
          base["would_buy"],
          base["notes"],
        ],
      ),
      { code: "23514" },
      `Expected feedback constraint failure on ${col}=${String(val)}`,
    );
  }

  // Loyalty ledger partial unique indexes & bounds.
  await pool.query(
    `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,order_key,operation_id,reason)
     VALUES ($1,$2,100,200,'order_earn',$3,$4,'Paid bar order')`,
    [randomUUID(), customerOneId, orderId, randomUUID()],
  );
  // Duplicate order_earn for the same order_key fails.
  await assert.rejects(
    pool.query(
      `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,order_key,operation_id,reason)
       VALUES ($1,$2,100,300,'order_earn',$3,$4,'Duplicate earn')`,
      [randomUUID(), customerOneId, orderId, randomUUID()],
    ),
    { code: "23505" },
  );
  // Refund clawback on the same order_key succeeds once, fails on duplicate.
  await pool.query(
    `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,order_key,operation_id,reason)
     VALUES ($1,$2,-100,100,'refund_clawback',$3,$4,'Refunded order')`,
    [randomUUID(), customerOneId, orderId, randomUUID()],
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,order_key,operation_id,reason)
       VALUES ($1,$2,-100,0,'refund_clawback',$3,$4,'Duplicate clawback')`,
      [randomUUID(), customerOneId, orderId, randomUUID()],
    ),
    { code: "23505" },
  );
  // Feedback bonus succeeds once per feedback_id, fails on duplicate.
  await pool.query(
    `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,feedback_id,operation_id,reason)
     VALUES ($1,$2,50,50,'feedback_bonus',$3,$4,'Sample feedback bonus')`,
    [randomUUID(), customerTwoId, feedbackId, randomUUID()],
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,feedback_id,operation_id,reason)
       VALUES ($1,$2,50,100,'feedback_bonus',$3,$4,'Duplicate feedback bonus')`,
      [randomUUID(), customerTwoId, feedbackId, randomUUID()],
    ),
    { code: "23505" },
  );
  // Stand sale earn succeeds once per stand_sale_id, fails on duplicate.
  await pool.query(
    `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,stand_sale_id,operation_id,reason)
     VALUES ($1,$2,100,150,'stand_sale_earn',$3,$4,'Farm stand purchase')`,
    [randomUUID(), customerTwoId, saleId, randomUUID()],
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,stand_sale_id,operation_id,reason)
       VALUES ($1,$2,100,250,'stand_sale_earn',$3,$4,'Duplicate stand earn')`,
      [randomUUID(), customerTwoId, saleId, randomUUID()],
    ),
    { code: "23505" },
  );
  // Valid welcome_bonus, voucher_redeem, positive & negative admin_adjustment, plus duplicate operation_id rejection.
  const sharedLedgerOp = randomUUID();
  await pool.query(
    `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,voucher_id,operation_id,reason)
     VALUES
       ($1,$2,50,150,'welcome_bonus',NULL,$3,'Welcome bonus'),
       ($4,$2,-500,0,'voucher_redeem',$5,$6,'Redeemed free bar'),
       ($7,$2,25,25,'admin_adjustment',NULL,$8,'Manual credit'),
       ($9,$2,-25,0,'admin_adjustment',NULL,$10,'Manual debit')`,
    [
      randomUUID(),
      customerOneId,
      sharedLedgerOp,
      randomUUID(),
      freeBarVoucherId,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ],
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,operation_id,reason)
       VALUES ($1,$2,10,10,'admin_adjustment',$3,'Duplicate op')`,
      [randomUUID(), customerOneId, sharedLedgerOp],
    ),
    { code: "23505" },
  );

  // Invalid loyalty_ledger values (zero delta, negative balance, wrong sign, blank reason).
  for (const [delta, balance, type, reason] of [
    [0, 100, "admin_adjustment", "Zero delta"],
    [-10, -1, "admin_adjustment", "Negative balance"],
    [-50, 50, "order_earn", "Wrong sign earn"],
    [50, 150, "voucher_redeem", "Wrong sign redeem"],
    [50, 150, "admin_adjustment", "   "],
  ] as const) {
    await assert.rejects(
      pool.query(
        `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,operation_id,reason)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          randomUUID(),
          customerOneId,
          delta,
          balance,
          type,
          randomUUID(),
          reason,
        ],
      ),
      { code: "23514" },
    );
  }

  // inventory_movements movement_type & 4-way single-source mutual exclusivity.
  await pool.query(
    `INSERT INTO inventory_movements(operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand,movement_type,sample_id)
     VALUES ($1,'true-4oz','stand',-2,'operator:test','Sample gift',25,23,'gifted_sample',$2)`,
    [randomUUID(), sampleId],
  );
  await pool.query(
    `INSERT INTO inventory_movements(operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand,movement_type,voucher_id)
     VALUES ($1,'true-4oz','stand',-1,'operator:test','Reward bar',23,22,'referral_redemption',$2)`,
    [randomUUID(), freeBarVoucherId],
  );
  await assert.rejects(
    pool.query(
      `INSERT INTO inventory_movements(operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand,movement_type)
       VALUES ($1,'true-4oz','stand',-1,'operator:test','Invalid type',22,21,'unknown_type')`,
      [randomUUID()],
    ),
    { code: "23514" },
  );
  for (const [b, s, smp, v] of [
    [batchId, saleId, null, null],
    [batchId, null, sampleId, null],
    [null, saleId, null, freeBarVoucherId],
    [null, null, sampleId, freeBarVoucherId],
  ]) {
    await assert.rejects(
      pool.query(
        `INSERT INTO inventory_movements(operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand,batch_id,sale_id,sample_id,voucher_id)
         VALUES ($1,'true-4oz','stand',-1,'operator:test','Two sources',22,21,$2,$3,$4,$5)`,
        [randomUUID(), b, s, smp, v],
      ),
      { code: "23514" },
    );
  }

  // orders growth columns accept valid FKs and reject malformed referral code.
  await pool.query(
    `UPDATE orders
     SET customer_id=$2,applied_promotion_key='first-25',applied_voucher_id=$3,applied_referral_code='HIVE-ALICE'
     WHERE order_key=$1`,
    [orderTwoId, customerTwoId, pctVoucherId],
  );
  await assert.rejects(
    pool.query(
      "UPDATE orders SET applied_referral_code='bad' WHERE order_key=$1",
      [orderTwoId],
    ),
    { code: "23514" },
  );
});

test("append-only growth ledgers reject UPDATE, DELETE, and TRUNCATE with SQLSTATE 55000", async () => {
  await migrateDatabase(pool);
  const { batchId, orderId, customerOneId, customerTwoId } =
    await baseFixture();

  const sampleId = randomUUID();
  const feedbackId = randomUUID();
  const entryId = randomUUID();
  await pool.query(
    `INSERT INTO sample_distributions(sample_id,sample_code,variant_key,location_key,batch_id,quantity,actor_key,operation_id)
     VALUES ($1,'SMP-IMM1','true-4oz','stand',$2,1,'operator:test',$3)`,
    [sampleId, batchId, randomUUID()],
  );
  await pool.query(
    `INSERT INTO sample_feedback(feedback_id,sample_id,product_key,wash_method,days_lasted,washes_lasted,storage_method,
       comfort_score,lather_score,scent_score,overall_score,would_buy,submitter_customer_id)
     VALUES ($1,$2,'the-true-soap','direct_skin',21,28,'draining_dish',9,9,9,9,'yes',$3)`,
    [feedbackId, sampleId, customerTwoId],
  );
  await pool.query(
    `INSERT INTO loyalty_ledger(entry_id,customer_id,points_delta,balance_after,entry_type,order_key,operation_id,reason)
     VALUES ($1,$2,100,200,'order_earn',$3,$4,'Immutable entry')`,
    [entryId, customerOneId, orderId, randomUUID()],
  );

  const identity: Record<(typeof growthLedgers)[number], string> = {
    sample_distributions: "sample_id",
    sample_feedback: "feedback_id",
    loyalty_ledger: "entry_id",
  };
  for (const table of growthLedgers) {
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

test("checkAdminDatabaseAccess enforces exact 013 least-privilege grants and rejects missing or escalated table and column grants", async () => {
  const role = `growth_admin_${randomUUID().replaceAll("-", "")}`;
  let runtime: Pool | undefined;
  let migrated = false;
  try {
    await operator.query("SET search_path=public");
    assert.equal(
      (
        await operator.query(
          "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname='public'",
        )
      ).rows[0].count,
      0,
      "The dedicated public-schema fixture must be empty before migration.",
    );
    await migrateDatabase(operator);
    migrated = true;

    await operator.query(`CREATE ROLE "${role}" NOLOGIN NOINHERIT`);
    await operator.query(`GRANT "${role}" TO CURRENT_USER WITH SET TRUE`);
    await operator.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    for (const [privileges, tables] of [
      ["SELECT", "admin_memberships,team_tasks"],
      [
        "SELECT,INSERT,UPDATE",
        "admin_sessions,inventory_locations,orders,pickup_sites,pickup_bookings,pickup_help_requests,supply_items,production_batches,customer_accounts,promotions,reward_vouchers,referral_attributions",
      ],
      [
        "SELECT,INSERT,UPDATE,DELETE",
        "products,product_variants,inventory_levels,product_recipes,recipe_ingredients,product_lines",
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

    // Revoking any required privilege on any 013 table must fail closed.
    for (const [privilege, table] of [
      ["DELETE", "product_lines"],
      ["UPDATE", "growth_settings"],
      ["INSERT", "sample_distributions"],
      ["INSERT", "sample_feedback"],
      ["INSERT", "loyalty_ledger"],
      ["UPDATE", "customer_accounts"],
      ["UPDATE", "promotions"],
      ["UPDATE", "reward_vouchers"],
      ["UPDATE", "referral_attributions"],
    ]) {
      await operator.query(`REVOKE ${privilege} ON ${table} FROM "${role}"`);
      await assert.rejects(
        checkAdminDatabaseAccess(runtime),
        AdminConfigurationError,
        `Missing ${privilege} on ${table} must fail`,
      );
      await operator.query(`GRANT ${privilege} ON ${table} TO "${role}"`);
      await checkAdminDatabaseAccess(runtime);
    }

    // Any table-level, column-level, or delegating escalation must fail closed.
    for (const [privilege, table] of [
      ["INSERT", "growth_settings"],
      ["DELETE", "growth_settings"],
      ["INSERT(loyalty_enabled)", "growth_settings"],
      ["UPDATE", "sample_distributions"],
      ["DELETE", "sample_distributions"],
      ["UPDATE(overall_score)", "sample_feedback"],
      ["UPDATE(points_delta)", "loyalty_ledger"],
      ["TRUNCATE", "loyalty_ledger"],
      ["DELETE", "customer_accounts"],
      ["DELETE", "promotions"],
      ["DELETE", "reward_vouchers"],
      ["DELETE", "referral_attributions"],
      ["TRUNCATE", "product_lines"],
      ["REFERENCES(line_key)", "product_lines"],
      ["TRIGGER", "product_lines"],
      ["SELECT WITH GRANT OPTION", "product_lines"],
      ["UPDATE(title) WITH GRANT OPTION", "product_lines"],
      ["UPDATE(points_balance) WITH GRANT OPTION", "customer_accounts"],
    ] as const) {
      const [base] = privilege.split(" WITH GRANT OPTION");
      const grantOption = privilege.includes("WITH GRANT OPTION")
        ? " WITH GRANT OPTION"
        : "";
      await operator.query(
        `GRANT ${base} ON ${table} TO "${role}"${grantOption}`,
      );
      await assert.rejects(
        checkAdminDatabaseAccess(runtime),
        AdminConfigurationError,
        `Escalation ${privilege} on ${table} must fail`,
      );
      if (grantOption) {
        await operator.query(
          `REVOKE GRANT OPTION FOR ${base} ON ${table} FROM "${role}"`,
        );
      } else {
        await operator.query(`REVOKE ${base} ON ${table} FROM "${role}"`);
      }
      await checkAdminDatabaseAccess(runtime);
    }
  } finally {
    await runtime?.end();
    if (migrated) {
      await operator.query(`
        DROP TABLE IF EXISTS
          public.loyalty_ledger,public.referral_attributions,public.reward_vouchers,
          public.promotions,public.sample_feedback,public.sample_distributions,
          public.customer_accounts,public.growth_settings,public.product_lines,
          public.stand_sale_lines,public.stand_sales,public.production_batch_releases,
          public.production_batch_consumptions,public.production_batch_outputs,public.production_batches,
          public.recipe_ingredients,public.product_recipes,public.supply_movements,public.supply_items,
          public.pickup_help_requests,public.pickup_bookings,public.pickup_site_stock_locations,
          public.pickup_sites,public.pickup_settings,public.admin_sessions,public.admin_memberships,public.admin_operations,
          public.payment_events,public.order_lines,public.orders,public.inventory_movements,
          public.inventory_levels,public.inventory_locations,public.product_variants,
          public.products,public.storefront_settings,public.team_tasks,public.schema_migrations CASCADE;
        DROP FUNCTION IF EXISTS
          public.prevent_inventory_history_changes(),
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
