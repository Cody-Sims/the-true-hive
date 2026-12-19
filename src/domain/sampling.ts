import { ReferralInputError, normalizeCustomerEmail } from "./referrals.ts";

export const WASH_METHODS = [
  "direct_skin",
  "washcloth_rag",
  "loofah_sponge",
  "hand_wash",
  "mixed",
] as const;

export const STORAGE_METHODS = [
  "draining_dish",
  "wet_ledge",
  "sink_edge",
  "other",
] as const;

export const WOULD_BUY_OPTIONS = ["yes", "maybe", "no"] as const;

export type WashMethod = (typeof WASH_METHODS)[number];
export type StorageMethod = (typeof STORAGE_METHODS)[number];
export type WouldBuy = (typeof WOULD_BUY_OPTIONS)[number];
export type LongevityGroupBy =
  "wash_method" | "soap_line" | "scent" | "cure_age_weeks";

export class SamplingInputError extends Error {
  readonly code = "INVALID_SAMPLING_INPUT";
  constructor(message: string) {
    super(message);
    this.name = "SamplingInputError";
  }
}

export interface SampleFeedbackInput {
  sampleCode?: string | null | undefined;
  productKey: string;
  variantKey?: string | null | undefined;
  washMethod: WashMethod;
  storageMethod: StorageMethod;
  daysLasted: number;
  washesLasted: number;
  comfortScore: number;
  latherScore: number;
  scentScore: number;
  overallScore: number;
  wouldBuy: WouldBuy;
  notes?: string | null | undefined;
  receivedFreeSample: boolean;
  publicQuoteConsent?: boolean | undefined;
  email?: string | null | undefined;
}

export interface ValidatedSampleFeedback {
  sampleCode: string | null;
  productKey: string;
  variantKey: string | null;
  washMethod: WashMethod;
  storageMethod: StorageMethod;
  daysLasted: number;
  washesLasted: number;
  comfortScore: number;
  latherScore: number;
  scentScore: number;
  overallScore: number;
  wouldBuy: WouldBuy;
  notes: string | null;
  receivedFreeSample: boolean;
  publicQuoteConsent: boolean;
  email: string | null;
}

export interface SampleDistributionInput {
  sampleCode?: string | null | undefined;
  variantKey: string;
  locationKey: string;
  batchId?: string | null | undefined;
  quantity: number;
  unitCogsMinor?: number | null | undefined;
  recipientAlias?: string | null | undefined;
  ambassadorCustomerId?: string | null | undefined;
}

export interface ValidatedSampleDistribution {
  sampleCode: string | null;
  variantKey: string;
  locationKey: string;
  batchId: string | null;
  quantity: number;
  unitCogsMinor: number | null;
  recipientAlias: string | null;
  ambassadorCustomerId: string | null;
}

export interface LongevityRecord {
  washMethod: WashMethod;
  soapLine?: string | null | undefined;
  scent?: string | null | undefined;
  cureAgeWeeks?: number | null | undefined;
  daysLasted: number;
  washesLasted: number;
  comfortScore?: number | null | undefined;
  latherScore?: number | null | undefined;
  scentScore?: number | null | undefined;
  overallScore?: number | null | undefined;
}

export interface LongevityBucket {
  groupKey: string;
  count: number;
  medianDaysLasted: number;
  meanDaysLasted: number;
  medianWashesLasted: number;
  meanWashesLasted: number;
  meanOverallScore: number | null;
}

const SAMPLE_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,31}$/;
const INVENTORY_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{0,79}$/;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STRICT_CONTROL_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;
const MULTILINE_CONTROL_PATTERN =
  /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\u2028\u2029]/;
const CURE_AGE_ORDER = ["0-3w", "4-5w", "6-7w", "8+w", "unknown"] as const;

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SamplingInputError(message);
  }
  return value as Record<string, unknown>;
}

function validateInventoryKey(value: unknown, label: string): string {
  if (typeof value !== "string" || !INVENTORY_KEY_PATTERN.test(value)) {
    throw new SamplingInputError(`${label} must be a valid inventory key.`);
  }
  return value;
}

function validateOptionalUuid(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new SamplingInputError(`${label} must be a valid UUID.`);
  }
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (!UUID_PATTERN.test(trimmed)) {
    throw new SamplingInputError(`${label} must be a valid UUID.`);
  }
  return trimmed.toLowerCase();
}

function validateBoundedInt(
  value: unknown,
  min: number,
  max: number,
  label: string,
): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new SamplingInputError(
      `${label} must be a whole number between ${min} and ${max}.`,
    );
  }
  return value;
}

function validateEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  label: string,
): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new SamplingInputError(`Choose a valid ${label}.`);
  }
  return value as T;
}

function validateOptionalNotes(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !value.isWellFormed()) {
    throw new SamplingInputError("Notes must be valid plain text.");
  }
  if (MULTILINE_CONTROL_PATTERN.test(value)) {
    throw new SamplingInputError("Notes cannot contain control characters.");
  }
  const normalized = value
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .trim();
  if (!normalized) return null;
  if ([...normalized].length > 500) {
    throw new SamplingInputError("Notes must be at most 500 characters.");
  }
  return normalized;
}

function validateOptionalEmail(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw new SamplingInputError("Enter a valid email address.");
  }
  if (STRICT_CONTROL_PATTERN.test(value)) {
    throw new SamplingInputError("Enter a valid email address.");
  }
  if (!value.trim()) return null;
  try {
    return normalizeCustomerEmail(value);
  } catch (error) {
    if (error instanceof ReferralInputError) {
      throw new SamplingInputError(error.message);
    }
    throw error;
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function validateSampleCode(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    STRICT_CONTROL_PATTERN.test(value)
  ) {
    throw new SamplingInputError("Enter a valid sample code.");
  }
  const code = value.trim().toUpperCase();
  if (!SAMPLE_CODE_PATTERN.test(code)) {
    throw new SamplingInputError(
      "Sample codes must be 4 to 32 uppercase letters, digits, or hyphens starting with a letter or digit.",
    );
  }
  return code;
}

export function validateSampleFeedback(
  input: SampleFeedbackInput,
): ValidatedSampleFeedback {
  const raw = asRecord(input, "Sample feedback payload is required.");

  let sampleCode: string | null = null;
  if (raw["sampleCode"] !== undefined && raw["sampleCode"] !== null) {
    if (
      typeof raw["sampleCode"] !== "string" ||
      STRICT_CONTROL_PATTERN.test(raw["sampleCode"])
    ) {
      throw new SamplingInputError("Enter a valid sample code.");
    }
    if (raw["sampleCode"].trim()) {
      sampleCode = validateSampleCode(raw["sampleCode"]);
    }
  }

  const productKey = validateInventoryKey(raw["productKey"], "productKey");

  let variantKey: string | null = null;
  if (raw["variantKey"] !== undefined && raw["variantKey"] !== null) {
    if (typeof raw["variantKey"] !== "string") {
      throw new SamplingInputError("variantKey must be a valid inventory key.");
    }
    if (raw["variantKey"].trim()) {
      variantKey = validateInventoryKey(raw["variantKey"], "variantKey");
    }
  }

  const washMethod = validateEnum(
    raw["washMethod"],
    WASH_METHODS,
    "washMethod",
  );
  const storageMethod = validateEnum(
    raw["storageMethod"],
    STORAGE_METHODS,
    "storageMethod",
  );
  const daysLasted = validateBoundedInt(
    raw["daysLasted"],
    1,
    365,
    "daysLasted",
  );
  const washesLasted = validateBoundedInt(
    raw["washesLasted"],
    1,
    1000,
    "washesLasted",
  );

  // FTC 16 CFR Part 255: all valid 1..10 scores are accepted equally without gating.
  const comfortScore = validateBoundedInt(
    raw["comfortScore"],
    1,
    10,
    "comfortScore",
  );
  const latherScore = validateBoundedInt(
    raw["latherScore"],
    1,
    10,
    "latherScore",
  );
  const scentScore = validateBoundedInt(raw["scentScore"], 1, 10, "scentScore");
  const overallScore = validateBoundedInt(
    raw["overallScore"],
    1,
    10,
    "overallScore",
  );
  const wouldBuy = validateEnum(raw["wouldBuy"], WOULD_BUY_OPTIONS, "wouldBuy");
  const notes = validateOptionalNotes(raw["notes"]);

  if (typeof raw["receivedFreeSample"] !== "boolean") {
    throw new SamplingInputError(
      "receivedFreeSample must be specified as true or false.",
    );
  }
  const receivedFreeSample = raw["receivedFreeSample"];

  let publicQuoteConsent = false;
  if (raw["publicQuoteConsent"] !== undefined) {
    if (typeof raw["publicQuoteConsent"] !== "boolean") {
      throw new SamplingInputError("publicQuoteConsent must be true or false.");
    }
    publicQuoteConsent = raw["publicQuoteConsent"];
  }

  const email = validateOptionalEmail(raw["email"]);

  return {
    sampleCode,
    productKey,
    variantKey,
    washMethod,
    storageMethod,
    daysLasted,
    washesLasted,
    comfortScore,
    latherScore,
    scentScore,
    overallScore,
    wouldBuy,
    notes,
    receivedFreeSample,
    publicQuoteConsent,
    email,
  };
}

export function validateSampleDistribution(
  input: SampleDistributionInput,
): ValidatedSampleDistribution {
  const raw = asRecord(input, "Sample distribution payload is required.");

  let sampleCode: string | null = null;
  if (raw["sampleCode"] !== undefined && raw["sampleCode"] !== null) {
    if (
      typeof raw["sampleCode"] !== "string" ||
      STRICT_CONTROL_PATTERN.test(raw["sampleCode"])
    ) {
      throw new SamplingInputError("Enter a valid sample code.");
    }
    if (raw["sampleCode"].trim()) {
      sampleCode = validateSampleCode(raw["sampleCode"]);
    }
  }

  const variantKey = validateInventoryKey(raw["variantKey"], "variantKey");
  const locationKey = validateInventoryKey(raw["locationKey"], "locationKey");
  const batchId = validateOptionalUuid(raw["batchId"], "batchId");
  const quantity = validateBoundedInt(raw["quantity"], 1, 100, "quantity");

  let unitCogsMinor: number | null = null;
  if (raw["unitCogsMinor"] !== undefined && raw["unitCogsMinor"] !== null) {
    unitCogsMinor = validateBoundedInt(
      raw["unitCogsMinor"],
      0,
      1_000_000,
      "unitCogsMinor",
    );
  }

  let recipientAlias: string | null = null;
  if (raw["recipientAlias"] !== undefined && raw["recipientAlias"] !== null) {
    if (
      typeof raw["recipientAlias"] !== "string" ||
      !raw["recipientAlias"].isWellFormed() ||
      STRICT_CONTROL_PATTERN.test(raw["recipientAlias"])
    ) {
      throw new SamplingInputError(
        "recipientAlias must be a single line of plain text.",
      );
    }
    const trimmed = raw["recipientAlias"].trim();
    if ([...trimmed].length > 80) {
      throw new SamplingInputError(
        "recipientAlias must be at most 80 characters.",
      );
    }
    recipientAlias = trimmed || null;
  }

  const ambassadorCustomerId = validateOptionalUuid(
    raw["ambassadorCustomerId"],
    "ambassadorCustomerId",
  );

  return {
    sampleCode,
    variantKey,
    locationKey,
    batchId,
    quantity,
    unitCogsMinor,
    recipientAlias,
    ambassadorCustomerId,
  };
}

export function computeMedian(values: readonly number[]): number | null {
  if (!Array.isArray(values)) {
    throw new SamplingInputError("Expected an array of numbers.");
  }
  if (values.length === 0) return null;
  const sorted = new Array<number>(values.length);
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new SamplingInputError("Median inputs must be finite numbers.");
    }
    sorted[i] = value;
  }
  sorted.sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function classifyCureAgeBucket(
  cureAgeWeeks: number | null | undefined,
): string {
  if (cureAgeWeeks === null || cureAgeWeeks === undefined) return "unknown";
  if (
    typeof cureAgeWeeks !== "number" ||
    !Number.isFinite(cureAgeWeeks) ||
    cureAgeWeeks < 0
  ) {
    throw new SamplingInputError(
      "cureAgeWeeks must be a non-negative finite number.",
    );
  }
  if (cureAgeWeeks < 4) return "0-3w";
  if (cureAgeWeeks < 6) return "4-5w";
  if (cureAgeWeeks < 8) return "6-7w";
  return "8+w";
}

export function summarizeLongevityByGroup(
  records: readonly LongevityRecord[],
  groupBy: LongevityGroupBy,
): LongevityBucket[] {
  if (!Array.isArray(records)) {
    throw new SamplingInputError("Longevity records must be an array.");
  }
  if (
    groupBy !== "wash_method" &&
    groupBy !== "soap_line" &&
    groupBy !== "scent" &&
    groupBy !== "cure_age_weeks"
  ) {
    throw new SamplingInputError("Unsupported longevity group dimension.");
  }
  if (records.length === 0) return [];

  const buckets = new Map<
    string,
    { days: number[]; washes: number[]; scores: number[] }
  >();

  for (const record of records) {
    if (!record || typeof record !== "object") {
      throw new SamplingInputError("Each longevity record must be an object.");
    }
    validateEnum(record.washMethod, WASH_METHODS, "washMethod");
    if (
      typeof record.daysLasted !== "number" ||
      !Number.isFinite(record.daysLasted) ||
      record.daysLasted <= 0
    ) {
      throw new SamplingInputError(
        "daysLasted must be a positive finite number.",
      );
    }
    if (
      typeof record.washesLasted !== "number" ||
      !Number.isFinite(record.washesLasted) ||
      record.washesLasted <= 0
    ) {
      throw new SamplingInputError(
        "washesLasted must be a positive finite number.",
      );
    }

    let groupKey: string;
    switch (groupBy) {
      case "wash_method":
        groupKey = record.washMethod;
        break;
      case "soap_line":
        groupKey = record.soapLine?.trim() || "unassigned";
        break;
      case "scent":
        groupKey = record.scent?.trim() || "unassigned";
        break;
      case "cure_age_weeks":
        groupKey = classifyCureAgeBucket(record.cureAgeWeeks);
        break;
    }

    let entry = buckets.get(groupKey);
    if (!entry) {
      entry = { days: [], washes: [], scores: [] };
      buckets.set(groupKey, entry);
    }
    entry.days.push(record.daysLasted);
    entry.washes.push(record.washesLasted);

    if (record.overallScore !== undefined && record.overallScore !== null) {
      if (
        typeof record.overallScore !== "number" ||
        !Number.isFinite(record.overallScore) ||
        record.overallScore < 1 ||
        record.overallScore > 10
      ) {
        throw new SamplingInputError("overallScore must be between 1 and 10.");
      }
      entry.scores.push(record.overallScore);
    }
  }

  const summaries: LongevityBucket[] = [];
  for (const [groupKey, entry] of buckets) {
    const count = entry.days.length;
    const sumDays = entry.days.reduce((acc, v) => acc + v, 0);
    const sumWashes = entry.washes.reduce((acc, v) => acc + v, 0);
    const meanOverallScore =
      entry.scores.length > 0
        ? round2(
            entry.scores.reduce((acc, v) => acc + v, 0) / entry.scores.length,
          )
        : null;

    summaries.push({
      groupKey,
      count,
      medianDaysLasted: computeMedian(entry.days)!,
      meanDaysLasted: round2(sumDays / count),
      medianWashesLasted: computeMedian(entry.washes)!,
      meanWashesLasted: round2(sumWashes / count),
      meanOverallScore,
    });
  }

  if (groupBy === "wash_method") {
    summaries.sort(
      (a, b) =>
        WASH_METHODS.indexOf(a.groupKey as WashMethod) -
        WASH_METHODS.indexOf(b.groupKey as WashMethod),
    );
  } else if (groupBy === "cure_age_weeks") {
    summaries.sort(
      (a, b) =>
        CURE_AGE_ORDER.indexOf(a.groupKey as (typeof CURE_AGE_ORDER)[number]) -
        CURE_AGE_ORDER.indexOf(b.groupKey as (typeof CURE_AGE_ORDER)[number]),
    );
  } else {
    summaries.sort((a, b) =>
      a.groupKey < b.groupKey ? -1 : a.groupKey > b.groupKey ? 1 : 0,
    );
  }

  return summaries;
}
