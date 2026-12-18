import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { AdminError, adminError } from "../admin/errors.ts";
import {
  ReferralInputError,
  computeAliasGuardHash,
  computeEmailHash,
  evaluateReferralEligibility,
  generateReadableCode,
  normalizeCustomerEmail,
  validateReferralCode,
  type ReferralRejectionReason,
} from "../../domain/referrals.ts";

export const REFERRAL_COOKIE_MAX_AGE_SECONDS = 2_592_000;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTOR_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;
const CANONICAL_REFERRAL_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,31}$/;
const EPOCH_PATTERN = /^\d{10,12}$/;
const BASE64URL_MAC_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const MAX_CODE_RETRIES = 12;
const MAX_INTEGER = 2_147_483_647;
const MAX_COOKIE_HEADER_LENGTH = 16_384;
const MAX_COOKIE_VALUE_LENGTH = 256;

const AMBASSADOR_CREATE_ALLOWED_KEYS = [
  "operationId",
  "email",
  "displayFirstName",
  "referralCode",
] as const;

const GROWTH_SETTINGS_ALLOWED_KEYS = [
  "operationId",
  "expectedRevision",
  "loyaltyEnabled",
  "pointsPerBar",
  "pointsForFreeBar",
  "signupBonusPoints",
  "feedbackBonusPoints",
  "referralsEnabled",
  "referredDiscountBps",
  "minQualifyingReferralMinor",
  "maxReferralRewardsPerMonth",
  "freeBarMaxValueMinor",
] as const;

export interface ReferralCookieOptions {
  secret?: string;
  now?: number;
  maxAgeSeconds?: number;
}

export interface GrowthSettings {
  loyaltyEnabled: boolean;
  pointsPerBar: number;
  pointsForFreeBar: number;
  signupBonusPoints?: number;
  feedbackBonusPoints: number;
  referralsEnabled: boolean;
  referredDiscountBps: number;
  minQualifyingReferralMinor: number;
  maxReferralRewardsPerMonth: number;
  freeBarMaxValueMinor: number;
  revision: number;
  updatedAt: string;
}

export interface SettleOrderReferralInput {
  orderId: string;
  buyerEmail: string;
  buyerHash?: string | null | undefined;
  orderSubtotalMinor: number;
  referralCode?: string | null | undefined;
}

export interface IssuedReferralVoucher {
  voucherId: string;
  code: string;
  customerId: string;
  source: "referral_reward";
  kind: "free_bar";
  maxValueMinor: number;
  state: "active";
  sourceOrderKey: string;
}

export type SettleOrderReferralResult =
  | { status: "skipped"; reason?: string }
  | {
      status: "already_processed";
      referralId: string;
      state: string;
      voucherId: string | null;
    }
  | {
      status: "rejected";
      reason: ReferralRejectionReason;
      referralId: string | null;
    }
  | {
      status: "reward_issued";
      referralId: string;
      referrerCustomerId: string;
      referredCustomerId: string;
      voucher: IssuedReferralVoucher;
    };

export type ClawbackOrderReferralResult =
  | { status: "skipped"; referralId?: string }
  | {
      status: "already_voided";
      referralId: string;
      voucherId: string | null;
    }
  | {
      status: "voided";
      referralId: string;
      voucherId: string | null;
      voucherVoided: boolean;
    };

export interface AdminAmbassadorRecord {
  customerId: string;
  email: string;
  displayFirstName: string | null;
  referralCode: string;
  isAmbassador: boolean;
  pointsBalance: number;
  referralCount: number;
  issuedFreeBars: number;
  voidedReferrals: number;
  rejectedReferrals: number;
  activeFreeBarVouchers: number;
  cardPrintUrl: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface AdminAmbassadorsWorkspace {
  ambassadors: AdminAmbassadorRecord[];
  settings: GrowthSettings;
  total: number;
}

export interface CreateAdminAmbassadorResult {
  ambassador: AdminAmbassadorRecord;
  created: boolean;
  promoted: boolean;
  replayed: boolean;
}

export interface UpdateGrowthSettingsResult {
  settings: GrowthSettings;
  replayed: boolean;
}

interface GrowthSettingsRow extends QueryResultRow {
  loyalty_enabled: boolean;
  points_per_bar: number;
  points_for_free_bar: number;
  signup_bonus_points?: number;
  feedback_bonus_points: number;
  referrals_enabled: boolean;
  referred_discount_bps: number;
  min_qualifying_referral_minor: number;
  max_referral_rewards_per_month: number;
  free_bar_max_value_minor: number;
  revision: number;
  updated_at: Date | string;
}

interface CustomerIdentityRow extends QueryResultRow {
  customer_id: string;
  email_normalized: string;
  email_hash: string;
  alias_guard_hash: string;
  referral_code: string;
}

interface AmbassadorStatsRow extends QueryResultRow {
  customer_id: string;
  email_normalized: string;
  display_first_name: string | null;
  referral_code: string;
  is_ambassador: boolean;
  points_balance: number;
  revision: number;
  created_at: Date | string;
  updated_at: Date | string;
  referral_count: number;
  issued_free_bars: number;
  voided_referrals: number;
  rejected_referrals: number;
  active_free_bar_vouchers: number;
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

function isoString(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(String(value)).toISOString();
}

function asPlainObject(input: unknown): Record<string, unknown> | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  return input as Record<string, unknown>;
}

function buildAmbassadorCardPrintUrl(referralCode: string): string {
  return `/inventory/growth/cards?template=ambassador&code=${encodeURIComponent(referralCode)}`;
}

function parseCookieOrigin(siteOrigin: string): {
  secure: boolean;
  cookieName: string;
} {
  let url: URL;
  try {
    url = new URL(siteOrigin);
  } catch {
    throw new ReferralInputError("Storefront origin is invalid.");
  }
  const secure = url.protocol === "https:";
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.origin !== siteOrigin ||
    (!secure && !(url.protocol === "http:" && loopback))
  ) {
    throw new ReferralInputError(
      "Referral cookies require an HTTPS or loopback HTTP storefront origin.",
    );
  }
  return {
    secure,
    cookieName: `${secure ? "__Host-" : "dev-"}hive-ref`,
  };
}

function signReferralPayload(
  secret: string,
  code: string,
  expiresEpoch: number,
): string {
  return createHmac("sha256", secret)
    .update(`true-hive:hive-ref:v1:${code}.${expiresEpoch}`)
    .digest("base64url");
}

function mapGrowthSettings(row: GrowthSettingsRow): GrowthSettings {
  return {
    loyaltyEnabled: Boolean(row.loyalty_enabled),
    pointsPerBar: Number(row.points_per_bar),
    pointsForFreeBar: Number(row.points_for_free_bar),
    signupBonusPoints: Number(row.signup_bonus_points ?? 50),
    feedbackBonusPoints: Number(row.feedback_bonus_points),
    referralsEnabled: Boolean(row.referrals_enabled),
    referredDiscountBps: Number(row.referred_discount_bps),
    minQualifyingReferralMinor: Number(row.min_qualifying_referral_minor),
    maxReferralRewardsPerMonth: Number(row.max_referral_rewards_per_month),
    freeBarMaxValueMinor: Number(row.free_bar_max_value_minor),
    revision: Number(row.revision),
    updatedAt: isoString(row.updated_at),
  };
}

function mapAmbassadorRow(row: AmbassadorStatsRow): AdminAmbassadorRecord {
  return {
    customerId: row.customer_id,
    email: row.email_normalized,
    displayFirstName: row.display_first_name ?? null,
    referralCode: row.referral_code,
    isAmbassador: Boolean(row.is_ambassador),
    pointsBalance: Number(row.points_balance),
    referralCount: Number(row.referral_count),
    issuedFreeBars: Number(row.issued_free_bars),
    voidedReferrals: Number(row.voided_referrals),
    rejectedReferrals: Number(row.rejected_referrals),
    activeFreeBarVouchers: Number(row.active_free_bar_vouchers),
    cardPrintUrl: buildAmbassadorCardPrintUrl(row.referral_code),
    revision: Number(row.revision),
    createdAt: isoString(row.created_at),
    updatedAt: isoString(row.updated_at),
  };
}

async function runTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
  options: { readOnly?: boolean; mapAdminErrors?: boolean } = {},
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query(
      options.readOnly
        ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
        : "BEGIN",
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
    if (options.mapAdminErrors) throw adminError(error);
    throw error;
  } finally {
    client.release(discard);
  }
}

async function fetchAmbassadorById(
  client: PoolClient,
  customerId: string,
): Promise<AdminAmbassadorRecord> {
  const row = (
    await client.query<AmbassadorStatsRow>(
      `SELECT
         ca.customer_id,
         ca.email_normalized,
         ca.display_first_name,
         ca.referral_code,
         ca.is_ambassador,
         ca.points_balance,
         ca.revision,
         ca.created_at,
         ca.updated_at,
         COALESCE(ra.referral_count, 0)::int AS referral_count,
         COALESCE(ra.issued_free_bars, 0)::int AS issued_free_bars,
         COALESCE(ra.voided_referrals, 0)::int AS voided_referrals,
         COALESCE(ra.rejected_referrals, 0)::int AS rejected_referrals,
         COALESCE(rv.active_free_bar_vouchers, 0)::int AS active_free_bar_vouchers
       FROM customer_accounts ca
       LEFT JOIN (
         SELECT
           referrer_customer_id,
           COUNT(*) FILTER (WHERE state IN ('qualified', 'reward_issued'))::int AS referral_count,
           COUNT(*) FILTER (WHERE state = 'reward_issued')::int AS issued_free_bars,
           COUNT(*) FILTER (WHERE state = 'voided_refund')::int AS voided_referrals,
           COUNT(*) FILTER (WHERE state = 'rejected_fraud')::int AS rejected_referrals
         FROM referral_attributions
         WHERE referrer_customer_id = $1
         GROUP BY referrer_customer_id
       ) ra ON ra.referrer_customer_id = ca.customer_id
       LEFT JOIN (
         SELECT
           customer_id,
           COUNT(*) FILTER (WHERE state = 'active')::int AS active_free_bar_vouchers
         FROM reward_vouchers
         WHERE customer_id = $1 AND source = 'referral_reward'
         GROUP BY customer_id
       ) rv ON rv.customer_id = ca.customer_id
       WHERE ca.customer_id = $1`,
      [customerId],
    )
  ).rows[0];
  if (!row) {
    throw new AdminError(404, "NOT_FOUND", "Ambassador account was not found.");
  }
  return mapAmbassadorRow(row);
}

async function upsertBuyerCustomerAccount(
  client: PoolClient,
  normalizedEmail: string,
  rng: (size: number) => Uint8Array,
): Promise<CustomerIdentityRow> {
  const emailHash = computeEmailHash(normalizedEmail);
  const aliasGuardHash = computeAliasGuardHash(normalizedEmail);

  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
    [`customer-email:${emailHash}`],
  );

  const existing = (
    await client.query<CustomerIdentityRow>(
      `SELECT customer_id, email_normalized, email_hash, alias_guard_hash, referral_code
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
    const inserted = await client.query<CustomerIdentityRow>(
      `INSERT INTO customer_accounts (
         customer_id, email_normalized, email_hash, alias_guard_hash, referral_code
       ) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT DO NOTHING
       RETURNING customer_id, email_normalized, email_hash, alias_guard_hash, referral_code`,
      [candidateId, normalizedEmail, emailHash, aliasGuardHash, referralCode],
    );
    if (inserted.rows[0]) return inserted.rows[0];

    const raced = (
      await client.query<CustomerIdentityRow>(
        `SELECT customer_id, email_normalized, email_hash, alias_guard_hash, referral_code
         FROM customer_accounts
         WHERE email_hash = $1
         FOR UPDATE`,
        [emailHash],
      )
    ).rows[0];
    if (raced) return raced;
  }

  throw new Error("Could not allocate a unique customer referral code.");
}

export function referralCookieName(siteOrigin: string): string {
  return parseCookieOrigin(siteOrigin).cookieName;
}

export function createReferralCookie(
  code: string,
  siteOrigin: string,
  options?: ReferralCookieOptions,
): string {
  const normalizedCode = validateReferralCode(code);
  const { secure, cookieName } = parseCookieOrigin(siteOrigin);
  const secret =
    options?.secret !== undefined
      ? options.secret
      : (process.env["ADMIN_CSRF_SECRET"] ?? "");
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("Referral cookie signing secret is not configured.");
  }
  const maxAgeSeconds =
    options?.maxAgeSeconds ?? REFERRAL_COOKIE_MAX_AGE_SECONDS;
  if (
    typeof maxAgeSeconds !== "number" ||
    !Number.isInteger(maxAgeSeconds) ||
    maxAgeSeconds < 1 ||
    maxAgeSeconds > REFERRAL_COOKIE_MAX_AGE_SECONDS
  ) {
    throw new ReferralInputError(
      "Referral cookie max-age must be between 1 and 2592000 seconds.",
    );
  }
  const now = options?.now ?? Date.now();
  if (typeof now !== "number" || !Number.isFinite(now) || now < 0) {
    throw new ReferralInputError("Referral cookie timestamp is invalid.");
  }

  const expiresEpoch = Math.floor(now / 1000) + maxAgeSeconds;
  const mac = signReferralPayload(secret, normalizedCode, expiresEpoch);
  const value = `${normalizedCode}.${expiresEpoch}.${mac}`;
  return `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`;
}

export function readVerifiedReferralCode(
  request: Request,
  siteOrigin: string,
  options?: ReferralCookieOptions,
): string | null {
  let cookieName: string;
  try {
    cookieName = parseCookieOrigin(siteOrigin).cookieName;
  } catch {
    return null;
  }

  const secret =
    options?.secret !== undefined
      ? options.secret
      : (process.env["ADMIN_CSRF_SECRET"] ?? "");
  if (typeof secret !== "string" || secret.length === 0) return null;

  const header = request.headers.get("cookie") ?? "";
  if (!header || header.length > MAX_COOKIE_HEADER_LENGTH) return null;

  const prefix = `${cookieName}=`;
  const matches = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(prefix));
  if (matches.length !== 1) return null;

  const value = matches[0]!.slice(prefix.length);
  if (!value || value.length > MAX_COOKIE_VALUE_LENGTH) return null;

  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [rawCode, rawExpires, rawMac] = parts;
  if (
    !rawCode ||
    !CANONICAL_REFERRAL_CODE_PATTERN.test(rawCode) ||
    !rawExpires ||
    !EPOCH_PATTERN.test(rawExpires) ||
    !rawMac ||
    !BASE64URL_MAC_PATTERN.test(rawMac)
  ) {
    return null;
  }

  const now = options?.now ?? Date.now();
  if (typeof now !== "number" || !Number.isFinite(now)) return null;
  const nowSeconds = now / 1000;
  const expiresEpoch = Number(rawExpires);
  const maxAgeBound = options?.maxAgeSeconds ?? REFERRAL_COOKIE_MAX_AGE_SECONDS;
  if (
    !Number.isSafeInteger(expiresEpoch) ||
    expiresEpoch <= nowSeconds ||
    expiresEpoch > nowSeconds + maxAgeBound + 60
  ) {
    return null;
  }

  const expected = signReferralPayload(secret, rawCode, expiresEpoch);
  const actualBuf = Buffer.from(rawMac, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (
    actualBuf.length !== expectedBuf.length ||
    !timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return null;
  }

  return rawCode;
}

export async function lookupActiveReferralCode(
  pool: Pool,
  rawCode: string,
): Promise<string | null> {
  let code: string;
  try {
    code = validateReferralCode(rawCode);
  } catch (error) {
    if (error instanceof ReferralInputError) return null;
    throw error;
  }

  const result = await pool.query<{ referral_code: string }>(
    `SELECT ca.referral_code
     FROM customer_accounts ca
     JOIN growth_settings gs ON gs.id = 1
     WHERE gs.referrals_enabled = true
       AND ca.referral_code = $1
     LIMIT 1`,
    [code],
  );
  return result.rows[0]?.referral_code ?? null;
}

export async function settleOrderReferral(
  client: PoolClient,
  input: SettleOrderReferralInput,
  options?: { randomBytesFn?: (size: number) => Uint8Array },
): Promise<SettleOrderReferralResult> {
  if (typeof input.orderId !== "string" || !UUID_PATTERN.test(input.orderId)) {
    throw new ReferralInputError("A valid order UUID is required.");
  }
  const orderKey = input.orderId.toLowerCase();

  if (
    typeof input.referralCode !== "string" ||
    input.referralCode.trim().length === 0
  ) {
    return { status: "skipped", reason: "no_referral_code" };
  }

  let referralCode: string;
  try {
    referralCode = validateReferralCode(input.referralCode);
  } catch (error) {
    if (error instanceof ReferralInputError) {
      return { status: "skipped", reason: "invalid_referral_code" };
    }
    throw error;
  }

  const settingsRow = (
    await client.query<GrowthSettingsRow>(
      `SELECT loyalty_enabled, points_per_bar, points_for_free_bar, feedback_bonus_points,
              referrals_enabled, referred_discount_bps, min_qualifying_referral_minor,
              max_referral_rewards_per_month, free_bar_max_value_minor, revision, updated_at
       FROM growth_settings
       WHERE id = 1`,
    )
  ).rows[0];
  if (!settingsRow || !settingsRow.referrals_enabled) {
    return { status: "skipped", reason: "referrals_disabled" };
  }

  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
    [`referral-order:${orderKey}`],
  );

  const existing = (
    await client.query<{
      referral_id: string;
      state: string;
      reward_voucher_id: string | null;
    }>(
      `SELECT referral_id, state, reward_voucher_id
       FROM referral_attributions
       WHERE order_key = $1`,
      [orderKey],
    )
  ).rows[0];
  if (existing) {
    return {
      status: "already_processed",
      referralId: existing.referral_id,
      state: existing.state,
      voucherId: existing.reward_voucher_id ?? null,
    };
  }

  const orderRow = (
    await client.query<{
      order_key: string;
      state: string;
      buyer_hash: string | null;
      customer_id: string | null;
    }>(
      `SELECT order_key, state, buyer_hash, customer_id
       FROM orders
       WHERE order_key = $1
       FOR UPDATE`,
      [orderKey],
    )
  ).rows[0];
  if (!orderRow) {
    throw new ReferralInputError(
      "Order was not found for referral settlement.",
    );
  }
  if (orderRow.state !== "paid" && orderRow.state !== "picked_up") {
    return { status: "skipped", reason: "order_not_paid" };
  }

  if (
    typeof input.buyerEmail !== "string" ||
    input.buyerEmail.trim().length === 0
  ) {
    return { status: "skipped", reason: "missing_buyer_email" };
  }
  const normalizedBuyerEmail = normalizeCustomerEmail(input.buyerEmail);
  const rng = options?.randomBytesFn ?? randomBytes;

  const buyer = await upsertBuyerCustomerAccount(
    client,
    normalizedBuyerEmail,
    rng,
  );

  if (orderRow.customer_id !== buyer.customer_id) {
    await client.query(
      `UPDATE orders
       SET customer_id = $2,
           updated_at = CURRENT_TIMESTAMP
       WHERE order_key = $1`,
      [orderKey, buyer.customer_id],
    );
  }

  const referrer = (
    await client.query<CustomerIdentityRow>(
      `SELECT customer_id, email_normalized, email_hash, alias_guard_hash, referral_code
       FROM customer_accounts
       WHERE referral_code = $1`,
      [referralCode],
    )
  ).rows[0];
  if (!referrer) {
    return { status: "skipped", reason: "referrer_not_found" };
  }

  // Serialize concurrent referral reward evaluations per referrer so monthly caps hold under contention.
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
    [`referral-referrer:${referrer.customer_id}`],
  );

  const priorOrdersRow = (
    await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM orders
       WHERE order_key <> $1
         AND state IN ('paid', 'picked_up', 'partially_refunded', 'refunded')
         AND (customer_id = $2 OR customer_email_hash = $3)`,
      [orderKey, buyer.customer_id, buyer.email_hash],
    )
  ).rows[0];
  const buyerPriorPaidOrders = Number(priorOrdersRow?.count ?? 0);

  const referrerHashRows = (
    await client.query<{ buyer_hash: string }>(
      `SELECT DISTINCT buyer_hash
       FROM orders
       WHERE buyer_hash IS NOT NULL
         AND order_key <> $1
         AND (customer_id = $2 OR customer_email_hash = $3)`,
      [orderKey, referrer.customer_id, referrer.email_hash],
    )
  ).rows;
  const referrerBuyerHashes = referrerHashRows.map((row) => row.buyer_hash);

  const monthlyRewardsRow = (
    await client.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
       FROM referral_attributions
       WHERE referrer_customer_id = $1
         AND state = 'reward_issued'
         AND created_at >= CURRENT_TIMESTAMP - INTERVAL '30 days'`,
      [referrer.customer_id],
    )
  ).rows[0];
  const referrerMonthlyRewardsCount = Number(monthlyRewardsRow?.count ?? 0);

  const resolvedBuyerHash =
    input.buyerHash !== undefined ? input.buyerHash : orderRow.buyer_hash;

  const eligibility = evaluateReferralEligibility({
    referrer: {
      customerId: referrer.customer_id,
      emailHash: referrer.email_hash,
      aliasGuardHash: referrer.alias_guard_hash,
    },
    buyerEmail: normalizedBuyerEmail,
    buyerHash: resolvedBuyerHash,
    referrerBuyerHashes,
    buyerPriorPaidOrders,
    orderSubtotalMinor: input.orderSubtotalMinor,
    minQualifyingMinor: Number(settingsRow.min_qualifying_referral_minor),
    referrerMonthlyRewardsCount,
    maxMonthlyRewards: Number(settingsRow.max_referral_rewards_per_month),
  });

  if (!eligibility.eligible) {
    // DB constraint CHECK (referrer_customer_id <> referred_customer_id) forbids self-rows.
    if (referrer.customer_id === buyer.customer_id) {
      return {
        status: "rejected",
        reason: eligibility.reason,
        referralId: null,
      };
    }
    const referralId = randomUUID();
    await client.query(
      `INSERT INTO referral_attributions (
         referral_id, referrer_customer_id, referred_customer_id,
         order_key, referral_code, state, reward_voucher_id, rejection_reason
       ) VALUES ($1, $2, $3, $4, $5, 'rejected_fraud', NULL, $6)`,
      [
        referralId,
        referrer.customer_id,
        buyer.customer_id,
        orderKey,
        referrer.referral_code,
        eligibility.reason,
      ],
    );
    return {
      status: "rejected",
      reason: eligibility.reason,
      referralId,
    };
  }

  const maxValueMinor = Number(settingsRow.free_bar_max_value_minor);
  let voucherId: string | null = null;
  let voucherCode = "";

  for (let attempt = 0; attempt < MAX_CODE_RETRIES; attempt++) {
    const candidateId = randomUUID();
    const candidateCode = generateReadableCode("FREE", rng, 8);
    const inserted = await client.query<{ voucher_id: string }>(
      `INSERT INTO reward_vouchers (
         voucher_id, code, customer_id, source, kind,
         max_value_minor, percent_bps, state, source_order_key
       ) VALUES ($1, $2, $3, 'referral_reward', 'free_bar', $4, NULL, 'active', $5)
       ON CONFLICT (code) DO NOTHING
       RETURNING voucher_id`,
      [
        candidateId,
        candidateCode,
        referrer.customer_id,
        maxValueMinor,
        orderKey,
      ],
    );
    if (inserted.rows[0]) {
      voucherId = inserted.rows[0].voucher_id;
      voucherCode = candidateCode;
      break;
    }
  }

  if (!voucherId) {
    throw new Error("Could not allocate a unique free bar voucher code.");
  }

  const referralId = randomUUID();
  await client.query(
    `INSERT INTO referral_attributions (
       referral_id, referrer_customer_id, referred_customer_id,
       order_key, referral_code, state, reward_voucher_id, rejection_reason
     ) VALUES ($1, $2, $3, $4, $5, 'reward_issued', $6, NULL)`,
    [
      referralId,
      referrer.customer_id,
      buyer.customer_id,
      orderKey,
      referrer.referral_code,
      voucherId,
    ],
  );

  return {
    status: "reward_issued",
    referralId,
    referrerCustomerId: referrer.customer_id,
    referredCustomerId: buyer.customer_id,
    voucher: {
      voucherId,
      code: voucherCode,
      customerId: referrer.customer_id,
      source: "referral_reward",
      kind: "free_bar",
      maxValueMinor,
      state: "active",
      sourceOrderKey: orderKey,
    },
  };
}

export async function clawbackOrderReferral(
  client: PoolClient,
  orderId: string,
): Promise<ClawbackOrderReferralResult> {
  if (typeof orderId !== "string" || !UUID_PATTERN.test(orderId)) {
    throw new ReferralInputError("A valid order UUID is required.");
  }
  const orderKey = orderId.toLowerCase();

  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
    [`referral-order:${orderKey}`],
  );

  const attribution = (
    await client.query<{
      referral_id: string;
      state: string;
      reward_voucher_id: string | null;
    }>(
      `SELECT referral_id, state, reward_voucher_id
       FROM referral_attributions
       WHERE order_key = $1
       FOR UPDATE`,
      [orderKey],
    )
  ).rows[0];

  if (!attribution) {
    return { status: "skipped" };
  }
  if (attribution.state === "voided_refund") {
    return {
      status: "already_voided",
      referralId: attribution.referral_id,
      voucherId: attribution.reward_voucher_id ?? null,
    };
  }
  if (attribution.state !== "reward_issued") {
    return {
      status: "skipped",
      referralId: attribution.referral_id,
    };
  }

  let voucherVoided = false;
  if (attribution.reward_voucher_id) {
    // Clear reserved_order_key to satisfy reward_vouchers_state_orders_check when voiding reserved vouchers.
    const voided = await client.query<{ voucher_id: string }>(
      `UPDATE reward_vouchers
       SET state = 'voided',
           reserved_order_key = NULL,
           revision = revision + 1,
           updated_at = CURRENT_TIMESTAMP
       WHERE voucher_id = $1
         AND state IN ('active', 'reserved')
       RETURNING voucher_id`,
      [attribution.reward_voucher_id],
    );
    voucherVoided = (voided.rowCount ?? 0) > 0;
  }

  await client.query(
    `UPDATE referral_attributions
     SET state = 'voided_refund',
         updated_at = CURRENT_TIMESTAMP
     WHERE referral_id = $1`,
    [attribution.referral_id],
  );

  return {
    status: "voided",
    referralId: attribution.referral_id,
    voucherId: attribution.reward_voucher_id ?? null,
    voucherVoided,
  };
}

export async function getGrowthSettings(
  db: Pool | PoolClient,
): Promise<GrowthSettings> {
  try {
    const row = (
      await db.query<GrowthSettingsRow>(
        `SELECT loyalty_enabled, points_per_bar, points_for_free_bar, signup_bonus_points, feedback_bonus_points,
                referrals_enabled, referred_discount_bps, min_qualifying_referral_minor,
                max_referral_rewards_per_month, free_bar_max_value_minor, revision, updated_at
         FROM growth_settings
         WHERE id = 1`,
      )
    ).rows[0];
    if (!row) {
      throw new AdminError(
        503,
        "ADMIN_UNAVAILABLE",
        "Growth settings are unavailable.",
      );
    }
    return mapGrowthSettings(row);
  } catch (error) {
    throw adminError(error);
  }
}

interface ValidatedGrowthSettingsUpdate {
  operationId: string;
  expectedRevision: number;
  updates: {
    loyaltyEnabled?: boolean;
    pointsPerBar?: number;
    pointsForFreeBar?: number;
    signupBonusPoints?: number;
    feedbackBonusPoints?: number;
    referralsEnabled?: boolean;
    referredDiscountBps?: number;
    minQualifyingReferralMinor?: number;
    maxReferralRewardsPerMonth?: number;
    freeBarMaxValueMinor?: number;
  };
}

function validateIntegerKnob(
  raw: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  label: string,
): number | undefined {
  if (raw[key] === undefined) return undefined;
  const value = raw[key];
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      `${label} must be a whole number between ${min} and ${max}.`,
      { [key]: `Enter a whole number between ${min} and ${max}.` },
    );
  }
  return value;
}

function validateBooleanKnob(
  raw: Record<string, unknown>,
  key: string,
  label: string,
): boolean | undefined {
  if (raw[key] === undefined) return undefined;
  if (typeof raw[key] !== "boolean") {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      `${label} must be true or false.`,
      { [key]: "Choose true or false." },
    );
  }
  return raw[key];
}

function validateGrowthSettingsInput(
  input: unknown,
  actorId: string,
): ValidatedGrowthSettingsUpdate {
  const raw = asPlainObject(input);
  if (!raw) {
    throw new AdminError(400, "INVALID_INPUT", "A JSON object is required.");
  }
  if (
    Object.keys(raw).some(
      (key) =>
        !(GROWTH_SETTINGS_ALLOWED_KEYS as readonly string[]).includes(key),
    )
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "The request contains unsupported fields.",
    );
  }
  const rawOpId = raw["operationId"];
  if (typeof rawOpId !== "string" || !UUID_PATTERN.test(rawOpId)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A UUID operation ID is required.",
    );
  }
  const expectedRevision = raw["expectedRevision"];
  if (
    typeof expectedRevision !== "number" ||
    !Number.isInteger(expectedRevision) ||
    expectedRevision < 1 ||
    expectedRevision > MAX_INTEGER
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A valid expectedRevision integer is required.",
    );
  }
  if (typeof actorId !== "string" || !ACTOR_PATTERN.test(actorId)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A trusted operator identity is required.",
    );
  }

  const updates: ValidatedGrowthSettingsUpdate["updates"] = {};
  const loyaltyEnabled = validateBooleanKnob(
    raw,
    "loyaltyEnabled",
    "Loyalty enabled",
  );
  if (loyaltyEnabled !== undefined) updates.loyaltyEnabled = loyaltyEnabled;

  const pointsPerBar = validateIntegerKnob(
    raw,
    "pointsPerBar",
    1,
    10_000,
    "Points per bar",
  );
  if (pointsPerBar !== undefined) updates.pointsPerBar = pointsPerBar;

  const pointsForFreeBar = validateIntegerKnob(
    raw,
    "pointsForFreeBar",
    1,
    100_000,
    "Points for free bar",
  );
  if (pointsForFreeBar !== undefined)
    updates.pointsForFreeBar = pointsForFreeBar;

  const signupBonusPoints = validateIntegerKnob(
    raw,
    "signupBonusPoints",
    0,
    10_000,
    "Signup bonus points",
  );
  if (signupBonusPoints !== undefined)
    updates.signupBonusPoints = signupBonusPoints;

  const feedbackBonusPoints = validateIntegerKnob(
    raw,
    "feedbackBonusPoints",
    0,
    10_000,
    "Feedback bonus points",
  );
  if (feedbackBonusPoints !== undefined)
    updates.feedbackBonusPoints = feedbackBonusPoints;

  const referralsEnabled = validateBooleanKnob(
    raw,
    "referralsEnabled",
    "Referrals enabled",
  );
  if (referralsEnabled !== undefined)
    updates.referralsEnabled = referralsEnabled;

  const referredDiscountBps = validateIntegerKnob(
    raw,
    "referredDiscountBps",
    100,
    5_000,
    "Referred discount basis points",
  );
  if (referredDiscountBps !== undefined)
    updates.referredDiscountBps = referredDiscountBps;

  const minQualifyingReferralMinor = validateIntegerKnob(
    raw,
    "minQualifyingReferralMinor",
    0,
    99_999_999,
    "Minimum qualifying referral spend",
  );
  if (minQualifyingReferralMinor !== undefined)
    updates.minQualifyingReferralMinor = minQualifyingReferralMinor;

  const maxReferralRewardsPerMonth = validateIntegerKnob(
    raw,
    "maxReferralRewardsPerMonth",
    1,
    1_000,
    "Monthly referral reward cap",
  );
  if (maxReferralRewardsPerMonth !== undefined)
    updates.maxReferralRewardsPerMonth = maxReferralRewardsPerMonth;

  const freeBarMaxValueMinor = validateIntegerKnob(
    raw,
    "freeBarMaxValueMinor",
    100,
    10_000,
    "Free bar max value",
  );
  if (freeBarMaxValueMinor !== undefined)
    updates.freeBarMaxValueMinor = freeBarMaxValueMinor;

  if (Object.keys(updates).length === 0) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "Provide at least one growth setting to update.",
    );
  }

  return {
    operationId: rawOpId.toLowerCase(),
    expectedRevision,
    updates,
  };
}

export async function updateGrowthSettings(
  pool: Pool,
  input: unknown,
  actorId: string,
): Promise<UpdateGrowthSettingsResult> {
  const validated = validateGrowthSettingsInput(input, actorId);
  const action = "growth_settings_update";
  const resourceKey = "growth_settings";
  const requestHash = createHash("sha256")
    .update(
      canonicalJson({
        action,
        actorId,
        resourceKey,
        expectedRevision: validated.expectedRevision,
        updates: validated.updates,
      }),
    )
    .digest("hex");

  return runTransaction(
    pool,
    async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [validated.operationId],
      );

      const previous = (
        await client.query<{
          actor_key: string;
          action: string;
          resource_key: string;
          request_hash: string;
          result: { settings: GrowthSettings };
        }>(
          `SELECT actor_key, action, resource_key, request_hash, result
           FROM admin_operations
           WHERE operation_id = $1`,
          [validated.operationId],
        )
      ).rows[0];
      if (previous) {
        if (
          previous.actor_key !== actorId ||
          previous.action !== action ||
          previous.resource_key !== resourceKey ||
          previous.request_hash !== requestHash
        ) {
          throw new AdminError(
            409,
            "OPERATION_CONFLICT",
            "This operation ID was already used for a different request.",
          );
        }
        return { settings: previous.result.settings, replayed: true };
      }

      const beforeRow = (
        await client.query<GrowthSettingsRow>(
          `SELECT loyalty_enabled, points_per_bar, points_for_free_bar, signup_bonus_points, feedback_bonus_points,
                  referrals_enabled, referred_discount_bps, min_qualifying_referral_minor,
                  max_referral_rewards_per_month, free_bar_max_value_minor, revision, updated_at
           FROM growth_settings
           WHERE id = 1
           FOR UPDATE`,
        )
      ).rows[0];
      if (!beforeRow) {
        throw new AdminError(
          503,
          "ADMIN_UNAVAILABLE",
          "Growth settings are unavailable.",
        );
      }

      const before = mapGrowthSettings(beforeRow);
      if (
        before.revision !== validated.expectedRevision ||
        before.revision >= MAX_INTEGER
      ) {
        throw new AdminError(
          409,
          "REVISION_CONFLICT",
          "Growth settings changed. Review the current settings and retry.",
        );
      }

      const next = {
        loyaltyEnabled:
          validated.updates.loyaltyEnabled ?? before.loyaltyEnabled,
        pointsPerBar: validated.updates.pointsPerBar ?? before.pointsPerBar,
        pointsForFreeBar:
          validated.updates.pointsForFreeBar ?? before.pointsForFreeBar,
        signupBonusPoints:
          validated.updates.signupBonusPoints ?? before.signupBonusPoints ?? 50,
        feedbackBonusPoints:
          validated.updates.feedbackBonusPoints ?? before.feedbackBonusPoints,
        referralsEnabled:
          validated.updates.referralsEnabled ?? before.referralsEnabled,
        referredDiscountBps:
          validated.updates.referredDiscountBps ?? before.referredDiscountBps,
        minQualifyingReferralMinor:
          validated.updates.minQualifyingReferralMinor ??
          before.minQualifyingReferralMinor,
        maxReferralRewardsPerMonth:
          validated.updates.maxReferralRewardsPerMonth ??
          before.maxReferralRewardsPerMonth,
        freeBarMaxValueMinor:
          validated.updates.freeBarMaxValueMinor ?? before.freeBarMaxValueMinor,
      };

      const afterRow = (
        await client.query<GrowthSettingsRow>(
          `UPDATE growth_settings
           SET loyalty_enabled = $1,
               points_per_bar = $2,
               points_for_free_bar = $3,
               signup_bonus_points = $4,
               feedback_bonus_points = $5,
               referrals_enabled = $6,
               referred_discount_bps = $7,
               min_qualifying_referral_minor = $8,
               max_referral_rewards_per_month = $9,
               free_bar_max_value_minor = $10,
               revision = revision + 1,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = 1
           RETURNING loyalty_enabled, points_per_bar, points_for_free_bar, signup_bonus_points, feedback_bonus_points,
                     referrals_enabled, referred_discount_bps, min_qualifying_referral_minor,
                     max_referral_rewards_per_month, free_bar_max_value_minor, revision, updated_at`,
          [
            next.loyaltyEnabled,
            next.pointsPerBar,
            next.pointsForFreeBar,
            next.signupBonusPoints,
            next.feedbackBonusPoints,
            next.referralsEnabled,
            next.referredDiscountBps,
            next.minQualifyingReferralMinor,
            next.maxReferralRewardsPerMonth,
            next.freeBarMaxValueMinor,
          ],
        )
      ).rows[0]!;

      const settings = mapGrowthSettings(afterRow);

      await client.query(
        `INSERT INTO admin_operations (
           operation_id, actor_key, action, resource_key, request_hash,
           before_data, after_data, result
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb)`,
        [
          validated.operationId,
          actorId,
          action,
          resourceKey,
          requestHash,
          JSON.stringify(before),
          JSON.stringify(settings),
          JSON.stringify({ settings }),
        ],
      );

      return { settings, replayed: false };
    },
    { mapAdminErrors: true },
  );
}

export async function listAdminAmbassadors(
  pool: Pool,
  options: { limit?: number; offset?: number } = {},
): Promise<AdminAmbassadorsWorkspace> {
  const limit = Math.max(1, Math.min(100, options.limit ?? 50));
  const offset = Math.max(0, Math.min(1_000_000, options.offset ?? 0));

  return runTransaction(
    pool,
    async (client) => {
      const settings = await getGrowthSettings(client);
      const total = Number(
        (
          await client.query<{ total: number }>(
            "SELECT COUNT(*)::int AS total FROM customer_accounts WHERE is_ambassador = true",
          )
        ).rows[0]?.total ?? 0,
      );

      const rows = (
        await client.query<AmbassadorStatsRow>(
          `SELECT
             ca.customer_id,
             ca.email_normalized,
             ca.display_first_name,
             ca.referral_code,
             ca.is_ambassador,
             ca.points_balance,
             ca.revision,
             ca.created_at,
             ca.updated_at,
             COALESCE(ra.referral_count, 0)::int AS referral_count,
             COALESCE(ra.issued_free_bars, 0)::int AS issued_free_bars,
             COALESCE(ra.voided_referrals, 0)::int AS voided_referrals,
             COALESCE(ra.rejected_referrals, 0)::int AS rejected_referrals,
             COALESCE(rv.active_free_bar_vouchers, 0)::int AS active_free_bar_vouchers
           FROM customer_accounts ca
           LEFT JOIN (
             SELECT
               referrer_customer_id,
               COUNT(*) FILTER (WHERE state IN ('qualified', 'reward_issued'))::int AS referral_count,
               COUNT(*) FILTER (WHERE state = 'reward_issued')::int AS issued_free_bars,
               COUNT(*) FILTER (WHERE state = 'voided_refund')::int AS voided_referrals,
               COUNT(*) FILTER (WHERE state = 'rejected_fraud')::int AS rejected_referrals
             FROM referral_attributions
             GROUP BY referrer_customer_id
           ) ra ON ra.referrer_customer_id = ca.customer_id
           LEFT JOIN (
             SELECT
               customer_id,
               COUNT(*) FILTER (WHERE state = 'active')::int AS active_free_bar_vouchers
             FROM reward_vouchers
             WHERE source = 'referral_reward'
             GROUP BY customer_id
           ) rv ON rv.customer_id = ca.customer_id
           WHERE ca.is_ambassador = true
           ORDER BY ca.created_at DESC, ca.customer_id DESC
           LIMIT $1 OFFSET $2`,
          [limit, offset],
        )
      ).rows;

      return {
        ambassadors: rows.map(mapAmbassadorRow),
        settings,
        total,
      };
    },
    { readOnly: true, mapAdminErrors: true },
  );
}

interface ValidatedCreateAmbassadorInput {
  operationId: string;
  email: string;
  displayFirstName: string | null | undefined;
  referralCode: string | null;
}

function validateCreateAmbassadorInput(
  input: unknown,
  actorId: string,
): ValidatedCreateAmbassadorInput {
  const raw = asPlainObject(input);
  if (!raw) {
    throw new AdminError(400, "INVALID_INPUT", "A JSON object is required.");
  }
  if (
    Object.keys(raw).some(
      (key) =>
        !(AMBASSADOR_CREATE_ALLOWED_KEYS as readonly string[]).includes(key),
    )
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "The request contains unsupported fields.",
    );
  }
  const rawOpId = raw["operationId"];
  if (typeof rawOpId !== "string" || !UUID_PATTERN.test(rawOpId)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A UUID operation ID is required.",
    );
  }
  if (typeof actorId !== "string" || !ACTOR_PATTERN.test(actorId)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A trusted operator identity is required.",
    );
  }

  let email: string;
  try {
    email = normalizeCustomerEmail(raw["email"] as string);
  } catch (error) {
    if (error instanceof ReferralInputError) {
      throw new AdminError(400, "INVALID_INPUT", error.message, {
        email: error.message,
      });
    }
    throw error;
  }

  let displayFirstName: string | null | undefined = undefined;
  if (raw["displayFirstName"] !== undefined) {
    if (raw["displayFirstName"] === null) {
      displayFirstName = null;
    } else if (typeof raw["displayFirstName"] !== "string") {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        "First name must be a string up to 60 characters.",
        { displayFirstName: "Enter up to 60 characters." },
      );
    } else {
      const rawName = raw["displayFirstName"];
      if (!rawName.isWellFormed() || CONTROL_CHAR_PATTERN.test(rawName)) {
        throw new AdminError(
          400,
          "INVALID_INPUT",
          "First name cannot contain control characters.",
          { displayFirstName: "Remove control characters." },
        );
      }
      const trimmed = rawName.trim();
      if (trimmed.length === 0) {
        displayFirstName = null;
      } else if ([...trimmed].length > 60) {
        throw new AdminError(
          400,
          "INVALID_INPUT",
          "First name must be 60 characters or fewer.",
          { displayFirstName: "Enter 60 characters or fewer." },
        );
      } else {
        displayFirstName = trimmed;
      }
    }
  }

  let referralCode: string | null = null;
  if (raw["referralCode"] !== undefined && raw["referralCode"] !== null) {
    if (typeof raw["referralCode"] !== "string") {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        "Enter a valid referral code.",
        { referralCode: "Enter a valid referral code." },
      );
    }
    if (raw["referralCode"].trim().length > 0) {
      try {
        referralCode = validateReferralCode(raw["referralCode"]);
      } catch (error) {
        if (error instanceof ReferralInputError) {
          throw new AdminError(400, "INVALID_INPUT", error.message, {
            referralCode: error.message,
          });
        }
        throw error;
      }
    }
  }

  return {
    operationId: rawOpId.toLowerCase(),
    email,
    displayFirstName,
    referralCode,
  };
}

export async function createAdminAmbassador(
  pool: Pool,
  input: unknown,
  actorId: string,
  options?: { randomBytesFn?: (size: number) => Uint8Array },
): Promise<CreateAdminAmbassadorResult> {
  const validated = validateCreateAmbassadorInput(input, actorId);
  const action = "ambassador_create";
  const requestHash = createHash("sha256")
    .update(
      canonicalJson({
        action,
        actorId,
        email: validated.email,
        displayFirstName:
          validated.displayFirstName === undefined
            ? "__omitted__"
            : validated.displayFirstName,
        referralCode: validated.referralCode,
      }),
    )
    .digest("hex");

  const rng = options?.randomBytesFn ?? randomBytes;

  return runTransaction(
    pool,
    async (client) => {
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [validated.operationId],
      );

      const previous = (
        await client.query<{
          actor_key: string;
          action: string;
          request_hash: string;
          result: {
            ambassador: AdminAmbassadorRecord;
            created: boolean;
            promoted: boolean;
          };
        }>(
          `SELECT actor_key, action, request_hash, result
           FROM admin_operations
           WHERE operation_id = $1`,
          [validated.operationId],
        )
      ).rows[0];
      if (previous) {
        if (
          previous.actor_key !== actorId ||
          previous.action !== action ||
          previous.request_hash !== requestHash
        ) {
          throw new AdminError(
            409,
            "OPERATION_CONFLICT",
            "This operation ID was already used for a different request.",
          );
        }
        return {
          ambassador: previous.result.ambassador,
          created: previous.result.created,
          promoted: previous.result.promoted,
          replayed: true,
        };
      }

      const emailHash = computeEmailHash(validated.email);
      const aliasGuardHash = computeAliasGuardHash(validated.email);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`customer-email:${emailHash}`],
      );

      const existing = (
        await client.query<{
          customer_id: string;
          email_normalized: string;
          display_first_name: string | null;
          referral_code: string;
          is_ambassador: boolean;
          points_balance: number;
          revision: number;
        }>(
          `SELECT customer_id, email_normalized, display_first_name,
                  referral_code, is_ambassador, points_balance, revision
           FROM customer_accounts
           WHERE email_hash = $1
           FOR UPDATE`,
          [emailHash],
        )
      ).rows[0];

      let customerId: string;
      let created = false;
      let promoted = false;
      let beforeData: Record<string, unknown> | null = null;

      if (existing) {
        if (existing.revision >= MAX_INTEGER) {
          throw new AdminError(
            409,
            "REVISION_CONFLICT",
            "Customer account revision reached its upper bound.",
          );
        }
        const nextCode = validated.referralCode ?? existing.referral_code;
        if (nextCode !== existing.referral_code) {
          const conflict = await client.query(
            "SELECT 1 FROM customer_accounts WHERE referral_code = $1 AND customer_id <> $2",
            [nextCode, existing.customer_id],
          );
          if (conflict.rowCount) {
            throw new AdminError(
              409,
              "DUPLICATE_REFERRAL_CODE",
              "That referral code is already in use.",
              { referralCode: "Choose a unique referral code." },
            );
          }
        }
        const nextDisplayName =
          validated.displayFirstName === undefined
            ? existing.display_first_name
            : validated.displayFirstName;

        beforeData = {
          customerId: existing.customer_id,
          email: existing.email_normalized,
          displayFirstName: existing.display_first_name,
          referralCode: existing.referral_code,
          isAmbassador: existing.is_ambassador,
          revision: existing.revision,
        };

        await client.query(
          `UPDATE customer_accounts
           SET is_ambassador = true,
               display_first_name = $2,
               referral_code = $3,
               revision = revision + 1,
               updated_at = CURRENT_TIMESTAMP
           WHERE customer_id = $1`,
          [existing.customer_id, nextDisplayName, nextCode],
        );
        customerId = existing.customer_id;
        promoted = !existing.is_ambassador;
      } else {
        const attempts = validated.referralCode ? 1 : MAX_CODE_RETRIES;
        let insertedId: string | null = null;
        for (let attempt = 0; attempt < attempts; attempt++) {
          const candidateId = randomUUID();
          const candidateCode =
            validated.referralCode ?? generateReadableCode("HIVE", rng);
          const inserted = await client.query<{ customer_id: string }>(
            `INSERT INTO customer_accounts (
               customer_id, email_normalized, email_hash, alias_guard_hash,
               display_first_name, referral_code, is_ambassador
             ) VALUES ($1, $2, $3, $4, $5, $6, true)
             ON CONFLICT (referral_code) DO NOTHING
             RETURNING customer_id`,
            [
              candidateId,
              validated.email,
              emailHash,
              aliasGuardHash,
              validated.displayFirstName ?? null,
              candidateCode,
            ],
          );
          if (inserted.rows[0]) {
            insertedId = inserted.rows[0].customer_id;
            break;
          }
          if (validated.referralCode) {
            throw new AdminError(
              409,
              "DUPLICATE_REFERRAL_CODE",
              "That referral code is already in use.",
              { referralCode: "Choose a unique referral code." },
            );
          }
        }
        if (!insertedId) {
          throw new AdminError(
            503,
            "REFERRAL_CODE_EXHAUSTED",
            "Could not allocate a unique referral code. Please retry.",
          );
        }
        customerId = insertedId;
        created = true;
      }

      const ambassador = await fetchAmbassadorById(client, customerId);
      const afterData = {
        customerId: ambassador.customerId,
        email: ambassador.email,
        displayFirstName: ambassador.displayFirstName,
        referralCode: ambassador.referralCode,
        isAmbassador: ambassador.isAmbassador,
        revision: ambassador.revision,
      };
      const auditResult = { ambassador, created, promoted };

      await client.query(
        `INSERT INTO admin_operations (
           operation_id, actor_key, action, resource_key, request_hash,
           before_data, after_data, result
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8::jsonb)`,
        [
          validated.operationId,
          actorId,
          action,
          customerId,
          requestHash,
          beforeData ? JSON.stringify(beforeData) : null,
          JSON.stringify(afterData),
          JSON.stringify(auditResult),
        ],
      );

      return { ambassador, created, promoted, replayed: false };
    },
    { mapAdminErrors: true },
  );
}
