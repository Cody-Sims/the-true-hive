import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after, afterEach, beforeEach } from "node:test";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  computeAliasGuardHash,
  computeEmailHash,
} from "../../src/domain/referrals.ts";
import {
  DEFAULT_ESTIMATED_BAR_COGS_MINOR,
  MAX_CUSTOMER_QUERY_LENGTH,
  getGrowthAnalytics,
} from "../../src/server/growth/analytics.ts";
import { getSamplesWorkspace } from "../../src/server/growth/sampling.ts";

const connectionString = process.env["TEST_DATABASE_URL"];
assert(connectionString, "Use an isolated local true_hive_test database.");
const target = new URL(connectionString);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/true_hive_test");

const operator = new Pool({ connectionString, max: 1 });
let pool: Pool;
let schema: string;

const actor = "operator:growth-analytics-db-test";
const NOW = new Date("2026-12-15T12:00:00.000Z");

function daysBefore(days: number): Date {
  return new Date(NOW.getTime() - days * 86_400_000);
}

beforeEach(async () => {
  schema = `growth_analytics_${randomUUID().replaceAll("-", "")}`;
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

async function seedCustomer(options: {
  email: string;
  referralCode: string;
  displayFirstName?: string | null;
  isAmbassador?: boolean;
  pointsBalance?: number;
  createdAt?: Date;
}) {
  const customerId = randomUUID();
  const normalized = options.email.trim().toLowerCase();
  const emailHash = computeEmailHash(normalized);
  const aliasHash = computeAliasGuardHash(normalized);
  await pool.query(
    `INSERT INTO customer_accounts (
       customer_id, email_normalized, email_hash, alias_guard_hash,
       display_first_name, referral_code, is_ambassador, points_balance, created_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      customerId,
      normalized,
      emailHash,
      aliasHash,
      options.displayFirstName ?? null,
      options.referralCode,
      options.isAmbassador ?? false,
      options.pointsBalance ?? 0,
      options.createdAt ?? NOW,
    ],
  );
  return { customerId, email: normalized, emailHash };
}

async function seedOrder(options: {
  customerId?: string | null;
  customerEmailHash?: string | null;
  state?: string;
  paymentChannel?: "stripe" | "reward_voucher";
  subtotalMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  refundedMinor?: number;
  paidAt?: Date | null;
  createdAt?: Date;
  variantKey?: string;
  lineQuantity?: number;
}) {
  const orderKey = randomUUID();
  const paymentChannel = options.paymentChannel ?? "stripe";
  const subtotal = options.subtotalMinor ?? 1200;
  const discount =
    paymentChannel === "reward_voucher"
      ? subtotal
      : (options.discountMinor ?? 0);
  const tax = paymentChannel === "reward_voucher" ? 0 : (options.taxMinor ?? 0);
  const total =
    paymentChannel === "reward_voucher" ? 0 : subtotal - discount + tax;
  const refunded = options.refundedMinor ?? 0;
  const createdAt = options.createdAt ?? NOW;
  const paidAt = options.paidAt === undefined ? createdAt : options.paidAt;
  const requestHash = createHash("sha256").update(orderKey).digest("hex");

  await pool.query(
    `INSERT INTO orders (
       order_key, request_hash, location_key, state,
       subtotal_minor, discount_minor, tax_minor, refunded_minor, total_minor,
       currency, payment_channel, customer_id, customer_email_hash,
       created_at, paid_at
     ) VALUES ($1,$2,'madisonville-studio',$3,$4,$5,$6,$7,$8,'USD',$9,$10,$11,$12,$13)`,
    [
      orderKey,
      requestHash,
      options.state ?? "paid",
      subtotal,
      discount,
      tax,
      refunded,
      total,
      paymentChannel,
      options.customerId ?? null,
      options.customerEmailHash ?? null,
      createdAt,
      paidAt,
    ],
  );

  if (options.variantKey) {
    await pool.query(
      `INSERT INTO order_lines (order_key, variant_key, quantity, price_minor, title, label)
       VALUES ($1, $2, $3, 1200, 'Soap', '4 oz Bar')`,
      [orderKey, options.variantKey, options.lineQuantity ?? 1],
    );
  }
  return orderKey;
}

test("empty database returns truthful null rates (never NaN or fake 0%) and seeded growth_settings", async () => {
  const analytics = await getGrowthAnalytics(pool, { now: NOW });

  assert.equal(analytics.sampling.samplesDistributedBars, 0);
  assert.equal(analytics.sampling.sampleDistributionsCount, 0);
  assert.equal(analytics.sampling.feedbackSubmissionsCount, 0);
  assert.equal(analytics.sampling.verifiedSampleFeedbackCount, 0);
  assert.equal(analytics.sampling.sampleFeedbackConversionRate, null);
  assert.equal(analytics.sampling.totalEstimatedSampleCogsMinor, 0);
  assert.equal(analytics.sampling.averageSampleUnitCogsMinor, null);
  assert.deepEqual(analytics.sampling.longevity, {
    byWashMethod: [],
    byProduct: [],
    byCureAge: [],
  });

  assert.equal(analytics.referrals.activeAmbassadorsCount, 0);
  assert.equal(analytics.referrals.qualifiedReferralsCount, 0);
  assert.equal(analytics.referrals.rewardsIssuedCount, 0);
  assert.equal(analytics.referrals.voidedRefundCount, 0);
  assert.equal(analytics.referrals.rejectedFraudCount, 0);
  assert.equal(analytics.referrals.referredFirstOrderRevenueMinor, 0);
  assert.equal(analytics.referrals.redeemedReferralBarsCount, 0);
  assert.equal(
    analytics.referrals.assumedBarCogsMinor,
    DEFAULT_ESTIMATED_BAR_COGS_MINOR,
  );
  assert.equal(analytics.referrals.barCogsSource, "default_estimate");
  assert.equal(analytics.referrals.estimatedNetCogsCacMinor, null);
  assert.equal(analytics.referrals.estimatedPromoCacMinor, null);
  assert.deepEqual(analytics.referrals.topAmbassadors, []);

  assert.equal(analytics.retention.cohort30Eligible, 0);
  assert.equal(analytics.retention.cohort30Retained, 0);
  assert.equal(analytics.retention.retention30Rate, null);
  assert.equal(analytics.retention.cohort60Eligible, 0);
  assert.equal(analytics.retention.cohort60Retained, 0);
  assert.equal(analytics.retention.retention60Rate, null);

  assert.equal(analytics.loyalty.enrolledCustomersCount, 0);
  assert.equal(analytics.loyalty.totalPointsIssued, 0);
  assert.equal(analytics.loyalty.totalPointsRedeemed, 0);
  assert.equal(analytics.loyalty.activePointsLiability, 0);
  assert.equal(analytics.loyalty.activeFreeBarVouchersCount, 0);
  assert.equal(analytics.loyalty.redeemedFreeBarVouchersCount, 0);
  assert.equal(analytics.loyalty.averagePointsBalance, null);

  assert.deepEqual(analytics.customerLookup, {
    query: null,
    truncated: false,
    results: [],
  });
  assert.equal(analytics.settings.revision, 1);
  assert.equal(analytics.settings.pointsForFreeBar, 500);
});

test("30-day & 60-day retention cohorts count BOTH repeat buyers AND qualified/reward_issued referral generators without double-counting", async () => {
  // 1. Repeat buyer within 30d (first order -70d, second order -50d -> +20d)
  const repeatBuyer = await seedCustomer({
    email: "repeat@example.com",
    referralCode: "HIVE-REP1",
    createdAt: daysBefore(70),
  });
  await seedOrder({
    customerId: repeatBuyer.customerId,
    state: "picked_up",
    paidAt: daysBefore(70),
    createdAt: daysBefore(70),
  });
  await seedOrder({
    customerId: repeatBuyer.customerId,
    state: "paid",
    paidAt: daysBefore(50),
    createdAt: daysBefore(50),
  });

  // 2. Referral-only retained buyer within 30d (first order -70d, reward_issued referral at -55d -> +15d)
  const referralBuyer30 = await seedCustomer({
    email: "ref30@example.com",
    referralCode: "HIVE-RF30",
    createdAt: daysBefore(70),
  });
  await seedOrder({
    customerId: referralBuyer30.customerId,
    state: "partially_refunded",
    refundedMinor: 200,
    paidAt: daysBefore(70),
    createdAt: daysBefore(70),
  });
  const referredFriendA = await seedCustomer({
    email: "frienda@example.com",
    referralCode: "HIVE-FRNA",
    createdAt: daysBefore(55),
  });
  const friendAOrder = await seedOrder({
    customerId: referredFriendA.customerId,
    state: "paid",
    paidAt: daysBefore(55),
    createdAt: daysBefore(55),
  });
  const voucherA = randomUUID();
  await pool.query(
    `INSERT INTO reward_vouchers (voucher_id, code, customer_id, source, kind, max_value_minor, state, source_order_key, created_at)
     VALUES ($1, 'FREE-VCHA', $2, 'referral_reward', 'free_bar', 1200, 'active', $3, $4)`,
    [voucherA, referralBuyer30.customerId, friendAOrder, daysBefore(55)],
  );
  await pool.query(
    `INSERT INTO referral_attributions (referral_id, referrer_customer_id, referred_customer_id, order_key, referral_code, state, reward_voucher_id, created_at)
     VALUES ($1, $2, $3, $4, 'HIVE-RF30', 'reward_issued', $5, $6)`,
    [
      randomUUID(),
      referralBuyer30.customerId,
      referredFriendA.customerId,
      friendAOrder,
      voucherA,
      daysBefore(55),
    ],
  );

  // 3. Late referral generator at day +45 (first order -70d, qualified referral at -25d -> retained in 60d ONLY, not 30d!)
  const referralBuyer60 = await seedCustomer({
    email: "ref60@example.com",
    referralCode: "HIVE-RF60",
    createdAt: daysBefore(70),
  });
  await seedOrder({
    customerId: referralBuyer60.customerId,
    state: "paid",
    paidAt: daysBefore(70),
    createdAt: daysBefore(70),
  });
  const referredFriendB = await seedCustomer({
    email: "friendb@example.com",
    referralCode: "HIVE-FRNB",
    createdAt: daysBefore(25),
  });
  const friendBOrder = await seedOrder({
    customerId: referredFriendB.customerId,
    state: "paid",
    paidAt: daysBefore(25),
    createdAt: daysBefore(25),
  });
  await pool.query(
    `INSERT INTO referral_attributions (referral_id, referrer_customer_id, referred_customer_id, order_key, referral_code, state, created_at)
     VALUES ($1, $2, $3, $4, 'HIVE-RF60', 'qualified', $5)`,
    [
      randomUUID(),
      referralBuyer60.customerId,
      referredFriendB.customerId,
      friendBOrder,
      daysBefore(25),
    ],
  );

  // 4. Non-retained buyer (first order -70d, only voided/fraud referrals and refunded/open orders)
  const churnedBuyer = await seedCustomer({
    email: "churned@example.com",
    referralCode: "HIVE-CHRN",
    createdAt: daysBefore(70),
  });
  await seedOrder({
    customerId: churnedBuyer.customerId,
    state: "paid",
    paidAt: daysBefore(70),
    createdAt: daysBefore(70),
  });
  await seedOrder({
    customerId: churnedBuyer.customerId,
    state: "refunded",
    paidAt: daysBefore(55),
    createdAt: daysBefore(55),
  });
  await seedOrder({
    customerId: churnedBuyer.customerId,
    state: "open",
    paidAt: null,
    createdAt: daysBefore(52),
  });
  const fraudFriend = await seedCustomer({
    email: "fraudfriend@example.com",
    referralCode: "HIVE-FRDF",
    createdAt: daysBefore(60),
  });
  const fraudOrder = await seedOrder({
    customerId: fraudFriend.customerId,
    state: "refunded",
    paidAt: daysBefore(60),
    createdAt: daysBefore(60),
  });
  await pool.query(
    `INSERT INTO referral_attributions (referral_id, referrer_customer_id, referred_customer_id, order_key, referral_code, state, rejection_reason, created_at)
     VALUES ($1, $2, $3, $4, 'HIVE-CHRN', 'voided_refund', NULL, $5)`,
    [
      randomUUID(),
      churnedBuyer.customerId,
      fraudFriend.customerId,
      fraudOrder,
      daysBefore(60),
    ],
  );

  // 5. 30d-only eligible buyer (-40d) who had BOTH a repeat order (via customer_email_hash only!) AND a qualified referral -> counted ONCE!
  const powerBuyer = await seedCustomer({
    email: "power@example.com",
    referralCode: "HIVE-PWR1",
    createdAt: daysBefore(40),
  });
  await seedOrder({
    customerId: powerBuyer.customerId,
    state: "paid",
    paidAt: daysBefore(40),
    createdAt: daysBefore(40),
  });
  await seedOrder({
    customerId: null,
    customerEmailHash: powerBuyer.emailHash,
    state: "paid",
    paidAt: daysBefore(25),
    createdAt: daysBefore(25),
  });
  const friendC = await seedCustomer({
    email: "friendc@example.com",
    referralCode: "HIVE-FRNC",
    createdAt: daysBefore(20),
  });
  const friendCOrder = await seedOrder({
    customerId: friendC.customerId,
    state: "paid",
    paidAt: daysBefore(20),
    createdAt: daysBefore(20),
  });
  await pool.query(
    `INSERT INTO referral_attributions (referral_id, referrer_customer_id, referred_customer_id, order_key, referral_code, state, created_at)
     VALUES ($1, $2, $3, $4, 'HIVE-PWR1', 'qualified', $5)`,
    [
      randomUUID(),
      powerBuyer.customerId,
      friendC.customerId,
      friendCOrder,
      daysBefore(20),
    ],
  );

  // 6. Too-recent buyer (-10d) with a repeat order (-2d) -> excluded from both 30d & 60d denominators
  const recentBuyer = await seedCustomer({
    email: "recent@example.com",
    referralCode: "HIVE-NEW1",
    createdAt: daysBefore(10),
  });
  await seedOrder({
    customerId: recentBuyer.customerId,
    state: "paid",
    paidAt: daysBefore(10),
    createdAt: daysBefore(10),
  });
  await seedOrder({
    customerId: recentBuyer.customerId,
    state: "paid",
    paidAt: daysBefore(2),
    createdAt: daysBefore(2),
  });

  // 7. Standalone $0 reward_voucher-only customer (-80d) -> NOT a paid buyer
  const compOnly = await seedCustomer({
    email: "componly@example.com",
    referralCode: "HIVE-COMP",
    createdAt: daysBefore(80),
  });
  await seedOrder({
    customerId: compOnly.customerId,
    state: "picked_up",
    paymentChannel: "reward_voucher",
    subtotalMinor: 1200,
    paidAt: daysBefore(80),
    createdAt: daysBefore(80),
  });

  const analytics = await getGrowthAnalytics(pool, { now: NOW });

  // Note: referredFriendA also had a first paid order at -55d (eligible for 30d, NOT eligible for 60d, not retained)!
  // So 30d eligible = repeatBuyer (-70), referralBuyer30 (-70), referralBuyer60 (-70), churnedBuyer (-70), referredFriendA (-55), powerBuyer (-40) => 6 eligible!
  // 30d retained = repeatBuyer, referralBuyer30, powerBuyer => 3 retained => 0.5!
  // 60d eligible = repeatBuyer (-70), referralBuyer30 (-70), referralBuyer60 (-70), churnedBuyer (-70) => 4 eligible!
  // 60d retained = repeatBuyer, referralBuyer30, referralBuyer60 => 3 retained => 0.75!
  assert.equal(analytics.retention.cohort30Eligible, 6);
  assert.equal(analytics.retention.cohort30Retained, 3);
  assert.equal(analytics.retention.cohort30RepeatBuyers, 2);
  assert.equal(analytics.retention.cohort30ReferralGenerators, 2);
  assert.equal(analytics.retention.retention30Rate, 0.5);

  assert.equal(analytics.retention.cohort60Eligible, 4);
  assert.equal(analytics.retention.cohort60Retained, 3);
  assert.equal(analytics.retention.cohort60RepeatBuyers, 1);
  assert.equal(analytics.retention.cohort60ReferralGenerators, 2);
  assert.equal(analytics.retention.retention60Rate, 0.75);
});

test("sampling analytics computes COGS, verified conversion rate, and median/mean longevity by wash method, product, and batch cure weeks", async () => {
  const batch2w = randomUUID();
  const batch5w = randomUUID();
  const batch9w = randomUUID();

  await pool.query(`
    INSERT INTO products (product_key, slug, title, summary, category, image_key, kind, published)
    VALUES
      ('true-vanilla', 'true-vanilla', 'The True Soap — Vanilla & Tonka', 'Vanilla bar', 'soap', 'soap', 'active', true),
      ('true-mint', 'true-mint', 'The True Soap — Peppermint', 'Mint bar', 'soap', 'soap', 'active', true),
      ('coco-teawood', 'coco-teawood', 'Coconut Milk Delight', 'Teawood bar', 'soap', 'soap', 'active', true);

    INSERT INTO product_variants (variant_key, product_key, sku, label, price_minor, active)
    VALUES
      ('true-vanilla-4oz', 'true-vanilla', 'TH-TV-4OZ', '4 oz Bar', 1200, true),
      ('true-mint-4oz', 'true-mint', 'TH-TM-4OZ', '4 oz Bar', 1200, true),
      ('coco-teawood-4oz', 'coco-teawood', 'TH-CT-4OZ', '4 oz Bar', 1200, true);
  `);

  const sampleTime = daysBefore(10);
  await pool.query(
    `INSERT INTO production_batches (
       batch_id, operation_id, batch_code, product_key, location_key,
       loaves, total_units, recipe_revision, recipe_snapshot,
       curing_status, released_units, actor_id, created_at
     ) VALUES
       ($1, $4, 'B-2W', 'true-vanilla', 'madisonville-studio', 1, 10, 1, '{}', 'immediate', 10, $7, $8),
       ($2, $5, 'B-5W', 'true-mint', 'madisonville-studio', 1, 10, 1, '{}', 'immediate', 10, $7, $9),
       ($3, $6, 'B-9W', 'coco-teawood', 'madisonville-studio', 1, 10, 1, '{}', 'immediate', 10, $7, $10)`,
    [
      batch2w,
      batch5w,
      batch9w,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      actor,
      new Date(sampleTime.getTime() - 14 * 86_400_000), // 2w cure -> 0-3w
      new Date(sampleTime.getTime() - 35 * 86_400_000), // 5w cure -> 4-5w
      new Date(sampleTime.getTime() - 63 * 86_400_000), // 9w cure -> 8+w
    ],
  );

  // 4 sample distributions totaling 6 bars:
  // s1: qty 2, unit_cogs 400 -> 800
  // s2: qty 1, unit_cogs 500 -> 500
  // s3: qty 2, unit_cogs 450 -> 900
  // s4: qty 1, unit_cogs NULL -> 0 (unresponded sample drop)
  // Total COGS = 2200; weighted avg COGS across 5 priced bars = 2200 / 5 = 440
  const s1 = randomUUID();
  const s2 = randomUUID();
  const s3 = randomUUID();
  const s4 = randomUUID();
  await pool.query(
    `INSERT INTO sample_distributions (
       sample_id, sample_code, variant_key, location_key, batch_id,
       quantity, unit_cogs_minor, actor_key, operation_id, created_at
     ) VALUES
       ($1, 'SMP-AAAA', 'true-vanilla-4oz', 'madisonville-studio', $5, 2, 400, $8, $9, $13),
       ($2, 'SMP-BBBB', 'true-mint-4oz', 'madisonville-studio', $6, 1, 500, $8, $10, $13),
       ($3, 'SMP-CCCC', 'coco-teawood-4oz', 'madisonville-studio', $7, 2, 450, $8, $11, $13),
       ($4, 'SMP-DDDD', 'coco-teawood-4oz', 'madisonville-studio', NULL, 1, NULL, $8, $12, $13)`,
    [
      s1,
      s2,
      s3,
      s4,
      batch2w,
      batch5w,
      batch9w,
      actor,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      sampleTime,
    ],
  );

  // 3 verified sample feedbacks + 1 unlinked direct feedback
  await pool.query(
    `INSERT INTO sample_feedback (
       feedback_id, sample_id, product_key, variant_key, wash_method,
       days_lasted, washes_lasted, storage_method,
       comfort_score, lather_score, scent_score, overall_score,
       would_buy, received_free_sample, public_quote_consent, created_at
     ) VALUES
       ($1, $5, 'true-vanilla', 'true-vanilla-4oz', 'direct_skin', 20, 24, 'draining_dish', 8, 8, 8, 8, 'yes', true, false, $8),
       ($2, $6, 'true-mint', 'true-mint-4oz', 'direct_skin', 30, 36, 'draining_dish', 9, 9, 9, 9, 'yes', true, false, $8),
       ($3, $7, 'coco-teawood', 'coco-teawood-4oz', 'washcloth_rag', 40, 48, 'draining_dish', 10, 9, 9, 10, 'yes', true, true, $8),
       ($4, NULL, 'coco-teawood', 'coco-teawood-4oz', 'washcloth_rag', 16, 20, 'wet_ledge', 7, 7, 7, 7, 'maybe', false, false, $8)`,
    [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      s1,
      s2,
      s3,
      daysBefore(2),
    ],
  );

  const analytics = await getGrowthAnalytics(pool, { now: NOW });

  assert.equal(analytics.sampling.samplesDistributedBars, 6);
  assert.equal(analytics.sampling.sampleDistributionsCount, 4);
  assert.equal(analytics.sampling.feedbackSubmissionsCount, 4);
  assert.equal(analytics.sampling.verifiedSampleFeedbackCount, 3);
  assert.equal(analytics.sampling.sampleFeedbackConversionRate, 0.75);
  assert.equal(analytics.sampling.totalEstimatedSampleCogsMinor, 2200);
  assert.equal(analytics.sampling.averageSampleUnitCogsMinor, 440);

  // Wash method buckets
  assert.deepEqual(analytics.sampling.longevity.byWashMethod, [
    {
      groupKey: "direct_skin",
      count: 2,
      medianDaysLasted: 25,
      meanDaysLasted: 25,
      medianWashesLasted: 30,
      meanWashesLasted: 30,
      meanOverallScore: 8.5,
    },
    {
      groupKey: "washcloth_rag",
      count: 2,
      medianDaysLasted: 28,
      meanDaysLasted: 28,
      medianWashesLasted: 34,
      meanWashesLasted: 34,
      meanOverallScore: 8.5,
    },
  ]);

  // Cure age buckets joined via sample_distributions.batch_id -> production_batches
  assert.deepEqual(
    analytics.sampling.longevity.byCureAge.map((b) => ({
      groupKey: b.groupKey,
      count: b.count,
      medianDaysLasted: b.medianDaysLasted,
    })),
    [
      { groupKey: "0-3w", count: 1, medianDaysLasted: 20 },
      { groupKey: "4-5w", count: 1, medianDaysLasted: 30 },
      { groupKey: "8+w", count: 1, medianDaysLasted: 40 },
      { groupKey: "unknown", count: 1, medianDaysLasted: 16 },
    ],
  );
});

test("both Studio views compare exact bars under the same wash method without mixing unknown formats", async () => {
  await pool.query(`
    INSERT INTO products (product_key, slug, title, summary, category, image_key, kind, published)
    VALUES ('lavender', 'lavender', 'Lavender Soap', 'Bar', 'soap', 'soap', 'active', true),
           ('rosemary', 'rosemary', 'Rosemary Soap', 'Bar', 'soap', 'soap', 'active', true);

    INSERT INTO product_variants (variant_key, product_key, sku, label, price_minor, active, scent)
    VALUES ('lav-small', 'lavender', 'LAV-S', '2 oz', 800, true, 'Lavender'),
           ('lav-large', 'lavender', 'LAV-L', '4 oz', 1200, true, 'Lavender'),
           ('lav-mint', 'lavender', 'LAV-M', '4 oz', 1200, true, 'Mint'),
           ('ros-large', 'rosemary', 'ROS-L', '4 oz', 1200, true, NULL);

    INSERT INTO sample_feedback (
       feedback_id, product_key, variant_key, wash_method, days_lasted, washes_lasted,
       storage_method, comfort_score, lather_score, scent_score, overall_score, would_buy
     ) VALUES
       (gen_random_uuid(), 'lavender', 'lav-small', 'direct_skin', 7, 8, 'draining_dish', 4, 7, 3, 5, 'no'),
       (gen_random_uuid(), 'lavender', 'lav-small', 'direct_skin', 9, 12, 'draining_dish', 8, 9, 5, 9, 'yes'),
       (gen_random_uuid(), 'lavender', 'lav-small', 'hand_wash', 18, 30, 'sink_edge', 5, 5, 5, 5, 'maybe'),
       (gen_random_uuid(), 'lavender', 'lav-large', 'direct_skin', 12, 14, 'draining_dish', 6, 6, 6, 6, 'yes'),
       (gen_random_uuid(), 'lavender', 'lav-mint', 'direct_skin', 10, 11, 'draining_dish', 5, 6, 7, 8, 'yes'),
       (gen_random_uuid(), 'lavender', NULL, 'direct_skin', 24, 50, 'wet_ledge', 7, 7, 7, 7, 'maybe'),
       (gen_random_uuid(), 'rosemary', 'ros-large', 'direct_skin', 13, 16, 'wet_ledge', 8, 8, 8, 8, 'yes');
  `);

  const { sampling } = await getGrowthAnalytics(pool, { now: NOW });
  const workspace = await getSamplesWorkspace(pool);
  assert.deepEqual(workspace.longevity.byProduct, sampling.longevity.byProduct);
  assert.deepEqual(
    sampling.longevity.byProduct.map(
      ({
        groupKey,
        count,
        medianWashesLasted,
        meanComfortScore,
        meanLatherScore,
        meanScentScore,
      }) => [
        groupKey,
        count,
        medianWashesLasted,
        meanComfortScore,
        meanLatherScore,
        meanScentScore,
      ],
    ),
    [
      [
        "Lavender Soap · Scent and format not specified · Direct on skin",
        1,
        50,
        7,
        7,
        7,
      ],
      ["Lavender Soap · Lavender · 2 oz · Direct on skin", 2, 10, 6, 8, 4],
      ["Lavender Soap · Lavender · 2 oz · Hand wash", 1, 30, 5, 5, 5],
      ["Lavender Soap · Lavender · 4 oz · Direct on skin", 1, 14, 6, 6, 6],
      ["Lavender Soap · Mint · 4 oz · Direct on skin", 1, 11, 5, 6, 7],
      ["Rosemary Soap · 4 oz · Direct on skin", 1, 16, 8, 8, 8],
    ],
  );
});

test("referral funnel, net COGS CAC, loyalty velocity, and masked bounded customer lookup compute accurately", async () => {
  await pool.query(`
    INSERT INTO products (product_key, slug, title, summary, category, image_key, kind, published)
    VALUES ('true-soap', 'true-soap', 'The True Soap', 'Flagship', 'soap', 'soap', 'active', true);
    INSERT INTO product_variants (variant_key, product_key, sku, label, price_minor, active)
    VALUES ('true-4oz', 'true-soap', 'TH-TRUE-4OZ', '4 oz Bar', 1200, true);
  `);

  // Seed sample distribution with explicit unit_cogs_minor = 500 ($5/bar) so referral CAC uses real sample COGS
  await pool.query(
    `INSERT INTO sample_distributions (
       sample_id, sample_code, variant_key, location_key,
       quantity, unit_cogs_minor, actor_key, operation_id, created_at
     ) VALUES ($1, 'SMP-COGS', 'true-4oz', 'madisonville-studio', 2, 500, $2, $3, $4)`,
    [randomUUID(), actor, randomUUID(), daysBefore(5)],
  );

  const ambAlice = await seedCustomer({
    email: "alice.maker@example.com",
    referralCode: "HIVE-ALICE",
    displayFirstName: "Alice",
    isAmbassador: true,
    pointsBalance: 350,
    createdAt: daysBefore(30),
  });
  const ambBob = await seedCustomer({
    email: "bob_percent%test@example.com",
    referralCode: "HIVE-BOB2",
    displayFirstName: null,
    isAmbassador: true,
    pointsBalance: 150,
    createdAt: daysBefore(25),
  });
  const friend1 = await seedCustomer({
    email: "friend1@example.com",
    referralCode: "HIVE-FRN1",
    displayFirstName: "Friend One",
    isAmbassador: false,
    pointsBalance: 100,
    createdAt: daysBefore(10),
  });
  const friend2 = await seedCustomer({
    email: "friend2@example.com",
    referralCode: "HIVE-FRN2",
    isAmbassador: false,
    pointsBalance: 0,
    createdAt: daysBefore(8),
  });

  // Paid order for Alice herself (for lookup paidOrdersCount check)
  await seedOrder({
    customerId: ambAlice.customerId,
    state: "picked_up",
    subtotalMinor: 2400,
    paidAt: daysBefore(28),
    createdAt: daysBefore(28),
    variantKey: "true-4oz",
    lineQuantity: 2,
  });

  // Referred order #1: 1 bar $12 - $3 (25% off) + $0.88 tax -> revenue ex-tax = $9.00 (900)
  const refOrder1 = await seedOrder({
    customerId: friend1.customerId,
    state: "paid",
    subtotalMinor: 1200,
    discountMinor: 300,
    taxMinor: 88,
    paidAt: daysBefore(10),
    createdAt: daysBefore(10),
    variantKey: "true-4oz",
    lineQuantity: 1,
  });
  // Referred order #2: 1 bar $12 - $3 (25% off), partially refunded $1.00 -> net revenue = $8.00 (800)
  const refOrder2 = await seedOrder({
    customerId: friend2.customerId,
    state: "partially_refunded",
    subtotalMinor: 1200,
    discountMinor: 300,
    refundedMinor: 100,
    paidAt: daysBefore(8),
    createdAt: daysBefore(8),
    variantKey: "true-4oz",
    lineQuantity: 1,
  });
  // Voided refund order & fraud order
  const voidOrder = await seedOrder({
    customerId: friend2.customerId,
    state: "refunded",
    subtotalMinor: 1200,
    paidAt: daysBefore(6),
    createdAt: daysBefore(6),
  });
  const fraudOrder = await seedOrder({
    customerId: friend1.customerId,
    state: "paid",
    subtotalMinor: 1200,
    paidAt: daysBefore(5),
    createdAt: daysBefore(5),
  });
  // Redeemed free bar order for Alice's voucher
  const redeemOrder = await seedOrder({
    customerId: ambAlice.customerId,
    state: "picked_up",
    paymentChannel: "reward_voucher",
    subtotalMinor: 1200,
    paidAt: daysBefore(3),
    createdAt: daysBefore(3),
  });

  const voucherRedeemed = randomUUID();
  const voucherActive = randomUUID();
  const voucherExpiredActiveRow = randomUUID();
  const loyaltyVoucherActive = randomUUID();

  await pool.query(
    `INSERT INTO reward_vouchers (
       voucher_id, code, customer_id, source, kind, max_value_minor, state,
       source_order_key, redeemed_order_key, expires_at, created_at
     ) VALUES
       ($1, 'FREE-RDM1', $5, 'referral_reward', 'free_bar', 1200, 'redeemed', $7, $9, NULL, $10),
       ($2, 'FREE-ACT1', $5, 'referral_reward', 'free_bar', 1200, 'active', $8, NULL, $11, $10),
       ($3, 'FREE-EXP1', $6, 'loyalty_500', 'free_bar', 1200, 'active', NULL, NULL, $12, $10),
       ($4, 'FREE-LOY1', $5, 'loyalty_500', 'free_bar', 1200, 'active', NULL, NULL, NULL, $10)`,
    [
      voucherRedeemed,
      voucherActive,
      voucherExpiredActiveRow,
      loyaltyVoucherActive,
      ambAlice.customerId,
      ambBob.customerId,
      refOrder1,
      refOrder2,
      redeemOrder,
      daysBefore(4),
      new Date(NOW.getTime() + 10 * 86_400_000), // valid future expiry
      daysBefore(1), // already expired relative to NOW!
    ],
  );

  await pool.query(
    `INSERT INTO referral_attributions (
       referral_id, referrer_customer_id, referred_customer_id, order_key,
       referral_code, state, reward_voucher_id, rejection_reason, created_at
     ) VALUES
       ($1, $5, $7, $9, 'HIVE-ALICE', 'reward_issued', $13, NULL, $15),
       ($2, $5, $8, $10, 'HIVE-ALICE', 'reward_issued', $14, NULL, $15),
       ($3, $6, $8, $11, 'HIVE-BOB2', 'voided_refund', NULL, NULL, $15),
       ($4, $6, $7, $12, 'HIVE-BOB2', 'rejected_fraud', NULL, 'self_referral_alias', $15)`,
    [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      ambAlice.customerId,
      ambBob.customerId,
      friend1.customerId,
      friend2.customerId,
      refOrder1,
      refOrder2,
      voidOrder,
      fraudOrder,
      voucherRedeemed,
      voucherActive,
      daysBefore(4),
    ],
  );

  // Loyalty ledger entries: +950 issued (+200, +500, +50, +200), -500 voucher_redeem, -50 refund_clawback
  await pool.query(
    `INSERT INTO loyalty_ledger (
       entry_id, customer_id, points_delta, balance_after, entry_type,
       voucher_id, operation_id, reason, created_at
     ) VALUES
       ($1, $7, 200, 200, 'order_earn', NULL, $10, 'Paid order earn', $16),
       ($2, $7, 500, 700, 'order_earn', NULL, $11, 'Paid order earn 2', $16),
       ($3, $7, 50, 750, 'feedback_bonus', NULL, $12, 'Tester feedback bonus', $16),
       ($4, $7, -500, 250, 'voucher_redeem', $9, $13, 'Redeemed free bar voucher', $16),
       ($5, $8, 200, 200, 'order_earn', NULL, $14, 'Bob earn', $16),
       ($6, $8, -50, 150, 'refund_clawback', NULL, $15, 'Partial refund clawback', $16)`,
    [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      ambAlice.customerId,
      ambBob.customerId,
      loyaltyVoucherActive,
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
      daysBefore(4),
    ],
  );

  const analytics = await getGrowthAnalytics(pool, {
    now: NOW,
    customerQuery: "alice.maker",
  });

  // Referral funnel
  assert.equal(analytics.referrals.activeAmbassadorsCount, 2);
  assert.equal(analytics.referrals.qualifiedReferralsCount, 2);
  assert.equal(analytics.referrals.rewardsIssuedCount, 2);
  assert.equal(analytics.referrals.voidedRefundCount, 1);
  assert.equal(analytics.referrals.rejectedFraudCount, 1);
  assert.equal(analytics.referrals.referredFirstOrderRevenueMinor, 1700); // 900 + 800
  assert.equal(analytics.referrals.referredFirstOrderDiscountMinor, 600); // 300 + 300
  assert.equal(analytics.referrals.referredFirstOrderBarsCount, 2);
  assert.equal(analytics.referrals.redeemedReferralBarsCount, 1);
  assert.equal(analytics.referrals.assumedBarCogsMinor, 500);
  assert.equal(analytics.referrals.barCogsSource, "sample_distributions");
  // Total bar COGS = (2 order bars + 2 reward bars) * 500 = 2000; revenue = 1700 -> net = 300 / 2 = 150 ($1.50/customer)
  assert.equal(analytics.referrals.estimatedNetCogsCacMinor, 150);
  // Promo CAC = (600 discount + 2*500 reward COGS) / 2 = 800
  assert.equal(analytics.referrals.estimatedPromoCacMinor, 800);

  // Top Ambassadors ordered by issued free bars, strictly masked emails
  assert.equal(analytics.referrals.topAmbassadors.length, 2);
  const top1 = analytics.referrals.topAmbassadors[0]!;
  assert.equal(top1.referralCode, "HIVE-ALICE");
  assert.equal(top1.displayFirstName, "Alice");
  assert.equal(top1.maskedEmail, "a***@example.com");
  assert.equal(top1.issuedFreeBarsCount, 2);
  assert.equal(top1.activeFreeBarVouchersCount, 1);
  assert.equal(
    top1.cardPrintUrl,
    "/inventory/growth/cards?template=ambassador&code=HIVE-ALICE",
  );
  assert.equal(Object.hasOwn(top1, "email"), false);
  assert.equal(Object.hasOwn(top1, "emailNormalized"), false);

  const top2 = analytics.referrals.topAmbassadors[1]!;
  assert.equal(top2.referralCode, "HIVE-BOB2");
  assert.equal(top2.displayName, "b***@example.com");

  // Loyalty velocity
  assert.equal(analytics.loyalty.enrolledCustomersCount, 4);
  assert.equal(analytics.loyalty.totalPointsIssued, 950); // 200+500+50+200
  assert.equal(analytics.loyalty.totalPointsRedeemed, 500); // voucher_redeem only
  assert.equal(analytics.loyalty.activePointsLiability, 600); // 350+150+100+0
  assert.equal(analytics.loyalty.activeFreeBarVouchersCount, 2); // voucherActive + loyaltyVoucherActive (expired row excluded!)
  assert.equal(analytics.loyalty.redeemedFreeBarVouchersCount, 1);
  assert.equal(analytics.loyalty.averagePointsBalance, 150); // 600 / 4

  // Customer lookup by email prefix
  assert.equal(analytics.customerLookup.query, "alice.maker");
  assert.equal(analytics.customerLookup.results.length, 1);
  const lookedUp = analytics.customerLookup.results[0]!;
  assert.equal(lookedUp.maskedEmail, "a***@example.com");
  assert.equal(lookedUp.displayFirstName, "Alice");
  assert.equal(lookedUp.referralCode, "HIVE-ALICE");
  assert.equal(lookedUp.isAmbassador, true);
  assert.equal(lookedUp.pointsBalance, 350);
  assert.equal(lookedUp.activeVouchersCount, 2);
  assert.equal(lookedUp.paidOrdersCount, 1); // $0 reward_voucher order excluded from paidOrdersCount!
  assert.equal(Object.hasOwn(lookedUp, "email"), false);

  // Lookup by exact referral code (lowercase)
  const byCode = await getGrowthAnalytics(pool, {
    now: NOW,
    customerQuery: "hive-alice",
  });
  assert.equal(byCode.customerLookup.results.length, 1);
  assert.equal(byCode.customerLookup.results[0]?.referralCode, "HIVE-ALICE");

  // Lookup by exact SHA-256 email_hash
  const byHash = await getGrowthAnalytics(pool, {
    now: NOW,
    customerQuery: ambBob.emailHash,
  });
  assert.equal(byHash.customerLookup.results.length, 1);
  assert.equal(byHash.customerLookup.results[0]?.referralCode, "HIVE-BOB2");

  // SQL LIKE wildcard characters (% and _) are escaped literally and do NOT dump all accounts
  const wildcardProbe = await getGrowthAnalytics(pool, {
    now: NOW,
    customerQuery: "%",
  });
  assert.equal(wildcardProbe.customerLookup.results.length, 0);

  const literalPercent = await getGrowthAnalytics(pool, {
    now: NOW,
    customerQuery: "bob_percent%",
  });
  assert.equal(literalPercent.customerLookup.results.length, 1);
  assert.equal(
    literalPercent.customerLookup.results[0]?.referralCode,
    "HIVE-BOB2",
  );

  // Overlong query (>120 chars) is safely bounded
  const overlong = await getGrowthAnalytics(pool, {
    now: NOW,
    customerQuery: "x".repeat(MAX_CUSTOMER_QUERY_LENGTH + 40),
  });
  assert.equal(overlong.customerLookup.truncated, true);
  assert.equal(
    overlong.customerLookup.query?.length,
    MAX_CUSTOMER_QUERY_LENGTH,
  );
  assert.equal(overlong.customerLookup.results.length, 0);
});
