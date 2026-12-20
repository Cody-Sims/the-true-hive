import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { Pool } from "pg";
import { databaseOptions } from "../../src/server/db/connection.mjs";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import { adjustStock } from "../../src/server/inventory/adjust.ts";
import { InventoryConflictError } from "../../src/server/inventory/rules.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(
  connection,
  "Set TEST_DATABASE_URL to the isolated true_hive_test database.",
);
assert.equal(new URL(connection).pathname, "/true_hive_test");
const options = databaseOptions(connection, "disable");
const admin = new Pool({ ...options, max: 1 });
let schema: string;
let pool: Pool;
const hash = "a".repeat(64);

beforeEach(async () => {
  schema = `schema_phase_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ ...options, options: `-c search_path=${schema}` });
});

afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await admin.end();
});

function databaseCode(code: string) {
  return (error: unknown) =>
    Boolean(
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === code,
    );
}

async function fixture() {
  await pool.query(
    "INSERT INTO products (product_key,slug,title,summary,category,image_key,kind,published) VALUES ('test-product','test-product','Test soap','Test-only summary','soap','soap','active',true)",
  );
  await pool.query(
    "INSERT INTO product_variants (variant_key,product_key,sku,label,price_minor) VALUES ('test-variant','test-product','test-sku','Test format',800)",
  );
  await pool.query(
    "INSERT INTO inventory_locations (location_key,name,active,pickup_enabled) VALUES ('test-location','Test-only location',true,true)",
  );
  await pool.query(
    "INSERT INTO inventory_levels (variant_key,location_key,on_hand) VALUES ('test-variant','test-location',3)",
  );
}

test("002 preserves applied 001 checksums, stable keys and append-only legacy receipts", async () => {
  const directory = new URL(
    `../../.inventory-legacy-migration-${randomUUID()}/`,
    import.meta.url,
  );
  await mkdir(directory);
  try {
    const original = await readFile(
      new URL("../../migrations/001_inventory.sql", import.meta.url),
      "utf8",
    );
    await writeFile(new URL("001_inventory.sql", directory), original);
    assert.deepEqual(await migrateDatabase(pool, directory), [
      "001_inventory.sql",
    ]);
    await fixture();
    const change = {
      operationId: randomUUID(),
      variantKey: "test-variant",
      locationKey: "test-location",
      delta: 2,
      actorId: "operator:test",
      reason: "Legacy receipt",
    };
    await pool.query(
      "INSERT INTO inventory_movements (operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand) VALUES ($1,$2,$3,$4,$5,$6,1,3)",
      [
        change.operationId,
        change.variantKey,
        change.locationKey,
        change.delta,
        change.actorId,
        change.reason,
      ],
    );
    const legacy = (
      await pool.query(
        "SELECT * FROM inventory_movements WHERE operation_id=$1",
        [change.operationId],
      )
    ).rows[0];
    assert.deepEqual(await migrateDatabase(pool), [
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
      "013_soap_lines_growth_loyalty.sql",
      "014_movement_order_key.sql",
      "015_dispute_evidence_due.sql",
      "016_order_line_tax_behavior.sql",
      "017_order_lookup_hardening.sql",
    ]);
    assert.deepEqual(await migrateDatabase(pool), []);
    assert.equal(
      (
        await pool.query(
          "SELECT checksum FROM schema_migrations WHERE name='001_inventory.sql'",
        )
      ).rows[0].checksum,
      createHash("sha256").update(original).digest("hex"),
    );
    assert.deepEqual(
      (
        await pool.query(
          "SELECT * FROM inventory_movements WHERE operation_id=$1",
          [change.operationId],
        )
      ).rows,
      [
        {
          ...legacy,
          before_revision: null,
          after_revision: null,
          batch_id: null,
          sale_id: null,
          movement_type: "adjustment",
          sample_id: null,
          voucher_id: null,
          order_key: null,
        },
      ],
    );
    assert.deepEqual(await adjustStock(pool, change), {
      operationId: change.operationId,
      variantKey: "test-variant",
      locationKey: "test-location",
      beforeOnHand: 1,
      onHand: 3,
      replayed: true,
    });
    await assert.rejects(
      adjustStock(pool, { ...change, expectedRevision: 1 }),
      InventoryConflictError,
    );
    await adjustStock(pool, {
      ...change,
      operationId: randomUUID(),
      delta: -1,
      expectedRevision: 1,
    });
    assert.deepEqual(
      (
        await pool.query(
          "SELECT variant_key,location_key,on_hand,held,revision FROM inventory_levels",
        )
      ).rows,
      [
        {
          variant_key: "test-variant",
          location_key: "test-location",
          on_hand: 2,
          held: 0,
          revision: 2,
        },
      ],
    );
    await assert.rejects(
      pool.query(
        "UPDATE inventory_movements SET before_revision=1 WHERE operation_id=$1",
        [change.operationId],
      ),
      databaseCode("55000"),
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});

test("new allocation and archive constraints reject invalid counts with overflow-safe arithmetic", async () => {
  assert.deepEqual(await migrateDatabase(pool), [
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
    "013_soap_lines_growth_loyalty.sql",
    "014_movement_order_key.sql",
    "015_dispute_evidence_due.sql",
    "016_order_line_tax_behavior.sql",
    "017_order_lookup_hardening.sql",
  ]);
  await fixture();
  for (const sql of [
    "UPDATE inventory_levels SET held=-1",
    "UPDATE inventory_levels SET held=4",
    "UPDATE inventory_levels SET on_hand=2147483647,held=2147483647,committed=1",
    "UPDATE inventory_levels SET revision=0",
    "UPDATE inventory_locations SET revision=0",
    "UPDATE products SET revision=0",
    "UPDATE products SET archived=true",
  ]) {
    await assert.rejects(pool.query(sql), databaseCode("23514"));
  }
  await pool.query("UPDATE products SET archived=true,published=false");
  await assert.rejects(
    pool.query("UPDATE products SET published=true"),
    databaseCode("23514"),
  );
  await assert.rejects(
    pool.query(
      "INSERT INTO inventory_movements (operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand,before_revision,after_revision) VALUES ($1,'test-variant','test-location',1,'operator:test','Invalid revision',2,3,0,1)",
      [randomUUID()],
    ),
    databaseCode("23514"),
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT on_hand,held,committed,revision FROM inventory_levels",
      )
    ).rows,
    [{ on_hand: 3, held: 0, committed: 0, revision: 1 }],
  );
});

test("admin records bound identity, session hashes and append-only operation payloads", async () => {
  await migrateDatabase(pool);
  await pool.query("INSERT INTO admin_memberships (uid) VALUES ('test-admin')");
  await pool.query(
    "INSERT INTO admin_sessions (session_hash,uid,expires_at) VALUES ($1,'test-admin',CURRENT_TIMESTAMP + interval '1 hour')",
    [hash],
  );
  await assert.rejects(
    pool.query("INSERT INTO admin_memberships (uid) VALUES ($1)", [
      "u".repeat(129),
    ]),
    databaseCode("23514"),
  );
  await assert.rejects(
    pool.query(
      "INSERT INTO admin_sessions (session_hash,uid,expires_at) VALUES ($1,'test-admin',CURRENT_TIMESTAMP)",
      ["A".repeat(64)],
    ),
    databaseCode("23514"),
  );
  await assert.rejects(
    pool.query(
      "INSERT INTO admin_sessions (session_hash,uid,expires_at) VALUES ($1,'missing-member',CURRENT_TIMESTAMP)",
      ["b".repeat(64)],
    ),
    databaseCode("23503"),
  );
  const operationId = randomUUID();
  await pool.query(
    "INSERT INTO admin_operations (operation_id,actor_key,action,resource_key,request_hash,result) VALUES ($1,'operator:test','create_product','test-product',$2,'{\"created\":true}')",
    [operationId, hash],
  );
  for (const [actor, action, resource, requestHash, result] of [
    ["user@example.com", "create_product", "product", hash, "{}"],
    ["operator:test", "unregistered_action", "product", hash, "{}"],
    ["operator:test", "create_product", "x".repeat(81), hash, "{}"],
    ["operator:test", "create_product", "product", "not-a-hash", "{}"],
    [
      "operator:test",
      "create_product",
      "product",
      hash,
      JSON.stringify({ note: "é".repeat(32768) }),
    ],
  ]) {
    await assert.rejects(
      pool.query(
        "INSERT INTO admin_operations (operation_id,actor_key,action,resource_key,request_hash,result) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
        [randomUUID(), actor, action, resource, requestHash, result],
      ),
      databaseCode("23514"),
    );
  }
  for (const sql of [
    "UPDATE admin_operations SET result='{}'",
    "DELETE FROM admin_operations",
    "TRUNCATE admin_operations",
  ]) {
    await assert.rejects(pool.query(sql), databaseCode("55000"));
  }
  assert.deepEqual(
    (await pool.query("SELECT operation_id,result FROM admin_operations")).rows,
    [{ operation_id: operationId, result: { created: true } }],
  );
  await pool.query("UPDATE admin_sessions SET revoked_at=CURRENT_TIMESTAMP");
  await pool.query("UPDATE admin_memberships SET active=false");
});

test("orders enforce bounded snapshots, unique provider identities and immutable payment history", async () => {
  await migrateDatabase(pool);
  await fixture();
  const orderId = randomUUID();
  const orderSql =
    "INSERT INTO orders (order_key,request_hash,location_key,state,total_minor,currency,checkout_session_id) VALUES ($1,$2,$3,$4,$5,$6,$7)";
  await pool.query(orderSql, [
    orderId,
    hash,
    "test-location",
    "creating",
    800,
    "USD",
    "cs_test_fixture",
  ]);
  for (const [requestHash, location, state, total, currency, session] of [
    ["bad-hash", "test-location", "creating", 800, "USD", null],
    [hash, "test-location", "unknown_state", 800, "USD", null],
    [hash, "test-location", "creating", 0, "USD", null],
    [hash, "test-location", "creating", 800, "EUR", null],
    [hash, "test-location", "creating", 800, "USD", "s".repeat(256)],
  ]) {
    await assert.rejects(
      pool.query(orderSql, [
        randomUUID(),
        requestHash,
        location,
        state,
        total,
        currency,
        session,
      ]),
      databaseCode("23514"),
    );
  }
  await assert.rejects(
    pool.query(orderSql, [
      randomUUID(),
      hash,
      "missing-location",
      "creating",
      800,
      "USD",
      null,
    ]),
    databaseCode("23503"),
  );
  await assert.rejects(
    pool.query(orderSql, [
      randomUUID(),
      hash,
      "test-location",
      "creating",
      800,
      "USD",
      "cs_test_fixture",
    ]),
    databaseCode("23505"),
  );
  const lineSql =
    "INSERT INTO order_lines (order_key,variant_key,quantity,price_minor,title,label) VALUES ($1,$2,$3,$4,$5,$6)";
  for (const [quantity, price, title, label] of [
    [0, 800, "Test soap", "Test format"],
    [101, 800, "Test soap", "Test format"],
    [1, 0, "Test soap", "Test format"],
    [1, 800, "t".repeat(161), "Test format"],
    [1, 800, "Test soap", "l".repeat(161)],
  ]) {
    await assert.rejects(
      pool.query(lineSql, [
        orderId,
        "test-variant",
        quantity,
        price,
        title,
        label,
      ]),
      databaseCode("23514"),
    );
  }
  await pool.query(lineSql, [
    orderId,
    "test-variant",
    1,
    800,
    "Test soap",
    "Test format",
  ]);
  await assert.rejects(
    pool.query(lineSql, [
      orderId,
      "test-variant",
      1,
      800,
      "Test soap",
      "Test format",
    ]),
    databaseCode("23505"),
  );
  const eventSql =
    "INSERT INTO payment_events (event_key,event_type,order_key,request_hash,result) VALUES ($1,'checkout.session.completed',$2,$3,'paid')";
  await pool.query(eventSql, ["evt_test_fixture", orderId, hash]);
  await assert.rejects(
    pool.query(eventSql, ["evt_test_fixture", orderId, hash]),
    databaseCode("23505"),
  );
  await assert.rejects(
    pool.query(eventSql, ["e".repeat(256), orderId, hash]),
    databaseCode("23514"),
  );
  for (const sql of [
    "UPDATE order_lines SET quantity=2",
    "DELETE FROM order_lines",
    "TRUNCATE order_lines",
    "UPDATE payment_events SET result='expired'",
    "DELETE FROM payment_events",
    "TRUNCATE payment_events",
  ]) {
    await assert.rejects(pool.query(sql), databaseCode("55000"));
  }
  assert.deepEqual(
    (
      await pool.query(
        "SELECT quantity,price_minor,title,label FROM order_lines",
      )
    ).rows,
    [
      {
        quantity: 1,
        price_minor: 800,
        title: "Test soap",
        label: "Test format",
      },
    ],
  );
  assert.deepEqual(
    (await pool.query("SELECT event_key,result FROM payment_events")).rows,
    [{ event_key: "evt_test_fixture", result: "paid" }],
  );
});

test("012 backfills itemized order totals, enforces tax/refund/channel/product constraints, immutability, and order_release audit action", async () => {
  const directory = new URL(
    `../../.inventory-pre012-migration-${randomUUID()}/`,
    import.meta.url,
  );
  await mkdir(directory);
  try {
    const pre012 = [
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
    ];
    for (const file of pre012) {
      await writeFile(
        new URL(file, directory),
        await readFile(new URL(`../../migrations/${file}`, import.meta.url)),
      );
    }
    assert.deepEqual(await migrateDatabase(pool, directory), pre012);
    await fixture();
    const legacyOrderId = randomUUID();
    await pool.query(
      "INSERT INTO orders (order_key,request_hash,location_key,state,total_minor,currency) VALUES ($1,$2,'test-location','paid',1500,'USD')",
      [legacyOrderId, hash],
    );

    assert.deepEqual(await migrateDatabase(pool), [
      "012_order_totals_tax_refunds.sql",
      "013_soap_lines_growth_loyalty.sql",
      "014_movement_order_key.sql",
      "015_dispute_evidence_due.sql",
      "016_order_line_tax_behavior.sql",
      "017_order_lookup_hardening.sql",
    ]);
    assert.deepEqual(await migrateDatabase(pool), []);

    assert.deepEqual(
      (
        await pool.query(
          `SELECT subtotal_minor,discount_minor,tax_minor,refunded_minor,total_minor,
                  payment_channel,customer_email_hash,receipt_reference,dispute_state
           FROM orders WHERE order_key=$1`,
          [legacyOrderId],
        )
      ).rows,
      [
        {
          subtotal_minor: 1500,
          discount_minor: 0,
          tax_minor: 0,
          refunded_minor: 0,
          total_minor: 1500,
          payment_channel: "stripe",
          customer_email_hash: null,
          receipt_reference: null,
          dispute_state: null,
        },
      ],
    );

    // Subtotal and discount remain immutable once reserved.
    await assert.rejects(
      pool.query(
        "UPDATE orders SET subtotal_minor=1600,total_minor=1600 WHERE order_key=$1",
        [legacyOrderId],
      ),
      databaseCode("55000"),
    );
    await assert.rejects(
      pool.query(
        "UPDATE orders SET discount_minor=100,total_minor=1400 WHERE order_key=$1",
        [legacyOrderId],
      ),
      databaseCode("55000"),
    );

    // Settling tax, email hash, receipt reference, refunds, dispute states, and new order states succeeds.
    const emailHash = "b".repeat(64);
    await pool.query(
      `UPDATE orders
       SET tax_minor=146,total_minor=1646,customer_email_hash=$2,receipt_reference='pi_receipt_123',
           refunded_minor=500,state='partially_refunded',dispute_state='needs_response'
       WHERE order_key=$1`,
      [legacyOrderId, emailHash],
    );
    for (const dispute of ["under_review", "won", "lost", null]) {
      await pool.query(
        "UPDATE orders SET dispute_state=$2 WHERE order_key=$1",
        [legacyOrderId, dispute],
      );
    }
    for (const state of ["refunded", "cancelled"]) {
      await pool.query("UPDATE orders SET state=$2 WHERE order_key=$1", [
        legacyOrderId,
        state,
      ]);
    }

    // Valid reward_voucher $0 order succeeds.
    const voucherOrderId = randomUUID();
    await pool.query(
      `INSERT INTO orders (
         order_key,request_hash,location_key,state,payment_channel,
         subtotal_minor,discount_minor,tax_minor,total_minor
       ) VALUES ($1,$2,'test-location','paid','reward_voucher',800,800,0,0)`,
      [voucherOrderId, hash],
    );

    // Valid tax-inclusive Stripe order succeeds (tax embedded inside subtotal/total).
    await pool.query(
      `INSERT INTO orders (
         order_key,request_hash,location_key,state,payment_channel,
         subtotal_minor,discount_minor,tax_minor,total_minor
       ) VALUES ($1,$2,'test-location','paid','stripe',800,0,75,800)`,
      [randomUUID(), hash],
    );

    // Invalid totals, channel rules, refund bounds, hashes, receipt refs, and dispute states fail.
    for (const [sql, params] of [
      [
        "INSERT INTO orders (order_key,request_hash,location_key,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location',800,0,75,900)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location',800,0,850,800)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location',49,0,0,49)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location',100000000,0,0,100000000)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,payment_channel,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location','reward_voucher',800,700,0,100)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,payment_channel,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location','cash',800,0,0,800)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location',0,0,100,100)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location',800,-1,0,801)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location',800,900,200,100)",
        [randomUUID(), hash],
      ],
      [
        "INSERT INTO orders (order_key,request_hash,location_key,subtotal_minor,discount_minor,tax_minor,total_minor) VALUES ($1,$2,'test-location',800,0,-1,799)",
        [randomUUID(), hash],
      ],
      [
        "UPDATE orders SET refunded_minor=-1 WHERE order_key=$1",
        [legacyOrderId],
      ],
      [
        "UPDATE orders SET refunded_minor=1647 WHERE order_key=$1",
        [legacyOrderId],
      ],
      [
        "UPDATE orders SET customer_email_hash=$2 WHERE order_key=$1",
        [legacyOrderId, "A".repeat(64)],
      ],
      [
        "UPDATE orders SET customer_email_hash=$2 WHERE order_key=$1",
        [legacyOrderId, "abc123"],
      ],
      [
        "UPDATE orders SET receipt_reference='   ' WHERE order_key=$1",
        [legacyOrderId],
      ],
      [
        "UPDATE orders SET receipt_reference=$2 WHERE order_key=$1",
        [legacyOrderId, "r".repeat(256)],
      ],
      [
        "UPDATE orders SET dispute_state='open' WHERE order_key=$1",
        [legacyOrderId],
      ],
    ] as const) {
      await assert.rejects(pool.query(sql, [...params]), databaseCode("23514"));
    }

    // Product tax classification constraints.
    await pool.query(
      "UPDATE products SET stripe_tax_code='txcd_35010000',tax_behavior='exclusive' WHERE product_key='test-product'",
    );
    await pool.query(
      "UPDATE products SET stripe_tax_code=NULL,tax_behavior='inclusive' WHERE product_key='test-product'",
    );
    for (const [column, invalid] of [
      ["stripe_tax_code", ""],
      ["stripe_tax_code", "txcd_1234567"],
      ["stripe_tax_code", "txcd_123456789"],
      ["stripe_tax_code", "txcd_1234567a"],
      ["stripe_tax_code", "TXCD_12345678"],
      ["stripe_tax_code", "soap"],
      ["tax_behavior", ""],
      ["tax_behavior", "unspecified"],
      ["tax_behavior", "EXCLUSIVE"],
    ]) {
      await assert.rejects(
        pool.query(
          `UPDATE products SET ${column}=$1 WHERE product_key='test-product'`,
          [invalid],
        ),
        databaseCode("23514"),
      );
    }

    // admin_operations allows order_release while preserving prior actions.
    for (const action of ["order_release", "pickup", "record_stand_sale"]) {
      await pool.query(
        "INSERT INTO admin_operations (operation_id,actor_key,action,resource_key,request_hash,result) VALUES ($1,'operator:test',$2,'test-order',$3,'{}')",
        [randomUUID(), action, hash],
      );
    }
    await assert.rejects(
      pool.query(
        "INSERT INTO admin_operations (operation_id,actor_key,action,resource_key,request_hash,result) VALUES ($1,'operator:test','unregistered_action','test-order',$2,'{}')",
        [randomUUID(), hash],
      ),
      databaseCode("23514"),
    );
  } finally {
    await rm(directory, { recursive: true });
  }
});
