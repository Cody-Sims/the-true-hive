import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  DEFAULT_LOYALTY_POLICY,
  LoyaltyInputError,
  calculateOrderEarnPoints,
  calculateRefundClawback,
  computeHoneycombProgress,
  type HoneycombProgress,
  type LoyaltyOrderLineInput,
  type LoyaltyPolicy,
} from "../../domain/loyalty.ts";
import {
  ReferralInputError,
  computeAliasGuardHash,
  computeEmailHash,
  generateReadableCode,
  normalizeCustomerEmail,
} from "../../domain/referrals.ts";

export class LoyaltyBoundaryError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 503;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: 400 | 401 | 403 | 404 | 409 | 503,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "LoyaltyBoundaryError";
    this.status = status;
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export interface LoyaltyOrderLineRecord extends LoyaltyOrderLineInput {
  variantKey?: string | null | undefined;
}

export interface LoyaltyVoucherSummary {
  voucherId: string;
  code: string;
  source: string;
  kind: "free_bar" | "percent_off";
  maxValueMinor: number | null;
  percentBps: number | null;
  state: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface LoyaltyLedgerEntrySummary {
  entryId: string;
  pointsDelta: number;
  balanceAfter: number;
  entryType: string;
  reason: string;
  createdAt: string;
}

export interface BuyerRewardsSummary {
  enrolled: boolean;
  loyaltyEnabled: boolean;
  pointsBalance: number;
  policy: LoyaltyPolicy;
  freeBarMaxValueMinor: number;
  progress: HoneycombProgress;
  referralCode: string | null;
  referralUrl: string | null;
  activeVouchers: LoyaltyVoucherSummary[];
  recentLedger: LoyaltyLedgerEntrySummary[];
}

export interface AwardLoyaltyPointsResult {
  status: "awarded" | "already_processed" | "skipped";
  reason?: string;
  customerId: string | null;
  pointsAwarded: number;
  balanceAfter: number | null;
  entryId: string | null;
}

export interface ClawbackLoyaltyPointsResult {
  status:
    | "clawed_back"
    | "already_processed"
    | "no_points_earned"
    | "zero_balance_shortfall";
  customerId: string | null;
  earnedPoints: number | null;
  clawbackDelta: number;
  balanceAfter: number | null;
  unrecoveredShortfall: number;
  entryId: string | null;
}

export interface ClaimFreeBarVoucherResult {
  voucher: LoyaltyVoucherSummary;
  pointsSpent: number;
  pointsBalance: number;
  progress: HoneycombProgress;
  entryId: string;
  replayed: boolean;
}

export interface AdjustCustomerLoyaltyPointsResult {
  customerId: string;
  pointsDelta: number;
  balanceAfter: number;
  entryId: string;
  replayed: boolean;
}

interface GrowthLoyaltySettings {
  loyaltyEnabled: boolean;
  policy: LoyaltyPolicy;
  freeBarMaxValueMinor: number;
  referredDiscountBps: number;
}

interface CustomerRow extends QueryResultRow {
  customer_id: string;
  referral_code: string;
  points_balance: number;
  revision: number;
}

interface LedgerRow extends QueryResultRow {
  entry_id: string;
  customer_id: string;
  points_delta: number;
  balance_after: number;
  entry_type: string;
  voucher_id?: string | null;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const ACTOR_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;
const MAX_CODE_RETRIES = 12;
const DEFAULT_SITE_ORIGIN = "https://thetruehive.com";

function requireUuid(value: unknown, label: string): string {
  if (typeof value !== "string" || !UUID_PATTERN.test(value)) {
    throw new LoyaltyBoundaryError(
      400,
      "INVALID_LOYALTY_INPUT",
      `${label} must be a valid UUID.`,
    );
  }
  return value.toLowerCase();
}

function requireBuyerHash(buyerHash: unknown): string {
  if (typeof buyerHash !== "string" || !SHA256_HEX_PATTERN.test(buyerHash)) {
    throw new LoyaltyBoundaryError(
      401,
      "BUYER_ACCESS_REQUIRED",
      "Buyer access is unavailable.",
    );
  }
  return buyerHash;
}

function deterministicUuid(namespace: string, id: string): string {
  const hash = createHash("sha256")
    .update(`true-hive:loyalty:v1:${namespace}:${id}`)
    .digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-5${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function sliceCodePoints(value: string, max: number): string {
  const chars = [...value];
  return chars.length <= max ? value : chars.slice(0, max).join("");
}

function isoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return new Date(String(value)).toISOString();
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function dbErrorInfo(error: unknown): {
  code?: string | undefined;
  constraint?: string | undefined;
} {
  if (!error || typeof error !== "object") return {};
  const record = error as { code?: unknown; constraint?: unknown };
  return {
    code: typeof record.code === "string" ? record.code : undefined,
    constraint:
      typeof record.constraint === "string" ? record.constraint : undefined,
  };
}

function normalizeOrigin(siteOrigin?: string): string {
  return (siteOrigin ?? DEFAULT_SITE_ORIGIN).replace(/\/$/, "");
}

async function runTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
  readOnly = false,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query(
      readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
    );
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

async function readLoyaltySettings(
  db: Pick<Pool, "query">,
): Promise<GrowthLoyaltySettings> {
  const row = (
    await db.query<{
      loyalty_enabled: boolean;
      points_per_bar: number;
      points_for_free_bar: number;
      signup_bonus_points: number;
      feedback_bonus_points: number;
      free_bar_max_value_minor: number;
      referred_discount_bps: number;
    }>(
      `SELECT loyalty_enabled, points_per_bar, points_for_free_bar,
              signup_bonus_points, feedback_bonus_points, free_bar_max_value_minor, referred_discount_bps
       FROM growth_settings
       WHERE id = 1`,
    )
  ).rows[0];

  if (!row) {
    return {
      loyaltyEnabled: false,
      policy: DEFAULT_LOYALTY_POLICY,
      freeBarMaxValueMinor: 1200,
      referredDiscountBps: 2500,
    };
  }

  return {
    loyaltyEnabled: Boolean(row.loyalty_enabled),
    policy: {
      pointsPerBar: Number(row.points_per_bar),
      pointsForFreeBar: Number(row.points_for_free_bar),
      signupBonusPoints: Number(row.signup_bonus_points ?? 50),
      feedbackBonusPoints: Number(row.feedback_bonus_points),
      honeycombCells: DEFAULT_LOYALTY_POLICY.honeycombCells,
    },
    freeBarMaxValueMinor: Number(row.free_bar_max_value_minor),
    referredDiscountBps: Number(row.referred_discount_bps),
  };
}

async function upsertCustomerAccountByEmail(
  client: PoolClient,
  rawEmail: string,
  rng: (size: number) => Uint8Array = randomBytes,
): Promise<CustomerRow> {
  let normalizedEmail: string;
  try {
    normalizedEmail = normalizeCustomerEmail(rawEmail);
  } catch (error) {
    if (error instanceof ReferralInputError) {
      throw new LoyaltyBoundaryError(
        400,
        "INVALID_CUSTOMER_EMAIL",
        error.message,
      );
    }
    throw error;
  }

  const emailHash = computeEmailHash(normalizedEmail);
  const aliasGuardHash = computeAliasGuardHash(normalizedEmail);

  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
    [`customer-email:${emailHash}`],
  );

  const existing = (
    await client.query<CustomerRow>(
      `SELECT customer_id, referral_code, points_balance, revision
       FROM customer_accounts
       WHERE email_hash = $1
       FOR UPDATE`,
      [emailHash],
    )
  ).rows[0];
  if (existing) return existing;

  for (let attempt = 0; attempt < MAX_CODE_RETRIES; attempt++) {
    const candidateId = randomUUID();
    const referralCode = generateReadableCode("HIVE", rng);
    const inserted = (
      await client.query<CustomerRow>(
        `INSERT INTO customer_accounts (
           customer_id, email_normalized, email_hash, alias_guard_hash,
           referral_code
         ) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT DO NOTHING
         RETURNING customer_id, referral_code, points_balance, revision`,
        [candidateId, normalizedEmail, emailHash, aliasGuardHash, referralCode],
      )
    ).rows[0];
    if (inserted) return inserted;

    const raced = (
      await client.query<CustomerRow>(
        `SELECT customer_id, referral_code, points_balance, revision
         FROM customer_accounts
         WHERE email_hash = $1
         FOR UPDATE`,
        [emailHash],
      )
    ).rows[0];
    if (raced) return raced;
  }

  throw new LoyaltyBoundaryError(
    503,
    "LOYALTY_UNAVAILABLE",
    "Could not allocate a Hive Rewards account right now. Please retry.",
  );
}

async function resolveLineBarEquivalents(
  client: PoolClient,
  lines: readonly LoyaltyOrderLineRecord[],
): Promise<LoyaltyOrderLineInput[]> {
  const missingVariantKeys = [
    ...new Set(
      lines
        .filter(
          (line) =>
            (line.barEquivalent === undefined || line.barEquivalent === null) &&
            typeof line.variantKey === "string" &&
            line.variantKey.trim().length > 0,
        )
        .map((line) => line.variantKey!.trim()),
    ),
  ];

  const equivalentByVariant = new Map<string, number>();
  if (missingVariantKeys.length > 0) {
    const rows = (
      await client.query<{ variant_key: string; bar_equivalent: number }>(
        `SELECT variant_key, recipe_bar_equivalent::float8 AS bar_equivalent
         FROM product_variants
         WHERE variant_key = ANY($1::text[])`,
        [missingVariantKeys],
      )
    ).rows;
    for (const row of rows) {
      equivalentByVariant.set(row.variant_key, Number(row.bar_equivalent));
    }
  }

  return lines.map((line) => {
    const lookedUp =
      line.barEquivalent !== undefined && line.barEquivalent !== null
        ? line.barEquivalent
        : typeof line.variantKey === "string"
          ? equivalentByVariant.get(line.variantKey.trim())
          : undefined;
    return {
      quantity: line.quantity,
      barEquivalent: lookedUp ?? 1,
      eligible: line.eligible,
      priceMinor: line.priceMinor,
    };
  });
}

async function resolveBuyerCustomer(
  db: Pick<Pool, "query">,
  buyerHash: string,
  now = Date.now(),
): Promise<CustomerRow | null> {
  // Strictly mirrors readBuyerOrders: only non-expired, non-revoked orders matching buyer_hash.
  // Never selects email_normalized, email_hash, or alias_guard_hash.
  const row = (
    await db.query<CustomerRow>(
      `SELECT c.customer_id, c.referral_code, c.points_balance, c.revision
       FROM orders o
       JOIN customer_accounts c
         ON (o.customer_id IS NOT NULL AND c.customer_id = o.customer_id)
         OR (
           o.customer_id IS NULL
           AND o.customer_email_hash IS NOT NULL
           AND c.email_hash = o.customer_email_hash
         )
       WHERE o.buyer_hash = $1
         AND o.buyer_access_expires_at > $2
         AND o.payment_channel = 'stripe'
         AND o.state IN ('paid', 'picked_up', 'partially_refunded', 'refunded')
         AND NOT EXISTS (
           SELECT 1 FROM admin_operations a
           WHERE a.action = 'revoke_pickup_access'
             AND a.resource_key = o.order_key::text
         )
       ORDER BY o.created_at DESC, o.order_key
       LIMIT 1`,
      [buyerHash, new Date(now)],
    )
  ).rows[0];
  return row ?? null;
}

export async function awardOrderLoyaltyPoints(
  client: PoolClient,
  input: {
    orderId: string;
    buyerEmail?: string | null | undefined;
    lines?: readonly LoyaltyOrderLineRecord[] | undefined;
    paymentChannel?: "stripe" | "reward_voucher" | undefined;
    totalMinor?: number | null | undefined;
    operationId?: string | undefined;
    randomBytesFn?: (size: number) => Uint8Array;
  },
): Promise<AwardLoyaltyPointsResult> {
  const orderId = requireUuid(input.orderId, "orderId");
  const operationId =
    input.operationId !== undefined
      ? requireUuid(input.operationId, "operationId")
      : deterministicUuid("order-earn", orderId);

  const settings = await readLoyaltySettings(client);
  if (!settings.loyaltyEnabled) {
    return {
      status: "skipped",
      reason: "loyalty_disabled",
      customerId: null,
      pointsAwarded: 0,
      balanceAfter: null,
      entryId: null,
    };
  }

  if (input.paymentChannel === "reward_voucher" || input.totalMinor === 0) {
    return {
      status: "skipped",
      reason: "reward_voucher_order",
      customerId: null,
      pointsAwarded: 0,
      balanceAfter: null,
      entryId: null,
    };
  }

  const existing = (
    await client.query<LedgerRow>(
      `SELECT entry_id, customer_id, points_delta, balance_after, entry_type
       FROM loyalty_ledger
       WHERE order_key = $1 AND entry_type = $2`,
      [orderId, "order_earn"],
    )
  ).rows[0];
  if (existing) {
    return {
      status: "already_processed",
      customerId: existing.customer_id,
      pointsAwarded: existing.points_delta,
      balanceAfter: existing.balance_after,
      entryId: existing.entry_id,
    };
  }

  let customer: CustomerRow | null = null;
  const trimmedEmail =
    typeof input.buyerEmail === "string" ? input.buyerEmail.trim() : "";

  if (trimmedEmail) {
    customer = await upsertCustomerAccountByEmail(
      client,
      trimmedEmail,
      input.randomBytesFn ?? randomBytes,
    );
    await client.query(
      `UPDATE orders SET customer_id = $2 WHERE order_key = $1 AND customer_id IS NULL`,
      [orderId, customer.customer_id],
    );
  } else {
    const orderRow = (
      await client.query<{
        customer_id: string | null;
        customer_email_hash: string | null;
      }>(
        `SELECT customer_id, customer_email_hash FROM orders WHERE order_key = $1`,
        [orderId],
      )
    ).rows[0];
    if (orderRow?.customer_id) {
      customer =
        (
          await client.query<CustomerRow>(
            `SELECT customer_id, referral_code, points_balance, revision
             FROM customer_accounts
             WHERE customer_id = $1
             FOR UPDATE`,
            [orderRow.customer_id],
          )
        ).rows[0] ?? null;
    } else if (orderRow?.customer_email_hash) {
      customer =
        (
          await client.query<CustomerRow>(
            `SELECT customer_id, referral_code, points_balance, revision
             FROM customer_accounts
             WHERE email_hash = $1
             FOR UPDATE`,
            [orderRow.customer_email_hash],
          )
        ).rows[0] ?? null;
      if (customer) {
        await client.query(
          `UPDATE orders SET customer_id = $2 WHERE order_key = $1 AND customer_id IS NULL`,
          [orderId, customer.customer_id],
        );
      }
    }
  }

  if (!customer) {
    return {
      status: "skipped",
      reason: "missing_buyer_email",
      customerId: null,
      pointsAwarded: 0,
      balanceAfter: null,
      entryId: null,
    };
  }

  let rawLines: readonly LoyaltyOrderLineRecord[];
  if (input.lines !== undefined) {
    rawLines = input.lines;
  } else {
    rawLines = (
      await client.query<{
        variantKey: string;
        quantity: number;
        priceMinor: number;
        barEquivalent: number;
      }>(
        `SELECT ol.variant_key AS "variantKey", ol.quantity, ol.price_minor AS "priceMinor",
                v.recipe_bar_equivalent::float8 AS "barEquivalent"
         FROM order_lines ol
         LEFT JOIN product_variants v ON v.variant_key = ol.variant_key
         WHERE ol.order_key = $1`,
        [orderId],
      )
    ).rows;
  }

  const resolvedLines = await resolveLineBarEquivalents(client, rawLines);
  let earned: number;
  try {
    earned = calculateOrderEarnPoints(resolvedLines, settings.policy, {
      paymentChannel: input.paymentChannel,
      totalMinor: input.totalMinor,
    });
  } catch (error) {
    if (error instanceof LoyaltyInputError) {
      throw new LoyaltyBoundaryError(
        400,
        "INVALID_LOYALTY_INPUT",
        error.message,
      );
    }
    throw error;
  }

  if (earned <= 0) {
    return {
      status: "skipped",
      reason: "zero_points",
      customerId: customer.customer_id,
      pointsAwarded: 0,
      balanceAfter: customer.points_balance,
      entryId: null,
    };
  }

  const entryId = randomUUID();
  const reason = sliceCodePoints(
    `Hive Points earned for order ${orderId}`,
    500,
  );

  await client.query("SAVEPOINT loyalty_order_earn");
  try {
    const updated = (
      await client.query<{ points_balance: number }>(
        `UPDATE customer_accounts
         SET points_balance = points_balance + $2,
             revision = revision + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE customer_id = $1
         RETURNING points_balance`,
        [customer.customer_id, earned],
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO loyalty_ledger (
         entry_id, customer_id, points_delta, balance_after, entry_type,
         order_key, stand_sale_id, feedback_id, voucher_id, operation_id, reason
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        entryId,
        customer.customer_id,
        earned,
        updated.points_balance,
        "order_earn",
        orderId,
        null,
        null,
        null,
        operationId,
        reason,
      ],
    );
    await client.query("RELEASE SAVEPOINT loyalty_order_earn");

    return {
      status: "awarded",
      customerId: customer.customer_id,
      pointsAwarded: earned,
      balanceAfter: updated.points_balance,
      entryId,
    };
  } catch (error) {
    const info = dbErrorInfo(error);
    if (
      info.code === "23505" &&
      (info.constraint === "loyalty_ledger_order_entry_unique" ||
        info.constraint === "loyalty_ledger_operation_id_key")
    ) {
      await client.query("ROLLBACK TO SAVEPOINT loyalty_order_earn");
      const raced = (
        await client.query<LedgerRow>(
          `SELECT entry_id, customer_id, points_delta, balance_after, entry_type
           FROM loyalty_ledger
           WHERE order_key = $1 AND entry_type = $2`,
          [orderId, "order_earn"],
        )
      ).rows[0];
      if (!raced) {
        throw new LoyaltyBoundaryError(
          409,
          "OPERATION_CONFLICT",
          "This operation ID was already used for a different request.",
        );
      }
      return {
        status: "already_processed",
        customerId: raced.customer_id,
        pointsAwarded: raced.points_delta,
        balanceAfter: raced.balance_after,
        entryId: raced.entry_id,
      };
    }
    throw error;
  }
}

export async function awardStandSaleLoyaltyPoints(
  client: PoolClient,
  input: {
    saleId: string;
    buyerEmail?: string | null | undefined;
    lines: readonly LoyaltyOrderLineRecord[];
    operationId?: string | undefined;
    randomBytesFn?: (size: number) => Uint8Array;
  },
): Promise<AwardLoyaltyPointsResult> {
  const saleId = requireUuid(input.saleId, "saleId");
  const operationId =
    input.operationId !== undefined
      ? requireUuid(input.operationId, "operationId")
      : deterministicUuid("stand-sale-earn", saleId);

  const trimmedEmail =
    typeof input.buyerEmail === "string" ? input.buyerEmail.trim() : "";
  if (!trimmedEmail) {
    return {
      status: "skipped",
      reason: "missing_buyer_email",
      customerId: null,
      pointsAwarded: 0,
      balanceAfter: null,
      entryId: null,
    };
  }

  // Validate customer email upfront even if loyalty is disabled so bad input never silently succeeds.
  let normalizedEmail: string;
  try {
    normalizedEmail = normalizeCustomerEmail(trimmedEmail);
  } catch (error) {
    if (error instanceof ReferralInputError) {
      throw new LoyaltyBoundaryError(
        400,
        "INVALID_CUSTOMER_EMAIL",
        error.message,
      );
    }
    throw error;
  }

  const settings = await readLoyaltySettings(client);
  if (!settings.loyaltyEnabled) {
    return {
      status: "skipped",
      reason: "loyalty_disabled",
      customerId: null,
      pointsAwarded: 0,
      balanceAfter: null,
      entryId: null,
    };
  }

  const existing = (
    await client.query<LedgerRow>(
      `SELECT entry_id, customer_id, points_delta, balance_after, entry_type
       FROM loyalty_ledger
       WHERE stand_sale_id = $1 AND entry_type = 'stand_sale_earn'`,
      [saleId],
    )
  ).rows[0];
  if (existing) {
    return {
      status: "already_processed",
      customerId: existing.customer_id,
      pointsAwarded: existing.points_delta,
      balanceAfter: existing.balance_after,
      entryId: existing.entry_id,
    };
  }

  const resolvedLines = await resolveLineBarEquivalents(client, input.lines);
  let earned: number;
  try {
    earned = calculateOrderEarnPoints(resolvedLines, settings.policy, {
      paymentChannel: "stand_sale",
    });
  } catch (error) {
    if (error instanceof LoyaltyInputError) {
      throw new LoyaltyBoundaryError(
        400,
        "INVALID_LOYALTY_INPUT",
        error.message,
      );
    }
    throw error;
  }

  const customer = await upsertCustomerAccountByEmail(
    client,
    normalizedEmail,
    input.randomBytesFn ?? randomBytes,
  );

  if (earned <= 0) {
    return {
      status: "skipped",
      reason: "zero_points",
      customerId: customer.customer_id,
      pointsAwarded: 0,
      balanceAfter: customer.points_balance,
      entryId: null,
    };
  }

  const entryId = randomUUID();
  const reason = sliceCodePoints(
    `Hive Points earned from stand sale ${saleId}`,
    500,
  );

  await client.query("SAVEPOINT loyalty_stand_sale_earn");
  try {
    const updated = (
      await client.query<{ points_balance: number }>(
        `UPDATE customer_accounts
         SET points_balance = points_balance + $2,
             revision = revision + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE customer_id = $1
         RETURNING points_balance`,
        [customer.customer_id, earned],
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO loyalty_ledger (
         entry_id, customer_id, points_delta, balance_after, entry_type,
         order_key, stand_sale_id, feedback_id, voucher_id, operation_id, reason
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        entryId,
        customer.customer_id,
        earned,
        updated.points_balance,
        "stand_sale_earn",
        null,
        saleId,
        null,
        null,
        operationId,
        reason,
      ],
    );
    await client.query("RELEASE SAVEPOINT loyalty_stand_sale_earn");

    return {
      status: "awarded",
      customerId: customer.customer_id,
      pointsAwarded: earned,
      balanceAfter: updated.points_balance,
      entryId,
    };
  } catch (error) {
    const info = dbErrorInfo(error);
    if (
      info.code === "23505" &&
      (info.constraint === "loyalty_ledger_stand_sale_earn_unique" ||
        info.constraint === "loyalty_ledger_operation_id_key")
    ) {
      await client.query("ROLLBACK TO SAVEPOINT loyalty_stand_sale_earn");
      const raced = (
        await client.query<LedgerRow>(
          `SELECT entry_id, customer_id, points_delta, balance_after, entry_type
           FROM loyalty_ledger
           WHERE stand_sale_id = $1 AND entry_type = 'stand_sale_earn'`,
          [saleId],
        )
      ).rows[0];
      if (!raced) {
        throw new LoyaltyBoundaryError(
          409,
          "OPERATION_CONFLICT",
          "This operation ID was already used for a different request.",
        );
      }
      return {
        status: "already_processed",
        customerId: raced.customer_id,
        pointsAwarded: raced.points_delta,
        balanceAfter: raced.balance_after,
        entryId: raced.entry_id,
      };
    }
    throw error;
  }
}

export async function clawbackOrderLoyaltyPoints(
  client: PoolClient,
  input: {
    orderId: string;
    operationId?: string | undefined;
    reason?: string | undefined;
  },
): Promise<ClawbackLoyaltyPointsResult> {
  const orderId = requireUuid(input.orderId, "orderId");
  const operationId =
    input.operationId !== undefined
      ? requireUuid(input.operationId, "operationId")
      : deterministicUuid("refund-clawback", orderId);

  const existingClawback = (
    await client.query<LedgerRow>(
      `SELECT entry_id, customer_id, points_delta, balance_after, entry_type
       FROM loyalty_ledger
       WHERE order_key = $1 AND entry_type = $2`,
      [orderId, "refund_clawback"],
    )
  ).rows[0];
  if (existingClawback) {
    return {
      status: "already_processed",
      customerId: existingClawback.customer_id,
      earnedPoints: null,
      clawbackDelta: existingClawback.points_delta,
      balanceAfter: existingClawback.balance_after,
      unrecoveredShortfall: 0,
      entryId: existingClawback.entry_id,
    };
  }

  const earnEntry = (
    await client.query<LedgerRow>(
      `SELECT entry_id, customer_id, points_delta, balance_after, entry_type
       FROM loyalty_ledger
       WHERE order_key = $1 AND entry_type = $2`,
      [orderId, "order_earn"],
    )
  ).rows[0];
  if (!earnEntry) {
    return {
      status: "no_points_earned",
      customerId: null,
      earnedPoints: 0,
      clawbackDelta: 0,
      balanceAfter: null,
      unrecoveredShortfall: 0,
      entryId: null,
    };
  }

  const customer = (
    await client.query<CustomerRow>(
      `SELECT customer_id, referral_code, points_balance, revision
       FROM customer_accounts
       WHERE customer_id = $1
       FOR UPDATE`,
      [earnEntry.customer_id],
    )
  ).rows[0];
  if (!customer) {
    throw new LoyaltyBoundaryError(
      404,
      "LOYALTY_ACCOUNT_NOT_FOUND",
      "Linked loyalty account was not found.",
    );
  }

  const clawback = calculateRefundClawback(
    earnEntry.points_delta,
    customer.points_balance,
  );

  // loyalty_ledger enforces points_delta < 0 for refund_clawback; if balance is already 0,
  // report the unrecovered shortfall without violating the append-only non-zero check constraint.
  if (clawback.clawbackDelta === 0) {
    return {
      status: "zero_balance_shortfall",
      customerId: customer.customer_id,
      earnedPoints: earnEntry.points_delta,
      clawbackDelta: 0,
      balanceAfter: clawback.nextBalance,
      unrecoveredShortfall: clawback.unrecoveredShortfall,
      entryId: null,
    };
  }

  const baseReason =
    typeof input.reason === "string" &&
    input.reason.trim().length > 0 &&
    !CONTROL_CHAR_PATTERN.test(input.reason)
      ? input.reason.trim()
      : `Refund clawback for order ${orderId}`;
  const fullReason = sliceCodePoints(
    clawback.unrecoveredShortfall > 0
      ? `${baseReason} (${clawback.unrecoveredShortfall} pts unrecovered shortfall; balance clamped to 0)`
      : baseReason,
    500,
  );

  const entryId = randomUUID();
  await client.query("SAVEPOINT loyalty_refund_clawback");
  try {
    await client.query(
      `UPDATE customer_accounts
       SET points_balance = $2,
           revision = revision + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [customer.customer_id, clawback.nextBalance],
    );

    await client.query(
      `INSERT INTO loyalty_ledger (
         entry_id, customer_id, points_delta, balance_after, entry_type,
         order_key, stand_sale_id, feedback_id, voucher_id, operation_id, reason
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        entryId,
        customer.customer_id,
        clawback.clawbackDelta,
        clawback.nextBalance,
        "refund_clawback",
        orderId,
        null,
        null,
        null,
        operationId,
        fullReason,
      ],
    );
    await client.query("RELEASE SAVEPOINT loyalty_refund_clawback");

    return {
      status: "clawed_back",
      customerId: customer.customer_id,
      earnedPoints: earnEntry.points_delta,
      clawbackDelta: clawback.clawbackDelta,
      balanceAfter: clawback.nextBalance,
      unrecoveredShortfall: clawback.unrecoveredShortfall,
      entryId,
    };
  } catch (error) {
    const info = dbErrorInfo(error);
    if (
      info.code === "23505" &&
      (info.constraint === "loyalty_ledger_order_entry_unique" ||
        info.constraint === "loyalty_ledger_operation_id_key")
    ) {
      await client.query("ROLLBACK TO SAVEPOINT loyalty_refund_clawback");
      const raced = (
        await client.query<LedgerRow>(
          `SELECT entry_id, customer_id, points_delta, balance_after, entry_type
           FROM loyalty_ledger
           WHERE order_key = $1 AND entry_type = $2`,
          [orderId, "refund_clawback"],
        )
      ).rows[0];
      if (!raced) {
        throw new LoyaltyBoundaryError(
          409,
          "OPERATION_CONFLICT",
          "This operation ID was already used for a different request.",
        );
      }
      return {
        status: "already_processed",
        customerId: raced.customer_id,
        earnedPoints: earnEntry.points_delta,
        clawbackDelta: raced.points_delta,
        balanceAfter: raced.balance_after,
        unrecoveredShortfall: 0,
        entryId: raced.entry_id,
      };
    }
    throw error;
  }
}

async function buildCustomerRewardsSummary(
  client: PoolClient,
  customer: CustomerRow | null,
  settings: GrowthLoyaltySettings,
  cleanOrigin: string,
  now: number,
): Promise<BuyerRewardsSummary> {
  if (!customer) {
    return {
      enrolled: false,
      loyaltyEnabled: settings.loyaltyEnabled,
      pointsBalance: 0,
      policy: settings.policy,
      freeBarMaxValueMinor: settings.freeBarMaxValueMinor,
      progress: computeHoneycombProgress(0, settings.policy),
      referralCode: null,
      referralUrl: null,
      activeVouchers: [],
      recentLedger: [],
    };
  }

  const voucherRows = (
    await client.query<{
      voucherId: string;
      code: string;
      source: string;
      kind: "free_bar" | "percent_off";
      maxValueMinor: number | null;
      percentBps: number | null;
      state: string;
      expiresAt: Date | string | null;
      createdAt: Date | string;
    }>(
      `SELECT voucher_id AS "voucherId", code, source, kind,
              max_value_minor AS "maxValueMinor", percent_bps AS "percentBps",
              state, expires_at AS "expiresAt", created_at AS "createdAt"
       FROM reward_vouchers
       WHERE customer_id = $1
         AND state = 'active'
         AND (expires_at IS NULL OR expires_at > $2)
       ORDER BY created_at DESC, voucher_id DESC
       LIMIT 20`,
      [customer.customer_id, new Date(now)],
    )
  ).rows;

  const ledgerRows = (
    await client.query<{
      entryId: string;
      pointsDelta: number;
      balanceAfter: number;
      entryType: string;
      reason: string;
      createdAt: Date | string;
    }>(
      `SELECT entry_id AS "entryId", points_delta AS "pointsDelta",
              balance_after AS "balanceAfter", entry_type AS "entryType",
              reason, created_at AS "createdAt"
       FROM loyalty_ledger
       WHERE customer_id = $1
       ORDER BY created_at DESC, entry_id DESC
       LIMIT 15`,
      [customer.customer_id],
    )
  ).rows;

  const balance = Number(customer.points_balance);
  return {
    enrolled: true,
    loyaltyEnabled: settings.loyaltyEnabled,
    pointsBalance: balance,
    policy: settings.policy,
    freeBarMaxValueMinor: settings.freeBarMaxValueMinor,
    progress: computeHoneycombProgress(balance, settings.policy),
    referralCode: customer.referral_code,
    referralUrl: `${cleanOrigin}/r/${customer.referral_code}`,
    activeVouchers: voucherRows.map((row) => ({
      voucherId: row.voucherId,
      code: row.code,
      source: row.source,
      kind: row.kind,
      maxValueMinor: row.maxValueMinor,
      percentBps: row.percentBps,
      state: row.state,
      expiresAt: row.expiresAt ? isoString(row.expiresAt) : null,
      createdAt: isoString(row.createdAt),
    })),
    recentLedger: ledgerRows.map((row) => ({
      entryId: row.entryId,
      pointsDelta: Number(row.pointsDelta),
      balanceAfter: Number(row.balanceAfter),
      entryType: row.entryType,
      reason: row.reason,
      createdAt: isoString(row.createdAt),
    })),
  };
}

export async function getCustomerRewardsSummaryById(
  pool: Pool,
  customerId: string,
  options?: { siteOrigin?: string | undefined; now?: number | undefined },
): Promise<BuyerRewardsSummary> {
  const id = requireUuid(customerId, "customerId");
  const now = options?.now ?? Date.now();
  const cleanOrigin = normalizeOrigin(options?.siteOrigin);

  return runTransaction(
    pool,
    async (client) => {
      const settings = await readLoyaltySettings(client);
      const customer =
        (
          await client.query<CustomerRow>(
            `SELECT customer_id, email_normalized, email_hash, alias_guard_hash,
                    referral_code, points_balance, revision
             FROM customer_accounts
             WHERE customer_id = $1`,
            [id],
          )
        ).rows[0] ?? null;
      return buildCustomerRewardsSummary(
        client,
        customer,
        settings,
        cleanOrigin,
        now,
      );
    },
    true,
  );
}

export async function getBuyerRewardsSummary(
  pool: Pool,
  buyerHash: string,
  options?: { siteOrigin?: string | undefined; now?: number | undefined },
): Promise<BuyerRewardsSummary> {
  const hash = requireBuyerHash(buyerHash);
  const now = options?.now ?? Date.now();
  const cleanOrigin = normalizeOrigin(options?.siteOrigin);

  return runTransaction(
    pool,
    async (client) => {
      const settings = await readLoyaltySettings(client);
      const customer = await resolveBuyerCustomer(client, hash, now);
      return buildCustomerRewardsSummary(
        client,
        customer,
        settings,
        cleanOrigin,
        now,
      );
    },
    true,
  );
}

export async function claimFreeBarVoucher(
  pool: Pool,
  input: {
    buyerHash?: string | undefined;
    customerId?: string | undefined;
    operationId: string;
    siteOrigin?: string | undefined;
    now?: number | undefined;
    randomBytesFn?: (size: number) => Uint8Array;
  },
): Promise<ClaimFreeBarVoucherResult> {
  const directCustomerId = input.customerId
    ? requireUuid(input.customerId, "customerId")
    : null;
  const hash = directCustomerId
    ? null
    : requireBuyerHash(input.buyerHash ?? "");
  const operationId = requireUuid(input.operationId, "operationId");
  const now = input.now ?? Date.now();
  const rng = input.randomBytesFn ?? randomBytes;

  return runTransaction(pool, async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
      [`loyalty-claim:${operationId}`],
    );

    const settings = await readLoyaltySettings(client);
    const resolved = directCustomerId
      ? ((
          await client.query<CustomerRow>(
            `SELECT customer_id, email_normalized, email_hash, alias_guard_hash,
                    referral_code, points_balance, revision
             FROM customer_accounts
             WHERE customer_id = $1`,
            [directCustomerId],
          )
        ).rows[0] ?? null)
      : await resolveBuyerCustomer(client, hash!, now);
    if (!resolved) {
      throw new LoyaltyBoundaryError(
        404,
        "LOYALTY_ACCOUNT_NOT_FOUND",
        "No Hive Rewards account is linked to this browser yet.",
      );
    }

    const existing = (
      await client.query<{
        entry_id: string;
        customer_id: string;
        entry_type: string;
        points_delta: number;
        balance_after: number;
        voucher_id: string | null;
        code: string | null;
        source: string | null;
        kind: "free_bar" | "percent_off" | null;
        max_value_minor: number | null;
        percent_bps: number | null;
        state: string | null;
        expires_at: Date | string | null;
        voucher_created_at: Date | string | null;
      }>(
        `SELECT l.entry_id, l.customer_id, l.entry_type, l.points_delta, l.balance_after, l.voucher_id,
                v.code, v.source, v.kind, v.max_value_minor, v.percent_bps,
                v.state, v.expires_at, v.created_at AS voucher_created_at
         FROM loyalty_ledger l
         LEFT JOIN reward_vouchers v ON v.voucher_id = l.voucher_id
         WHERE l.operation_id = $1`,
        [operationId],
      )
    ).rows[0];

    if (existing) {
      if (
        existing.customer_id !== resolved.customer_id ||
        existing.entry_type !== "voucher_redeem" ||
        !existing.voucher_id ||
        !existing.code ||
        !existing.source ||
        !existing.kind ||
        !existing.state ||
        !existing.voucher_created_at
      ) {
        throw new LoyaltyBoundaryError(
          409,
          "OPERATION_CONFLICT",
          "This operation ID was already used for a different request.",
        );
      }
      const balanceAfter = Number(existing.balance_after);
      return {
        voucher: {
          voucherId: existing.voucher_id,
          code: existing.code,
          source: existing.source,
          kind: existing.kind,
          maxValueMinor: existing.max_value_minor,
          percentBps: existing.percent_bps,
          state: existing.state,
          expiresAt: existing.expires_at
            ? isoString(existing.expires_at)
            : null,
          createdAt: isoString(existing.voucher_created_at),
        },
        pointsSpent: Math.abs(Number(existing.points_delta)),
        pointsBalance: balanceAfter,
        progress: computeHoneycombProgress(balanceAfter, settings.policy),
        entryId: existing.entry_id,
        replayed: true,
      };
    }

    const customer = (
      await client.query<CustomerRow>(
        `SELECT customer_id, referral_code, points_balance, revision
         FROM customer_accounts
         WHERE customer_id = $1
         FOR UPDATE`,
        [resolved.customer_id],
      )
    ).rows[0];
    if (!customer) {
      throw new LoyaltyBoundaryError(
        404,
        "LOYALTY_ACCOUNT_NOT_FOUND",
        "No Hive Rewards account is linked to this browser yet.",
      );
    }

    if (!settings.loyaltyEnabled) {
      throw new LoyaltyBoundaryError(
        409,
        "LOYALTY_DISABLED",
        "Hive Points redemptions are currently paused.",
      );
    }

    const requiredPoints = settings.policy.pointsForFreeBar;
    const currentBalance = Number(customer.points_balance);
    if (currentBalance < requiredPoints) {
      const remaining = requiredPoints - currentBalance;
      throw new LoyaltyBoundaryError(
        409,
        "INSUFFICIENT_POINTS",
        `You need ${remaining} more Hive Points to claim a Free 4 oz Bar voucher.`,
        {
          pointsBalance: currentBalance,
          pointsRequired: requiredPoints,
          pointsRemaining: remaining,
        },
      );
    }

    const decremented = (
      await client.query<{ points_balance: number }>(
        `UPDATE customer_accounts
         SET points_balance = points_balance - $2,
             revision = revision + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE customer_id = $1 AND points_balance >= $2
         RETURNING points_balance`,
        [customer.customer_id, requiredPoints],
      )
    ).rows[0];
    if (!decremented) {
      throw new LoyaltyBoundaryError(
        409,
        "INSUFFICIENT_POINTS",
        "Your Hive Points balance changed before redemption completed.",
      );
    }

    let voucher: LoyaltyVoucherSummary | null = null;
    for (let attempt = 0; attempt < MAX_CODE_RETRIES; attempt++) {
      const candidateVoucherId = randomUUID();
      const candidateCode = generateReadableCode("FREE", rng, 6);
      const insertedVoucher = (
        await client.query<{
          voucherId: string;
          code: string;
          source: string;
          kind: "free_bar" | "percent_off";
          maxValueMinor: number | null;
          percentBps: number | null;
          state: string;
          expiresAt: Date | string | null;
          createdAt: Date | string;
        }>(
          `INSERT INTO reward_vouchers (
             voucher_id, code, customer_id, source, kind, max_value_minor, state
           ) VALUES ($1, $2, $3, $4, $5, $6, 'active')
           ON CONFLICT (code) DO NOTHING
           RETURNING voucher_id AS "voucherId", code, source, kind,
                     max_value_minor AS "maxValueMinor", percent_bps AS "percentBps",
                     state, expires_at AS "expiresAt", created_at AS "createdAt"`,
          [
            candidateVoucherId,
            candidateCode,
            customer.customer_id,
            "loyalty_500",
            "free_bar",
            settings.freeBarMaxValueMinor,
          ],
        )
      ).rows[0];
      if (insertedVoucher) {
        voucher = {
          voucherId: insertedVoucher.voucherId,
          code: insertedVoucher.code,
          source: insertedVoucher.source,
          kind: insertedVoucher.kind,
          maxValueMinor: insertedVoucher.maxValueMinor,
          percentBps: insertedVoucher.percentBps,
          state: insertedVoucher.state,
          expiresAt: insertedVoucher.expiresAt
            ? isoString(insertedVoucher.expiresAt)
            : null,
          createdAt: isoString(insertedVoucher.createdAt),
        };
        break;
      }
    }

    if (!voucher) {
      throw new LoyaltyBoundaryError(
        503,
        "VOUCHER_CODE_EXHAUSTED",
        "Could not allocate a unique Free Bar voucher code right now. Please retry.",
      );
    }

    const entryId = randomUUID();
    const nextBalance = Number(decremented.points_balance);
    const reason = sliceCodePoints(
      `Redeemed ${requiredPoints} Hive Points for Free Bar voucher ${voucher.code}`,
      500,
    );

    await client.query(
      `INSERT INTO loyalty_ledger (
         entry_id, customer_id, points_delta, balance_after, entry_type,
         order_key, stand_sale_id, feedback_id, voucher_id, operation_id, reason
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        entryId,
        customer.customer_id,
        -requiredPoints,
        nextBalance,
        "voucher_redeem",
        null,
        null,
        null,
        voucher.voucherId,
        operationId,
        reason,
      ],
    );

    return {
      voucher,
      pointsSpent: requiredPoints,
      pointsBalance: nextBalance,
      progress: computeHoneycombProgress(nextBalance, settings.policy),
      entryId,
      replayed: false,
    };
  });
}

export async function adjustCustomerLoyaltyPoints(
  pool: Pool,
  input: {
    customerId: string;
    pointsDelta: number;
    reason: string;
    actorId: string;
    operationId: string;
  },
): Promise<AdjustCustomerLoyaltyPointsResult> {
  const customerId = requireUuid(input.customerId, "customerId");
  const operationId = requireUuid(input.operationId, "operationId");
  if (typeof input.actorId !== "string" || !ACTOR_PATTERN.test(input.actorId)) {
    throw new LoyaltyBoundaryError(
      400,
      "INVALID_LOYALTY_INPUT",
      "A trusted operator identity is required.",
    );
  }
  if (
    typeof input.pointsDelta !== "number" ||
    !Number.isSafeInteger(input.pointsDelta) ||
    input.pointsDelta === 0 ||
    Math.abs(input.pointsDelta) > 100_000
  ) {
    throw new LoyaltyBoundaryError(
      400,
      "INVALID_LOYALTY_INPUT",
      "pointsDelta must be a non-zero whole number between -100000 and 100000.",
    );
  }
  if (
    typeof input.reason !== "string" ||
    !input.reason.isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(input.reason) ||
    !input.reason.trim() ||
    [...input.reason.trim()].length > 500
  ) {
    throw new LoyaltyBoundaryError(
      400,
      "INVALID_LOYALTY_INPUT",
      "A non-empty adjustment reason of at most 500 characters is required.",
    );
  }
  const cleanReason = input.reason.trim();
  const requestHash = createHash("sha256")
    .update(
      canonicalJson({
        action: "loyalty_adjust",
        actorId: input.actorId,
        customerId,
        pointsDelta: input.pointsDelta,
        reason: cleanReason,
      }),
    )
    .digest("hex");

  return runTransaction(pool, async (client) => {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
      [operationId],
    );

    const previous = (
      await client.query<{
        request_hash: string;
        result: Omit<AdjustCustomerLoyaltyPointsResult, "replayed">;
      }>(
        `SELECT request_hash, result FROM admin_operations WHERE operation_id = $1`,
        [operationId],
      )
    ).rows[0];
    if (previous) {
      if (previous.request_hash !== requestHash) {
        throw new LoyaltyBoundaryError(
          409,
          "OPERATION_CONFLICT",
          "This operation ID was already used for a different request.",
        );
      }
      return { ...previous.result, replayed: true };
    }

    const customer = (
      await client.query<CustomerRow>(
        `SELECT customer_id, referral_code, points_balance, revision
         FROM customer_accounts
         WHERE customer_id = $1
         FOR UPDATE`,
        [customerId],
      )
    ).rows[0];
    if (!customer) {
      throw new LoyaltyBoundaryError(
        404,
        "LOYALTY_ACCOUNT_NOT_FOUND",
        "Customer loyalty account was not found.",
      );
    }

    const beforeBalance = Number(customer.points_balance);
    const nextBalance = beforeBalance + input.pointsDelta;
    if (nextBalance < 0) {
      throw new LoyaltyBoundaryError(
        409,
        "INSUFFICIENT_POINTS",
        "This adjustment would make the customer's Hive Points balance negative.",
      );
    }

    await client.query(
      `UPDATE customer_accounts
       SET points_balance = $2,
           revision = revision + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE customer_id = $1`,
      [customerId, nextBalance],
    );

    const entryId = randomUUID();
    await client.query(
      `INSERT INTO loyalty_ledger (
         entry_id, customer_id, points_delta, balance_after, entry_type,
         order_key, stand_sale_id, feedback_id, voucher_id, operation_id, reason
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        entryId,
        customerId,
        input.pointsDelta,
        nextBalance,
        "admin_adjustment",
        null,
        null,
        null,
        null,
        operationId,
        cleanReason,
      ],
    );

    const result: Omit<AdjustCustomerLoyaltyPointsResult, "replayed"> = {
      customerId,
      pointsDelta: input.pointsDelta,
      balanceAfter: nextBalance,
      entryId,
    };

    await client.query(
      `INSERT INTO admin_operations (
         operation_id, actor_key, action, resource_key, request_hash,
         before_data, after_data, result
       ) VALUES ($1,$2,'loyalty_adjust',$3,$4,$5::jsonb,$6::jsonb,$7::jsonb)`,
      [
        operationId,
        input.actorId,
        customerId,
        requestHash,
        JSON.stringify({ customerId, pointsBalance: beforeBalance }),
        JSON.stringify({ customerId, pointsBalance: nextBalance, entryId }),
        JSON.stringify(result),
      ],
    );

    return { ...result, replayed: false };
  });
}
