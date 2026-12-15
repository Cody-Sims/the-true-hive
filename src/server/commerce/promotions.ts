import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  DEFAULT_FREE_BAR_MAX_VALUE_MINOR,
  PromotionInputError,
  normalizePromoCode,
  quoteCart as evaluateCartQuote,
  type CartQuoteResult,
  type PromotionKind,
  type PromotionRule,
  type QuoteLineInput,
  type ReferralDiscountRule,
  type VoucherKind,
  type VoucherRule,
} from "../../domain/promotions.ts";
import {
  ReferralInputError,
  validateReferralCode,
} from "../../domain/referrals.ts";
import { AdminError, adminError } from "../admin/errors.ts";
import {
  MAX_INTEGER,
  OrderConflictError,
  OrderInputError,
  key,
  positiveInteger,
  sha256Hex,
  uuid,
} from "./rules.ts";

export interface CartQuoteRequest {
  lines: { variantKey: string; quantity: number }[];
  code?: string | null | undefined;
  voucherCode?: string | null | undefined;
  referralCode?: string | null | undefined;
  customerEmailHash?: string | null | undefined;
  buyerHash?: string | null | undefined;
  now?: string | Date | number | undefined;
}

export interface AdminPromotion {
  promoKey: string;
  code: string | null;
  title: string;
  kind: PromotionKind;
  percentBps: number | null;
  amountMinor: number | null;
  bundleQty: number | null;
  bundlePriceMinor: number | null;
  eligibleCategory: "soap" | "honey" | "candles" | "gifts" | null;
  eligibleLineKey: string | null;
  maxDiscountMinor: number | null;
  firstOrderOnly: boolean;
  maxRedemptions: number | null;
  redemptionCount: number;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface VoucherRecord {
  voucherId: string;
  code: string;
  customerId: string;
  source: "loyalty_500" | "referral_reward" | "feedback_promo" | "admin_comp";
  kind: VoucherKind;
  maxValueMinor: number | null;
  percentBps: number | null;
  state: "active" | "reserved" | "redeemed" | "voided" | "expired";
  reservedOrderKey: string | null;
  redeemedOrderKey: string | null;
  expiresAt: Date | null;
  revision: number;
}

export interface ResolvedCheckoutQuote {
  quote: CartQuoteResult;
  voucherRow: VoucherRecord | null;
  voucherRequestedUnavailable: boolean;
}

interface PromotionRow extends QueryResultRow {
  promo_key: string;
  code: string | null;
  title: string;
  kind: PromotionKind;
  percent_bps: number | null;
  amount_minor: number | null;
  bundle_qty: number | null;
  bundle_price_minor: number | null;
  eligible_category: "soap" | "honey" | "candles" | "gifts" | null;
  eligible_line_key: string | null;
  max_discount_minor: number | null;
  first_order_only: boolean;
  max_redemptions: number | null;
  redemption_count: number;
  starts_at: Date | null;
  ends_at: Date | null;
  active: boolean;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

interface VoucherRow extends QueryResultRow {
  voucher_id: string;
  code: string;
  customer_id: string;
  source: VoucherRecord["source"];
  kind: VoucherKind;
  max_value_minor: number | null;
  percent_bps: number | null;
  state: VoucherRecord["state"];
  reserved_order_key: string | null;
  redeemed_order_key: string | null;
  expires_at: Date | null;
  revision: number;
}

interface GrowthSettingsRow extends QueryResultRow {
  referrals_enabled: boolean;
  referred_discount_bps: number;
  free_bar_max_value_minor: number;
}

interface ReferrerRow extends QueryResultRow {
  customer_id: string;
  referral_code: string;
  email_hash: string;
  display_first_name: string | null;
}

interface VariantQuoteRow extends QueryResultRow {
  variant_key: string;
  product_key: string;
  category: string;
  line_key: string | null;
  label: string;
  price_minor: number;
  recipe_bar_equivalent: string | number | null;
}

const VALID_CATEGORIES = new Set(["soap", "honey", "candles", "gifts"]);
const VALID_KINDS = new Set<PromotionKind>([
  "percent_off",
  "fixed_off",
  "bundle_fixed_price",
]);
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;
const REFERRAL_COOKIE_NAMES = ["__Host-hive_ref", "hive_ref"] as const;

function referralCookieSignature(
  secret: string,
  code: string,
  expiresAtEpochSec: number,
): string {
  return createHmac("sha256", secret)
    .update(`true-hive:hive-ref:v1:${code}.${expiresAtEpochSec}`)
    .digest("base64url");
}

export function signReferralCookieValue(
  code: string,
  secret: string,
  expiresAtEpochSec: number,
): string {
  const normalized = validateReferralCode(code);
  if (typeof secret !== "string" || secret.length < 16) {
    throw new ReferralInputError("A valid signing secret is required.");
  }
  if (
    typeof expiresAtEpochSec !== "number" ||
    !Number.isInteger(expiresAtEpochSec) ||
    expiresAtEpochSec < 1_000_000_000 ||
    expiresAtEpochSec > 9_999_999_999
  ) {
    throw new ReferralInputError(
      "A valid cookie expiry timestamp is required.",
    );
  }
  const mac = referralCookieSignature(secret, normalized, expiresAtEpochSec);
  return `v1.${normalized}.${expiresAtEpochSec}.${mac}`;
}

export function readVerifiedReferralCookie(
  request: Request,
  options: { secret?: string | null; now?: number } = {},
): string | null {
  const secret =
    options.secret !== undefined
      ? options.secret
      : process.env["REFERRAL_COOKIE_SECRET"]?.trim() ||
        process.env["ADMIN_CSRF_SECRET"]?.trim() ||
        null;
  if (!secret) return null;
  const header = request.headers.get("Cookie") ?? "";
  if (!header || header.length > 8192) return null;
  const parts = header.split(";").map((part) => part.trim());
  let raw: string | null = null;
  for (const name of REFERRAL_COOKIE_NAMES) {
    const matches = parts.filter((part) => part.startsWith(`${name}=`));
    if (matches.length > 1) return null;
    if (matches.length === 1) {
      raw = matches[0]!.slice(name.length + 1);
      break;
    }
  }
  if (!raw || raw.length > 256) return null;
  const segments = raw.split(".");
  if (segments.length !== 4) return null;
  const [version, code, expires, mac] = segments;
  if (
    version !== "v1" ||
    !code ||
    !/^[A-Z0-9][A-Z0-9-]{3,31}$/.test(code) ||
    !expires ||
    !/^\d{10}$/.test(expires) ||
    !mac ||
    !/^[A-Za-z0-9_-]{43}$/.test(mac)
  ) {
    return null;
  }
  const nowSec = (options.now ?? Date.now()) / 1000;
  const expiresSec = Number(expires);
  if (!Number.isSafeInteger(expiresSec) || expiresSec <= nowSec) {
    return null;
  }
  const expected = referralCookieSignature(secret, code, expiresSec);
  if (!timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) {
    return null;
  }
  return code;
}

function mapAdminPromotion(row: PromotionRow): AdminPromotion {
  return {
    promoKey: row.promo_key,
    code: row.code,
    title: row.title,
    kind: row.kind,
    percentBps: row.percent_bps,
    amountMinor: row.amount_minor,
    bundleQty: row.bundle_qty,
    bundlePriceMinor: row.bundle_price_minor,
    eligibleCategory: row.eligible_category,
    eligibleLineKey: row.eligible_line_key,
    maxDiscountMinor: row.max_discount_minor,
    firstOrderOnly: row.first_order_only,
    maxRedemptions: row.max_redemptions,
    redemptionCount: row.redemption_count,
    startsAt: row.starts_at ? row.starts_at.toISOString() : null,
    endsAt: row.ends_at ? row.ends_at.toISOString() : null,
    active: row.active,
    revision: row.revision,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapPromotionRule(row: PromotionRow): PromotionRule {
  return {
    promoKey: row.promo_key,
    code: row.code,
    label: row.title,
    kind: row.kind,
    autoApply: row.code === null,
    percentBps: row.percent_bps,
    amountMinor: row.amount_minor,
    maxDiscountMinor: row.max_discount_minor,
    bundleQty: row.bundle_qty,
    bundlePriceMinor: row.bundle_price_minor,
    eligibleCategory: row.eligible_category,
    eligibleLineKey: row.eligible_line_key,
    firstOrderOnly: row.first_order_only,
    maxRedemptions: row.max_redemptions,
    redemptionCount: row.redemption_count,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    active: row.active,
  };
}

function mapVoucherRecord(row: VoucherRow): VoucherRecord {
  return {
    voucherId: row.voucher_id,
    code: row.code,
    customerId: row.customer_id,
    source: row.source,
    kind: row.kind,
    maxValueMinor: row.max_value_minor,
    percentBps: row.percent_bps,
    state: row.state,
    reservedOrderKey: row.reserved_order_key,
    redeemedOrderKey: row.redeemed_order_key,
    expiresAt: row.expires_at,
    revision: row.revision,
  };
}

function normalizeOptionalCode(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new OrderInputError("Promo or voucher code must be text.");
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return normalizePromoCode(trimmed);
  } catch (error) {
    if (error instanceof PromotionInputError) {
      throw new OrderInputError(error.message);
    }
    throw error;
  }
}

function normalizeOptionalReferral(
  value: string | null | undefined,
): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new OrderInputError("Referral code must be text.");
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return validateReferralCode(trimmed);
  } catch (error) {
    if (error instanceof ReferralInputError) {
      throw new OrderInputError(error.message);
    }
    throw error;
  }
}

function parseNowMs(now: string | Date | number | undefined): number {
  if (now === undefined) return Date.now();
  const ms =
    now instanceof Date
      ? now.getTime()
      : typeof now === "number"
        ? now
        : Date.parse(now);
  if (!Number.isFinite(ms)) {
    throw new OrderInputError("Quote timestamp must be valid.");
  }
  return ms;
}

export async function evaluateCheckoutQuoteWithClient(
  client: Pool | PoolClient,
  input: {
    quoteLines: readonly QuoteLineInput[];
    code?: string | null | undefined;
    voucherCode?: string | null | undefined;
    referralCode?: string | null | undefined;
    customerEmailHash?: string | null | undefined;
    buyerHash?: string | null | undefined;
    now?: string | Date | number | undefined;
    lockVoucher?: boolean;
  },
): Promise<ResolvedCheckoutQuote> {
  if (input.quoteLines.length === 0) {
    return {
      quote: evaluateCartQuote({ lines: [] }),
      voucherRow: null,
      voucherRequestedUnavailable: false,
    };
  }

  const nowMs = parseNowMs(input.now);
  const enteredCode = normalizeOptionalCode(input.code);
  const explicitVoucherCode = normalizeOptionalCode(input.voucherCode);
  const explicitReferralCode = normalizeOptionalReferral(input.referralCode);
  const emailHash =
    input.customerEmailHash === undefined || input.customerEmailHash === null
      ? null
      : sha256Hex(input.customerEmailHash);
  const buyerHash =
    input.buyerHash === undefined || input.buyerHash === null
      ? null
      : sha256Hex(input.buyerHash);

  const promotionRows = (
    await client.query<PromotionRow>(
      `SELECT promo_key, code, title, kind, percent_bps, amount_minor,
              bundle_qty, bundle_price_minor, eligible_category, eligible_line_key,
              max_discount_minor, first_order_only, max_redemptions, redemption_count,
              starts_at, ends_at, active, revision, created_at, updated_at
       FROM promotions
       WHERE active = true
       ORDER BY promo_key COLLATE "C"`,
    )
  ).rows;
  const promotions = promotionRows.map(mapPromotionRule);

  const settingsRow = (
    await client.query<GrowthSettingsRow>(
      `SELECT referrals_enabled, referred_discount_bps, free_bar_max_value_minor
       FROM growth_settings
       WHERE id = 1`,
    )
  ).rows[0] ?? {
    referrals_enabled: false,
    referred_discount_bps: 2500,
    free_bar_max_value_minor: DEFAULT_FREE_BAR_MAX_VALUE_MINOR,
  };

  let voucherRow: VoucherRecord | null = null;
  let voucherRule: VoucherRule | null = null;
  let voucherRequestedUnavailable = false;
  const candidateVoucherCode = explicitVoucherCode ?? enteredCode;
  if (candidateVoucherCode) {
    const found = (
      await client.query<VoucherRow>(
        `SELECT voucher_id, code, customer_id, source, kind, max_value_minor,
                percent_bps, state, reserved_order_key, redeemed_order_key,
                expires_at, revision
         FROM reward_vouchers
         WHERE code = $1${input.lockVoucher ? " FOR UPDATE" : ""}`,
        [candidateVoucherCode],
      )
    ).rows[0];
    if (found) {
      voucherRow = mapVoucherRecord(found);
      const expired =
        voucherRow.expiresAt !== null && nowMs > voucherRow.expiresAt.getTime();
      if (voucherRow.state !== "active" || expired) {
        voucherRequestedUnavailable = true;
      }
      voucherRule = {
        voucherId: voucherRow.voucherId,
        code: voucherRow.code,
        label:
          voucherRow.kind === "free_bar"
            ? "Free Bar Reward Voucher"
            : "Reward Voucher",
        kind: voucherRow.kind,
        state: voucherRow.state,
        maxValueMinor:
          voucherRow.kind === "free_bar"
            ? (voucherRow.maxValueMinor ?? settingsRow.free_bar_max_value_minor)
            : voucherRow.maxValueMinor,
        percentBps: voucherRow.percentBps,
        expiresAt: voucherRow.expiresAt,
      };
    } else if (explicitVoucherCode) {
      voucherRequestedUnavailable = true;
    }
  }

  let referralRule: ReferralDiscountRule | null = null;
  if (settingsRow.referrals_enabled) {
    const matchedPromoCode =
      enteredCode !== null &&
      promotions.some((rule) => rule.code?.toUpperCase() === enteredCode);
    const candidateReferralCode =
      explicitReferralCode ??
      (enteredCode &&
      !matchedPromoCode &&
      !voucherRow &&
      /^[A-Z0-9][A-Z0-9-]{3,31}$/.test(enteredCode)
        ? enteredCode
        : null);
    if (candidateReferralCode) {
      const refRow = (
        await client.query<ReferrerRow>(
          `SELECT customer_id, referral_code, email_hash, display_first_name
           FROM customer_accounts
           WHERE referral_code = $1`,
          [candidateReferralCode],
        )
      ).rows[0];
      if (refRow) {
        let eligible = true;
        if (emailHash && refRow.email_hash === emailHash) {
          eligible = false;
        }
        if (eligible && buyerHash) {
          const sameBrowser = await client.query(
            `SELECT 1 FROM orders
             WHERE customer_id = $1 AND buyer_hash = $2
             LIMIT 1`,
            [refRow.customer_id, buyerHash],
          );
          if (sameBrowser.rowCount) {
            eligible = false;
          }
        }
        referralRule = {
          code: refRow.referral_code,
          label: `Friend Referral (${Math.round(settingsRow.referred_discount_bps / 100)}% Off)`,
          percentBps: settingsRow.referred_discount_bps,
          eligibleCategory: "soap",
          eligible,
          firstOrderOnly: true,
        };
      }
    }
  }

  let isFirstOrder = true;
  if (emailHash || buyerHash) {
    const prior = await client.query(
      `SELECT 1 FROM orders
       WHERE state IN ('paid', 'picked_up', 'partially_refunded', 'refunded')
         AND (
           ($1::char(64) IS NOT NULL AND (
             customer_email_hash = $1
             OR customer_id IN (SELECT customer_id FROM customer_accounts WHERE email_hash = $1)
           ))
           OR ($2::text IS NOT NULL AND buyer_hash = $2)
         )
       LIMIT 1`,
      [emailHash, buyerHash],
    );
    isFirstOrder = prior.rowCount === 0;
  }

  const quote = evaluateCartQuote({
    lines: input.quoteLines,
    promotions,
    enteredCode,
    referral: referralRule,
    voucher: voucherRule,
    isFirstOrder,
    now: nowMs,
  });

  return {
    quote,
    voucherRow,
    voucherRequestedUnavailable,
  };
}

export async function quoteCartFromDatabase(
  pool: Pool,
  input: CartQuoteRequest,
): Promise<CartQuoteResult> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new OrderInputError("A cart quote request is required.");
  }
  if (!Array.isArray(input.lines) || input.lines.length > 20) {
    throw new OrderInputError("Cart quote accepts 0 to 20 distinct lines.");
  }
  const normalizedLines = input.lines.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new OrderInputError("Each cart line must be an object.");
    }
    return {
      variantKey: key(raw.variantKey),
      quantity: positiveInteger(raw.quantity, 100),
    };
  });
  if (
    new Set(normalizedLines.map((line) => line.variantKey)).size !==
    normalizedLines.length
  ) {
    throw new OrderInputError("Cart quote lines must have distinct variants.");
  }
  if (normalizedLines.length === 0) {
    normalizeOptionalCode(input.code);
    normalizeOptionalCode(input.voucherCode);
    normalizeOptionalReferral(input.referralCode);
    return evaluateCartQuote({ lines: [] });
  }

  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const keys = normalizedLines.map((line) => line.variantKey);
    const rows = (
      await client.query<VariantQuoteRow>(
        `SELECT v.variant_key, v.product_key, p.category, p.line_key,
                v.label, v.price_minor, v.recipe_bar_equivalent
         FROM product_variants v
         JOIN products p ON p.product_key = v.product_key
         WHERE v.variant_key = ANY($1::text[])
           AND v.active
           AND v.currency = 'USD'
           AND v.price_minor > 0
           AND p.published
           AND p.kind = 'active'
           AND NOT p.archived
         ORDER BY v.variant_key COLLATE "C"`,
        [keys],
      )
    ).rows;
    if (rows.length !== normalizedLines.length) {
      throw new OrderConflictError(
        "One or more cart items are unavailable for quoting.",
      );
    }
    const byKey = new Map(rows.map((row) => [row.variant_key, row]));
    const quoteLines: QuoteLineInput[] = normalizedLines.map((line) => {
      const row = byKey.get(line.variantKey)!;
      const barEq =
        row.recipe_bar_equivalent === null
          ? null
          : Number(row.recipe_bar_equivalent);
      return {
        variantKey: row.variant_key,
        productKey: row.product_key,
        category: row.category,
        lineKey: row.line_key,
        label: row.label,
        quantity: line.quantity,
        priceMinor: row.price_minor,
        barEquivalent: barEq !== null && Number.isFinite(barEq) ? barEq : null,
      };
    });
    const resolved = await evaluateCheckoutQuoteWithClient(client, {
      quoteLines,
      code: input.code,
      voucherCode: input.voucherCode,
      referralCode: input.referralCode,
      customerEmailHash: input.customerEmailHash,
      buyerHash: input.buyerHash,
      now: input.now,
      lockVoucher: false,
    });
    await client.query("COMMIT");
    return resolved.quote;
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

interface NormalizedPromotionPayload {
  promoKey: string;
  code: string | null;
  title: string;
  kind: PromotionKind;
  percentBps: number | null;
  amountMinor: number | null;
  bundleQty: number | null;
  bundlePriceMinor: number | null;
  eligibleCategory: "soap" | "honey" | "candles" | "gifts" | null;
  eligibleLineKey: string | null;
  maxDiscountMinor: number | null;
  firstOrderOnly: boolean;
  maxRedemptions: number | null;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
}

const CREATE_PROMOTION_FIELDS = new Set([
  "operationId",
  "promoKey",
  "code",
  "title",
  "kind",
  "percentBps",
  "amountMinor",
  "bundleQty",
  "bundlePriceMinor",
  "eligibleCategory",
  "eligibleLineKey",
  "maxDiscountMinor",
  "firstOrderOnly",
  "maxRedemptions",
  "startsAt",
  "endsAt",
  "active",
]);

const UPDATE_PROMOTION_FIELDS = new Set([
  "operationId",
  "expectedRevision",
  "code",
  "title",
  "kind",
  "percentBps",
  "amountMinor",
  "bundleQty",
  "bundlePriceMinor",
  "eligibleCategory",
  "eligibleLineKey",
  "maxDiscountMinor",
  "firstOrderOnly",
  "maxRedemptions",
  "startsAt",
  "endsAt",
  "active",
]);

function requirePlainObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A JSON promotion payload is required.",
    );
  }
  return value as Record<string, unknown>;
}

function validateActorId(actorId: unknown): string {
  if (
    typeof actorId !== "string" ||
    !/^[a-zA-Z0-9._:-]{1,128}$/.test(actorId)
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A trusted operator identity is required.",
    );
  }
  return actorId;
}

function optionalBoundedInt(
  value: unknown,
  field: string,
  min: number,
  max: number,
): number | null {
  if (value === undefined || value === null || value === "") return null;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      `${field} must be a whole number between ${min} and ${max}.`,
      { [field]: `Enter a whole number from ${min} to ${max}.` },
    );
  }
  return value;
}

function optionalIsoTimestamp(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  if (
    typeof value !== "string" ||
    value.length > 64 ||
    CONTROL_CHAR_PATTERN.test(value)
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      `${field} must be a timestamp.`,
      {
        [field]: "Provide a valid ISO timestamp.",
      },
    );
  }
  const parsed = Date.parse(value.trim());
  if (!Number.isFinite(parsed)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      `${field} must be a timestamp.`,
      {
        [field]: "Provide a valid ISO timestamp.",
      },
    );
  }
  return new Date(parsed).toISOString();
}

function validatePromotionFields(
  raw: Record<string, unknown>,
  promoKeyValue: string,
): NormalizedPromotionPayload {
  let promoKey: string;
  try {
    promoKey = key(promoKeyValue);
  } catch {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "Promotion key must use lowercase letters, digits, and hyphens.",
      { promoKey: "Use 1–80 lowercase letters, digits, or hyphens." },
    );
  }

  let code: string | null = null;
  if (raw["code"] !== undefined && raw["code"] !== null && raw["code"] !== "") {
    try {
      code = normalizePromoCode(raw["code"]);
    } catch {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        "Promo code must be 3–32 uppercase letters, digits, or hyphens.",
        { code: "Use 3–32 uppercase letters, digits, or hyphens." },
      );
    }
  }

  if (
    typeof raw["title"] !== "string" ||
    !raw["title"].isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(raw["title"]) ||
    !raw["title"].trim() ||
    [...raw["title"].trim()].length > 160
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "Promotion title must be 1 to 160 characters.",
      { title: "Enter a title between 1 and 160 characters." },
    );
  }
  const title = raw["title"].trim();

  const kind = raw["kind"];
  if (typeof kind !== "string" || !VALID_KINDS.has(kind as PromotionKind)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "Choose percent_off, fixed_off, or bundle_fixed_price.",
      { kind: "Unsupported promotion kind." },
    );
  }
  const typedKind = kind as PromotionKind;

  const percentBps = optionalBoundedInt(
    raw["percentBps"],
    "percentBps",
    1,
    10000,
  );
  const amountMinor = optionalBoundedInt(
    raw["amountMinor"],
    "amountMinor",
    1,
    99_999_999,
  );
  const bundleQty = optionalBoundedInt(raw["bundleQty"], "bundleQty", 2, 50);
  const bundlePriceMinor = optionalBoundedInt(
    raw["bundlePriceMinor"],
    "bundlePriceMinor",
    50,
    99_999_999,
  );

  if (typedKind === "percent_off") {
    if (
      percentBps === null ||
      amountMinor !== null ||
      bundleQty !== null ||
      bundlePriceMinor !== null
    ) {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        "percent_off requires percentBps (1–10000) and no fixed or bundle fields.",
        { percentBps: "Required for percent_off promotions." },
      );
    }
  } else if (typedKind === "fixed_off") {
    if (
      amountMinor === null ||
      percentBps !== null ||
      bundleQty !== null ||
      bundlePriceMinor !== null
    ) {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        "fixed_off requires amountMinor (>= 1) and no percent or bundle fields.",
        { amountMinor: "Required for fixed_off promotions." },
      );
    }
  } else if (
    bundleQty === null ||
    bundlePriceMinor === null ||
    percentBps !== null ||
    amountMinor !== null
  ) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "bundle_fixed_price requires bundleQty (2–50) and bundlePriceMinor (>= 50).",
      {
        bundleQty: "Required for bundle promotions.",
        bundlePriceMinor: "Required for bundle promotions.",
      },
    );
  }

  let eligibleCategory: AdminPromotion["eligibleCategory"] = null;
  if (
    raw["eligibleCategory"] !== undefined &&
    raw["eligibleCategory"] !== null &&
    raw["eligibleCategory"] !== ""
  ) {
    if (
      typeof raw["eligibleCategory"] !== "string" ||
      !VALID_CATEGORIES.has(raw["eligibleCategory"])
    ) {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        "Eligible category must be soap, honey, candles, or gifts.",
        { eligibleCategory: "Unsupported category." },
      );
    }
    eligibleCategory = raw[
      "eligibleCategory"
    ] as AdminPromotion["eligibleCategory"];
  }

  let eligibleLineKey: string | null = null;
  if (
    raw["eligibleLineKey"] !== undefined &&
    raw["eligibleLineKey"] !== null &&
    raw["eligibleLineKey"] !== ""
  ) {
    try {
      eligibleLineKey = key(raw["eligibleLineKey"]);
    } catch {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        "Eligible line key must be a valid record key.",
        { eligibleLineKey: "Use a valid line key." },
      );
    }
  }

  const maxDiscountMinor = optionalBoundedInt(
    raw["maxDiscountMinor"],
    "maxDiscountMinor",
    1,
    99_999_999,
  );
  const maxRedemptions = optionalBoundedInt(
    raw["maxRedemptions"],
    "maxRedemptions",
    1,
    MAX_INTEGER,
  );

  const firstOrderOnly =
    raw["firstOrderOnly"] === undefined ? false : raw["firstOrderOnly"];
  if (typeof firstOrderOnly !== "boolean") {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "firstOrderOnly must be true or false.",
      { firstOrderOnly: "Must be a boolean." },
    );
  }

  const active = raw["active"] === undefined ? true : raw["active"];
  if (typeof active !== "boolean") {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "active must be true or false.",
      { active: "Must be a boolean." },
    );
  }

  const startsAt = optionalIsoTimestamp(raw["startsAt"], "startsAt");
  const endsAt = optionalIsoTimestamp(raw["endsAt"], "endsAt");
  if (startsAt && endsAt && Date.parse(endsAt) <= Date.parse(startsAt)) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "endsAt must be later than startsAt.",
      { endsAt: "End time must be after start time." },
    );
  }

  return {
    promoKey,
    code,
    title,
    kind: typedKind,
    percentBps,
    amountMinor,
    bundleQty,
    bundlePriceMinor,
    eligibleCategory,
    eligibleLineKey,
    maxDiscountMinor,
    firstOrderOnly,
    maxRedemptions,
    startsAt,
    endsAt,
    active,
  };
}

function adminRequestHash(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export async function listAdminPromotions(
  pool: Pool,
): Promise<AdminPromotion[]> {
  try {
    const result = await pool.query<PromotionRow>(
      `SELECT promo_key, code, title, kind, percent_bps, amount_minor,
              bundle_qty, bundle_price_minor, eligible_category, eligible_line_key,
              max_discount_minor, first_order_only, max_redemptions, redemption_count,
              starts_at, ends_at, active, revision, created_at, updated_at
       FROM promotions
       ORDER BY active DESC, created_at DESC, promo_key COLLATE "C"
       LIMIT 200`,
    );
    return result.rows.map(mapAdminPromotion);
  } catch (error) {
    throw adminError(error);
  }
}

export async function getAdminPromotion(
  pool: Pool,
  promoKey: string,
): Promise<AdminPromotion | null> {
  let cleanKey: string;
  try {
    cleanKey = key(promoKey);
  } catch {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A valid promotion key is required.",
    );
  }
  try {
    const result = await pool.query<PromotionRow>(
      `SELECT promo_key, code, title, kind, percent_bps, amount_minor,
              bundle_qty, bundle_price_minor, eligible_category, eligible_line_key,
              max_discount_minor, first_order_only, max_redemptions, redemption_count,
              starts_at, ends_at, active, revision, created_at, updated_at
       FROM promotions
       WHERE promo_key = $1`,
      [cleanKey],
    );
    return result.rows[0] ? mapAdminPromotion(result.rows[0]) : null;
  } catch (error) {
    throw adminError(error);
  }
}

export async function createAdminPromotion(
  pool: Pool,
  input: unknown,
  actorId: string,
): Promise<{ promotion: AdminPromotion; replayed: boolean }> {
  const actor = validateActorId(actorId);
  const raw = requirePlainObject(input);
  for (const field of Object.keys(raw)) {
    if (!CREATE_PROMOTION_FIELDS.has(field)) {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        `Unsupported promotion field: ${field}.`,
      );
    }
  }
  let operationId: string;
  try {
    operationId = uuid(raw["operationId"]);
  } catch {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A valid UUID operationId is required.",
      { operationId: "Provide a valid UUID." },
    );
  }
  const normalized = validatePromotionFields(
    raw,
    String(raw["promoKey"] ?? ""),
  );
  const action = "promotion_create";
  const hash = adminRequestHash({
    actorId: actor,
    action,
    resourceKey: normalized.promoKey,
    payload: normalized,
  });

  const client = await pool.connect().catch((error: unknown) => {
    throw adminError(error);
  });
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",
      [operationId],
    );
    const recorded = (
      await client.query<{
        actor_key: string;
        action: string;
        resource_key: string;
        request_hash: string;
        result: { promotion: AdminPromotion };
      }>(
        "SELECT actor_key, action, resource_key, request_hash, result FROM admin_operations WHERE operation_id = $1",
        [operationId],
      )
    ).rows[0];
    if (recorded) {
      if (
        recorded.actor_key !== actor ||
        recorded.action !== action ||
        recorded.resource_key !== normalized.promoKey ||
        recorded.request_hash !== hash
      ) {
        throw new AdminError(
          409,
          "OPERATION_CONFLICT",
          "This operation ID was already used for another intent.",
        );
      }
      await client.query("COMMIT");
      return { promotion: recorded.result.promotion, replayed: true };
    }

    if (normalized.eligibleLineKey) {
      const line = await client.query(
        "SELECT 1 FROM product_lines WHERE line_key = $1",
        [normalized.eligibleLineKey],
      );
      if (!line.rowCount) {
        throw new AdminError(
          400,
          "INVALID_INPUT",
          "The selected eligible soap line does not exist.",
          { eligibleLineKey: "Choose an existing soap line." },
        );
      }
    }

    const inserted = (
      await client.query<PromotionRow>(
        `INSERT INTO promotions (
           promo_key, code, title, kind, percent_bps, amount_minor,
           bundle_qty, bundle_price_minor, eligible_category, eligible_line_key,
           max_discount_minor, first_order_only, max_redemptions,
           starts_at, ends_at, active
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
         RETURNING *`,
        [
          normalized.promoKey,
          normalized.code,
          normalized.title,
          normalized.kind,
          normalized.percentBps,
          normalized.amountMinor,
          normalized.bundleQty,
          normalized.bundlePriceMinor,
          normalized.eligibleCategory,
          normalized.eligibleLineKey,
          normalized.maxDiscountMinor,
          normalized.firstOrderOnly,
          normalized.maxRedemptions,
          normalized.startsAt,
          normalized.endsAt,
          normalized.active,
        ],
      )
    ).rows[0]!;
    const promotion = mapAdminPromotion(inserted);

    await client.query(
      `INSERT INTO admin_operations (
         operation_id, actor_key, action, resource_key, request_hash,
         before_data, after_data, result
       )
       VALUES ($1,$2,$3,$4,$5,NULL,$6::jsonb,$7::jsonb)`,
      [
        operationId,
        actor,
        action,
        normalized.promoKey,
        hash,
        JSON.stringify(promotion),
        JSON.stringify({ promotion }),
      ],
    );
    await client.query("COMMIT");
    return { promotion, replayed: false };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw adminError(error);
  } finally {
    client.release(discard);
  }
}

export async function updateAdminPromotion(
  pool: Pool,
  promoKey: string,
  input: unknown,
  actorId: string,
): Promise<{ promotion: AdminPromotion; replayed: boolean }> {
  const actor = validateActorId(actorId);
  let cleanKey: string;
  try {
    cleanKey = key(promoKey);
  } catch {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A valid promotion key is required.",
    );
  }
  const raw = requirePlainObject(input);
  for (const field of Object.keys(raw)) {
    if (!UPDATE_PROMOTION_FIELDS.has(field)) {
      throw new AdminError(
        400,
        "INVALID_INPUT",
        `Unsupported promotion field: ${field}.`,
      );
    }
  }
  let operationId: string;
  let expectedRevision: number;
  try {
    operationId = uuid(raw["operationId"]);
    expectedRevision = positiveInteger(raw["expectedRevision"], MAX_INTEGER);
  } catch {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "A valid UUID operationId and positive expectedRevision are required.",
    );
  }

  const action = "promotion_update";
  const patch: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k !== "operationId" && k !== "expectedRevision") {
      patch[k] = v;
    }
  }
  if (Object.keys(patch).length === 0) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "Provide at least one promotion field to update.",
    );
  }
  const hash = adminRequestHash({
    actorId: actor,
    action,
    resourceKey: cleanKey,
    expectedRevision,
    patch,
  });

  const client = await pool.connect().catch((error: unknown) => {
    throw adminError(error);
  });
  let discard = false;
  try {
    await client.query("BEGIN");
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",
      [operationId],
    );
    const recorded = (
      await client.query<{
        actor_key: string;
        action: string;
        resource_key: string;
        request_hash: string;
        result: { promotion: AdminPromotion };
      }>(
        "SELECT actor_key, action, resource_key, request_hash, result FROM admin_operations WHERE operation_id = $1",
        [operationId],
      )
    ).rows[0];
    if (recorded) {
      if (
        recorded.actor_key !== actor ||
        recorded.action !== action ||
        recorded.resource_key !== cleanKey ||
        recorded.request_hash !== hash
      ) {
        throw new AdminError(
          409,
          "OPERATION_CONFLICT",
          "This operation ID was already used for another intent.",
        );
      }
      await client.query("COMMIT");
      return { promotion: recorded.result.promotion, replayed: true };
    }

    const existing = (
      await client.query<PromotionRow>(
        "SELECT * FROM promotions WHERE promo_key = $1 FOR UPDATE",
        [cleanKey],
      )
    ).rows[0];
    if (!existing) {
      throw new AdminError(404, "NOT_FOUND", "Promotion does not exist.");
    }
    const before = mapAdminPromotion(existing);
    if (
      before.revision !== expectedRevision ||
      before.revision >= MAX_INTEGER
    ) {
      throw new AdminError(
        409,
        "REVISION_CONFLICT",
        "The promotion revision changed. Review the current promotion.",
      );
    }

    const merged: Record<string, unknown> = {
      code: Object.hasOwn(patch, "code") ? patch["code"] : before.code,
      title: Object.hasOwn(patch, "title") ? patch["title"] : before.title,
      kind: Object.hasOwn(patch, "kind") ? patch["kind"] : before.kind,
      percentBps: Object.hasOwn(patch, "percentBps")
        ? patch["percentBps"]
        : before.percentBps,
      amountMinor: Object.hasOwn(patch, "amountMinor")
        ? patch["amountMinor"]
        : before.amountMinor,
      bundleQty: Object.hasOwn(patch, "bundleQty")
        ? patch["bundleQty"]
        : before.bundleQty,
      bundlePriceMinor: Object.hasOwn(patch, "bundlePriceMinor")
        ? patch["bundlePriceMinor"]
        : before.bundlePriceMinor,
      eligibleCategory: Object.hasOwn(patch, "eligibleCategory")
        ? patch["eligibleCategory"]
        : before.eligibleCategory,
      eligibleLineKey: Object.hasOwn(patch, "eligibleLineKey")
        ? patch["eligibleLineKey"]
        : before.eligibleLineKey,
      maxDiscountMinor: Object.hasOwn(patch, "maxDiscountMinor")
        ? patch["maxDiscountMinor"]
        : before.maxDiscountMinor,
      firstOrderOnly: Object.hasOwn(patch, "firstOrderOnly")
        ? patch["firstOrderOnly"]
        : before.firstOrderOnly,
      maxRedemptions: Object.hasOwn(patch, "maxRedemptions")
        ? patch["maxRedemptions"]
        : before.maxRedemptions,
      startsAt: Object.hasOwn(patch, "startsAt")
        ? patch["startsAt"]
        : before.startsAt,
      endsAt: Object.hasOwn(patch, "endsAt") ? patch["endsAt"] : before.endsAt,
      active: Object.hasOwn(patch, "active") ? patch["active"] : before.active,
    };

    const normalized = validatePromotionFields(merged, cleanKey);
    if (
      normalized.maxRedemptions !== null &&
      normalized.maxRedemptions < before.redemptionCount
    ) {
      throw new AdminError(
        409,
        "CONFLICT",
        "Max redemptions cannot be lower than existing redemptions.",
      );
    }
    if (normalized.eligibleLineKey) {
      const line = await client.query(
        "SELECT 1 FROM product_lines WHERE line_key = $1",
        [normalized.eligibleLineKey],
      );
      if (!line.rowCount) {
        throw new AdminError(
          400,
          "INVALID_INPUT",
          "The selected eligible soap line does not exist.",
          { eligibleLineKey: "Choose an existing soap line." },
        );
      }
    }

    const updated = (
      await client.query<PromotionRow>(
        `UPDATE promotions
         SET code = $2,
             title = $3,
             kind = $4,
             percent_bps = $5,
             amount_minor = $6,
             bundle_qty = $7,
             bundle_price_minor = $8,
             eligible_category = $9,
             eligible_line_key = $10,
             max_discount_minor = $11,
             first_order_only = $12,
             max_redemptions = $13,
             starts_at = $14,
             ends_at = $15,
             active = $16,
             revision = revision + 1,
             updated_at = CURRENT_TIMESTAMP
         WHERE promo_key = $1
         RETURNING *`,
        [
          cleanKey,
          normalized.code,
          normalized.title,
          normalized.kind,
          normalized.percentBps,
          normalized.amountMinor,
          normalized.bundleQty,
          normalized.bundlePriceMinor,
          normalized.eligibleCategory,
          normalized.eligibleLineKey,
          normalized.maxDiscountMinor,
          normalized.firstOrderOnly,
          normalized.maxRedemptions,
          normalized.startsAt,
          normalized.endsAt,
          normalized.active,
        ],
      )
    ).rows[0]!;
    const promotion = mapAdminPromotion(updated);

    await client.query(
      `INSERT INTO admin_operations (
         operation_id, actor_key, action, resource_key, request_hash,
         before_data, after_data, result
       )
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb)`,
      [
        operationId,
        actor,
        action,
        cleanKey,
        hash,
        JSON.stringify(before),
        JSON.stringify(promotion),
        JSON.stringify({ promotion }),
      ],
    );
    await client.query("COMMIT");
    return { promotion, replayed: false };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      discard = true;
    }
    throw adminError(error);
  } finally {
    client.release(discard);
  }
}
