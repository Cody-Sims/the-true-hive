import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, afterEach, beforeEach } from "node:test";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import { AdminError } from "../../src/server/admin/errors.ts";
import {
  FeedbackBoundaryError,
  getSamplesWorkspace,
  lookupPublicSampleByCode,
  recordSampleDistribution,
  submitSampleFeedback,
} from "../../src/server/growth/sampling.ts";

const connectionString = process.env["TEST_DATABASE_URL"];
assert(connectionString, "Use an isolated local true_hive_test database.");
const target = new URL(connectionString);
assert.equal(target.hostname, "127.0.0.1");
assert.equal(target.pathname, "/true_hive_test");

const operator = new Pool({ connectionString, max: 1 });
let pool: Pool;
let schema: string;

const actor = "operator:sampling-db-test";
const siteOrigin = "https://thetruehive.com";

beforeEach(async () => {
  schema = `sampling_${randomUUID().replaceAll("-", "")}`;
  await operator.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString,
    max: 1,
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

async function seedCatalogAndStock() {
  const batchId = randomUUID();
  const otherBatchId = randomUUID();
  await pool.query(`
    INSERT INTO product_lines (line_key, slug, title, base_summary, category, active, published)
      VALUES ('the-true-soap', 'the-true-soap', 'The True Soap', 'Beeswax base', 'soap', true, true);
    INSERT INTO products (product_key, slug, title, summary, category, image_key, kind, published, line_key, scent_label)
      VALUES
        ('the-true-soap', 'the-true-soap', 'The True Soap', 'Flagship bar', 'soap', 'soap', 'active', true, 'the-true-soap', 'Vanilla & Tonka Bean'),
        ('coconut-milk-delight', 'coconut-milk-delight', 'Coconut Milk Delight', 'Creamy bar', 'soap', 'soap', 'active', true, NULL, 'Warm Teawood');
    INSERT INTO product_variants (variant_key, product_key, sku, label, price_minor, active)
      VALUES
        ('true-4oz-bar', 'the-true-soap', 'TH-TRUE-4OZ', '4 oz Bar', 1200, true),
        ('coco-4oz-bar', 'coconut-milk-delight', 'TH-COCO-4OZ', '4 oz Bar', 1200, true);
    INSERT INTO inventory_locations (location_key, name, active, pickup_enabled)
      VALUES ('madisonville-studio', 'Madisonville Studio', true, true);
    INSERT INTO inventory_levels (variant_key, location_key, on_hand, held, committed, unavailable)
      VALUES
        ('true-4oz-bar', 'madisonville-studio', 10, 2, 3, 2),
        ('coco-4oz-bar', 'madisonville-studio', 8, 0, 0, 0);
  `);
  await pool.query(
    `INSERT INTO production_batches (
       batch_id, operation_id, batch_code, product_key, location_key,
       loaves, total_units, recipe_revision, recipe_snapshot,
       curing_status, released_units, actor_id, created_at
     ) VALUES
       ($1, $3, 'TTS-20261015-01', 'the-true-soap', 'madisonville-studio', 1, 10, 1, '{}', 'immediate', 10, $5, CURRENT_TIMESTAMP - INTERVAL '6 weeks'),
       ($2, $4, 'CMD-20261125-01', 'coconut-milk-delight', 'madisonville-studio', 1, 10, 1, '{}', 'immediate', 10, $5, CURRENT_TIMESTAMP - INTERVAL '2 weeks')`,
    [batchId, otherBatchId, randomUUID(), randomUUID(), actor],
  );
  return { batchId, otherBatchId };
}

test("recordSampleDistribution deducts sellable stock atomically, enforces holds/curing, is idempotent, and retries sample_code collisions", async () => {
  const { batchId, otherBatchId } = await seedCatalogAndStock();

  // Sellable = 10 - 2 held - 3 committed - 2 unavailable = 3. Requesting 4 must fail 409 INSUFFICIENT_STOCK.
  await assert.rejects(
    () =>
      recordSampleDistribution(
        pool,
        {
          operationId: randomUUID(),
          variantKey: "true-4oz-bar",
          locationKey: "madisonville-studio",
          batchId,
          quantity: 4,
          recipientAlias: "Neighbor Sarah",
        },
        actor,
      ),
    (error: unknown) =>
      error instanceof AdminError &&
      error.status === 409 &&
      error.code === "INSUFFICIENT_STOCK",
  );
  // Balance untouched after failed deduction
  assert.equal(
    (
      await pool.query(
        "SELECT on_hand FROM inventory_levels WHERE variant_key='true-4oz-bar' AND location_key='madisonville-studio'",
      )
    ).rows[0]?.on_hand,
    10,
  );

  // Mismatched batch product is rejected
  await assert.rejects(
    () =>
      recordSampleDistribution(
        pool,
        {
          operationId: randomUUID(),
          variantKey: "true-4oz-bar",
          locationKey: "madisonville-studio",
          batchId: otherBatchId,
          quantity: 1,
        },
        actor,
      ),
    (error: unknown) =>
      error instanceof AdminError &&
      error.status === 400 &&
      error.code === "INVALID_INPUT",
  );

  // Valid distribution within sellable stock (2 of 3 sellable)
  const opId = randomUUID();
  const payload = {
    operationId: opId,
    variantKey: "true-4oz-bar",
    locationKey: "madisonville-studio",
    batchId,
    quantity: 2,
    unitCogsMinor: 450,
    recipientAlias: "Neighbor Sarah",
  };
  const first = await recordSampleDistribution(pool, payload, actor);
  assert.equal(first.replayed, false);
  assert.match(
    first.sample.sampleCode,
    /^SMP-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/,
  );
  assert.equal(first.sample.batchId, batchId);
  assert.equal(first.sample.batchCode, "TTS-20261015-01");
  assert.equal(first.sample.unitCogsMinor, 450);
  assert.equal(first.sample.recipientAlias, "Neighbor Sarah");
  assert.equal(
    first.sample.cardPrintUrl,
    `/inventory/growth/cards?template=tester&code=${encodeURIComponent(first.sample.sampleCode)}`,
  );
  assert.equal(first.level.onHand, 8);
  assert.equal(first.level.sellable, 1);

  // Verify append-only inventory_movements row has movement_type = 'gifted_sample' and sample_id (batch_id NULL per single-source constraint)
  const movement = (
    await pool.query(
      "SELECT delta, before_on_hand, after_on_hand, movement_type, sample_id, batch_id FROM inventory_movements WHERE operation_id=$1",
      [opId],
    )
  ).rows[0];
  assert.deepEqual(movement, {
    delta: -2,
    before_on_hand: 10,
    after_on_hand: 8,
    movement_type: "gifted_sample",
    sample_id: first.sample.sampleId,
    batch_id: null,
  });

  // Verify admin_operations recorded action = 'sample_distribute'
  assert.equal(
    (
      await pool.query(
        "SELECT action FROM admin_operations WHERE operation_id=$1",
        [opId],
      )
    ).rows[0]?.action,
    "sample_distribute",
  );

  // Idempotent replay with same operationId does NOT double-deduct stock
  const replay = await recordSampleDistribution(pool, payload, actor);
  assert.equal(replay.replayed, true);
  assert.equal(replay.sample.sampleId, first.sample.sampleId);
  assert.equal(replay.sample.sampleCode, first.sample.sampleCode);
  assert.equal(
    (
      await pool.query(
        "SELECT on_hand FROM inventory_levels WHERE variant_key='true-4oz-bar' AND location_key='madisonville-studio'",
      )
    ).rows[0]?.on_hand,
    8,
  );

  // Conflicting payload with same operationId fails 409 OPERATION_CONFLICT
  await assert.rejects(
    () => recordSampleDistribution(pool, { ...payload, quantity: 1 }, actor),
    (error: unknown) =>
      error instanceof AdminError &&
      error.status === 409 &&
      error.code === "OPERATION_CONFLICT",
  );

  // Sample code collision retry succeeds cleanly without aborting transaction
  let callCount = 0;
  const fixedBytes = new Uint8Array([0, 0, 0, 0]); // SMP-2222
  const nextBytes = new Uint8Array([1, 2, 3, 4]); // SMP-3456
  await recordSampleDistribution(
    pool,
    {
      operationId: randomUUID(),
      variantKey: "coco-4oz-bar",
      locationKey: "madisonville-studio",
      quantity: 1,
    },
    actor,
    { randomBytesFn: () => fixedBytes },
  );
  const retried = await recordSampleDistribution(
    pool,
    {
      operationId: randomUUID(),
      variantKey: "coco-4oz-bar",
      locationKey: "madisonville-studio",
      quantity: 1,
    },
    actor,
    {
      randomBytesFn: () => {
        callCount++;
        return callCount === 1 ? fixedBytes : nextBytes;
      },
    },
  );
  assert.equal(retried.sample.sampleCode, "SMP-3456");
  assert.equal(callCount, 2);

  // Public sample lookup returns product/scent/variant only — NEVER recipient_alias or internal IDs
  const lookedUp = await lookupPublicSampleByCode(
    pool,
    first.sample.sampleCode,
  );
  assert.deepEqual(lookedUp, {
    sampleCode: first.sample.sampleCode,
    productKey: "the-true-soap",
    productTitle: "The True Soap",
    scentLabel: "Vanilla & Tonka Bean",
    variantKey: "true-4oz-bar",
    variantLabel: "4 oz Bar",
    alreadySubmitted: false,
  });
  assert.equal("recipientAlias" in (lookedUp as object), false);
  assert.equal("sampleId" in (lookedUp as object), false);
});

test("submitSampleFeedback enforces unique verified sample bonus, zero review-gating, customer upsert, and longevity aggregation", async () => {
  const { batchId, otherBatchId } = await seedCatalogAndStock();
  await pool.query(
    "UPDATE growth_settings SET loyalty_enabled = true WHERE id = 1",
  );

  const sampleA = await recordSampleDistribution(
    pool,
    {
      operationId: randomUUID(),
      variantKey: "true-4oz-bar",
      locationKey: "madisonville-studio",
      batchId,
      quantity: 1,
      recipientAlias: "Private Tester A",
    },
    actor,
  );
  const sampleB = await recordSampleDistribution(
    pool,
    {
      operationId: randomUUID(),
      variantKey: "coco-4oz-bar",
      locationKey: "madisonville-studio",
      batchId: otherBatchId,
      quantity: 1,
      recipientAlias: "Private Tester B",
    },
    actor,
  );

  // Honest LOW rating (2/10, wouldBuy: "no") earns full +50 Hive Points (zero review-gating!)
  const lowResult = await submitSampleFeedback(
    pool,
    {
      sampleCode: sampleA.sample.sampleCode,
      productKey: "the-true-soap",
      variantKey: "true-4oz-bar",
      washMethod: "direct_skin",
      storageMethod: "draining_dish",
      daysLasted: 32,
      washesLasted: 45,
      comfortScore: 2,
      latherScore: 3,
      scentScore: 2,
      overallScore: 2,
      wouldBuy: "no",
      notes: "Honest critical review — scent was too subtle for me.",
      receivedFreeSample: true,
      publicQuoteConsent: false,
      email: "  Tester.One@Example.COM ",
    },
    siteOrigin,
  );
  assert.equal(lowResult.bonusPointsAwarded, 50);
  assert.equal(lowResult.pointsBalance, 50);
  assert.match(
    lowResult.referralCode!,
    /^HIVE-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/,
  );
  assert.equal(
    lowResult.referralUrl,
    `${siteOrigin}/r/${lowResult.referralCode}`,
  );

  // Duplicate submission for the exact same sample bar fails with 409 DUPLICATE_SAMPLE_FEEDBACK
  await assert.rejects(
    () =>
      submitSampleFeedback(
        pool,
        {
          sampleCode: sampleA.sample.sampleCode,
          productKey: "the-true-soap",
          variantKey: "true-4oz-bar",
          washMethod: "direct_skin",
          storageMethod: "draining_dish",
          daysLasted: 30,
          washesLasted: 40,
          comfortScore: 10,
          latherScore: 10,
          scentScore: 10,
          overallScore: 10,
          wouldBuy: "yes",
          receivedFreeSample: true,
          email: "tester.one@example.com",
        },
        siteOrigin,
      ),
    (error: unknown) =>
      error instanceof FeedbackBoundaryError &&
      error.status === 409 &&
      error.code === "DUPLICATE_SAMPLE_FEEDBACK",
  );

  // Points balance remains 50 (duplicate rolled back cleanly)
  assert.equal(
    (
      await pool.query(
        "SELECT points_balance FROM customer_accounts WHERE email_normalized='tester.one@example.com'",
      )
    ).rows[0]?.points_balance,
    50,
  );

  // Second distinct verified sample bar with 10/10 rating reuses customer account & adds another +50 pts
  const highResult = await submitSampleFeedback(
    pool,
    {
      sampleCode: sampleB.sample.sampleCode,
      productKey: "coconut-milk-delight",
      variantKey: "coco-4oz-bar",
      washMethod: "washcloth_rag",
      storageMethod: "wet_ledge",
      daysLasted: 18,
      washesLasted: 24,
      comfortScore: 10,
      latherScore: 10,
      scentScore: 10,
      overallScore: 10,
      wouldBuy: "yes",
      notes: "Loved the lather!",
      receivedFreeSample: true,
      publicQuoteConsent: true,
      email: "tester.one@example.com",
    },
    siteOrigin,
  );
  assert.equal(highResult.bonusPointsAwarded, 50);
  // Existing customer's cumulative balance & referral code are NEVER disclosed to an unauthenticated email string,
  // while the authoritative DB balance still increments cleanly to 100!
  assert.equal(highResult.pointsBalance, null);
  assert.equal(highResult.referralCode, null);
  assert.equal(
    (
      await pool.query(
        "SELECT points_balance FROM customer_accounts WHERE email_normalized='tester.one@example.com'",
      )
    ).rows[0]?.points_balance,
    100,
  );

  // Direct feedback (without sampleCode) neither touches customer_accounts nor discloses balances/codes
  const directResult = await submitSampleFeedback(
    pool,
    {
      productKey: "the-true-soap",
      variantKey: "true-4oz-bar",
      washMethod: "direct_skin",
      storageMethod: "draining_dish",
      daysLasted: 28,
      washesLasted: 35,
      comfortScore: 9,
      latherScore: 9,
      scentScore: 8,
      overallScore: 9,
      wouldBuy: "yes",
      receivedFreeSample: false,
      email: "tester.one@example.com",
    },
    siteOrigin,
  );
  assert.equal(directResult.bonusPointsAwarded, 0);
  assert.equal(directResult.pointsBalance, null);
  assert.equal(directResult.referralCode, null);
  assert.equal(directResult.referralUrl, null);

  // Anonymous feedback without email succeeds with null loyalty fields
  const anonResult = await submitSampleFeedback(
    pool,
    {
      productKey: "the-true-soap",
      washMethod: "hand_wash",
      storageMethod: "sink_edge",
      daysLasted: 20,
      washesLasted: 60,
      comfortScore: 8,
      latherScore: 7,
      scentScore: 8,
      overallScore: 8,
      wouldBuy: "maybe",
      receivedFreeSample: false,
    },
    siteOrigin,
  );
  assert.equal(anonResult.bonusPointsAwarded, 0);
  assert.equal(anonResult.pointsBalance, null);
  assert.equal(anonResult.referralCode, null);
  assert.equal(anonResult.referralUrl, null);

  // Verify longevity summaries in getSamplesWorkspace
  const workspace = await getSamplesWorkspace(pool);
  assert.equal(workspace.longevity.totalFeedback, 4);
  assert.equal(workspace.longevity.totalSamplesDistributed, 2);
  assert.equal(workspace.longevity.totalBarsDistributed, 2);
  assert.equal(workspace.longevity.sampleResponseRate, 100);

  const directSkin = workspace.longevity.byWashMethod.find(
    (b) => b.groupKey === "direct_skin",
  );
  assert.equal(directSkin?.count, 2);
  assert.equal(directSkin?.medianDaysLasted, 30);
  assert.equal(directSkin?.medianWashesLasted, 40);

  // Batch cure age buckets: batchId was poured ~6w ago ('6-7w'), otherBatchId ~2w ago ('0-3w'), direct feedback unlinked ('unknown')
  assert.deepEqual(
    workspace.longevity.byCureAge.map((b) => [b.groupKey, b.count]),
    [
      ["0-3w", 1],
      ["6-7w", 1],
      ["unknown", 2],
    ],
  );
});
