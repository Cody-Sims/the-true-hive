export type PromotionKind = "percent_off" | "fixed_off" | "bundle_fixed_price";

export type VoucherKind = "free_bar" | "percent_off";

export type AppliedDiscountKind = "none" | "promotion" | "referral" | "voucher";

export const STRIPE_MIN_TOTAL_MINOR = 50;
export const DEFAULT_FREE_BAR_MAX_VALUE_MINOR = 1200;

export class PromotionInputError extends Error {
  readonly code = "INVALID_PROMOTION_INPUT";
  constructor(message: string) {
    super(message);
    this.name = "PromotionInputError";
  }
}

export interface PromotionRule {
  promoKey: string;
  code?: string | null | undefined;
  label: string;
  kind: PromotionKind;
  autoApply?: boolean | undefined;
  percentBps?: number | null | undefined;
  amountMinor?: number | null | undefined;
  maxDiscountMinor?: number | null | undefined;
  bundleQty?: number | null | undefined;
  bundlePriceMinor?: number | null | undefined;
  eligibleCategory?: string | null | undefined;
  eligibleLineKey?: string | null | undefined;
  minBarEquivalent?: number | null | undefined;
  minSubtotalMinor?: number | null | undefined;
  firstOrderOnly?: boolean | undefined;
  maxRedemptions?: number | null | undefined;
  redemptionCount?: number | undefined;
  startsAt?: string | Date | null | undefined;
  endsAt?: string | Date | null | undefined;
  active: boolean;
}

export interface VoucherRule {
  voucherId: string;
  code: string;
  label?: string | undefined;
  kind: VoucherKind;
  state?: "active" | "reserved" | "redeemed" | "voided" | "expired" | undefined;
  maxValueMinor?: number | null | undefined;
  percentBps?: number | null | undefined;
  eligibleCategory?: string | null | undefined;
  eligibleLineKey?: string | null | undefined;
  expiresAt?: string | Date | null | undefined;
}

export interface ReferralDiscountRule {
  code: string;
  label?: string | undefined;
  percentBps: number;
  maxDiscountMinor?: number | null | undefined;
  eligibleCategory?: string | null | undefined;
  eligibleLineKey?: string | null | undefined;
  eligible?: boolean | undefined;
  firstOrderOnly?: boolean | undefined;
  singleBarOnly?: boolean | undefined;
}

export interface QuoteLineInput {
  variantKey: string;
  productKey: string;
  category: string;
  lineKey: string | null;
  label: string;
  quantity: number;
  priceMinor: number;
  barEquivalent: number | null;
}

export interface CartQuoteInput {
  lines: readonly QuoteLineInput[];
  promotions?: readonly PromotionRule[] | undefined;
  enteredCode?: string | null | undefined;
  referral?: ReferralDiscountRule | null | undefined;
  voucher?: VoucherRule | null | undefined;
  isFirstOrder?: boolean | undefined;
  now?: string | Date | number | undefined;
}

export interface CartQuoteResult {
  subtotalMinor: number;
  discountMinor: number;
  totalMinor: number;
  appliedKind: AppliedDiscountKind;
  appliedKey: string | null;
  appliedCode: string | null;
  appliedLabel: string | null;
  bundleNudge: string | null;
  stackingBlockedReason: string | null;
  standaloneFreeBarEligible: boolean;
}

interface DiscountCandidate {
  kind: Exclude<AppliedDiscountKind, "none">;
  key: string;
  code: string | null;
  label: string;
  discountMinor: number;
  standaloneFreeBarEligible: boolean;
  priority: number;
}

const PROMO_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;
const MAX_MONEY_MINOR = 99_999_999;

function parseTimestamp(value: string | Date | number, label: string): number {
  const ms =
    value instanceof Date
      ? value.getTime()
      : typeof value === "number"
        ? value
        : typeof value === "string"
          ? Date.parse(value)
          : Number.NaN;
  if (!Number.isFinite(ms)) {
    throw new PromotionInputError(`${label} must be a valid timestamp.`);
  }
  return ms;
}

function validateLine(line: QuoteLineInput): void {
  if (!line || typeof line !== "object") {
    throw new PromotionInputError("Each cart line must be an object.");
  }
  if (typeof line.variantKey !== "string" || !line.variantKey.trim()) {
    throw new PromotionInputError("Each cart line requires a variantKey.");
  }
  if (typeof line.productKey !== "string" || !line.productKey.trim()) {
    throw new PromotionInputError("Each cart line requires a productKey.");
  }
  if (typeof line.category !== "string" || !line.category.trim()) {
    throw new PromotionInputError("Each cart line requires a category.");
  }
  if (typeof line.label !== "string" || !line.label.trim()) {
    throw new PromotionInputError("Each cart line requires a label.");
  }
  if (
    typeof line.quantity !== "number" ||
    !Number.isInteger(line.quantity) ||
    line.quantity < 1 ||
    line.quantity > 1000
  ) {
    throw new PromotionInputError(
      "Each cart line quantity must be a whole number from 1 to 1000.",
    );
  }
  if (
    typeof line.priceMinor !== "number" ||
    !Number.isSafeInteger(line.priceMinor) ||
    line.priceMinor < 1 ||
    line.priceMinor > MAX_MONEY_MINOR
  ) {
    throw new PromotionInputError(
      "Each cart line priceMinor must be a positive whole cent amount.",
    );
  }
  if (
    line.barEquivalent !== null &&
    (typeof line.barEquivalent !== "number" ||
      !Number.isFinite(line.barEquivalent) ||
      line.barEquivalent <= 0 ||
      line.barEquivalent > 1000)
  ) {
    throw new PromotionInputError(
      "barEquivalent must be null or a positive finite number.",
    );
  }
}

function selectEligibleLines(
  lines: readonly QuoteLineInput[],
  eligibleCategory: string | null | undefined,
  eligibleLineKey: string | null | undefined,
  minBarEquivalent?: number | null,
): QuoteLineInput[] {
  return lines.filter((line) => {
    if (eligibleCategory && line.category !== eligibleCategory) return false;
    if (eligibleLineKey && line.lineKey !== eligibleLineKey) return false;
    if (
      minBarEquivalent !== undefined &&
      minBarEquivalent !== null &&
      (line.barEquivalent === null || line.barEquivalent < minBarEquivalent)
    ) {
      return false;
    }
    return true;
  });
}

function expandSortedUnitPricesDesc(
  lines: readonly QuoteLineInput[],
): number[] {
  const prices: number[] = [];
  for (const line of lines) {
    for (let i = 0; i < line.quantity; i++) {
      prices.push(line.priceMinor);
    }
  }
  prices.sort((a, b) => b - a);
  return prices;
}

function formatBundleUsd(minor: number): string {
  return minor % 100 === 0 ? `$${minor / 100}` : `$${(minor / 100).toFixed(2)}`;
}

function applyMinimumGuardrail(
  subtotalMinor: number,
  rawDiscountMinor: number,
  allowStandaloneZero: boolean,
): { discountMinor: number; standaloneFreeBarEligible: boolean } {
  if (rawDiscountMinor <= 0 || subtotalMinor <= 0) {
    return { discountMinor: 0, standaloneFreeBarEligible: false };
  }
  const bounded = Math.min(rawDiscountMinor, subtotalMinor);
  if (allowStandaloneZero && bounded === subtotalMinor) {
    return { discountMinor: subtotalMinor, standaloneFreeBarEligible: true };
  }
  const maxStripeDiscount = Math.max(0, subtotalMinor - STRIPE_MIN_TOTAL_MINOR);
  return {
    discountMinor: Math.min(bounded, maxStripeDiscount),
    standaloneFreeBarEligible: false,
  };
}

function isPromotionEligible(
  rule: PromotionRule,
  isFirstOrder: boolean,
  nowMs: number,
): boolean {
  if (!rule.active) return false;
  if (rule.firstOrderOnly && !isFirstOrder) return false;
  if (
    rule.maxRedemptions !== undefined &&
    rule.maxRedemptions !== null &&
    (rule.redemptionCount ?? 0) >= rule.maxRedemptions
  ) {
    return false;
  }
  if (rule.startsAt !== undefined && rule.startsAt !== null) {
    if (nowMs < parseTimestamp(rule.startsAt, "startsAt")) return false;
  }
  if (rule.endsAt !== undefined && rule.endsAt !== null) {
    if (nowMs > parseTimestamp(rule.endsAt, "endsAt")) return false;
  }
  return true;
}

function roundPercentBps(amountMinor: number, percentBps: number): number {
  return Math.floor((amountMinor * percentBps + 5_000) / 10_000);
}

function computePromotionRawDiscount(
  rule: PromotionRule,
  eligibleLines: readonly QuoteLineInput[],
): number {
  const eligibleSubtotal = eligibleLines.reduce(
    (sum, line) => sum + line.priceMinor * line.quantity,
    0,
  );
  if (eligibleSubtotal <= 0) return 0;
  if (
    rule.minSubtotalMinor !== undefined &&
    rule.minSubtotalMinor !== null &&
    eligibleSubtotal < rule.minSubtotalMinor
  ) {
    return 0;
  }

  switch (rule.kind) {
    case "bundle_fixed_price": {
      const bundleQty = rule.bundleQty ?? 0;
      const bundlePriceMinor = rule.bundlePriceMinor ?? -1;
      if (
        !Number.isInteger(bundleQty) ||
        bundleQty < 2 ||
        !Number.isSafeInteger(bundlePriceMinor) ||
        bundlePriceMinor < 0
      ) {
        throw new PromotionInputError(
          "Bundle promotion requires bundleQty >= 2 and non-negative bundlePriceMinor.",
        );
      }
      const prices = expandSortedUnitPricesDesc(eligibleLines);
      const bundles = Math.floor(prices.length / bundleQty);
      if (bundles <= 0) return 0;
      let bundleUnitsTotal = 0;
      const bundledCount = bundles * bundleQty;
      for (let i = 0; i < bundledCount; i++) {
        bundleUnitsTotal += prices[i]!;
      }
      return Math.max(0, bundleUnitsTotal - bundles * bundlePriceMinor);
    }
    case "percent_off": {
      const percentBps = rule.percentBps ?? 0;
      if (
        !Number.isInteger(percentBps) ||
        percentBps < 1 ||
        percentBps > 10_000
      ) {
        throw new PromotionInputError(
          "percent_off promotion requires percentBps between 1 and 10000.",
        );
      }
      let raw = roundPercentBps(eligibleSubtotal, percentBps);
      if (
        rule.maxDiscountMinor !== undefined &&
        rule.maxDiscountMinor !== null
      ) {
        if (
          !Number.isSafeInteger(rule.maxDiscountMinor) ||
          rule.maxDiscountMinor < 0
        ) {
          throw new PromotionInputError(
            "maxDiscountMinor must be a non-negative integer.",
          );
        }
        raw = Math.min(raw, rule.maxDiscountMinor);
      }
      return Math.min(raw, eligibleSubtotal);
    }
    case "fixed_off": {
      const amountMinor = rule.amountMinor ?? 0;
      if (!Number.isSafeInteger(amountMinor) || amountMinor < 1) {
        throw new PromotionInputError(
          "fixed_off promotion requires a positive integer amountMinor.",
        );
      }
      return Math.min(amountMinor, eligibleSubtotal);
    }
  }
}

export function normalizePromoCode(value: unknown): string {
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(value)
  ) {
    throw new PromotionInputError("Enter a valid promo or voucher code.");
  }
  const normalized = value.trim().toUpperCase();
  if (!PROMO_CODE_PATTERN.test(normalized)) {
    throw new PromotionInputError(
      "Promo codes must be 3 to 32 uppercase letters, digits, or hyphens.",
    );
  }
  return normalized;
}

export function quoteCart(input: CartQuoteInput): CartQuoteResult {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new PromotionInputError("Cart quote input is required.");
  }
  if (!Array.isArray(input.lines)) {
    throw new PromotionInputError("Cart lines must be an array.");
  }

  for (const line of input.lines) {
    validateLine(line);
  }

  if (input.lines.length === 0) {
    return {
      subtotalMinor: 0,
      discountMinor: 0,
      totalMinor: 0,
      appliedKind: "none",
      appliedKey: null,
      appliedCode: null,
      appliedLabel: null,
      bundleNudge: null,
      stackingBlockedReason: null,
      standaloneFreeBarEligible: false,
    };
  }

  const subtotalMinor = input.lines.reduce(
    (sum, line) => sum + line.priceMinor * line.quantity,
    0,
  );
  if (!Number.isSafeInteger(subtotalMinor) || subtotalMinor > MAX_MONEY_MINOR) {
    throw new PromotionInputError("Cart subtotal exceeds maximum safe bounds.");
  }

  const isFirstOrder = input.isFirstOrder ?? false;
  const nowMs =
    input.now !== undefined ? parseTimestamp(input.now, "now") : Date.now();

  let enteredCode: string | null = null;
  if (input.enteredCode !== undefined && input.enteredCode !== null) {
    if (
      typeof input.enteredCode !== "string" ||
      CONTROL_CHAR_PATTERN.test(input.enteredCode)
    ) {
      throw new PromotionInputError("Invalid promo code input.");
    }
    const trimmed = input.enteredCode.trim().toUpperCase();
    enteredCode = trimmed || null;
  }

  const candidates: DiscountCandidate[] = [];
  let bundleNudge: string | null = null;

  // 1. Evaluate active promotions (auto-applied and explicitly code-matched).
  for (const rule of input.promotions ?? []) {
    if (!isPromotionEligible(rule, isFirstOrder, nowMs)) continue;

    const normalizedRuleCode = rule.code?.trim().toUpperCase() || null;
    const isAuto = rule.autoApply ?? normalizedRuleCode === null;
    const isCodeMatch =
      enteredCode !== null &&
      normalizedRuleCode !== null &&
      enteredCode === normalizedRuleCode;

    if (!isAuto && !isCodeMatch) continue;

    const eligibleLines = selectEligibleLines(
      input.lines,
      rule.eligibleCategory,
      rule.eligibleLineKey,
      rule.minBarEquivalent,
    );

    if (
      rule.kind === "bundle_fixed_price" &&
      isAuto &&
      bundleNudge === null &&
      rule.bundleQty &&
      rule.bundleQty >= 2 &&
      rule.bundlePriceMinor !== undefined &&
      rule.bundlePriceMinor !== null
    ) {
      const eligibleUnits = eligibleLines.reduce(
        (sum, line) => sum + line.quantity,
        0,
      );
      if (
        eligibleUnits > 0 &&
        eligibleUnits % rule.bundleQty === rule.bundleQty - 1
      ) {
        bundleNudge = `Add 1 more eligible bar to unlock the ${rule.bundleQty}-for-${formatBundleUsd(rule.bundlePriceMinor)} bundle!`;
      }
    }

    const rawDiscount = computePromotionRawDiscount(rule, eligibleLines);
    const { discountMinor } = applyMinimumGuardrail(
      subtotalMinor,
      rawDiscount,
      false,
    );
    if (discountMinor > 0) {
      candidates.push({
        kind: "promotion",
        key: rule.promoKey,
        code: normalizedRuleCode,
        label: rule.label,
        discountMinor,
        standaloneFreeBarEligible: false,
        priority: isCodeMatch ? 3 : 1,
      });
    }
  }

  // 2. Evaluate referral discount from signed hive_ref cookie.
  const referral = input.referral;
  if (referral && referral.eligible !== false) {
    const firstOrderRequired = referral.firstOrderOnly ?? true;
    if (!firstOrderRequired || isFirstOrder) {
      if (
        !Number.isInteger(referral.percentBps) ||
        referral.percentBps < 1 ||
        referral.percentBps > 10_000
      ) {
        throw new PromotionInputError(
          "Referral percentBps must be between 1 and 10000.",
        );
      }
      const eligibleLines = selectEligibleLines(
        input.lines,
        referral.eligibleCategory,
        referral.eligibleLineKey,
      );
      const baseMinor = referral.singleBarOnly
        ? (expandSortedUnitPricesDesc(eligibleLines)[0] ?? 0)
        : eligibleLines.reduce(
            (sum, line) => sum + line.priceMinor * line.quantity,
            0,
          );
      let rawDiscount = roundPercentBps(baseMinor, referral.percentBps);
      if (
        referral.maxDiscountMinor !== undefined &&
        referral.maxDiscountMinor !== null
      ) {
        if (
          !Number.isSafeInteger(referral.maxDiscountMinor) ||
          referral.maxDiscountMinor < 0
        ) {
          throw new PromotionInputError(
            "Referral maxDiscountMinor must be a non-negative integer.",
          );
        }
        rawDiscount = Math.min(rawDiscount, referral.maxDiscountMinor);
      }
      const { discountMinor } = applyMinimumGuardrail(
        subtotalMinor,
        rawDiscount,
        false,
      );
      if (discountMinor > 0) {
        const refCode = normalizePromoCode(referral.code);
        candidates.push({
          kind: "referral",
          key: `referral:${refCode}`,
          code: refCode,
          label:
            referral.label ??
            `Friend Referral (${Math.round(referral.percentBps / 100)}% Off)`,
          discountMinor,
          standaloneFreeBarEligible: false,
          priority: 2,
        });
      }
    }
  }

  // 3. Evaluate single-use reward voucher.
  const voucher = input.voucher;
  if (voucher && (voucher.state ?? "active") === "active") {
    const expired =
      voucher.expiresAt !== undefined &&
      voucher.expiresAt !== null &&
      nowMs > parseTimestamp(voucher.expiresAt, "expiresAt");
    if (!expired) {
      const voucherCode = normalizePromoCode(voucher.code);
      if (voucher.kind === "free_bar") {
        const maxVal =
          voucher.maxValueMinor ?? DEFAULT_FREE_BAR_MAX_VALUE_MINOR;
        if (!Number.isSafeInteger(maxVal) || maxVal < 1) {
          throw new PromotionInputError(
            "Voucher maxValueMinor must be a positive integer.",
          );
        }
        const category =
          voucher.eligibleCategory === undefined
            ? "soap"
            : voucher.eligibleCategory;
        const eligibleLines = selectEligibleLines(
          input.lines,
          category,
          voucher.eligibleLineKey,
        );
        const topUnit = expandSortedUnitPricesDesc(eligibleLines)[0] ?? 0;
        const rawDiscount = Math.min(topUnit, maxVal);
        const { discountMinor, standaloneFreeBarEligible } =
          applyMinimumGuardrail(subtotalMinor, rawDiscount, true);
        if (discountMinor > 0) {
          candidates.push({
            kind: "voucher",
            key: voucher.voucherId,
            code: voucherCode,
            label: voucher.label ?? "Free Bar Reward Voucher",
            discountMinor,
            standaloneFreeBarEligible,
            priority: 4,
          });
        }
      } else {
        const percentBps = voucher.percentBps ?? 0;
        if (
          !Number.isInteger(percentBps) ||
          percentBps < 1 ||
          percentBps > 10_000
        ) {
          throw new PromotionInputError(
            "percent_off voucher requires percentBps between 1 and 10000.",
          );
        }
        const eligibleLines = selectEligibleLines(
          input.lines,
          voucher.eligibleCategory,
          voucher.eligibleLineKey,
        );
        const eligibleSubtotal = eligibleLines.reduce(
          (sum, line) => sum + line.priceMinor * line.quantity,
          0,
        );
        let rawDiscount = roundPercentBps(eligibleSubtotal, percentBps);
        if (
          voucher.maxValueMinor !== undefined &&
          voucher.maxValueMinor !== null
        ) {
          if (
            !Number.isSafeInteger(voucher.maxValueMinor) ||
            voucher.maxValueMinor < 0
          ) {
            throw new PromotionInputError(
              "Voucher maxValueMinor must be a non-negative integer.",
            );
          }
          rawDiscount = Math.min(rawDiscount, voucher.maxValueMinor);
        }
        const { discountMinor } = applyMinimumGuardrail(
          subtotalMinor,
          rawDiscount,
          false,
        );
        if (discountMinor > 0) {
          candidates.push({
            kind: "voucher",
            key: voucher.voucherId,
            code: voucherCode,
            label: voucher.label ?? "Reward Voucher",
            discountMinor,
            standaloneFreeBarEligible: false,
            priority: 4,
          });
        }
      }
    }
  }

  if (candidates.length === 0) {
    return {
      subtotalMinor,
      discountMinor: 0,
      totalMinor: subtotalMinor,
      appliedKind: "none",
      appliedKey: null,
      appliedCode: null,
      appliedLabel: null,
      bundleNudge,
      stackingBlockedReason: null,
      standaloneFreeBarEligible: false,
    };
  }

  // Anti-stacking: pick strictly one discount (highest savings; tie-break by explicit intent).
  candidates.sort((a, b) => {
    if (b.discountMinor !== a.discountMinor) {
      return b.discountMinor - a.discountMinor;
    }
    if (b.priority !== a.priority) {
      return b.priority - a.priority;
    }
    return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  });

  const winner = candidates[0]!;
  const totalMinor = subtotalMinor - winner.discountMinor;
  const standaloneFreeBarEligible =
    winner.standaloneFreeBarEligible &&
    totalMinor === 0 &&
    subtotalMinor > 0 &&
    winner.discountMinor === subtotalMinor;

  const stackingBlockedReason =
    candidates.length > 1
      ? `Only one discount can apply per checkout. Applied "${winner.label}" instead of combining with ${candidates
          .slice(1)
          .map((candidate) => `"${candidate.label}"`)
          .join(", ")}.`
      : null;

  return {
    subtotalMinor,
    discountMinor: winner.discountMinor,
    totalMinor,
    appliedKind: winner.kind,
    appliedKey: winner.key,
    appliedCode: winner.code,
    appliedLabel: winner.label,
    bundleNudge,
    stackingBlockedReason,
    standaloneFreeBarEligible,
  };
}
