import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after, afterEach, beforeEach } from "node:test";
import { Pool, type PoolClient } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import { AdminError } from "../../src/server/admin/errors.ts";
import { computeEmailHash } from "../../src/domain/referrals.ts";
import {
  clawbackOrderReferral,
  createAdminAmbassador,
  getGrowthSettings,
  listAdminAmbassadors,
  lookupActiveReferralCode,
  settleOrderReferral,
  updateGrowthSettings,
} from "../../src/server/growth/referrals.ts";

const connectionString = process.env["TEST_DATABASE_URL"];
assert(connectionString, "Use an isolated local true_hive_test database.");
const target = new URL(connectionString);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/true_hive_test");

const operator = new Pool({ connectionString, max: 1 });
let pool: Pool;
let schema: string;

const actor = "operator:referrals-db-test";

beforeEach(async () => {
  schema = `referrals_${randomUUID().replaceAll("-", "")}`;
  await operator.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString,
    max: 1,
    options: `-c search_path=${schema}`,
  });
  await migrateDatabase(pool);
  await pool.query(
    `INSERT INTO inventory_locations (location_key, name, active, pickup_enabled)
     VALUES ('madisonville-studio', 'Madisonville Studio', true, true)`,
  );
});

afterEach(async () => {
  await pool?.end();
  await operator.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await operator.end();
});

async function inTransaction<T>(
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function seedOrder(
  options: {
    orderId?: string;
    state?: string;
    subtotalMinor?: number;
    discountMinor?: number;
    buyerHash?: string | null;
    customerId?: string | null;
    customerEmailHash?: string | null;
  } = {},
): Promise<string> {
  const orderId = options.orderId ?? randomUUID();
  const subtotal = options.subtotalMinor ?? 1200;
  const discount = options.discountMinor ?? 0;
  const total = subtotal - discount;
  const reqHash = createHash("sha256").update(orderId).digest("hex");
  await pool.query(
    `INSERT INTO orders (
       order_key, request_hash, location_key, state,
       subtotal_minor, discount_minor, tax_minor, total_minor, currency,
       buyer_hash, buyer_access_expires_at, customer_id, customer_email_hash
     ) VALUES ($1,$2,'madisonville-studio',$3,$4,$5,0,$6,'USD',$7,
       CASE WHEN $7::text IS NULL THEN NULL ELSE CURRENT_TIMESTAMP + INTERVAL '720 hours' END,
       $8,$9)`,
    [
      orderId,
      reqHash,
      options.state ?? "paid",
      subtotal,
      discount,
      total,
      options.buyerHash ?? null,
      options.customerId ?? null,
      options.customerEmailHash ?? null,
    ],
  );
  return orderId;
}

async function enableReferrals(
  overrides: Partial<{
    minQualifyingReferralMinor: number;
    maxReferralRewardsPerMonth: number;
    freeBarMaxValueMinor: number;
  }> = {},
) {
  const current = await getGrowthSettings(pool);
  return updateGrowthSettings(
    pool,
    {
      operationId: randomUUID(),
      expectedRevision: current.revision,
      referralsEnabled: true,
      ...overrides,
    },
    actor,
  );
}

test("settleOrderReferral mints single-use Free Bar Voucher on eligible paid order, binds buyer account, is idempotent, and skips when disabled or missing", async () => {
  const created = await createAdminAmbassador(
    pool,
    {
      operationId: randomUUID(),
      email: "alice@gmail.com",
      displayFirstName: "Alice",
      referralCode: "HIVE-ALICE",
    },
    actor,
  );
  assert.equal(created.created, true);
  assert.equal(created.ambassador.referralCode, "HIVE-ALICE");

  // Referrals disabled by default -> lookupActiveReferralCode returns null & settlement skips
  assert.equal(await lookupActiveReferralCode(pool, "HIVE-ALICE"), null);
  const disabledOrderId = await seedOrder({ subtotalMinor: 1200 });
  const skippedDisabled = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: disabledOrderId,
      buyerEmail: "friend1@example.com",
      buyerHash: "b".repeat(64),
      orderSubtotalMinor: 1200,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(skippedDisabled.status, "skipped");

  // Enable referrals -> lookupActiveReferralCode returns canonical code
  await enableReferrals({ freeBarMaxValueMinor: 1200 });
  assert.equal(
    await lookupActiveReferralCode(pool, "hive-alice"),
    "HIVE-ALICE",
  );
  assert.equal(await lookupActiveReferralCode(pool, "HIVE-NOPE"), null);

  // Missing referralCode -> skipped cleanly
  const noRefOrderId = await seedOrder({ subtotalMinor: 1200 });
  const skippedNoRef = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: noRefOrderId,
      buyerEmail: "friend-noref@example.com",
      orderSubtotalMinor: 1200,
      referralCode: null,
    }),
  );
  assert.equal(skippedNoRef.status, "skipped");

  // Unpaid/open order never mints a referral voucher
  const openOrderId = await seedOrder({ state: "open", subtotalMinor: 1200 });
  const skippedUnpaid = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: openOrderId,
      buyerEmail: "abandoned-cart@example.com",
      orderSubtotalMinor: 1200,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(skippedUnpaid.status, "skipped");

  // Happy path: eligible first order mints FREE-... voucher for referrer & upserts/binds buyer account
  const friendOrderId = await seedOrder({
    subtotalMinor: 1200,
    discountMinor: 300,
    buyerHash: "c".repeat(64),
  });
  const settled = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: friendOrderId,
      buyerEmail: "  Friend.One@Example.COM ",
      buyerHash: "c".repeat(64),
      orderSubtotalMinor: 1200,
      referralCode: "hive-alice",
    }),
  );
  assert.equal(settled.status, "reward_issued");
  assert.equal(settled.referrerCustomerId, created.ambassador.customerId);
  assert.match(
    settled.voucher.code,
    /^FREE-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/,
  );
  assert.equal(settled.voucher.source, "referral_reward");
  assert.equal(settled.voucher.kind, "free_bar");
  assert.equal(settled.voucher.maxValueMinor, 1200);
  assert.equal(settled.voucher.state, "active");
  assert.equal(settled.voucher.sourceOrderKey, friendOrderId);

  // Verify DB rows: buyer upserted with HIVE-... code & bound to orders.customer_id
  const orderRow = (
    await pool.query("SELECT customer_id FROM orders WHERE order_key = $1", [
      friendOrderId,
    ])
  ).rows[0];
  assert.equal(orderRow.customer_id, settled.referredCustomerId);

  const buyerRow = (
    await pool.query(
      "SELECT email_normalized, referral_code FROM customer_accounts WHERE customer_id = $1",
      [settled.referredCustomerId],
    )
  ).rows[0];
  assert.equal(buyerRow.email_normalized, "friend.one@example.com");
  assert.match(
    buyerRow.referral_code,
    /^HIVE-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/,
  );

  // Verify reward_vouchers and referral_attributions persisted
  const voucherRow = (
    await pool.query(
      "SELECT code, customer_id, source, kind, max_value_minor, state, source_order_key FROM reward_vouchers WHERE voucher_id = $1",
      [settled.voucher.voucherId],
    )
  ).rows[0];
  assert.deepEqual(voucherRow, {
    code: settled.voucher.code,
    customer_id: created.ambassador.customerId,
    source: "referral_reward",
    kind: "free_bar",
    max_value_minor: 1200,
    state: "active",
    source_order_key: friendOrderId,
  });

  // Idempotent replay returns already_processed without minting another voucher
  const replay = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: friendOrderId,
      buyerEmail: "friend.one@example.com",
      buyerHash: "c".repeat(64),
      orderSubtotalMinor: 1200,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(replay.status, "already_processed");
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT COUNT(*)::int AS c FROM reward_vouchers WHERE source_order_key = $1",
          [friendOrderId],
        )
      ).rows[0].c,
    ),
    1,
  );
});

test("settleOrderReferral enforces all anti-fraud rules: email, Gmail dot/+tag alias, same browser, repeat buyer, below minimum, and rolling 30-day cap", async () => {
  await enableReferrals({
    minQualifyingReferralMinor: 1500,
    maxReferralRewardsPerMonth: 2,
  });

  const { ambassador } = await createAdminAmbassador(
    pool,
    {
      operationId: randomUUID(),
      email: "alice@gmail.com",
      displayFirstName: "Alice",
      referralCode: "HIVE-ALICE",
    },
    actor,
  );
  const referrerBrowserHash = "a".repeat(64);
  await seedOrder({
    state: "paid",
    subtotalMinor: 2000,
    buyerHash: referrerBrowserHash,
    customerId: ambassador.customerId,
    customerEmailHash: computeEmailHash("alice@gmail.com"),
  });

  // 1. Exact self-referral email (must NOT fail self-FK CHECK constraint!)
  const selfEmailOrder = await seedOrder({ subtotalMinor: 2000 });
  const selfEmail = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: selfEmailOrder,
      buyerEmail: "ALICE@gmail.com",
      buyerHash: "1".repeat(64),
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(selfEmail.status, "rejected");
  assert.equal(selfEmail.reason, "self_referral_email");
  assert.equal(selfEmail.referralId, null);

  // 2. Gmail dot and +tag alias self-referrals -> rejected_fraud persisted, zero vouchers
  for (const aliasEmail of [
    "a.l.i.c.e@gmail.com",
    "alice+promo1@gmail.com",
    "a.l.i.c.e+test@googlemail.com",
  ]) {
    const aliasOrder = await seedOrder({ subtotalMinor: 2000 });
    const aliasRes = await inTransaction((client) =>
      settleOrderReferral(client, {
        orderId: aliasOrder,
        buyerEmail: aliasEmail,
        buyerHash: createHash("sha256").update(aliasEmail).digest("hex"),
        orderSubtotalMinor: 2000,
        referralCode: "HIVE-ALICE",
      }),
    );
    assert.equal(aliasRes.status, "rejected", aliasEmail);
    assert.equal(aliasRes.reason, "self_referral_alias", aliasEmail);
    assert(aliasRes.referralId);
    const attr = (
      await pool.query(
        "SELECT state, rejection_reason, reward_voucher_id FROM referral_attributions WHERE order_key = $1",
        [aliasOrder],
      )
    ).rows[0];
    assert.deepEqual(attr, {
      state: "rejected_fraud",
      rejection_reason: "self_referral_alias",
      reward_voucher_id: null,
    });
  }

  // 3. Same browser cookie hash -> self_referral_browser
  const sameBrowserOrder = await seedOrder({
    subtotalMinor: 2000,
    buyerHash: referrerBrowserHash,
  });
  const sameBrowser = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: sameBrowserOrder,
      buyerEmail: "totally-different@example.com",
      buyerHash: referrerBrowserHash,
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(sameBrowser.status, "rejected");
  assert.equal(sameBrowser.reason, "self_referral_browser");

  // 4. Repeat buyer (prior paid order matched via email_hash) -> not_first_order
  await seedOrder({
    state: "picked_up",
    subtotalMinor: 1200,
    customerEmailHash: computeEmailHash("repeat@example.com"),
  });
  const repeatOrder = await seedOrder({ subtotalMinor: 2000 });
  const repeat = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: repeatOrder,
      buyerEmail: "repeat@example.com",
      buyerHash: "2".repeat(64),
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(repeat.status, "rejected");
  assert.equal(repeat.reason, "not_first_order");

  // Note: an expired prior order does NOT count as a prior paid order
  await seedOrder({
    state: "expired",
    subtotalMinor: 1200,
    customerEmailHash: computeEmailHash("expired-first@example.com"),
  });
  const afterExpiredOrder = await seedOrder({ subtotalMinor: 2000 });
  const afterExpired = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: afterExpiredOrder,
      buyerEmail: "expired-first@example.com",
      buyerHash: "3".repeat(64),
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(afterExpired.status, "reward_issued");

  // 5. Below minimum spend -> below_minimum
  const smallOrder = await seedOrder({ subtotalMinor: 1200 });
  const belowMin = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: smallOrder,
      buyerEmail: "small-basket@example.com",
      buyerHash: "4".repeat(64),
      orderSubtotalMinor: 1200,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(belowMin.status, "rejected");
  assert.equal(belowMin.reason, "below_minimum");

  // 6. Monthly cap (2 rewards in last 30 days): 2nd succeeds, 3rd blocked!
  const secondOrder = await seedOrder({ subtotalMinor: 2000 });
  const secondReward = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: secondOrder,
      buyerEmail: "second-friend@example.com",
      buyerHash: "5".repeat(64),
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(secondReward.status, "reward_issued");

  const thirdOrder = await seedOrder({ subtotalMinor: 2000 });
  const capped = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: thirdOrder,
      buyerEmail: "third-friend@example.com",
      buyerHash: "6".repeat(64),
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(capped.status, "rejected");
  assert.equal(capped.reason, "monthly_cap_reached");

  // Confirm exactly 2 vouchers issued total for Alice
  assert.equal(
    Number(
      (
        await pool.query(
          "SELECT COUNT(*)::int AS c FROM reward_vouchers WHERE customer_id = $1",
          [ambassador.customerId],
        )
      ).rows[0].c,
    ),
    2,
  );

  // Rolling 30-day window: aging one reward older than 30 days frees a slot for a new friend
  await pool.query(
    `UPDATE referral_attributions
     SET created_at = CURRENT_TIMESTAMP - INTERVAL '31 days'
     WHERE order_key = $1`,
    [afterExpiredOrder],
  );
  const fourthOrder = await seedOrder({ subtotalMinor: 2000 });
  const afterWindow = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: fourthOrder,
      buyerEmail: "fourth-friend@example.com",
      buyerHash: "7".repeat(64),
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(afterWindow.status, "reward_issued");

  // Same-browser fallback: omitting buyerHash in input still checks persisted orders.buyer_hash
  const fallbackBrowserOrder = await seedOrder({
    subtotalMinor: 2000,
    buyerHash: referrerBrowserHash,
  });
  const fallbackBlocked = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: fallbackBrowserOrder,
      buyerEmail: "browser-fallback@example.com",
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-ALICE",
    }),
  );
  assert.equal(fallbackBlocked.status, "rejected");
  assert.equal(fallbackBlocked.reason, "self_referral_browser");
});

test("clawbackOrderReferral voids active or reserved referral vouchers on refund, preserves already-redeemed vouchers, and is idempotent", async () => {
  await enableReferrals();
  const { ambassador } = await createAdminAmbassador(
    pool,
    {
      operationId: randomUUID(),
      email: "bob@example.com",
      referralCode: "HIVE-BOB1",
    },
    actor,
  );

  // Case A: active voucher -> voided + attribution becomes voided_refund
  const orderA = await seedOrder({ subtotalMinor: 1200 });
  const settledA = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: orderA,
      buyerEmail: "friend-a@example.com",
      orderSubtotalMinor: 1200,
      referralCode: "HIVE-BOB1",
    }),
  );
  assert.equal(settledA.status, "reward_issued");

  const clawA = await inTransaction((client) =>
    clawbackOrderReferral(client, orderA),
  );
  assert.equal(clawA.status, "voided");
  assert.equal(clawA.voucherVoided, true);

  const voucherA = (
    await pool.query(
      "SELECT state, revision, reserved_order_key FROM reward_vouchers WHERE voucher_id = $1",
      [settledA.voucher.voucherId],
    )
  ).rows[0];
  assert.deepEqual(voucherA, {
    state: "voided",
    revision: 2,
    reserved_order_key: null,
  });
  const attrA = (
    await pool.query(
      "SELECT state FROM referral_attributions WHERE order_key = $1",
      [orderA],
    )
  ).rows[0];
  assert.equal(attrA.state, "voided_refund");

  // Idempotent replay does NOT bump voucher revision again
  const replayA = await inTransaction((client) =>
    clawbackOrderReferral(client, orderA),
  );
  assert.equal(replayA.status, "already_voided");
  assert.equal(
    (
      await pool.query(
        "SELECT revision FROM reward_vouchers WHERE voucher_id = $1",
        [settledA.voucher.voucherId],
      )
    ).rows[0].revision,
    2,
  );

  // Case B: reserved voucher -> clears reserved_order_key & transitions to voided cleanly
  const orderB = await seedOrder({ subtotalMinor: 1200 });
  const pendingCheckoutOrder = await seedOrder({
    state: "open",
    subtotalMinor: 1200,
    customerId: ambassador.customerId,
  });
  const settledB = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: orderB,
      buyerEmail: "friend-b@example.com",
      orderSubtotalMinor: 1200,
      referralCode: "HIVE-BOB1",
    }),
  );
  assert.equal(settledB.status, "reward_issued");
  await pool.query(
    "UPDATE reward_vouchers SET state = 'reserved', reserved_order_key = $2 WHERE voucher_id = $1",
    [settledB.voucher.voucherId, pendingCheckoutOrder],
  );
  const clawB = await inTransaction((client) =>
    clawbackOrderReferral(client, orderB),
  );
  assert.equal(clawB.status, "voided");
  assert.equal(clawB.voucherVoided, true);
  assert.deepEqual(
    (
      await pool.query(
        "SELECT state, reserved_order_key FROM reward_vouchers WHERE voucher_id = $1",
        [settledB.voucher.voucherId],
      )
    ).rows[0],
    { state: "voided", reserved_order_key: null },
  );

  // Case C: already-redeemed voucher stays redeemed while attribution becomes voided_refund
  const orderC = await seedOrder({ subtotalMinor: 1200 });
  const redemptionOrder = await seedOrder({
    state: "paid",
    subtotalMinor: 1200,
    customerId: ambassador.customerId,
  });
  const settledC = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: orderC,
      buyerEmail: "friend-c@example.com",
      orderSubtotalMinor: 1200,
      referralCode: "HIVE-BOB1",
    }),
  );
  assert.equal(settledC.status, "reward_issued");
  await pool.query(
    "UPDATE reward_vouchers SET state = 'redeemed', redeemed_order_key = $2 WHERE voucher_id = $1",
    [settledC.voucher.voucherId, redemptionOrder],
  );
  const clawC = await inTransaction((client) =>
    clawbackOrderReferral(client, orderC),
  );
  assert.equal(clawC.status, "voided");
  assert.equal(clawC.voucherVoided, false);
  assert.equal(
    (
      await pool.query(
        "SELECT state FROM reward_vouchers WHERE voucher_id = $1",
        [settledC.voucher.voucherId],
      )
    ).rows[0].state,
    "redeemed",
  );

  // Case D: non-referral order -> skipped
  const plainOrder = await seedOrder({ subtotalMinor: 1200 });
  const clawPlain = await inTransaction((client) =>
    clawbackOrderReferral(client, plainOrder),
  );
  assert.equal(clawPlain.status, "skipped");
});

test("admin ambassador creation/promotion, roster reporting, and growth_settings optimistic concurrency & audit log", async () => {
  // 1. Create ambassador before any online order with idempotency + audit
  const op1 = randomUUID();
  const created = await createAdminAmbassador(
    pool,
    {
      operationId: op1,
      email: "  Aunt.May@Example.COM ",
      displayFirstName: "May",
      referralCode: "HIVE-MAY1",
    },
    actor,
  );
  assert.equal(created.created, true);
  assert.equal(created.promoted, false);
  assert.equal(created.replayed, false);
  assert.equal(created.ambassador.email, "aunt.may@example.com");
  assert.equal(created.ambassador.displayFirstName, "May");
  assert.equal(created.ambassador.referralCode, "HIVE-MAY1");
  assert.equal(
    created.ambassador.cardPrintUrl,
    "/inventory/growth/cards?template=ambassador&code=HIVE-MAY1",
  );
  assert.equal(
    (
      await pool.query(
        "SELECT action FROM admin_operations WHERE operation_id = $1",
        [op1],
      )
    ).rows[0]?.action,
    "ambassador_create",
  );

  // Idempotent replay
  const replayed = await createAdminAmbassador(
    pool,
    {
      operationId: op1,
      email: "aunt.may@example.com",
      displayFirstName: "May",
      referralCode: "HIVE-MAY1",
    },
    actor,
  );
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.ambassador.customerId, created.ambassador.customerId);

  // Conflicting payload on same operationId -> 409 OPERATION_CONFLICT
  await assert.rejects(
    () =>
      createAdminAmbassador(
        pool,
        {
          operationId: op1,
          email: "other@example.com",
          referralCode: "HIVE-OTHR",
        },
        actor,
      ),
    (err: unknown) =>
      err instanceof AdminError &&
      err.status === 409 &&
      err.code === "OPERATION_CONFLICT",
  );

  // Duplicate custom referral code -> 409 DUPLICATE_REFERRAL_CODE
  await assert.rejects(
    () =>
      createAdminAmbassador(
        pool,
        {
          operationId: randomUUID(),
          email: "someoneelse@example.com",
          referralCode: "HIVE-MAY1",
        },
        actor,
      ),
    (err: unknown) =>
      err instanceof AdminError &&
      err.status === 409 &&
      err.code === "DUPLICATE_REFERRAL_CODE",
  );

  // 2. Promote an existing non-ambassador customer while preserving points_balance
  const existingCustomerId = randomUUID();
  await pool.query(
    `INSERT INTO customer_accounts (
       customer_id, email_normalized, email_hash, alias_guard_hash,
       display_first_name, referral_code, is_ambassador, points_balance
     ) VALUES ($1, 'regular@example.com', $2, $2, 'Reg', 'HIVE-REG1', false, 250)`,
    [existingCustomerId, computeEmailHash("regular@example.com")],
  );
  const promoted = await createAdminAmbassador(
    pool,
    {
      operationId: randomUUID(),
      email: "regular@example.com",
      displayFirstName: "Reggie",
    },
    actor,
  );
  assert.equal(promoted.created, false);
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.ambassador.customerId, existingCustomerId);
  assert.equal(promoted.ambassador.isAmbassador, true);
  assert.equal(promoted.ambassador.pointsBalance, 250);
  assert.equal(promoted.ambassador.displayFirstName, "Reggie");
  assert.equal(promoted.ambassador.referralCode, "HIVE-REG1");

  // 3. Update growth_settings with optimistic concurrency & audit
  const initialSettings = await getGrowthSettings(pool);
  assert.equal(initialSettings.revision, 1);
  assert.equal(initialSettings.referralsEnabled, false);

  const settingsOp = randomUUID();
  const updated = await updateGrowthSettings(
    pool,
    {
      operationId: settingsOp,
      expectedRevision: 1,
      referralsEnabled: true,
      referredDiscountBps: 2000,
      minQualifyingReferralMinor: 1500,
      maxReferralRewardsPerMonth: 15,
      freeBarMaxValueMinor: 1400,
      loyaltyEnabled: true,
    },
    actor,
  );
  assert.equal(updated.replayed, false);
  assert.equal(updated.settings.revision, 2);
  assert.equal(updated.settings.referralsEnabled, true);
  assert.equal(updated.settings.referredDiscountBps, 2000);
  assert.equal(updated.settings.minQualifyingReferralMinor, 1500);
  assert.equal(updated.settings.maxReferralRewardsPerMonth, 15);
  assert.equal(updated.settings.freeBarMaxValueMinor, 1400);
  assert.equal(updated.settings.loyaltyEnabled, true);
  assert.equal(
    (
      await pool.query(
        "SELECT action FROM admin_operations WHERE operation_id = $1",
        [settingsOp],
      )
    ).rows[0]?.action,
    "growth_settings_update",
  );

  // Idempotent replay
  const settingsReplay = await updateGrowthSettings(
    pool,
    {
      operationId: settingsOp,
      expectedRevision: 1,
      referralsEnabled: true,
      referredDiscountBps: 2000,
      minQualifyingReferralMinor: 1500,
      maxReferralRewardsPerMonth: 15,
      freeBarMaxValueMinor: 1400,
      loyaltyEnabled: true,
    },
    actor,
  );
  assert.equal(settingsReplay.replayed, true);
  assert.equal(settingsReplay.settings.revision, 2);

  // Stale expectedRevision -> 409 REVISION_CONFLICT
  await assert.rejects(
    () =>
      updateGrowthSettings(
        pool,
        {
          operationId: randomUUID(),
          expectedRevision: 1,
          referralsEnabled: false,
        },
        actor,
      ),
    (err: unknown) =>
      err instanceof AdminError &&
      err.status === 409 &&
      err.code === "REVISION_CONFLICT",
  );

  // 4. Roster accurately reflects settled referral counts, issued free bars, cardPrintUrl, and current growth_settings
  const orderForMay = await seedOrder({ subtotalMinor: 2000 });
  const settledForMay = await inTransaction((client) =>
    settleOrderReferral(client, {
      orderId: orderForMay,
      buyerEmail: "neighbor@example.com",
      orderSubtotalMinor: 2000,
      referralCode: "HIVE-MAY1",
    }),
  );
  assert.equal(settledForMay.status, "reward_issued");

  const roster = await listAdminAmbassadors(pool);
  assert.equal(roster.total, 2);
  assert.equal(roster.settings.revision, 2);
  assert.equal(roster.settings.referralsEnabled, true);
  const mayRow = roster.ambassadors.find((a) => a.referralCode === "HIVE-MAY1");
  assert(mayRow);
  assert.equal(mayRow.referralCount, 1);
  assert.equal(mayRow.issuedFreeBars, 1);
  assert.equal(mayRow.activeFreeBarVouchers, 1);
  assert.equal(
    mayRow.cardPrintUrl,
    "/inventory/growth/cards?template=ambassador&code=HIVE-MAY1",
  );

  // 5. CSPRNG referral code & free bar voucher code collision retries succeed cleanly
  const firstBytes = new Uint8Array([0, 0, 0, 0]);
  const secondBytes = new Uint8Array([1, 2, 3, 4]);
  const a1 = await createAdminAmbassador(
    pool,
    { operationId: randomUUID(), email: "rng1@example.com" },
    actor,
    { randomBytesFn: () => firstBytes },
  );
  assert.equal(a1.ambassador.referralCode, "HIVE-2222");

  let rngCalls = 0;
  const a2 = await createAdminAmbassador(
    pool,
    { operationId: randomUUID(), email: "rng2@example.com" },
    actor,
    {
      randomBytesFn: () => {
        rngCalls++;
        return rngCalls === 1 ? firstBytes : secondBytes;
      },
    },
  );
  assert.equal(a2.ambassador.referralCode, "HIVE-3456");
  assert.equal(rngCalls, 2);
});
