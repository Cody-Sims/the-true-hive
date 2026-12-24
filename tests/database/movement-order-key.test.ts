import test, { after, afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  countOrderMovements,
  listAdminHistory,
  listHistoryFilterOptions,
} from "../../src/server/admin/catalog.ts";
import {
  applyCheckoutPayment,
  attachCheckoutSession,
  getAdminOrder,
  recordOrderPickup,
  releaseRefundedCommitment,
  reserveCheckout,
} from "../../src/server/commerce/orders.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(connection, "TEST_DATABASE_URL must name the isolated test database.");
const url = new URL(connection);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/true_hive_test");
const admin = new Pool({ connectionString: connection, max: 1 });
let pool: Pool;
let schema: string;

beforeEach(async () => {
  schema = `order_key_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString: connection,
    options: `-c search_path=${schema}`,
    max: 4,
  });
});

afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await admin.end();
});

const hash = "a".repeat(64);

async function seedCatalog() {
  await pool.query(`
    INSERT INTO products (product_key,slug,title,summary,category,image_key,kind,published)
      VALUES ('soap','soap','Test soap','Test-only description','soap','soap','active',true);
    INSERT INTO product_variants (variant_key,product_key,sku,label,price_minor)
      VALUES ('soap-a','soap','TEST-A','Small',800);
    INSERT INTO inventory_locations (location_key,name,active,pickup_enabled)
      VALUES ('pickup','Test pickup',true,true),('other','Other place',true,true);
    INSERT INTO inventory_levels (variant_key,location_key,on_hand)
      VALUES ('soap-a','pickup',50),('soap-a','other',50);
  `);
}

test("014 backfills only verified order-driven legacy movements, keeps history append-only and is idempotent", async () => {
  const directory = new URL(
    `../../.inventory-pre014-migration-${randomUUID()}/`,
    import.meta.url,
  );
  await mkdir(directory);
  try {
    const pre014 = (
      await readdir(new URL("../../migrations/", import.meta.url))
    )
      .filter((name) => name < "014")
      .sort();
    for (const file of pre014)
      await writeFile(
        new URL(file, directory),
        await readFile(new URL(`../../migrations/${file}`, import.meta.url)),
      );
    assert.deepEqual(await migrateDatabase(pool, directory), pre014);
    await seedCatalog();

    const order = randomUUID();
    const unknownOrder = randomUUID();
    await pool.query(
      `INSERT INTO orders (order_key,request_hash,location_key,state,total_minor,currency)
       VALUES ($1,$2,'pickup','picked_up',1600,'USD')`,
      [order, hash],
    );
    await pool.query(
      `INSERT INTO order_lines (order_key,variant_key,quantity,price_minor,title,label)
       VALUES ($1,'soap-a',2,800,'Test soap','Small')`,
      [order],
    );

    const ids = {
      pickup: randomUUID(),
      voucherPickup: randomUUID(),
      writeOff: randomUUID(),
      unknownOrder: randomUUID(),
      wrongDelta: randomUUID(),
      wrongLocation: randomUUID(),
      plain: randomUUID(),
      upper: randomUUID(),
      lookalike: randomUUID(),
    };
    let onHand = 50;
    const rows: [string, string, number, string, string][] = [
      [
        ids.pickup,
        "pickup",
        -2,
        "adjustment",
        `Order pickup ${order}; operation ${randomUUID()}`,
      ],
      [
        ids.voucherPickup,
        "pickup",
        -2,
        "loyalty_redemption",
        `Order pickup ${order}; operation ${randomUUID()}`,
      ],
      [
        ids.writeOff,
        "pickup",
        -2,
        "adjustment",
        `Order write-off ${order}: dropped; operation ${randomUUID()}`,
      ],
      [
        ids.unknownOrder,
        "pickup",
        -2,
        "adjustment",
        `Order pickup ${unknownOrder}; operation ${randomUUID()}`,
      ],
      [
        ids.wrongDelta,
        "pickup",
        -1,
        "adjustment",
        `Order pickup ${order}; operation ${randomUUID()}`,
      ],
      [
        ids.wrongLocation,
        "other",
        -2,
        "adjustment",
        `Order pickup ${order}; operation ${randomUUID()}`,
      ],
      [ids.plain, "pickup", -2, "adjustment", "Recount after market"],
      [
        ids.upper,
        "pickup",
        -2,
        "adjustment",
        `Order pickup ${order.toUpperCase()}; operation ${randomUUID()}`,
      ],
      [
        ids.lookalike,
        "pickup",
        -2,
        "adjustment",
        `Note: Order pickup ${order}; operation ${randomUUID()}`,
      ],
    ];
    for (const [operationId, location, delta, type, reason] of rows) {
      await pool.query(
        `INSERT INTO inventory_movements (operation_id,variant_key,location_key,delta,actor_id,reason,
          before_on_hand,after_on_hand,movement_type)
         VALUES ($1,'soap-a',$2,$3,'operator:legacy',$4,$5,$6,$7)`,
        [operationId, location, delta, reason, onHand, onHand + delta, type],
      );
      onHand += delta;
    }
    const snapshot = async () =>
      (
        await pool.query(
          `SELECT operation_id,variant_key,location_key,delta,actor_id,reason,movement_type,
            before_on_hand,after_on_hand,created_at FROM inventory_movements ORDER BY operation_id`,
        )
      ).rows;
    const before = await snapshot();

    assert.deepEqual(await migrateDatabase(pool), [
      "014_movement_order_key.sql",
      "015_dispute_evidence_due.sql",
      "016_order_line_tax_behavior.sql",
      "017_order_lookup_hardening.sql",
    ]);
    assert.deepEqual(await migrateDatabase(pool), []);
    assert.deepEqual(await snapshot(), before);

    const linked = (
      await pool.query<{ operation_id: string }>(
        "SELECT operation_id FROM inventory_movements WHERE order_key=$1 ORDER BY operation_id",
        [order],
      )
    ).rows.map((row) => row.operation_id);
    assert.deepEqual(
      linked,
      [ids.pickup, ids.voucherPickup, ids.writeOff].sort(),
    );
    assert.equal(
      (
        await pool.query(
          "SELECT count(*)::int AS n FROM inventory_movements WHERE order_key IS NULL",
        )
      ).rows[0].n,
      6,
    );
    assert.equal(await countOrderMovements(pool, order), 3);

    await assert.rejects(
      pool.query("UPDATE inventory_movements SET reason='edited'"),
      /append-only/,
    );
    await assert.rejects(
      pool.query("DELETE FROM inventory_movements"),
      /append-only/,
    );
    await assert.rejects(
      pool.query("UPDATE inventory_movements SET order_key=NULL"),
      /append-only/,
    );
    await assert.rejects(
      pool.query(
        "UPDATE inventory_movements SET order_key=$1 WHERE operation_id=$2",
        [randomUUID(), ids.plain],
      ),
      /append-only/,
    );
    await assert.rejects(
      pool.query(
        `INSERT INTO inventory_movements (operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand,order_key)
         VALUES ($1,'soap-a','pickup',-1,'operator:test','dangling',20,19,$2)`,
        [randomUUID(), randomUUID()],
      ),
      /foreign key/i,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

async function reservePaidOrder() {
  await pool.query("UPDATE storefront_settings SET purchases_enabled=true");
  const reservation = await reserveCheckout(
    pool,
    {
      operationId: randomUUID(),
      lines: [{ variantKey: "soap-a", quantity: 2 }],
    },
    "pickup",
  );
  const row = await attachCheckoutSession(
    pool,
    reservation.id,
    `cs_${reservation.id.replaceAll("-", "")}`,
    reservation.checkoutExpiresAt,
  );
  await applyCheckoutPayment(pool, {
    eventId: `evt_${randomUUID().replaceAll("-", "")}`,
    orderId: row.id,
    sessionId: row.checkoutSessionId!,
    paymentIntentId: `pi_${row.id.replaceAll("-", "")}`,
    totalMinor: row.totalMinor,
    currency: "USD" as const,
  });
  return row.id;
}

test("History dates cover the whole Eastern day across both DST transitions", async () => {
  await migrateDatabase(pool);
  await seedCatalog();
  for (const [day, before, start, end, after] of [
    [
      "2026-03-08",
      "2026-03-08T04:59:59Z",
      "2026-03-08T05:00:00Z",
      "2026-03-09T03:59:59Z",
      "2026-03-09T04:00:00Z",
    ],
    [
      "2026-11-01",
      "2026-11-01T03:59:59Z",
      "2026-11-01T04:00:00Z",
      "2026-11-02T04:59:59Z",
      "2026-11-02T05:00:00Z",
    ],
  ] as const) {
    for (const stamp of [before, start, end, after]) {
      await pool.query(
        `INSERT INTO inventory_movements
          (operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand,created_at)
         VALUES ($1,'soap-a','pickup',-1,'operator:test','Synthetic recount',50,49,$2)`,
        [randomUUID(), stamp],
      );
    }
    const history = await listAdminHistory(pool, { from: day, to: day });
    assert.equal(history.total, 2);
    assert.deepEqual(
      history.movements.map((item) => item.createdAt),
      [end, start].map((stamp) => new Date(stamp).toISOString()),
    );
  }
});

test("new pickups and write-offs write order_key and history can be filtered by order, date, type and text", async () => {
  await migrateDatabase(pool);
  await seedCatalog();
  const picked = await reservePaidOrder();
  const pickedOrder = (await getAdminOrder(pool, picked))!;
  await recordOrderPickup(
    pool,
    picked,
    { operationId: randomUUID(), expectedRevision: pickedOrder.revision },
    "operator:maker",
  );

  const cancelled = await reservePaidOrder();
  await pool.query("UPDATE orders SET state='cancelled' WHERE order_key=$1", [
    cancelled,
  ]);
  const cancelledOrder = (await getAdminOrder(pool, cancelled))!;
  await releaseRefundedCommitment(
    pool,
    cancelled,
    {
      operationId: randomUUID(),
      expectedRevision: cancelledOrder.revision,
      resolution: "write_off",
      reason: "Water damage_100%",
    },
    "fb-" + "a".repeat(64),
  );
  await pool.query(
    `INSERT INTO inventory_movements (operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand)
     VALUES ($1,'soap-a','other',-1,'operator:test','Manual recount',50,49)`,
    [randomUUID()],
  );

  assert.equal(await countOrderMovements(pool, picked), 1);
  assert.equal(await countOrderMovements(pool, cancelled), 1);
  assert.equal(await countOrderMovements(pool, randomUUID()), 0);

  const all = await listAdminHistory(pool, {});
  assert.equal(all.total, 3);
  const byOrder = await listAdminHistory(pool, { orderId: picked });
  assert.equal(byOrder.total, 1);
  const [pickup] = byOrder.movements;
  assert.equal(pickup!.orderId, picked);
  assert.equal(pickup!.movementType, "order_pickup");
  assert.equal(pickup!.actorLabel, "Maker");
  assert.equal(pickup!.productTitle, "Test soap");
  assert.equal(pickup!.variantLabel, "Small");
  assert.equal(pickup!.locationName, "Test pickup");
  assert.equal(pickup!.batchId, null);

  const [writeOff] = (await listAdminHistory(pool, { orderId: cancelled }))
    .movements;
  assert.equal(writeOff!.actorLabel, "Administrator");
  assert.equal(writeOff!.movementType, "adjustment");

  assert.equal(
    (await listAdminHistory(pool, { movementType: "order_pickup" })).total,
    1,
  );
  assert.equal((await listAdminHistory(pool, { q: "WATER damage" })).total, 1);
  assert.equal((await listAdminHistory(pool, { q: "damage_1" })).total, 1);
  assert.equal((await listAdminHistory(pool, { q: "%" })).total, 1);
  assert.equal((await listAdminHistory(pool, { q: "W%r" })).total, 0);
  assert.equal((await listAdminHistory(pool, { q: "_" })).total, 1);
  assert.equal((await listAdminHistory(pool, { q: "100%" })).total, 1);

  const today = new Date().toLocaleDateString("en-CA", {
    timeZone: "America/New_York",
  });
  assert.equal(
    (await listAdminHistory(pool, { from: today, to: today })).total,
    3,
  );
  assert.equal((await listAdminHistory(pool, { to: "2000-01-01" })).total, 0);
  assert.equal((await listAdminHistory(pool, { from: "2999-01-01" })).total, 0);

  const page = await listAdminHistory(pool, { limit: 2, offset: 2 });
  assert.equal(page.total, 3);
  assert.equal(page.movements.length, 1);

  for (const query of [
    { orderId: "not-a-uuid" },
    { from: "2026-13-01" },
    { to: "2026-02-30" },
    { from: "2026-12-18", to: "2026-12-01" },
    { movementType: "nope" },
    { q: 5 },
    { q: "x".repeat(401) },
    { unknown: "x" },
  ])
    await assert.rejects(listAdminHistory(pool, query), { status: 400 });
  await assert.rejects(countOrderMovements(pool, "nope"), { status: 400 });

  const options = await listHistoryFilterOptions(pool);
  assert.deepEqual(options.locations, [
    { key: "other", name: "Other place" },
    { key: "pickup", name: "Test pickup" },
  ]);
  assert.deepEqual(options.variants, [
    { key: "soap-a", label: "Small", productTitle: "Test soap" },
  ]);
});
