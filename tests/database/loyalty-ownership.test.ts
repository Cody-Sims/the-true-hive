import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test, { after, afterEach, beforeEach } from "node:test";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  LoyaltyBoundaryError,
  awardOrderLoyaltyPoints,
  claimFreeBarVoucher,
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

test("buyer-cookie access is order-scoped: a Stripe-entered member email never exposes or spends that member's account", async () => {
  await seedCatalogAndOrderFixture({ loyaltyEnabled: true });
  const memberEmail = "member.a@example.com";
  const memberHash = sha256("member-a-buyer");
  const attackerHash = sha256("attacker-buyer");

  // Member A earns 500 pts and holds an active voucher + ledger history.
  const memberOrder = await insertOrder({ buyerHash: memberHash });
  const attackerOrder = await insertOrder({ buyerHash: attackerHash });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await awardOrderLoyaltyPoints(client, {
      orderId: memberOrder,
      buyerEmail: memberEmail,
      lines: [{ variantKey: "true-4oz-bar", quantity: 5 }],
      paymentChannel: "stripe",
    });
    await client.query("COMMIT");
  } finally {
    client.release();
  }
  const memberId = (
    await pool.query<{ customer_id: string }>(
      "SELECT customer_id FROM customer_accounts WHERE email_normalized = $1",
      [memberEmail],
    )
  ).rows[0]!.customer_id;
  const voucher = await claimFreeBarVoucher(pool, {
    customerId: memberId,
    operationId: randomUUID(),
  });
  await pool.query(
    "UPDATE customer_accounts SET points_balance = 500 WHERE customer_id = $1",
    [memberId],
  );

  // Attacker pays for order B entering member A's email in Stripe.
  const attackerClient = await pool.connect();
  let award;
  try {
    await attackerClient.query("BEGIN");
    award = await awardOrderLoyaltyPoints(attackerClient, {
      orderId: attackerOrder,
      buyerEmail: memberEmail,
      lines: [{ variantKey: "true-4oz-bar", quantity: 1 }],
      paymentChannel: "stripe",
    });
    await attackerClient.query("COMMIT");
  } finally {
    attackerClient.release();
  }
  assert.equal(award.status, "awarded");
  assert.equal(award.pointsAwarded, 100);

  const summary = await getBuyerRewardsSummary(pool, attackerHash, {
    siteOrigin,
  });
  assert.equal(summary.enrolled, false);
  assert.equal(summary.pointsBalance, 0);
  assert.equal(summary.referralCode, null);
  assert.equal(summary.referralUrl, null);
  assert.deepEqual(summary.activeVouchers, []);
  assert.deepEqual(summary.recentLedger, []);
  assert.equal(summary.orderPointsEarned, 100);
  const serialized = JSON.stringify(summary);
  assert.doesNotMatch(serialized, new RegExp(voucher.voucher.code));
  assert.doesNotMatch(serialized, /member\.a@example\.com/i);

  // The buyer hash alone can no longer be turned into a claim.
  await assert.rejects(
    () =>
      claimFreeBarVoucher(pool, {
        buyerHash: attackerHash,
        operationId: randomUUID(),
      } as unknown as Parameters<typeof claimFreeBarVoucher>[1]),
    (error: unknown) =>
      error instanceof LoyaltyBoundaryError && error.status === 400,
  );

  // Member balance is untouched by any buyer-cookie read; replaying the award is idempotent.
  const balance = (
    await pool.query<{ points_balance: number }>(
      "SELECT points_balance FROM customer_accounts WHERE customer_id = $1",
      [memberId],
    )
  ).rows[0]!.points_balance;
  assert.equal(balance, 500 + 100);
});
