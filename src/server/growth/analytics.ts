import type { Pool, PoolClient, QueryResultRow } from "pg";
import { AdminError, adminError } from "../admin/errors.ts";
import {
  WASH_METHODS,
  type LongevityBucket,
  type WashMethod,
} from "../../domain/sampling.ts";
import {
  ReferralInputError,
  computeEmailHash,
} from "../../domain/referrals.ts";
import { getGrowthSettings, type GrowthSettings } from "./referrals.ts";

export const DEFAULT_ESTIMATED_BAR_COGS_MINOR = 450;
export const MAX_CUSTOMER_QUERY_LENGTH = 120;

const CURE_AGE_ORDER = ["0-3w", "4-5w", "6-7w", "8+w", "unknown"] as const;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i;
const TOP_AMBASSADORS_LIMIT = 25;
const CUSTOMER_LOOKUP_LIMIT = 25;

export interface GrowthAnalyticsOptions {
  now?: Date | undefined;
  customerQuery?: string | null | undefined;
}

export interface SamplingAnalytics {
  samplesDistributedBars: number;
  sampleDistributionsCount: number;
  feedbackSubmissionsCount: number;
  verifiedSampleFeedbackCount: number;
  sampleFeedbackConversionRate: number | null;
  totalEstimatedSampleCogsMinor: number;
  averageSampleUnitCogsMinor: number | null;
  longevity: {
    byWashMethod: LongevityBucket[];
    bySoapLine: LongevityBucket[];
    byProduct: LongevityBucket[];
    byCureAge: LongevityBucket[];
  };
}

export interface TopAmbassadorSummary {
  customerId: string;
  displayName: string;
  displayFirstName: string | null;
  maskedEmail: string;
  referralCode: string;
  pointsBalance: number;
  qualifiedReferralsCount: number;
  issuedFreeBarsCount: number;
  voidedReferralsCount: number;
  rejectedReferralsCount: number;
  activeFreeBarVouchersCount: number;
  cardPrintUrl: string;
  createdAt: string;
}

export interface ReferralAnalytics {
  activeAmbassadorsCount: number;
  qualifiedReferralsCount: number;
  rewardsIssuedCount: number;
  voidedRefundCount: number;
  rejectedFraudCount: number;
  referredFirstOrderRevenueMinor: number;
  referredFirstOrderDiscountMinor: number;
  referredFirstOrderBarsCount: number;
  redeemedReferralBarsCount: number;
  assumedBarCogsMinor: number;
  barCogsSource: "sample_distributions" | "default_estimate";
  estimatedNetCogsCacMinor: number | null;
  estimatedPromoCacMinor: number | null;
  topAmbassadors: TopAmbassadorSummary[];
}

export interface RetentionCohorts {
  asOf: string;
  cohort30Eligible: number;
  cohort30Retained: number;
  cohort30RepeatBuyers: number;
  cohort30ReferralGenerators: number;
  retention30Rate: number | null;
  cohort60Eligible: number;
  cohort60Retained: number;
  cohort60RepeatBuyers: number;
  cohort60ReferralGenerators: number;
  retention60Rate: number | null;
}

export interface LoyaltyAnalytics {
  enrolledCustomersCount: number;
  totalPointsIssued: number;
  totalPointsRedeemed: number;
  activePointsLiability: number;
  activeFreeBarVouchersCount: number;
  redeemedFreeBarVouchersCount: number;
  averagePointsBalance: number | null;
  estimatedPointsLiabilityBars: number;
  estimatedPointsLiabilityCogsMinor: number;
}

export interface CustomerLookupResult {
  customerId: string;
  maskedEmail: string;
  displayFirstName: string | null;
  referralCode: string;
  isAmbassador: boolean;
  pointsBalance: number;
  activeVouchersCount: number;
  paidOrdersCount: number;
  cardPrintUrl: string;
  createdAt: string;
}

export interface CustomerLookupSummary {
  query: string | null;
  truncated: boolean;
  results: CustomerLookupResult[];
}

export interface GrowthAnalytics {
  asOf: string;
  sampling: SamplingAnalytics;
  referrals: ReferralAnalytics;
  retention: RetentionCohorts;
  loyalty: LoyaltyAnalytics;
  customerLookup: CustomerLookupSummary;
  settings: GrowthSettings;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isoString(value: Date | string): string {
  return value instanceof Date
    ? value.toISOString()
    : new Date(String(value)).toISOString();
}

function buildAmbassadorCardUrl(referralCode: string): string {
  return `/inventory/growth/cards?template=ambassador&code=${encodeURIComponent(referralCode)}`;
}

export function maskCustomerEmail(email: string): string {
  if (typeof email !== "string") return "***";
  const normalized = email.trim().toLowerCase();
  const atIndex = normalized.indexOf("@");
  if (atIndex <= 0 || atIndex !== normalized.lastIndexOf("@")) {
    return "***";
  }
  const local = normalized.slice(0, atIndex);
  const domain = normalized.slice(atIndex + 1);
  if (!local || !domain) return "***";
  const firstChar = [...local][0];
  return `${firstChar ?? "*"}***@${domain}`;
}

export function normalizeCustomerLookupQuery(raw: string | null | undefined): {
  query: string | null;
  truncated: boolean;
} {
  if (typeof raw !== "string") {
    return { query: null, truncated: false };
  }
  if (!raw.isWellFormed() || CONTROL_CHAR_PATTERN.test(raw)) {
    return { query: null, truncated: false };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { query: null, truncated: false };
  }
  const chars = [...trimmed];
  if (chars.length > MAX_CUSTOMER_QUERY_LENGTH) {
    return {
      query: chars.slice(0, MAX_CUSTOMER_QUERY_LENGTH).join(""),
      truncated: true,
    };
  }
  return { query: trimmed, truncated: false };
}

function escapeLikePrefix(value: string): string {
  return (
    value
      .replaceAll("\\", "\\\\")
      .replaceAll("%", "\\%")
      .replaceAll("_", "\\_") + "%"
  );
}

export function computeRate(
  numerator: number,
  denominator: number,
): number | null {
  if (
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator <= 0
  ) {
    return null;
  }
  return Math.round((numerator / denominator) * 10_000) / 10_000;
}

export function computeEstimatedNetCogsCacMinor(input: {
  qualifiedReferralsCount: number;
  referredFirstOrderBarsCount: number;
  rewardsIssuedCount: number;
  referredFirstOrderRevenueMinor: number;
  barCogsMinor: number;
}): number | null {
  if (input.qualifiedReferralsCount <= 0) return null;
  const totalDirectCogsMinor =
    (input.referredFirstOrderBarsCount + input.rewardsIssuedCount) *
    input.barCogsMinor;
  return Math.round(
    (totalDirectCogsMinor - input.referredFirstOrderRevenueMinor) /
      input.qualifiedReferralsCount,
  );
}

function computeEstimatedPromoCacMinor(input: {
  qualifiedReferralsCount: number;
  referredFirstOrderDiscountMinor: number;
  rewardsIssuedCount: number;
  barCogsMinor: number;
}): number | null {
  if (input.qualifiedReferralsCount <= 0) return null;
  const grossPromoCost =
    input.referredFirstOrderDiscountMinor +
    input.rewardsIssuedCount * input.barCogsMinor;
  return Math.round(grossPromoCost / input.qualifiedReferralsCount);
}

async function runReadOnlyTransaction<T>(
  pool: Pool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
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

interface LongevitySqlRow extends QueryResultRow {
  groupKey: string;
  count: number;
  medianDaysLasted: number;
  meanDaysLasted: number;
  medianWashesLasted: number;
  meanWashesLasted: number;
  meanOverallScore: number | null;
}

function mapLongevityBucket(row: LongevitySqlRow): LongevityBucket {
  return {
    groupKey: row.groupKey,
    count: Number(row.count),
    medianDaysLasted: round2(Number(row.medianDaysLasted)),
    meanDaysLasted: round2(Number(row.meanDaysLasted)),
    medianWashesLasted: round2(Number(row.medianWashesLasted)),
    meanWashesLasted: round2(Number(row.meanWashesLasted)),
    meanOverallScore:
      row.meanOverallScore === null
        ? null
        : round2(Number(row.meanOverallScore)),
  };
}

async function queryLongevityDimension(
  client: PoolClient,
  dimension: "wash_method" | "soap_line" | "product" | "cure_age_weeks",
): Promise<LongevityBucket[]> {
  let groupExpr: string;
  switch (dimension) {
    case "wash_method":
      groupExpr = "sf.wash_method";
      break;
    case "soap_line":
      groupExpr = "COALESCE(pl.title, p.title)";
      break;
    case "product":
      groupExpr =
        "CASE WHEN p.scent_label IS NOT NULL THEN p.title || ' — ' || p.scent_label ELSE p.title END";
      break;
    case "cure_age_weeks":
      groupExpr = `CASE
        WHEN b.created_at IS NULL OR sd.created_at IS NULL THEN 'unknown'
        WHEN ROUND((GREATEST(0, EXTRACT(EPOCH FROM (sd.created_at - b.created_at)) / 604800.0))::numeric, 1) < 4 THEN '0-3w'
        WHEN ROUND((GREATEST(0, EXTRACT(EPOCH FROM (sd.created_at - b.created_at)) / 604800.0))::numeric, 1) < 6 THEN '4-5w'
        WHEN ROUND((GREATEST(0, EXTRACT(EPOCH FROM (sd.created_at - b.created_at)) / 604800.0))::numeric, 1) < 8 THEN '6-7w'
        ELSE '8+w'
      END`;
      break;
  }

  const rows = (
    await client.query<LongevitySqlRow>(
      `SELECT
         ${groupExpr} AS "groupKey",
         COUNT(*)::int AS count,
         percentile_cont(0.5) WITHIN GROUP (ORDER BY sf.days_lasted)::double precision AS "medianDaysLasted",
         AVG(sf.days_lasted)::double precision AS "meanDaysLasted",
         percentile_cont(0.5) WITHIN GROUP (ORDER BY sf.washes_lasted)::double precision AS "medianWashesLasted",
         AVG(sf.washes_lasted)::double precision AS "meanWashesLasted",
         AVG(sf.overall_score)::double precision AS "meanOverallScore"
       FROM sample_feedback sf
       JOIN products p ON p.product_key = sf.product_key
       LEFT JOIN product_lines pl ON pl.line_key = p.line_key
       LEFT JOIN sample_distributions sd ON sd.sample_id = sf.sample_id
       LEFT JOIN production_batches b ON b.batch_id = sd.batch_id
       GROUP BY 1`,
    )
  ).rows;

  const mapped = rows.map(mapLongevityBucket);
  if (dimension === "wash_method") {
    mapped.sort(
      (a, b) =>
        WASH_METHODS.indexOf(a.groupKey as WashMethod) -
        WASH_METHODS.indexOf(b.groupKey as WashMethod),
    );
  } else if (dimension === "cure_age_weeks") {
    mapped.sort(
      (a, b) =>
        CURE_AGE_ORDER.indexOf(a.groupKey as (typeof CURE_AGE_ORDER)[number]) -
        CURE_AGE_ORDER.indexOf(b.groupKey as (typeof CURE_AGE_ORDER)[number]),
    );
  } else {
    mapped.sort((a, b) =>
      a.groupKey < b.groupKey ? -1 : a.groupKey > b.groupKey ? 1 : 0,
    );
  }
  return mapped;
}

export async function getGrowthAnalytics(
  pool: Pool,
  options: GrowthAnalyticsOptions = {},
): Promise<GrowthAnalytics> {
  const now = options.now ?? new Date();
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new AdminError(
      400,
      "INVALID_INPUT",
      "Analytics reference timestamp must be a valid Date.",
    );
  }
  const asOf = now.toISOString();
  const normalizedLookup = normalizeCustomerLookupQuery(options.customerQuery);

  return runReadOnlyTransaction(pool, async (client) => {
    const settings = await getGrowthSettings(client);

    // 1. Sampling & Bar Longevity
    const sampleSummary = (
      await client.query<{
        samplesDistributedBars: number;
        sampleDistributionsCount: number;
        verifiedSampleFeedbackCount: number;
        totalEstimatedSampleCogsMinor: string;
        pricedSampleBars: string;
      }>(
        `SELECT
           COALESCE(SUM(sd.quantity), 0)::int AS "samplesDistributedBars",
           COUNT(sd.sample_id)::int AS "sampleDistributionsCount",
           COUNT(sf.feedback_id)::int AS "verifiedSampleFeedbackCount",
           COALESCE(SUM(sd.quantity::bigint * COALESCE(sd.unit_cogs_minor, 0)::bigint), 0)::bigint AS "totalEstimatedSampleCogsMinor",
           COALESCE(SUM(sd.quantity::bigint) FILTER (WHERE sd.unit_cogs_minor IS NOT NULL), 0)::bigint AS "pricedSampleBars"
         FROM sample_distributions sd
         LEFT JOIN sample_feedback sf ON sf.sample_id = sd.sample_id`,
      )
    ).rows[0] ?? {
      samplesDistributedBars: 0,
      sampleDistributionsCount: 0,
      verifiedSampleFeedbackCount: 0,
      totalEstimatedSampleCogsMinor: "0",
      pricedSampleBars: "0",
    };

    const feedbackSubmissionsCount = Number(
      (
        await client.query<{ total: number }>(
          "SELECT COUNT(*)::int AS total FROM sample_feedback",
        )
      ).rows[0]?.total ?? 0,
    );

    const totalEstimatedSampleCogsMinor = Number(
      sampleSummary.totalEstimatedSampleCogsMinor,
    );
    const pricedSampleBars = Number(sampleSummary.pricedSampleBars);
    const averageSampleUnitCogsMinor =
      pricedSampleBars > 0
        ? Math.round(totalEstimatedSampleCogsMinor / pricedSampleBars)
        : null;

    const byWashMethod = await queryLongevityDimension(client, "wash_method");
    const bySoapLine = await queryLongevityDimension(client, "soap_line");
    const byProduct = await queryLongevityDimension(client, "product");
    const byCureAge = await queryLongevityDimension(client, "cure_age_weeks");

    const sampling: SamplingAnalytics = {
      samplesDistributedBars: Number(sampleSummary.samplesDistributedBars),
      sampleDistributionsCount: Number(sampleSummary.sampleDistributionsCount),
      feedbackSubmissionsCount,
      verifiedSampleFeedbackCount: Number(
        sampleSummary.verifiedSampleFeedbackCount,
      ),
      sampleFeedbackConversionRate: computeRate(
        Number(sampleSummary.verifiedSampleFeedbackCount),
        Number(sampleSummary.sampleDistributionsCount),
      ),
      totalEstimatedSampleCogsMinor,
      averageSampleUnitCogsMinor,
      longevity: {
        byWashMethod,
        bySoapLine,
        byProduct,
        byCureAge,
      },
    };

    // 2. Referral & Ambassador Funnel
    const activeAmbassadorsCount = Number(
      (
        await client.query<{ total: number }>(
          "SELECT COUNT(*)::int AS total FROM customer_accounts WHERE is_ambassador = true",
        )
      ).rows[0]?.total ?? 0,
    );

    const referralRow = (
      await client.query<{
        qualifiedReferralsCount: number;
        rewardsIssuedCount: number;
        voidedRefundCount: number;
        rejectedFraudCount: number;
        referredFirstOrderRevenueMinor: string;
        referredFirstOrderDiscountMinor: string;
        referredFirstOrderBarsCount: string;
      }>(
        `WITH attributed AS (
           SELECT
             ra.referral_id,
             ra.state,
             o.state AS order_state,
             o.discount_minor,
             o.tax_minor,
             o.refunded_minor,
             o.total_minor,
             GREATEST(1, COALESCE(ol.line_bars, 0)) AS order_bars
           FROM referral_attributions ra
           LEFT JOIN orders o ON o.order_key = ra.order_key
           LEFT JOIN (
             SELECT order_key, SUM(quantity)::int AS line_bars
             FROM order_lines
             GROUP BY order_key
           ) ol ON ol.order_key = ra.order_key
         )
         SELECT
           COUNT(*) FILTER (WHERE state IN ('qualified', 'reward_issued'))::int AS "qualifiedReferralsCount",
           COUNT(*) FILTER (WHERE state = 'reward_issued')::int AS "rewardsIssuedCount",
           COUNT(*) FILTER (WHERE state = 'voided_refund')::int AS "voidedRefundCount",
           COUNT(*) FILTER (WHERE state = 'rejected_fraud')::int AS "rejectedFraudCount",
           COALESCE(
             SUM(GREATEST(0, total_minor::bigint - tax_minor::bigint - refunded_minor::bigint))
             FILTER (
               WHERE state IN ('qualified', 'reward_issued')
                 AND order_state IN ('paid', 'picked_up', 'partially_refunded')
             ),
             0
           )::bigint AS "referredFirstOrderRevenueMinor",
           COALESCE(
             SUM(discount_minor::bigint)
             FILTER (
               WHERE state IN ('qualified', 'reward_issued')
                 AND order_state IN ('paid', 'picked_up', 'partially_refunded')
             ),
             0
           )::bigint AS "referredFirstOrderDiscountMinor",
           COALESCE(
             SUM(order_bars::bigint)
             FILTER (
               WHERE state IN ('qualified', 'reward_issued')
                 AND order_state IN ('paid', 'picked_up', 'partially_refunded')
             ),
             0
           )::bigint AS "referredFirstOrderBarsCount"
         FROM attributed`,
      )
    ).rows[0] ?? {
      qualifiedReferralsCount: 0,
      rewardsIssuedCount: 0,
      voidedRefundCount: 0,
      rejectedFraudCount: 0,
      referredFirstOrderRevenueMinor: "0",
      referredFirstOrderDiscountMinor: "0",
      referredFirstOrderBarsCount: "0",
    };

    const redeemedReferralBarsCount = Number(
      (
        await client.query<{ total: number }>(
          `SELECT COUNT(*)::int AS total
           FROM reward_vouchers
           WHERE source = 'referral_reward'
             AND kind = 'free_bar'
             AND state = 'redeemed'`,
        )
      ).rows[0]?.total ?? 0,
    );

    const topAmbassadorRows = (
      await client.query<{
        customerId: string;
        emailNormalized: string;
        displayFirstName: string | null;
        referralCode: string;
        pointsBalance: number;
        createdAt: Date | string;
        qualifiedReferralsCount: number;
        issuedFreeBarsCount: number;
        voidedReferralsCount: number;
        rejectedReferralsCount: number;
        activeFreeBarVouchersCount: number;
      }>(
        `SELECT
           ca.customer_id AS "customerId",
           ca.email_normalized AS "emailNormalized",
           ca.display_first_name AS "displayFirstName",
           ca.referral_code AS "referralCode",
           ca.points_balance AS "pointsBalance",
           ca.created_at AS "createdAt",
           COALESCE(ra.qualified_count, 0)::int AS "qualifiedReferralsCount",
           COALESCE(ra.issued_count, 0)::int AS "issuedFreeBarsCount",
           COALESCE(ra.voided_count, 0)::int AS "voidedReferralsCount",
           COALESCE(ra.rejected_count, 0)::int AS "rejectedReferralsCount",
           COALESCE(rv.active_vouchers, 0)::int AS "activeFreeBarVouchersCount"
         FROM customer_accounts ca
         LEFT JOIN (
           SELECT
             referrer_customer_id,
             COUNT(*) FILTER (WHERE state IN ('qualified', 'reward_issued'))::int AS qualified_count,
             COUNT(*) FILTER (WHERE state = 'reward_issued')::int AS issued_count,
             COUNT(*) FILTER (WHERE state = 'voided_refund')::int AS voided_count,
             COUNT(*) FILTER (WHERE state = 'rejected_fraud')::int AS rejected_count
           FROM referral_attributions
           GROUP BY referrer_customer_id
         ) ra ON ra.referrer_customer_id = ca.customer_id
         LEFT JOIN (
           SELECT
             customer_id,
             COUNT(*)::int AS active_vouchers
           FROM reward_vouchers
           WHERE source = 'referral_reward'
             AND kind = 'free_bar'
             AND state = 'active'
             AND (expires_at IS NULL OR expires_at > $1::timestamptz)
           GROUP BY customer_id
         ) rv ON rv.customer_id = ca.customer_id
         WHERE ca.is_ambassador = true
         ORDER BY
           COALESCE(ra.issued_count, 0) DESC,
           COALESCE(ra.qualified_count, 0) DESC,
           ca.created_at DESC,
           ca.customer_id DESC
         LIMIT $2`,
        [asOf, TOP_AMBASSADORS_LIMIT],
      )
    ).rows;

    const assumedBarCogsMinor =
      averageSampleUnitCogsMinor ?? DEFAULT_ESTIMATED_BAR_COGS_MINOR;
    const barCogsSource: ReferralAnalytics["barCogsSource"] =
      averageSampleUnitCogsMinor !== null
        ? "sample_distributions"
        : "default_estimate";

    const qualifiedReferralsCount = Number(referralRow.qualifiedReferralsCount);
    const rewardsIssuedCount = Number(referralRow.rewardsIssuedCount);
    const referredFirstOrderRevenueMinor = Number(
      referralRow.referredFirstOrderRevenueMinor,
    );
    const referredFirstOrderDiscountMinor = Number(
      referralRow.referredFirstOrderDiscountMinor,
    );
    const referredFirstOrderBarsCount = Number(
      referralRow.referredFirstOrderBarsCount,
    );

    const referrals: ReferralAnalytics = {
      activeAmbassadorsCount,
      qualifiedReferralsCount,
      rewardsIssuedCount,
      voidedRefundCount: Number(referralRow.voidedRefundCount),
      rejectedFraudCount: Number(referralRow.rejectedFraudCount),
      referredFirstOrderRevenueMinor,
      referredFirstOrderDiscountMinor,
      referredFirstOrderBarsCount,
      redeemedReferralBarsCount,
      assumedBarCogsMinor,
      barCogsSource,
      estimatedNetCogsCacMinor: computeEstimatedNetCogsCacMinor({
        qualifiedReferralsCount,
        referredFirstOrderBarsCount,
        rewardsIssuedCount,
        referredFirstOrderRevenueMinor,
        barCogsMinor: assumedBarCogsMinor,
      }),
      estimatedPromoCacMinor: computeEstimatedPromoCacMinor({
        qualifiedReferralsCount,
        referredFirstOrderDiscountMinor,
        rewardsIssuedCount,
        barCogsMinor: assumedBarCogsMinor,
      }),
      topAmbassadors: topAmbassadorRows.map((row) => {
        const maskedEmail = maskCustomerEmail(row.emailNormalized);
        return {
          customerId: row.customerId,
          displayName: row.displayFirstName?.trim() || maskedEmail,
          displayFirstName: row.displayFirstName,
          maskedEmail,
          referralCode: row.referralCode,
          pointsBalance: Number(row.pointsBalance),
          qualifiedReferralsCount: Number(row.qualifiedReferralsCount),
          issuedFreeBarsCount: Number(row.issuedFreeBarsCount),
          voidedReferralsCount: Number(row.voidedReferralsCount),
          rejectedReferralsCount: Number(row.rejectedReferralsCount),
          activeFreeBarVouchersCount: Number(row.activeFreeBarVouchersCount),
          cardPrintUrl: buildAmbassadorCardUrl(row.referralCode),
          createdAt: isoString(row.createdAt),
        };
      }),
    };

    // 3. 30-Day & 60-Day Customer Retention Cohorts
    const retentionRow = (
      await client.query<{
        cohort30Eligible: number;
        cohort30Retained: number;
        cohort30RepeatBuyers: number;
        cohort30ReferralGenerators: number;
        cohort60Eligible: number;
        cohort60Retained: number;
        cohort60RepeatBuyers: number;
        cohort60ReferralGenerators: number;
      }>(
        `WITH paid_orders AS (
           SELECT
             o.order_key,
             COALESCE(o.customer_id, ca_hash.customer_id) AS resolved_customer_id,
             COALESCE(
               o.customer_id::text,
               ca_hash.customer_id::text,
               'email:' || o.customer_email_hash
             ) AS buyer_key,
             COALESCE(o.paid_at, o.created_at) AS order_ts
           FROM orders o
           LEFT JOIN customer_accounts ca_hash
             ON o.customer_id IS NULL
            AND o.customer_email_hash IS NOT NULL
            AND ca_hash.email_hash = o.customer_email_hash
           WHERE o.state IN ('paid', 'picked_up', 'partially_refunded')
             AND o.payment_channel = 'stripe'
             AND (o.customer_id IS NOT NULL OR o.customer_email_hash IS NOT NULL)
             AND COALESCE(o.paid_at, o.created_at) <= $1::timestamptz
         ),
         first_orders AS (
           SELECT DISTINCT ON (buyer_key)
             buyer_key,
             resolved_customer_id,
             order_key AS first_order_key,
             order_ts AS first_order_ts
           FROM paid_orders
           ORDER BY buyer_key, order_ts ASC, order_key ASC
         ),
         cohort_eval AS (
           SELECT
             fo.buyer_key,
             (fo.first_order_ts <= $1::timestamptz - INTERVAL '30 days') AS eligible_30,
             (fo.first_order_ts <= $1::timestamptz - INTERVAL '60 days') AS eligible_60,
             EXISTS (
               SELECT 1 FROM paid_orders po2
               WHERE po2.buyer_key = fo.buyer_key
                 AND po2.order_key <> fo.first_order_key
                 AND po2.order_ts >= fo.first_order_ts
                 AND po2.order_ts <= fo.first_order_ts + INTERVAL '30 days'
             ) AS repeat_30,
             EXISTS (
               SELECT 1 FROM referral_attributions ra
               WHERE fo.resolved_customer_id IS NOT NULL
                 AND ra.referrer_customer_id = fo.resolved_customer_id
                 AND ra.state IN ('qualified', 'reward_issued')
                 AND ra.created_at >= fo.first_order_ts
                 AND ra.created_at <= fo.first_order_ts + INTERVAL '30 days'
                 AND ra.created_at <= $1::timestamptz
             ) AS referral_30,
             EXISTS (
               SELECT 1 FROM paid_orders po2
               WHERE po2.buyer_key = fo.buyer_key
                 AND po2.order_key <> fo.first_order_key
                 AND po2.order_ts >= fo.first_order_ts
                 AND po2.order_ts <= fo.first_order_ts + INTERVAL '60 days'
             ) AS repeat_60,
             EXISTS (
               SELECT 1 FROM referral_attributions ra
               WHERE fo.resolved_customer_id IS NOT NULL
                 AND ra.referrer_customer_id = fo.resolved_customer_id
                 AND ra.state IN ('qualified', 'reward_issued')
                 AND ra.created_at >= fo.first_order_ts
                 AND ra.created_at <= fo.first_order_ts + INTERVAL '60 days'
                 AND ra.created_at <= $1::timestamptz
             ) AS referral_60
           FROM first_orders fo
         )
         SELECT
           COUNT(*) FILTER (WHERE eligible_30)::int AS "cohort30Eligible",
           COUNT(*) FILTER (WHERE eligible_30 AND (repeat_30 OR referral_30))::int AS "cohort30Retained",
           COUNT(*) FILTER (WHERE eligible_30 AND repeat_30)::int AS "cohort30RepeatBuyers",
           COUNT(*) FILTER (WHERE eligible_30 AND referral_30)::int AS "cohort30ReferralGenerators",
           COUNT(*) FILTER (WHERE eligible_60)::int AS "cohort60Eligible",
           COUNT(*) FILTER (WHERE eligible_60 AND (repeat_60 OR referral_60))::int AS "cohort60Retained",
           COUNT(*) FILTER (WHERE eligible_60 AND repeat_60)::int AS "cohort60RepeatBuyers",
           COUNT(*) FILTER (WHERE eligible_60 AND referral_60)::int AS "cohort60ReferralGenerators"
         FROM cohort_eval`,
        [asOf],
      )
    ).rows[0] ?? {
      cohort30Eligible: 0,
      cohort30Retained: 0,
      cohort30RepeatBuyers: 0,
      cohort30ReferralGenerators: 0,
      cohort60Eligible: 0,
      cohort60Retained: 0,
      cohort60RepeatBuyers: 0,
      cohort60ReferralGenerators: 0,
    };

    const cohort30Eligible = Number(retentionRow.cohort30Eligible);
    const cohort30Retained = Number(retentionRow.cohort30Retained);
    const cohort60Eligible = Number(retentionRow.cohort60Eligible);
    const cohort60Retained = Number(retentionRow.cohort60Retained);

    const retention: RetentionCohorts = {
      asOf,
      cohort30Eligible,
      cohort30Retained,
      cohort30RepeatBuyers: Number(retentionRow.cohort30RepeatBuyers),
      cohort30ReferralGenerators: Number(
        retentionRow.cohort30ReferralGenerators,
      ),
      retention30Rate: computeRate(cohort30Retained, cohort30Eligible),
      cohort60Eligible,
      cohort60Retained,
      cohort60RepeatBuyers: Number(retentionRow.cohort60RepeatBuyers),
      cohort60ReferralGenerators: Number(
        retentionRow.cohort60ReferralGenerators,
      ),
      retention60Rate: computeRate(cohort60Retained, cohort60Eligible),
    };

    // 4. Loyalty Velocity
    const accountStats = (
      await client.query<{
        enrolledCustomersCount: number;
        activePointsLiability: string;
      }>(
        `SELECT
           COUNT(*)::int AS "enrolledCustomersCount",
           COALESCE(SUM(points_balance::bigint), 0)::bigint AS "activePointsLiability"
         FROM customer_accounts`,
      )
    ).rows[0] ?? {
      enrolledCustomersCount: 0,
      activePointsLiability: "0",
    };

    const ledgerStats = (
      await client.query<{
        totalPointsIssued: string;
        totalPointsRedeemed: string;
      }>(
        `SELECT
           COALESCE(SUM(points_delta::bigint) FILTER (WHERE points_delta > 0), 0)::bigint AS "totalPointsIssued",
           COALESCE(SUM((-points_delta)::bigint) FILTER (WHERE entry_type = 'voucher_redeem'), 0)::bigint AS "totalPointsRedeemed"
         FROM loyalty_ledger`,
      )
    ).rows[0] ?? {
      totalPointsIssued: "0",
      totalPointsRedeemed: "0",
    };

    const voucherStats = (
      await client.query<{
        activeFreeBarVouchersCount: number;
        redeemedFreeBarVouchersCount: number;
      }>(
        `SELECT
           COUNT(*) FILTER (
             WHERE kind = 'free_bar'
               AND state = 'active'
               AND (expires_at IS NULL OR expires_at > $1::timestamptz)
           )::int AS "activeFreeBarVouchersCount",
           COUNT(*) FILTER (
             WHERE kind = 'free_bar'
               AND state = 'redeemed'
           )::int AS "redeemedFreeBarVouchersCount"
         FROM reward_vouchers`,
        [asOf],
      )
    ).rows[0] ?? {
      activeFreeBarVouchersCount: 0,
      redeemedFreeBarVouchersCount: 0,
    };

    const enrolledCustomersCount = Number(accountStats.enrolledCustomersCount);
    const activePointsLiability = Number(accountStats.activePointsLiability);
    const estimatedPointsLiabilityBars =
      settings.pointsForFreeBar > 0
        ? round2(activePointsLiability / settings.pointsForFreeBar)
        : 0;
    const estimatedPointsLiabilityCogsMinor =
      settings.pointsForFreeBar > 0
        ? Math.round(
            (activePointsLiability / settings.pointsForFreeBar) *
              assumedBarCogsMinor,
          )
        : 0;

    const loyalty: LoyaltyAnalytics = {
      enrolledCustomersCount,
      totalPointsIssued: Number(ledgerStats.totalPointsIssued),
      totalPointsRedeemed: Number(ledgerStats.totalPointsRedeemed),
      activePointsLiability,
      activeFreeBarVouchersCount: Number(
        voucherStats.activeFreeBarVouchersCount,
      ),
      redeemedFreeBarVouchersCount: Number(
        voucherStats.redeemedFreeBarVouchersCount,
      ),
      averagePointsBalance:
        enrolledCustomersCount > 0
          ? round2(activePointsLiability / enrolledCustomersCount)
          : null,
      estimatedPointsLiabilityBars,
      estimatedPointsLiabilityCogsMinor,
    };

    // 5. Operator Customer Lookup (bounded, wildcard-escaped, strictly masked)
    let lookupResults: CustomerLookupResult[] = [];
    if (normalizedLookup.query) {
      const q = normalizedLookup.query;
      const exactCode = q.toUpperCase();
      const codePrefix = escapeLikePrefix(exactCode);
      const emailPrefix = escapeLikePrefix(q.toLowerCase());
      let candidateEmailHash: string | null = null;
      if (SHA256_HEX_PATTERN.test(q)) {
        candidateEmailHash = q.toLowerCase();
      } else {
        try {
          candidateEmailHash = computeEmailHash(q);
        } catch (error) {
          if (!(error instanceof ReferralInputError)) throw error;
        }
      }

      const rows = (
        await client.query<{
          customerId: string;
          emailNormalized: string;
          displayFirstName: string | null;
          referralCode: string;
          isAmbassador: boolean;
          pointsBalance: number;
          createdAt: Date | string;
          activeVouchersCount: number;
          paidOrdersCount: number;
        }>(
          `SELECT
             ca.customer_id AS "customerId",
             ca.email_normalized AS "emailNormalized",
             ca.display_first_name AS "displayFirstName",
             ca.referral_code AS "referralCode",
             ca.is_ambassador AS "isAmbassador",
             ca.points_balance AS "pointsBalance",
             ca.created_at AS "createdAt",
             COALESCE(rv.active_vouchers, 0)::int AS "activeVouchersCount",
             COALESCE(ord.paid_orders, 0)::int AS "paidOrdersCount"
           FROM customer_accounts ca
           LEFT JOIN LATERAL (
             SELECT COUNT(*)::int AS active_vouchers
             FROM reward_vouchers rv
             WHERE rv.customer_id = ca.customer_id
               AND rv.state = 'active'
               AND (rv.expires_at IS NULL OR rv.expires_at > $5::timestamptz)
           ) rv ON true
           LEFT JOIN LATERAL (
             SELECT COUNT(*)::int AS paid_orders
             FROM orders o
             WHERE o.state IN ('paid', 'picked_up', 'partially_refunded')
               AND o.payment_channel = 'stripe'
               AND (o.customer_id = ca.customer_id OR o.customer_email_hash = ca.email_hash)
           ) ord ON true
           WHERE ca.referral_code = $1
              OR ca.referral_code LIKE $2 ESCAPE '\\'
              OR ca.email_normalized LIKE $3 ESCAPE '\\'
              OR ($4::char(64) IS NOT NULL AND ca.email_hash = $4::char(64))
           ORDER BY
             (ca.referral_code = $1 OR ($4::char(64) IS NOT NULL AND ca.email_hash = $4::char(64))) DESC,
             ca.is_ambassador DESC,
             ca.points_balance DESC,
             ca.created_at DESC,
             ca.customer_id DESC
           LIMIT $6`,
          [
            exactCode,
            codePrefix,
            emailPrefix,
            candidateEmailHash,
            asOf,
            CUSTOMER_LOOKUP_LIMIT,
          ],
        )
      ).rows;

      lookupResults = rows.map((row) => ({
        customerId: row.customerId,
        maskedEmail: maskCustomerEmail(row.emailNormalized),
        displayFirstName: row.displayFirstName,
        referralCode: row.referralCode,
        isAmbassador: Boolean(row.isAmbassador),
        pointsBalance: Number(row.pointsBalance),
        activeVouchersCount: Number(row.activeVouchersCount),
        paidOrdersCount: Number(row.paidOrdersCount),
        cardPrintUrl: buildAmbassadorCardUrl(row.referralCode),
        createdAt: isoString(row.createdAt),
      }));
    }

    return {
      asOf,
      sampling,
      referrals,
      retention,
      loyalty,
      customerLookup: {
        query: normalizedLookup.query,
        truncated: normalizedLookup.truncated,
        results: lookupResults,
      },
      settings,
    };
  });
}
