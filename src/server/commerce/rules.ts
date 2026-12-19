import { createHash } from "node:crypto";
import {
  ADMIN_ORDER_STATES,
  type AdminOrderStateFilter,
  type OrderDisputeState,
} from "../../domain/admin.ts";
import type {
  CheckoutExpiry,
  OrderDisputeReceipt,
  OrderReleaseInput,
} from "../../domain/commerce.ts";

export class OrderInputError extends Error {}
export class OrderConflictError extends Error {}
export class OrderNotFoundError extends Error {}
export class StoreClosedError extends Error {
  constructor() {
    super("Store purchases are currently closed.");
  }
}

export const MAX_INTEGER = 2147483647;
export const MIN_TEST_TOTAL_MINOR = 50;
export const MAX_TEST_TOTAL_MINOR = 99999999;

export function record(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new OrderInputError("An order operation is required.");
  return input as Record<string, unknown>;
}

export function uuid(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new OrderInputError("A valid UUID is required.");
  return value.toLowerCase();
}

export function key(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(value))
    throw new OrderInputError("A valid record key is required.");
  return value;
}

export function positiveInteger(value: unknown, max = MAX_INTEGER): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > max
  )
    throw new OrderInputError("A bounded positive whole number is required.");
  return value;
}

export function requestHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export interface CheckoutIntent {
  operationId: string;
  locationKey: string;
  lines: { variantKey: string; quantity: number }[];
  promoCode?: string;
  voucherCode?: string;
  referralCode?: string;
}

const CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;
const PROMO_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
const VOUCHER_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,39}$/;
const REFERRAL_CODE_PATTERN = /^[A-Z0-9][A-Z0-9-]{3,31}$/;

export function optionalPromoCode(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(value)
  )
    throw new OrderInputError("Enter a valid promo code.");
  const normalized = value.trim().toUpperCase();
  if (!normalized) return undefined;
  if (!PROMO_CODE_PATTERN.test(normalized))
    throw new OrderInputError(
      "Promo codes must be 3 to 32 uppercase letters, digits, or hyphens.",
    );
  return normalized;
}

export function optionalVoucherCode(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(value)
  )
    throw new OrderInputError("Enter a valid voucher code.");
  const normalized = value.trim().toUpperCase();
  if (!normalized) return undefined;
  if (!VOUCHER_CODE_PATTERN.test(normalized))
    throw new OrderInputError(
      "Voucher codes must be 4 to 40 uppercase letters, digits, or hyphens.",
    );
  return normalized;
}

export function optionalReferralCode(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "string" ||
    !value.isWellFormed() ||
    CONTROL_CHAR_PATTERN.test(value)
  )
    throw new OrderInputError("Enter a valid referral code.");
  const normalized = value.trim().toUpperCase();
  if (!normalized) return undefined;
  if (!REFERRAL_CODE_PATTERN.test(normalized))
    throw new OrderInputError(
      "Referral codes must be 4 to 32 uppercase letters, digits, or hyphens.",
    );
  return normalized;
}

export function requiredVoucherCode(value: unknown): string {
  const normalized = optionalVoucherCode(value);
  if (!normalized)
    throw new OrderInputError("A valid voucher code is required.");
  return normalized;
}

export function validateCheckout(
  input: unknown,
  locationKey: unknown,
): CheckoutIntent {
  const value = record(input);
  const operationId = uuid(value["operationId"]);
  const location = key(locationKey);
  const rawLines = value["lines"];
  if (!Array.isArray(rawLines) || rawLines.length < 1 || rawLines.length > 20)
    throw new OrderInputError(
      "Checkout requires one to twenty distinct lines.",
    );
  const lines = rawLines.map((raw) => {
    const line = record(raw);
    return {
      variantKey: key(line["variantKey"]),
      quantity: positiveInteger(line["quantity"], 100),
    };
  });
  if (new Set(lines.map((line) => line.variantKey)).size !== lines.length)
    throw new OrderInputError(
      "Checkout lines must have distinct variant keys.",
    );
  lines.sort((a, b) =>
    a.variantKey < b.variantKey ? -1 : a.variantKey > b.variantKey ? 1 : 0,
  );
  const promoCode = optionalPromoCode(value["promoCode"]);
  const voucherCode = optionalVoucherCode(value["voucherCode"]);
  const referralCode = optionalReferralCode(value["referralCode"]);
  return {
    operationId,
    locationKey: location,
    lines,
    ...(promoCode !== undefined ? { promoCode } : {}),
    ...(voucherCode !== undefined ? { voucherCode } : {}),
    ...(referralCode !== undefined ? { referralCode } : {}),
  };
}

export interface FreeBarRedemptionIntent {
  operationId: string;
  variantKey: string;
  voucherCode: string;
  locationKey: string;
  buyerHash?: string;
}

export function validateFreeBarRedemption(
  input: unknown,
): FreeBarRedemptionIntent {
  const value = record(input);
  const operationId = uuid(value["operationId"]);
  const variantKey = key(value["variantKey"]);
  const voucherCode = requiredVoucherCode(value["voucherCode"]);
  const locationKey = key(value["locationKey"]);
  const buyerHash =
    value["buyerHash"] === undefined || value["buyerHash"] === null
      ? undefined
      : sha256Hex(value["buyerHash"]);
  return {
    operationId,
    variantKey,
    voucherCode,
    locationKey,
    ...(buyerHash !== undefined ? { buyerHash } : {}),
  };
}

export function providerId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,255}$/.test(value))
    throw new OrderInputError("A bounded provider identity is required.");
  return value;
}

export function validateExpiry(input: unknown): CheckoutExpiry {
  const value = record(input);
  return {
    eventId: providerId(value["eventId"]),
    orderId: uuid(value["orderId"]),
    sessionId: providerId(value["sessionId"]),
  };
}

export function nonNegativeInteger(value: unknown, max = MAX_INTEGER): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > max
  )
    throw new OrderInputError(
      "A bounded non-negative whole number is required.",
    );
  return value;
}

export function sha256Hex(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value))
    throw new OrderInputError("A valid SHA-256 hex digest is required.");
  return value;
}

export function receiptReference(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 255)
    throw new OrderInputError("A bounded receipt reference is required.");
  return value.trim();
}

export interface PaymentReceipt extends CheckoutExpiry {
  paymentIntentId: string | null;
  subtotalMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  exclusiveTaxMinor?: number;
  totalMinor: number;
  currency: string;
  customerEmailHash?: string | null;
  receiptReference?: string | null;
}

export function validatePayment(input: unknown): PaymentReceipt {
  const value = record(input);
  const currency = value["currency"];
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency))
    throw new OrderInputError("A normalized payment currency is required.");
  const subtotalMinor =
    value["subtotalMinor"] === undefined
      ? undefined
      : positiveInteger(value["subtotalMinor"], MAX_TEST_TOTAL_MINOR);
  const discountMinor =
    value["discountMinor"] === undefined
      ? undefined
      : nonNegativeInteger(value["discountMinor"], MAX_TEST_TOTAL_MINOR);
  const taxMinor =
    value["taxMinor"] === undefined
      ? undefined
      : nonNegativeInteger(value["taxMinor"], MAX_TEST_TOTAL_MINOR);
  const exclusiveTaxMinor =
    value["exclusiveTaxMinor"] === undefined
      ? undefined
      : nonNegativeInteger(value["exclusiveTaxMinor"], MAX_TEST_TOTAL_MINOR);
  if (
    exclusiveTaxMinor !== undefined &&
    taxMinor !== undefined &&
    exclusiveTaxMinor > taxMinor
  )
    throw new OrderInputError(
      "Exclusive tax cannot exceed the total payment tax.",
    );
  const customerEmailHash =
    value["customerEmailHash"] === undefined
      ? undefined
      : value["customerEmailHash"] === null
        ? null
        : sha256Hex(value["customerEmailHash"]);
  const reference =
    value["receiptReference"] === undefined
      ? undefined
      : value["receiptReference"] === null
        ? null
        : receiptReference(value["receiptReference"]);
  return {
    ...validateExpiry(value),
    paymentIntentId:
      value["paymentIntentId"] === null
        ? null
        : providerId(value["paymentIntentId"]),
    ...(subtotalMinor !== undefined ? { subtotalMinor } : {}),
    ...(discountMinor !== undefined ? { discountMinor } : {}),
    ...(taxMinor !== undefined ? { taxMinor } : {}),
    ...(exclusiveTaxMinor !== undefined ? { exclusiveTaxMinor } : {}),
    totalMinor: positiveInteger(value["totalMinor"]),
    currency,
    ...(customerEmailHash !== undefined ? { customerEmailHash } : {}),
    ...(reference !== undefined ? { receiptReference: reference } : {}),
  };
}

export function expiryDate(value: unknown): Date {
  if (
    typeof value !== "string" ||
    value.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)
  )
    throw new OrderInputError("A valid checkout expiry is required.");
  const date = new Date(value);
  if (!Number.isFinite(date.getTime()))
    throw new OrderInputError("A valid checkout expiry is required.");
  return date;
}

export function reconciliationReason(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 500)
    throw new OrderInputError("A bounded reconciliation reason is required.");
  return value.trim();
}

function paginationInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
) {
  const parsed =
    typeof value === "string" && /^\d{1,5}$/.test(value)
      ? Number(value)
      : value;
  if (parsed === undefined) return fallback;
  if (
    typeof parsed !== "number" ||
    !Number.isInteger(parsed) ||
    parsed < min ||
    parsed > max
  )
    throw new OrderInputError("Valid bounded pagination is required.");
  return parsed;
}

export interface OrderFilters {
  state: AdminOrderStateFilter | null;
  locationKey: string | null;
  idRange: { from: string; to: string } | null;
  from: string | null;
  to: string | null;
}

function blank(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function dayFilter(value: unknown, name: string): string | null {
  if (blank(value)) return null;
  const match =
    typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  const [year, month, day] = match ? match.slice(1).map(Number) : [];
  const date = match ? new Date(Date.UTC(year!, month! - 1, day!)) : null;
  if (
    !match ||
    year! < 2000 ||
    year! > 2100 ||
    date!.getUTCFullYear() !== year ||
    date!.getUTCMonth() !== month! - 1 ||
    date!.getUTCDate() !== day
  )
    throw new OrderInputError(`Enter ${name} as a real YYYY-MM-DD date.`);
  return value as string;
}

function orderIdRange(value: unknown): OrderFilters["idRange"] {
  if (blank(value)) return null;
  const hex =
    typeof value === "string" && value.length <= 40
      ? value.trim().replace(/^#/, "").replaceAll("-", "").toLowerCase()
      : "";
  if (!/^[0-9a-f]{4,32}$/.test(hex))
    throw new OrderInputError(
      "Enter 4 or more characters of an order ID (0-9 and a-f).",
    );
  const format = (fill: string) => {
    const full = hex.padEnd(32, fill);
    return `${full.slice(0, 8)}-${full.slice(8, 12)}-${full.slice(12, 16)}-${full.slice(16, 20)}-${full.slice(20)}`;
  };
  return { from: format("0"), to: format("f") };
}

export function orderFilters(input?: unknown): OrderFilters {
  const value = input === undefined ? {} : record(input);
  const state = value["state"];
  if (
    !blank(state) &&
    (typeof state !== "string" ||
      (state !== "attention" &&
        !(ADMIN_ORDER_STATES as readonly string[]).includes(state)))
  )
    throw new OrderInputError("A valid order state is required.");
  const from = dayFilter(value["from"], "the start date");
  const to = dayFilter(value["to"], "the end date");
  if (from && to && from > to)
    throw new OrderInputError("The start date must not be after the end date.");
  return {
    state: blank(state) ? null : (state as AdminOrderStateFilter),
    locationKey: blank(value["locationKey"]) ? null : key(value["locationKey"]),
    idRange: orderIdRange(value["q"]),
    from,
    to,
  };
}

export function orderQuery(input?: unknown): OrderFilters & {
  limit: number;
  offset: number;
} {
  const value = input === undefined ? {} : record(input);
  return {
    ...orderFilters(value),
    limit: paginationInteger(value["limit"], 20, 1, 100),
    offset: paginationInteger(value["offset"], 0, 0, 10000),
  };
}

export function validatePickup(
  input: unknown,
  actorId: unknown,
): {
  operationId: string;
  expectedRevision: number;
  actorId: string;
} {
  const value = record(input);
  if (typeof actorId !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(actorId))
    throw new OrderInputError("A trusted operator identity is required.");
  return {
    operationId: uuid(value["operationId"]),
    expectedRevision: positiveInteger(value["expectedRevision"]),
    actorId,
  };
}

export interface ValidatedRefundReceipt {
  eventId: string;
  paymentIntentId: string;
  refundedMinor: number;
  currency: string;
}

export function validateRefund(input: unknown): ValidatedRefundReceipt {
  const value = record(input);
  const currency = value["currency"];
  if (typeof currency !== "string" || !/^[A-Z]{3}$/.test(currency))
    throw new OrderInputError("A normalized refund currency is required.");
  return {
    eventId: providerId(value["eventId"]),
    paymentIntentId: providerId(value["paymentIntentId"]),
    refundedMinor: nonNegativeInteger(value["refundedMinor"]),
    currency,
  };
}

const STRIPE_DISPUTE_STATUS_MAP: Record<string, OrderDisputeState> = {
  warning_needs_response: "needs_response",
  needs_response: "needs_response",
  warning_under_review: "under_review",
  under_review: "under_review",
  won: "won",
  warning_closed: "won",
  lost: "lost",
};

export function mapStripeDisputeStatus(
  status: unknown,
): OrderDisputeState | null {
  if (typeof status !== "string") return null;
  return Object.hasOwn(STRIPE_DISPUTE_STATUS_MAP, status)
    ? STRIPE_DISPUTE_STATUS_MAP[status]!
    : null;
}

const DISPUTE_EVENT_TYPES = [
  "charge.dispute.created",
  "charge.dispute.updated",
  "charge.dispute.closed",
] as const;

const DISPUTE_STATES: readonly OrderDisputeState[] = [
  "needs_response",
  "under_review",
  "won",
  "lost",
];

export function validateDispute(input: unknown): OrderDisputeReceipt {
  const value = record(input);
  const eventType = value["eventType"];
  if (
    typeof eventType !== "string" ||
    !(DISPUTE_EVENT_TYPES as readonly string[]).includes(eventType)
  )
    throw new OrderInputError("A supported dispute event type is required.");
  const disputeState = value["disputeState"];
  if (
    typeof disputeState !== "string" ||
    !(DISPUTE_STATES as readonly string[]).includes(disputeState)
  )
    throw new OrderInputError("A valid dispute state is required.");
  const rawDisputeId = value["disputeId"];
  const disputeId =
    rawDisputeId === undefined ? undefined : providerId(rawDisputeId);
  const rawDue = value["evidenceDueAt"];
  let evidenceDueAt: string | null | undefined;
  if (rawDue === null) evidenceDueAt = null;
  else if (rawDue !== undefined) {
    const due = typeof rawDue === "string" ? new Date(rawDue) : null;
    if (!due || Number.isNaN(due.getTime()))
      throw new OrderInputError("A valid evidence deadline is required.");
    evidenceDueAt = due.toISOString();
  }
  return {
    eventId: providerId(value["eventId"]),
    eventType: eventType as OrderDisputeReceipt["eventType"],
    paymentIntentId: providerId(value["paymentIntentId"]),
    disputeState: disputeState as OrderDisputeState,
    ...(disputeId !== undefined ? { disputeId } : {}),
    ...(evidenceDueAt !== undefined ? { evidenceDueAt } : {}),
  };
}

export interface ValidatedOrderRelease extends OrderReleaseInput {
  actorId: string;
}

export function validateOrderRelease(
  input: unknown,
  actorId: unknown,
): ValidatedOrderRelease {
  const value = record(input);
  if (typeof actorId !== "string" || !/^[a-zA-Z0-9._:-]{1,128}$/.test(actorId))
    throw new OrderInputError("A trusted operator identity is required.");
  const resolution = value["resolution"];
  if (resolution !== "release_to_sellable" && resolution !== "write_off")
    throw new OrderInputError(
      "Choose either release_to_sellable or write_off.",
    );
  const rawReason = value["reason"];
  if (
    typeof rawReason !== "string" ||
    !rawReason.trim() ||
    rawReason.trim().length > 500
  )
    throw new OrderInputError(
      "A bounded operator reason (1–500 characters) is required.",
    );
  return {
    operationId: uuid(value["operationId"]),
    expectedRevision: positiveInteger(value["expectedRevision"]),
    resolution,
    reason: rawReason.trim(),
    actorId,
  };
}
