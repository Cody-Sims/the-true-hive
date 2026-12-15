import assert from "node:assert/strict";
import test, { after, afterEach, beforeEach } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  createAdminPromotion,
  getAdminPromotion,
  listAdminPromotions,
  quoteCartFromDatabase,
  updateAdminPromotion,
} from "../../src/server/commerce/promotions.ts";
import {
  applyCheckoutPayment,
  attachCheckoutSession,
  createFreeBarRedemptionOrder,
  recordOrderPickup,
  releaseExpiredCheckout,
  reserveCheckout,
} from "../../src/server/commerce/orders.ts";
import {
  OrderConflictError,
  StoreClosedError,
} from "../../src/server/commerce/rules.ts";
import { AdminError } from "../../src/server/admin/errors.ts";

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

const BUYER_HASH = createHash("sha256").update("buyer-browser-1").digest("hex");
const EMAIL_HASH = createHash("sha256")
  .update("buyer@example.test")
  .digest("hex");

async function seedCustomerAndVoucher(options: {
  code: string;
  source?: "loyalty_500" | "referral_reward";
  maxValueMinor?: number;
  expiresAt?: string | null;
  referralCode?: string;
  email?: string;
}) {
  const customerId = randomUUID();
  const voucherId = randomUUID();
  const email =
    options.email ?? `customer-${customerId.slice(0, 8)}@example.test`;
  const emailHash = createHash("sha256").update(email).digest("hex");
  const aliasHash = createHash("sha256").update(`alias:${email}`).digest("hex");
  const refCode =
    options.referralCode ??
    `HIVE-${customerId.replaceAll("-", "").slice(0, 6).toUpperCase()}`;
  await pool.query(
    `INSERT INTO customer_accounts (customer_id, email_normalized, email_hash, alias_guard_hash, referral_code)
     VALUES ($1, $2, $3, $4, $5)`,
    [customerId, email, emailHash, aliasHash, refCode],
  );
  await pool.query(
    `INSERT INTO reward_vouchers (voucher_id, code, customer_id, source, kind, max_value_minor, state, expires_at)
     VALUES ($1, $2, $3, $4, 'free_bar', $5, 'active', $6)`,
    [
      voucherId,
      options.code,
      customerId,
      options.source ?? "loyalty_500",
      options.maxValueMinor ?? 1200,
      options.expiresAt ?? null,
    ],
  );
  return { customerId, voucherId, referralCode: refCode, emailHash };
}

beforeEach(async () => {
  schema = `promotions_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString: connection,
    options: `-c search_path=${schema}`,
    max: 8,
  });
  await migrateDatabase(pool);
  await pool.query(`
    UPDATE storefront_settings SET purchases_enabled = true;
    INSERT INTO product_lines (line_key, slug, title, category, active, published)
      VALUES ('the-true-soap', 'the-true-soap', 'The True Soap', 'soap', true, true);
    INSERT INTO products (product_key, slug, title, summary, category, image_key, kind, published, line_key)
      VALUES
        ('true-soap', 'true-soap', 'The True Soap', 'Distilled water beeswax bar', 'soap', 'soap', 'active', true, 'the-true-soap'),
        ('honey-jar', 'honey-jar', 'Wildflower Honey', 'Raw local honey', 'honey', 'honey', 'active', true, NULL);
    INSERT INTO product_variants (variant_key, product_key, sku, label, price_minor, recipe_bar_equivalent)
      VALUES
        ('true-4oz', 'true-soap', 'TTS-4OZ', '4 oz Bar', 1200, 1),
        ('true-deluxe', 'true-soap', 'TTS-DLX', '6 oz Deluxe Bar', 1500, 1.5),
        ('honey-12oz', 'honey-jar', 'HNY-12', '12 oz Jar', 1100, 1);
    INSERT INTO inventory_locations (location_key, name, active, pickup_enabled)
      VALUES ('pickup', 'Madisonville Pickup', true, true);
    INSERT INTO inventory_levels (variant_key, location_key, on_hand)
      VALUES
        ('true-4oz', 'pickup', 10),
        ('true-deluxe', 'pickup', 10),
        ('honey-12oz', 'pickup', 10);
  `);
});

afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await admin.end();
});

test("admin promotion CRUD audits create/update, replays idempotently, and enforces revision and uniqueness bounds", async () => {
  const createOp = randomUUID();
  const payload = {
    operationId: createOp,
    promoKey: "first-25",
    code: "first25",
    title: "First Bar 25% Off",
    kind: "percent_off",
    percentBps: 2500,
    eligibleCategory: "soap",
    firstOrderOnly: true,
    maxRedemptions: 50,
    active: true,
  };
  const created = await createAdminPromotion(pool, payload, "operator:owner");
  assert.equal(created.replayed, false);
  assert.equal(created.promotion.code, "FIRST25");
  assert.equal(created.promotion.revision, 1);

  const replayed = await createAdminPromotion(pool, payload, "operator:owner");
  assert.equal(replayed.replayed, true);
  assert.deepEqual(replayed.promotion, created.promotion);

  // Duplicate code fails with 409
  await assert.rejects(
    createAdminPromotion(
      pool,
      { ...payload, operationId: randomUUID(), promoKey: "first-25-dup" },
      "operator:owner",
    ),
    (err: unknown) => err instanceof AdminError && err.status === 409,
  );

  // Create auto-apply 3-for-$25 bundle
  await createAdminPromotion(
    pool,
    {
      operationId: randomUUID(),
      promoKey: "bundle-3-for-25",
      code: null,
      title: "3-for-$25 Soap Bundle",
      kind: "bundle_fixed_price",
      bundleQty: 3,
      bundlePriceMinor: 2500,
      eligibleCategory: "soap",
      active: true,
    },
    "operator:owner",
  );

  const all = await listAdminPromotions(pool);
  assert.equal(all.length, 2);
  assert.equal((await getAdminPromotion(pool, "first-25"))?.code, "FIRST25");

  // Toggle active off with revision check
  const paused = await updateAdminPromotion(
    pool,
    "first-25",
    { operationId: randomUUID(), expectedRevision: 1, active: false },
    "operator:owner",
  );
  assert.equal(paused.replayed, false);
  assert.equal(paused.promotion.active, false);
  assert.equal(paused.promotion.revision, 2);

  // Stale revision fails with 409
  await assert.rejects(
    updateAdminPromotion(
      pool,
      "first-25",
      { operationId: randomUUID(), expectedRevision: 1, active: true },
      "operator:owner",
    ),
    (err: unknown) => err instanceof AdminError && err.status === 409,
  );

  const auditRows = (
    await pool.query(
      "SELECT action, resource_key FROM admin_operations ORDER BY created_at",
    )
  ).rows;
  assert.deepEqual(auditRows, [
    { action: "promotion_create", resource_key: "first-25" },
    { action: "promotion_create", resource_key: "bundle-3-for-25" },
    { action: "promotion_update", resource_key: "first-25" },
  ]);
});

test("quoteCartFromDatabase evaluates bundles, FIRST25, referrals, vouchers, and anti-stacking from PostgreSQL", async () => {
  await createAdminPromotion(
    pool,
    {
      operationId: randomUUID(),
      promoKey: "bundle-3-for-25",
      code: null,
      title: "3-for-$25 Soap Bundle",
      kind: "bundle_fixed_price",
      bundleQty: 3,
      bundlePriceMinor: 2500,
      eligibleCategory: "soap",
      active: true,
    },
    "operator:owner",
  );
  await createAdminPromotion(
    pool,
    {
      operationId: randomUUID(),
      promoKey: "first-25",
      code: "FIRST25",
      title: "First Bar 25% Off",
      kind: "percent_off",
      percentBps: 2500,
      eligibleCategory: "soap",
      firstOrderOnly: true,
      active: true,
    },
    "operator:owner",
  );
  await pool.query(
    "UPDATE growth_settings SET referrals_enabled = true WHERE id = 1",
  );
  const { referralCode } = await seedCustomerAndVoucher({
    code: "FREE-8N2P",
    referralCode: "HIVE-7K4M",
  });

  // 2 bars -> nudge
  const nudge = await quoteCartFromDatabase(pool, {
    lines: [{ variantKey: "true-4oz", quantity: 2 }],
  });
  assert.equal(nudge.subtotalMinor, 2400);
  assert.equal(nudge.discountMinor, 0);
  assert.match(nudge.bundleNudge ?? "", /3-for-\$25/);

  // 3 bars + FIRST25 + referral -> anti-stacking picks 3-for-$25 ($11 off)
  const stacked = await quoteCartFromDatabase(pool, {
    lines: [{ variantKey: "true-4oz", quantity: 3 }],
    code: "FIRST25",
    referralCode,
    customerEmailHash: EMAIL_HASH,
  });
  assert.equal(stacked.subtotalMinor, 3600);
  assert.equal(stacked.discountMinor, 1100);
  assert.equal(stacked.totalMinor, 2500);
  assert.equal(stacked.appliedKey, "bundle-3-for-25");
  assert.ok(stacked.stackingBlockedReason);

  // 1 bar + Free Bar voucher -> standalone $0 eligible
  const freeQuote = await quoteCartFromDatabase(pool, {
    lines: [{ variantKey: "true-4oz", quantity: 1 }],
    code: "FREE-8N2P",
  });
  assert.equal(freeQuote.subtotalMinor, 1200);
  assert.equal(freeQuote.discountMinor, 1200);
  assert.equal(freeQuote.totalMinor, 0);
  assert.equal(freeQuote.standaloneFreeBarEligible, true);
});

test("voucher reserves atomically on checkout, releases on expiry, and redeems + increments promotion redemptions on payment", async () => {
  await createAdminPromotion(
    pool,
    {
      operationId: randomUUID(),
      promoKey: "first-25",
      code: "FIRST25",
      title: "First Bar 25% Off",
      kind: "percent_off",
      percentBps: 2500,
      eligibleCategory: "soap",
      firstOrderOnly: true,
      maxRedemptions: 2,
      active: true,
    },
    "operator:owner",
  );
  const { voucherId } = await seedCustomerAndVoucher({
    code: "FREE-PART1",
    maxValueMinor: 1200,
  });

  // 1. Reserve partial free_bar voucher on $15 deluxe bar -> $12 off, $3 due on Stripe.
  const firstOp = randomUUID();
  const reserved = await reserveCheckout(
    pool,
    {
      operationId: firstOp,
      lines: [{ variantKey: "true-deluxe", quantity: 1 }],
      voucherCode: "FREE-PART1",
    },
    "pickup",
    BUYER_HASH,
  );
  assert.equal(reserved.subtotalMinor, 1500);
  assert.equal(reserved.discountMinor, 1200);
  assert.equal(reserved.totalMinor, 300);

  // Voucher is now reserved; a competing checkout cannot reuse it.
  const vAfterReserve = (
    await pool.query(
      "SELECT state, reserved_order_key, redeemed_order_key FROM reward_vouchers WHERE voucher_id = $1",
      [voucherId],
    )
  ).rows[0];
  assert.deepEqual(vAfterReserve, {
    state: "reserved",
    reserved_order_key: firstOp,
    redeemed_order_key: null,
  });

  await assert.rejects(
    reserveCheckout(
      pool,
      {
        operationId: randomUUID(),
        lines: [{ variantKey: "true-deluxe", quantity: 1 }],
        voucherCode: "FREE-PART1",
      },
      "pickup",
    ),
    OrderConflictError,
  );

  // Expire abandoned checkout -> voucher returns to active with reserved_order_key = NULL!
  const session1 = `cs_test_${firstOp.replaceAll("-", "")}`;
  await attachCheckoutSession(
    pool,
    firstOp,
    session1,
    reserved.checkoutExpiresAt,
  );
  assert.equal(
    await releaseExpiredCheckout(pool, {
      eventId: `evt_exp_${firstOp}`,
      orderId: firstOp,
      sessionId: session1,
    }),
    "expired",
  );
  const vAfterExpiry = (
    await pool.query(
      "SELECT state, reserved_order_key, redeemed_order_key FROM reward_vouchers WHERE voucher_id = $1",
      [voucherId],
    )
  ).rows[0];
  assert.deepEqual(vAfterExpiry, {
    state: "active",
    reserved_order_key: null,
    redeemed_order_key: null,
  });

  // 2. Re-reserve and pay -> voucher transitions reserved -> redeemed!
  const secondOp = randomUUID();
  const reReserved = await reserveCheckout(
    pool,
    {
      operationId: secondOp,
      lines: [{ variantKey: "true-deluxe", quantity: 1 }],
      voucherCode: "FREE-PART1",
    },
    "pickup",
    BUYER_HASH,
  );
  const session2 = `cs_test_${secondOp.replaceAll("-", "")}`;
  await attachCheckoutSession(
    pool,
    secondOp,
    session2,
    reReserved.checkoutExpiresAt,
  );
  assert.equal(
    await applyCheckoutPayment(pool, {
      eventId: `evt_pay_${secondOp}`,
      orderId: secondOp,
      sessionId: session2,
      paymentIntentId: `pi_${secondOp.replaceAll("-", "")}`,
      subtotalMinor: 1500,
      discountMinor: 1200,
      taxMinor: 0,
      totalMinor: 300,
      currency: "USD",
    }),
    "paid",
  );
  const vAfterPaid = (
    await pool.query(
      "SELECT state, reserved_order_key, redeemed_order_key FROM reward_vouchers WHERE voucher_id = $1",
      [voucherId],
    )
  ).rows[0];
  assert.deepEqual(vAfterPaid, {
    state: "redeemed",
    reserved_order_key: secondOp,
    redeemed_order_key: secondOp,
  });

  // 3. Promotion redemption increments promotions.redemption_count on payment.
  const promoOp = randomUUID();
  const promoRes = await reserveCheckout(
    pool,
    {
      operationId: promoOp,
      lines: [{ variantKey: "true-4oz", quantity: 1 }],
      promoCode: "FIRST25",
    },
    "pickup",
  );
  assert.equal(promoRes.subtotalMinor, 1200);
  assert.equal(promoRes.discountMinor, 300);
  assert.equal(promoRes.totalMinor, 900);
  const promoSession = `cs_test_${promoOp.replaceAll("-", "")}`;
  await attachCheckoutSession(
    pool,
    promoOp,
    promoSession,
    promoRes.checkoutExpiresAt,
  );
  assert.equal(
    await applyCheckoutPayment(pool, {
      eventId: `evt_pay_${promoOp}`,
      orderId: promoOp,
      sessionId: promoSession,
      paymentIntentId: `pi_${promoOp.replaceAll("-", "")}`,
      subtotalMinor: 1200,
      discountMinor: 300,
      taxMinor: 0,
      totalMinor: 900,
      currency: "USD",
    }),
    "paid",
  );
  assert.equal(
    (
      await pool.query(
        "SELECT redemption_count FROM promotions WHERE promo_key = 'first-25'",
      )
    ).rows[0].redemption_count,
    1,
  );
});

test("createFreeBarRedemptionOrder commits stock atomically, blocks double-spend, and tags pickup movement_type + voucher_id", async () => {
  const loyalty = await seedCustomerAndVoucher({
    code: "FREE-LOY1",
    source: "loyalty_500",
    maxValueMinor: 1200,
  });
  const referral = await seedCustomerAndVoucher({
    code: "FREE-REF1",
    source: "referral_reward",
    maxValueMinor: 1200,
  });

  // Closed store rejects redemption before touching stock or vouchers.
  await pool.query("UPDATE storefront_settings SET purchases_enabled = false");
  await assert.rejects(
    createFreeBarRedemptionOrder(pool, {
      operationId: randomUUID(),
      variantKey: "true-4oz",
      voucherCode: "FREE-LOY1",
      locationKey: "pickup",
      buyerHash: BUYER_HASH,
    }),
    StoreClosedError,
  );
  await pool.query("UPDATE storefront_settings SET purchases_enabled = true");

  // Rejects bar priced above voucher max_value_minor ($15 > $12) and non-soap items.
  await assert.rejects(
    createFreeBarRedemptionOrder(pool, {
      operationId: randomUUID(),
      variantKey: "true-deluxe",
      voucherCode: "FREE-LOY1",
      locationKey: "pickup",
      buyerHash: BUYER_HASH,
    }),
    OrderConflictError,
  );
  await assert.rejects(
    createFreeBarRedemptionOrder(pool, {
      operationId: randomUUID(),
      variantKey: "honey-12oz",
      voucherCode: "FREE-LOY1",
      locationKey: "pickup",
      buyerHash: BUYER_HASH,
    }),
    OrderConflictError,
  );

  // Concurrent redemption of the same voucher admits strictly one $0 order.
  const opA = randomUUID();
  const opB = randomUUID();
  const race = await Promise.allSettled([
    createFreeBarRedemptionOrder(pool, {
      operationId: opA,
      variantKey: "true-4oz",
      voucherCode: "FREE-LOY1",
      locationKey: "pickup",
      buyerHash: BUYER_HASH,
    }),
    createFreeBarRedemptionOrder(pool, {
      operationId: opB,
      variantKey: "true-4oz",
      voucherCode: "FREE-LOY1",
      locationKey: "pickup",
      buyerHash: BUYER_HASH,
    }),
  ]);
  const fulfilled = race.filter((r) => r.status === "fulfilled");
  const rejected = race.filter((r) => r.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  const winnerOrder = fulfilled[0]!.value.order;
  assert.equal(winnerOrder.state, "paid");
  assert.equal(winnerOrder.paymentChannel, "reward_voucher");
  assert.equal(winnerOrder.subtotalMinor, 1200);
  assert.equal(winnerOrder.discountMinor, 1200);
  assert.equal(winnerOrder.totalMinor, 0);

  // Idempotent replay with same operationId + buyerHash succeeds without reallocating stock.
  const replayed = await createFreeBarRedemptionOrder(pool, {
    operationId: winnerOrder.id,
    variantKey: "true-4oz",
    voucherCode: "FREE-LOY1",
    locationKey: "pickup",
    buyerHash: BUYER_HASH,
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.order.id, winnerOrder.id);

  // Stock committed increased by exactly 1.
  const stockAfterRedeem = (
    await pool.query(
      "SELECT on_hand, committed FROM inventory_levels WHERE variant_key = 'true-4oz' AND location_key = 'pickup'",
    )
  ).rows[0];
  assert.deepEqual(stockAfterRedeem, { on_hand: 10, committed: 1 });

  // Pickup on loyalty free bar writes movement_type = 'loyalty_redemption' and voucher_id.
  await recordOrderPickup(
    pool,
    winnerOrder.id,
    { operationId: randomUUID(), expectedRevision: winnerOrder.revision },
    "operator:owner",
  );
  const loyMovement = (
    await pool.query(
      "SELECT movement_type, voucher_id, delta FROM inventory_movements WHERE voucher_id = $1",
      [loyalty.voucherId],
    )
  ).rows[0];
  assert.deepEqual(loyMovement, {
    movement_type: "loyalty_redemption",
    voucher_id: loyalty.voucherId,
    delta: -1,
  });

  // Referral reward voucher pickup writes movement_type = 'referral_redemption' and voucher_id.
  const refOrder = (
    await createFreeBarRedemptionOrder(pool, {
      operationId: randomUUID(),
      variantKey: "true-4oz",
      voucherCode: "FREE-REF1",
      locationKey: "pickup",
      buyerHash: BUYER_HASH,
    })
  ).order;
  await recordOrderPickup(
    pool,
    refOrder.id,
    { operationId: randomUUID(), expectedRevision: refOrder.revision },
    "operator:owner",
  );
  const refMovement = (
    await pool.query(
      "SELECT movement_type, voucher_id, delta FROM inventory_movements WHERE voucher_id = $1",
      [referral.voucherId],
    )
  ).rows[0];
  assert.deepEqual(refMovement, {
    movement_type: "referral_redemption",
    voucher_id: referral.voucherId,
    delta: -1,
  });
});
