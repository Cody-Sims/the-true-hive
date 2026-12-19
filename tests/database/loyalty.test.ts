import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after, afterEach, beforeEach } from "node:test";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import { AdminError } from "../../src/server/admin/errors.ts";
import { makerWrite } from "../../src/server/inventory/maker.ts";
import {
  LoyaltyBoundaryError,
  adjustCustomerLoyaltyPoints,
  awardOrderLoyaltyPoints,
  awardStandSaleLoyaltyPoints,
  claimFreeBarVoucher,
  clawbackOrderLoyaltyPoints,
  getBuyerRewardsSummary,
} from "../../src/server/growth/loyalty.ts";

const connectionString = process.env["TEST_DATABASE_URL"];
assert(connectionString, "Use an isolated local true_hive_test database.");
const target = new URL(connectionString);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/true_hive_test");

const operator = new Pool({ connectionString, max: 1 });
let pool: Pool;
let schema: string;

const actor = "operator:loyalty-db-test";
const siteOrigin = "https://thetruehive.com";

beforeEach(async () => {
  schema = `loyalty_${randomUUID().replaceAll("-", "")}`;
  await operator.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString,
    max: 4,
    options: `-c search_path=${schema}`,
  });
  await migrateDatabase(pool);
});

afterEach(async () => {
  await pool?.end();
  await operator.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await operator.end();
});

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function seedCatalogAndOrderFixture(options?: {
  loyaltyEnabled?: boolean;
}) {
  await pool.query(
    "UPDATE growth_settings SET loyalty_enabled = $1 WHERE id = 1",
    [options?.loyaltyEnabled ?? true],
  );
  await pool.query(`
    INSERT INTO products (product_key, slug, title, summary, category, image_key, kind, published)
      VALUES ('the-true-soap', 'the-true-soap', 'The True Soap', 'Flagship bar', 'soap', 'soap', 'active', true);
    INSERT INTO product_variants (variant_key, product_key, sku, label, price_minor, recipe_bar_equivalent, active)
      VALUES
        ('true-4oz-bar', 'the-true-soap', 'TH-TRUE-4OZ', '4 oz Bar', 1200, 1.0, true),
        ('true-1oz-wolf', 'the-true-soap', 'TH-TRUE-1OZ', '1 oz Wolf', 500, 0.5, true);
    INSERT INTO inventory_locations (location_key, name, active, pickup_enabled)
      VALUES ('madisonville-studio', 'Madisonville Studio', true, true);
    INSERT INTO inventory_levels (variant_key, location_key, on_hand)
      VALUES
        ('true-4oz-bar', 'madisonville-studio', 30),
        ('true-1oz-wolf', 'madisonville-studio', 30);
  `);
}

async function insertOrder(options: {
  buyerHash?: string | null;
  expiresAt?: Date;
  state?: string;
  paymentChannel?: "stripe" | "reward_voucher";
  totalMinor?: number;
  customerId?: string | null;
}) {
  const orderId = randomUUID();
  const paymentChannel = options.paymentChannel ?? "stripe";
  const totalMinor =
    options.totalMinor ?? (paymentChannel === "reward_voucher" ? 0 : 2900);
  const subtotalMinor = paymentChannel === "reward_voucher" ? 1200 : totalMinor;
  const discountMinor = paymentChannel === "reward_voucher" ? 1200 : 0;
  await pool.query(
    `INSERT INTO orders (
       order_key, request_hash, location_key, state,
       subtotal_minor, discount_minor, tax_minor, total_minor,
       payment_channel, currency, buyer_hash, buyer_access_expires_at, customer_id
     ) VALUES ($1,$2,'madisonville-studio',$3,$4,$5,0,$6,$7,'USD',$8,$9,$10)`,
    [
      orderId,
      sha256(`req:${orderId}`),
      options.state ?? "paid",
      subtotalMinor,
      discountMinor,
      totalMinor,
      paymentChannel,
      options.buyerHash ?? null,
      options.expiresAt ?? new Date(Date.now() + 86_400_000),
      options.customerId ?? null,
    ],
  );
  await pool.query(
    `INSERT INTO order_lines (order_key, variant_key, quantity, price_minor, title, label)
     VALUES
       ($1, 'true-4oz-bar', 2, 1200, 'The True Soap', '4 oz Bar'),
       ($1, 'true-1oz-wolf', 1, 500, 'The True Soap', '1 oz Wolf')`,
    [orderId],
  );
  return orderId;
}

test("awardOrderLoyaltyPoints respects loyalty_enabled, skips reward_voucher orders, binds orders.customer_id, resolves recipe_bar_equivalent, and is idempotent", async () => {
  await seedCatalogAndOrderFixture({ loyaltyEnabled: false });
  const buyerHash = sha256("buyer-order-1");
  const disabledOrderId = await insertOrder({ buyerHash });

  // Disabled loyalty skips cleanly
  const client1 = await pool.connect();
  try {
    await client1.query("BEGIN");
    const skipped = await awardOrderLoyaltyPoints(client1, {
      orderId: disabledOrderId,
      buyerEmail: "alice@example.com",
      lines: [
        { variantKey: "true-4oz-bar", quantity: 2 },
        { variantKey: "true-1oz-wolf", quantity: 1 },
      ],
      paymentChannel: "stripe",
    });
    await client1.query("COMMIT");
    assert.equal(skipped.status, "skipped");
  } finally {
    client1.release();
  }

  // Enable loyalty
  await pool.query(
    "UPDATE growth_settings SET loyalty_enabled = true WHERE id = 1",
  );

  // Reward voucher ($0) order earns 0 pts
  const freeOrderId = await insertOrder({
    buyerHash,
    paymentChannel: "reward_voucher",
    totalMinor: 0,
  });
  const client2 = await pool.connect();
  try {
    await client2.query("BEGIN");
    const freeRes = await awardOrderLoyaltyPoints(client2, {
      orderId: freeOrderId,
      buyerEmail: "alice@example.com",
      lines: [{ variantKey: "true-4oz-bar", quantity: 1 }],
      paymentChannel: "reward_voucher",
      totalMinor: 0,
    });
    await client2.query("COMMIT");
    assert.equal(freeRes.status, "skipped");
    assert.equal(freeRes.pointsAwarded, 0);
  } finally {
    client2.release();
  }

  // Paid order earns 2*100 + 1*50 = 250 pts and binds orders.customer_id
  const paidOrderId = await insertOrder({ buyerHash });
  const client3 = await pool.connect();
  let customerId: string | null = null;
  try {
    await client3.query("BEGIN");
    const earned = await awardOrderLoyaltyPoints(client3, {
      orderId: paidOrderId,
      buyerEmail: "Alice@Example.com",
      paymentChannel: "stripe",
    });
    assert.equal(earned.status, "awarded");
    assert.equal(earned.pointsAwarded, 250);
    assert.equal(earned.balanceAfter, 250);
    customerId = earned.customerId;

    // Duplicate inside/after transaction returns already_processed
    const dup = await awardOrderLoyaltyPoints(client3, {
      orderId: paidOrderId,
      buyerEmail: "alice@example.com",
      paymentChannel: "stripe",
    });
    assert.equal(dup.status, "already_processed");
    await client3.query("COMMIT");
  } finally {
    client3.release();
  }

  const orderRow = (
    await pool.query("SELECT customer_id FROM orders WHERE order_key = $1", [
      paidOrderId,
    ])
  ).rows[0];
  assert.equal(orderRow.customer_id, customerId);

  const accountRow = (
    await pool.query(
      "SELECT points_balance, referral_code FROM customer_accounts WHERE customer_id = $1",
      [customerId],
    )
  ).rows[0];
  assert.equal(accountRow.points_balance, 250);
  assert.match(accountRow.referral_code, /^HIVE-[A-Z0-9]{4}$/);
});

test("clawbackOrderLoyaltyPoints deducts full earn, clamps partial shortfalls at 0, handles zero-balance shortfalls without violating append-only checks, and enforces immutability", async () => {
  await seedCatalogAndOrderFixture({ loyaltyEnabled: true });
  const buyerHash = sha256("buyer-clawback");
  const order1 = await insertOrder({ buyerHash });
  const order2 = await insertOrder({ buyerHash });
  const order3 = await insertOrder({ buyerHash });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const earn1 = await awardOrderLoyaltyPoints(client, {
      orderId: order1,
      buyerEmail: "bob@example.com",
      paymentChannel: "stripe",
    });
    assert.equal(earn1.pointsAwarded, 250);

    // Full clawback
    const cb1 = await clawbackOrderLoyaltyPoints(client, { orderId: order1 });
    assert.equal(cb1.status, "clawed_back");
    assert.equal(cb1.clawbackDelta, -250);
    assert.equal(cb1.balanceAfter, 0);
    assert.equal(cb1.unrecoveredShortfall, 0);

    // Replay clawback is idempotent
    const cb1Replay = await clawbackOrderLoyaltyPoints(client, {
      orderId: order1,
    });
    assert.equal(cb1Replay.status, "already_processed");

    // Partial shortfall clawback (earned 250, balance reduced to 100 -> -100, clamped at 0, 150 shortfall)
    await awardOrderLoyaltyPoints(client, {
      orderId: order2,
      buyerEmail: "bob@example.com",
      paymentChannel: "stripe",
    });
    await client.query(
      "UPDATE customer_accounts SET points_balance = 100 WHERE customer_id = $1",
      [earn1.customerId],
    );
    const cb2 = await clawbackOrderLoyaltyPoints(client, { orderId: order2 });
    assert.equal(cb2.status, "clawed_back");
    assert.equal(cb2.clawbackDelta, -100);
    assert.equal(cb2.balanceAfter, 0);
    assert.equal(cb2.unrecoveredShortfall, 150);

    // Zero balance shortfall (earned 250, balance already 0 -> no 0-delta insert crash)
    await awardOrderLoyaltyPoints(client, {
      orderId: order3,
      buyerEmail: "bob@example.com",
      paymentChannel: "stripe",
    });
    await client.query(
      "UPDATE customer_accounts SET points_balance = 0 WHERE customer_id = $1",
      [earn1.customerId],
    );
    const cb3 = await clawbackOrderLoyaltyPoints(client, { orderId: order3 });
    assert.equal(cb3.status, "zero_balance_shortfall");
    assert.equal(cb3.balanceAfter, 0);
    assert.equal(cb3.unrecoveredShortfall, 250);

    await client.query("COMMIT");
  } finally {
    client.release();
  }

  // Verify append-only immutability on loyalty_ledger
  await assert.rejects(
    () => pool.query("DELETE FROM loyalty_ledger"),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      (error as { code?: string }).code === "55000",
  );
});

test("getBuyerRewardsSummary is order-scoped and honors revocation, and claimFreeBarVoucher serializes concurrent 500-pt claims atomically", async () => {
  await seedCatalogAndOrderFixture({ loyaltyEnabled: true });
  const buyerHash = sha256("buyer-claim");
  const order1 = await insertOrder({ buyerHash });
  const order2 = await insertOrder({ buyerHash });

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await awardOrderLoyaltyPoints(client, {
      orderId: order1,
      buyerEmail: "dana@example.com",
      paymentChannel: "stripe",
    });
    await awardOrderLoyaltyPoints(client, {
      orderId: order2,
      buyerEmail: "dana@example.com",
      paymentChannel: "stripe",
    });
    await client.query("COMMIT");
  } finally {
    client.release();
  }

  const danaId = (
    await pool.query<{ customer_id: string }>(
      "SELECT customer_id FROM customer_accounts WHERE email_normalized = $1",
      ["dana@example.com"],
    )
  ).rows[0]!.customer_id;

  // Balance is exactly 500 pts (250 + 250). Launch two concurrent distinct claims — ONLY ONE may succeed!
  const opA = randomUUID();
  const opB = randomUUID();
  const outcomes = await Promise.allSettled([
    claimFreeBarVoucher(pool, {
      customerId: danaId,
      operationId: opA,
      siteOrigin,
    }),
    claimFreeBarVoucher(pool, {
      customerId: danaId,
      operationId: opB,
      siteOrigin,
    }),
  ]);
  const fulfilled = outcomes.filter(
    (
      o,
    ): o is PromiseFulfilledResult<
      Awaited<ReturnType<typeof claimFreeBarVoucher>>
    > => o.status === "fulfilled",
  );
  const rejected = outcomes.filter(
    (o): o is PromiseRejectedResult => o.status === "rejected",
  );
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert(rejected[0]!.reason instanceof LoyaltyBoundaryError);
  assert.equal(rejected[0]!.reason.status, 409);
  assert.equal(rejected[0]!.reason.code, "INSUFFICIENT_POINTS");

  const winnerOp = fulfilled[0]!.value.voucher.code;
  assert.match(winnerOp, /^FREE-[A-Z0-9]{6}$/);

  // Replaying winning operationId returns identical voucher
  const winningId = outcomes[0]!.status === "fulfilled" ? opA : opB;
  const replay = await claimFreeBarVoucher(pool, {
    customerId: danaId,
    operationId: winningId,
    siteOrigin,
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.voucher.code, winnerOp);

  // Buyer-cookie summary is order-scoped: points earned by these orders only
  const summary = await getBuyerRewardsSummary(pool, buyerHash, { siteOrigin });
  assert.equal(summary.enrolled, false);
  assert.equal(summary.pointsBalance, 0);
  assert.deepEqual(summary.activeVouchers, []);
  assert.deepEqual(summary.recentLedger, []);
  assert.equal(summary.orderPointsEarned, 500);
  assert.doesNotMatch(JSON.stringify(summary), /dana@example\.com/i);

  // Revoking pickup access on both orders cuts off buyer summary access cleanly
  for (const oid of [order1, order2]) {
    await pool.query(
      `INSERT INTO admin_operations (operation_id, actor_key, action, resource_key, request_hash, result)
       VALUES ($1, $2, 'revoke_pickup_access', $3, $4, '{}'::jsonb)`,
      [randomUUID(), actor, oid, sha256(`revoke:${oid}`)],
    );
  }
  const afterRevoke = await getBuyerRewardsSummary(pool, buyerHash, {
    siteOrigin,
  });
  assert.equal(afterRevoke.enrolled, false);
  assert.equal(afterRevoke.orderPointsEarned, 0);
  assert.deepEqual(afterRevoke.activeVouchers, []);
});

test("record_stand_sale awards Stand Sale Hive Points inside the same transaction when customerEmail is supplied, and adjustCustomerLoyaltyPoints audits adjustments", async () => {
  await seedCatalogAndOrderFixture({ loyaltyEnabled: true });

  // Anonymous stand sale leaves customer_accounts empty
  await makerWrite(
    pool,
    "record_stand_sale",
    {
      operationId: randomUUID(),
      locationKey: "madisonville-studio",
      channel: "farm_stand",
      saleDate: "2026-12-15",
      lines: [{ variantKey: "true-4oz-bar", quantity: 1 }],
    },
    actor,
  );
  assert.equal(
    (await pool.query("SELECT COUNT(*)::int AS c FROM customer_accounts"))
      .rows[0].c,
    0,
  );

  // Invalid email rolls back stock deduction cleanly
  await assert.rejects(
    () =>
      makerWrite(
        pool,
        "record_stand_sale",
        {
          operationId: randomUUID(),
          locationKey: "madisonville-studio",
          channel: "farm_stand",
          saleDate: "2026-12-15",
          customerEmail: "bad-email",
          lines: [{ variantKey: "true-4oz-bar", quantity: 2 }],
        },
        actor,
      ),
    (err: unknown) => err instanceof AdminError && err.status === 400,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT on_hand FROM inventory_levels WHERE variant_key = 'true-4oz-bar'",
      )
    ).rows[0].on_hand,
    29,
  );

  // Valid customerEmail credits 2*100 + 1*50 = 250 pts atomically and replays idempotently
  const standOp = randomUUID();
  const standPayload = {
    operationId: standOp,
    locationKey: "madisonville-studio",
    channel: "farmers_market",
    saleDate: "2026-12-15",
    customerEmail: "Neighbor@Example.com",
    lines: [
      { variantKey: "true-4oz-bar", quantity: 2 },
      { variantKey: "true-1oz-wolf", quantity: 1 },
    ],
  };
  const first = await makerWrite(
    pool,
    "record_stand_sale",
    standPayload,
    actor,
  );
  assert.equal(first.replayed, false);
  const replay = await makerWrite(
    pool,
    "record_stand_sale",
    standPayload,
    actor,
  );
  assert.equal(replay.replayed, true);

  const account = (
    await pool.query(
      "SELECT customer_id, points_balance FROM customer_accounts WHERE email_normalized = 'neighbor@example.com'",
    )
  ).rows[0];
  assert.equal(account.points_balance, 250);

  // Direct stand sale helper also idempotent on same saleId
  const directClient = await pool.connect();
  try {
    await directClient.query("BEGIN");
    const saleId = (first.sale as { id: string }).id;
    const dupStand = await awardStandSaleLoyaltyPoints(directClient, {
      saleId,
      buyerEmail: "neighbor@example.com",
      lines: [{ variantKey: "true-4oz-bar", quantity: 2 }],
    });
    assert.equal(dupStand.status, "already_processed");
    await directClient.query("COMMIT");
  } finally {
    directClient.release();
  }

  // Admin adjustment adds/subtracts with idempotency and rejects below-zero balance
  const adjOp = randomUUID();
  const adj = await adjustCustomerLoyaltyPoints(pool, {
    customerId: account.customer_id,
    pointsDelta: 50,
    reason: "Farmers market punch-card migration",
    actorId: actor,
    operationId: adjOp,
  });
  assert.equal(adj.balanceAfter, 300);
  assert.equal(adj.replayed, false);
  const adjReplay = await adjustCustomerLoyaltyPoints(pool, {
    customerId: account.customer_id,
    pointsDelta: 50,
    reason: "Farmers market punch-card migration",
    actorId: actor,
    operationId: adjOp,
  });
  assert.equal(adjReplay.replayed, true);

  await assert.rejects(
    () =>
      adjustCustomerLoyaltyPoints(pool, {
        customerId: account.customer_id,
        pointsDelta: -301,
        reason: "Invalid overdraft",
        actorId: actor,
        operationId: randomUUID(),
      }),
    (err: unknown) =>
      err instanceof LoyaltyBoundaryError &&
      err.status === 409 &&
      err.code === "INSUFFICIENT_POINTS",
  );
});

test("security regression (#1/#2): unpaid reservations and $0 bearer voucher orders cannot take over another customer's /rewards account", async () => {
  await seedCatalogAndOrderFixture({ loyaltyEnabled: true });

  const victimEmail = "victim.owner@example.com";
  const victimHash = "1".repeat(64);
  const attackerHash = "9".repeat(64);
  const victimOrderId = await insertOrder({
    buyerHash: victimHash,
    state: "paid",
    totalMinor: 7200,
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await awardOrderLoyaltyPoints(client, {
      orderId: victimOrderId,
      buyerEmail: victimEmail,
      lines: [{ variantKey: "true-4oz-bar", quantity: 6 }],
      paymentChannel: "stripe",
    });
    await client.query("COMMIT");
  } finally {
    client.release();
  }

  const victimCustomerId = (
    await pool.query<{ customer_id: string }>(
      "SELECT customer_id FROM customer_accounts WHERE email_normalized = $1",
      [victimEmail],
    )
  ).rows[0]!.customer_id;

  // Victim (member) claims a voucher, leaving 600 -> 100 points
  const claimed = await claimFreeBarVoucher(pool, {
    customerId: victimCustomerId,
    operationId: randomUUID(),
  });
  assert.equal(claimed.pointsBalance, 100);

  // Attacker inserts an unpaid 'open' order AND a $0 'reward_voucher' order linked to victim's customer_id
  await insertOrder({
    buyerHash: attackerHash,
    state: "open",
    paymentChannel: "stripe",
    totalMinor: 1200,
    customerId: victimCustomerId,
  });
  await insertOrder({
    buyerHash: attackerHash,
    state: "paid",
    paymentChannel: "reward_voucher",
    totalMinor: 0,
    customerId: victimCustomerId,
  });

  // Attacker's browser must NEVER resolve to victim's customer account or steal victim's points!
  const attackerSummary = await getBuyerRewardsSummary(pool, attackerHash, {
    siteOrigin,
  });
  assert.equal(attackerSummary.enrolled, false);
  assert.equal(attackerSummary.pointsBalance, 0);
  assert.equal(attackerSummary.referralCode, null);
  assert.deepEqual(attackerSummary.activeVouchers, []);
});
