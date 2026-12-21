import { money } from "./presentation.ts";
import { WASH_LABELS as washLabels } from "../../domain/soap-feedback-labels.ts";
import type { SoapComparisonBucket } from "../../server/growth/soap-comparison.ts";

export const WASH_LABELS: Record<string, string> = washLabels;

export const CURE_LABELS: Record<string, string> = {
  "0-3w": "0–3 weeks",
  "4-5w": "4–5 weeks",
  "6-7w": "6–7 weeks",
  "8+w": "8+ weeks",
  unknown: "Unlinked / unknown",
};

/** In-page section tabs on /inventory/growth; the ids are the section anchors. */
export const GROWTH_SECTION_TABS = [
  { href: "#performance", label: "Performance" },
  { href: "#ambassadors", label: "Ambassadors" },
  { href: "#rules", label: "Rules and lookup" },
];

/**
 * Stored units and bounds of the growth rules. Percent and dollar fields show
 * friendlier units; the server (updateGrowthSettings) still validates these.
 */
export const GROWTH_RULE_LIMITS = {
  pointsPerBar: { min: 1, max: 10_000 },
  pointsForFreeBar: { min: 1, max: 100_000 },
  signupBonusPoints: { min: 0, max: 10_000 },
  feedbackBonusPoints: { min: 0, max: 10_000 },
  referredDiscountBps: { min: 100, max: 5_000 },
  minQualifyingReferralMinor: { min: 0, max: 99_999_999 },
  maxReferralRewardsPerMonth: { min: 1, max: 1_000 },
  freeBarMaxValueMinor: { min: 100, max: 10_000 },
} as const;

export const formatPercentRate = (rate: number | null) =>
  rate === null ? "—" : `${(rate * 100).toFixed(1)}%`;

export const formatScore = (score: number | null) =>
  score === null ? "—" : `${score.toFixed(1)}/10`;

export const SOAP_COMPARISON_COLUMNS = [
  ["Responses", (row: SoapComparisonBucket) => String(row.count)],
  ["Median days", (row: SoapComparisonBucket) => String(row.medianDaysLasted)],
  [
    "Median washes",
    (row: SoapComparisonBucket) => String(row.medianWashesLasted),
  ],
  ["Comfort", (row: SoapComparisonBucket) => formatScore(row.meanComfortScore)],
  ["Lather", (row: SoapComparisonBucket) => formatScore(row.meanLatherScore)],
  [
    "Scent strength",
    (row: SoapComparisonBucket) => formatScore(row.meanScentScore),
  ],
  ["Overall", (row: SoapComparisonBucket) => formatScore(row.meanOverallScore)],
] as const;

export const formatPoints = (value: number | null) =>
  value === null ? "—" : `${value.toLocaleString("en-US")} pts`;

/** A negative net cost means the first order covered the whole promotion. */
export function formatCac(minor: number | null): string {
  if (minor === null) return "—";
  if (minor < 0) return `Paid for itself (+${money(Math.abs(minor))})`;
  return money(minor);
}
