import Stripe from "stripe";
import { createHash } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type {
  CheckoutReservation,
  CheckoutPayment,
  CheckoutExpiry,
  CheckoutSettlement,
  OrderDisputeReceipt,
  OrderDisputeSettlement,
  OrderPaidHook,
  OrderRefundReceipt,
  OrderRefundSettlement,
  OrderRefundedHook,
  OrderSettlementHooks,
} from "../../domain/commerce.ts";
import { readCheckoutConfig, type StripeCheckoutConfig } from "./config.ts";
import {
  isRecordKey,
  InventoryInputError,
  InventoryConflictError,
  InventoryNotFoundError,
} from "../inventory/rules.ts";
import { jsonResponse } from "../http.ts";
import { ConfigurationError } from "../config.ts";
import {
  MAX_INTEGER,
  OrderInputError,
  OrderConflictError,
  OrderNotFoundError,
  StoreClosedError,
  MIN_TEST_TOTAL_MINOR,
  MAX_TEST_TOTAL_MINOR,
  mapStripeDisputeStatus,
} from "./rules.ts";

export { getCheckoutPresentation, prepareCheckoutStartup } from "./config.ts";

export const STRIPE_API_VERSION = "2026-10-28.endive";
export const CHECKOUT_JSON_LIMIT = 8_192;
export const STRIPE_WEBHOOK_LIMIT = 262_144;

export class CheckoutBoundaryError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function unavailable() {
  return new CheckoutBoundaryError(
    "CHECKOUT_UNAVAILABLE",
    503,
    "Checkout is unavailable. Retry the same intent or contact the operator.",
  );
}

export function checkoutErrorResponse(error: unknown): Response {
  if (error instanceof StoreClosedError)
    return jsonResponse(
      {
        error: {
          code: "STORE_CLOSED",
          message: "Store purchases are currently closed.",
        },
      },
      403,
    );
  if (error instanceof CheckoutBoundaryError) {
    return jsonResponse(
      { error: { code: error.code, message: error.message } },
      error.status,
    );
  }
  const inputError = record(error);
  if (
    inputError &&
    typeof inputError["code"] === "string" &&
    ["BODY_TOO_LARGE", "INVALID_JSON", "INVALID_BODY"].includes(
      inputError["code"],
    ) &&
    [400, 413].includes(Number(inputError["status"]))
  ) {
    return jsonResponse(
      {
        error: {
          code: inputError["code"],
          message: "The request body is invalid or too large.",
        },
      },
      Number(inputError["status"]),
    );
  }
  if (
    error instanceof ConfigurationError ||
    error instanceof InventoryInputError ||
    error instanceof InventoryConflictError ||
    error instanceof InventoryNotFoundError ||
    error instanceof OrderInputError ||
    error instanceof OrderConflictError ||
    error instanceof OrderNotFoundError
  ) {
    const status =
      error instanceof ConfigurationError
        ? 503
        : error instanceof InventoryInputError ||
            error instanceof OrderInputError
          ? 400
          : error instanceof InventoryNotFoundError ||
              error instanceof OrderNotFoundError
            ? 404
            : 409;
    return jsonResponse(
      {
        error: {
          code: "CHECKOUT_UNAVAILABLE",
          message: "Checkout cannot be completed.",
        },
      },
      status,
    );
  }
  const safe = unavailable();
  return jsonResponse(
    { error: { code: safe.code, message: safe.message } },
    safe.status,
  );
}

export interface CheckoutIntent {
  operationId: string;
  lines: { variantKey: string; quantity: number }[];
  promoCode?: string;
  voucherCode?: string;
  referralCode?: string;
}

export type CheckoutResult =
  | { checkoutUrl: string }
  | {
      terminal: {
        outcome: "settled" | "released";
        operationId: string;
        lines: CheckoutIntent["lines"];
      };
    };

export interface CheckoutPersistence {
  reserveCheckout(
    pool: Pool,
    input: CheckoutIntent,
    locationKey: string,
    buyerHash?: string,
  ): Promise<CheckoutReservation>;
  attachCheckoutSession(
    pool: Pool,
    orderId: string,
    sessionId: string,
    expiresAt: string,
  ): Promise<CheckoutReservation>;
  recoverCheckoutSession(
    pool: Pool,
    orderId: string,
    sessionId: string,
    expiresAt: string,
  ): Promise<CheckoutReservation>;
  getCheckoutReservation(
    pool: Pool,
    orderId: string,
  ): Promise<CheckoutReservation | null>;
  applyCheckoutPayment(
    pool: Pool,
    input: CheckoutPayment,
    hooks?:
      | OrderPaidHook<PoolClient>
      | Pick<OrderSettlementHooks<PoolClient>, "onOrderPaid">,
    meta?: { customerEmail?: string | null },
  ): Promise<CheckoutSettlement>;
  releaseExpiredCheckout(
    pool: Pool,
    input: CheckoutExpiry,
  ): Promise<CheckoutSettlement>;
  applyOrderRefund(
    pool: Pool,
    input: OrderRefundReceipt,
    hooks?:
      | OrderRefundedHook<PoolClient>
      | Pick<OrderSettlementHooks<PoolClient>, "onOrderRefunded">,
  ): Promise<OrderRefundSettlement>;
  applyOrderDispute(
    pool: Pool,
    input: OrderDisputeReceipt,
  ): Promise<OrderDisputeSettlement>;
  markCheckoutReconciliation(
    pool: Pool,
    orderId: string,
    reason: string,
  ): Promise<void>;
  listPendingCheckoutReservations(
    pool: Pool,
    limit: number,
  ): Promise<CheckoutReservation[]>;
}

export interface CheckoutProvider {
  webhooks: Pick<Stripe["webhooks"], "constructEvent">;
  coupons?: {
    create(
      input: Stripe.CouponCreateParams,
      options?: Stripe.RequestOptions,
    ): Promise<Stripe.Coupon>;
  };
  checkout: {
    sessions: {
      create(
        input: Stripe.Checkout.SessionCreateParams,
        options: Stripe.RequestOptions,
      ): Promise<Stripe.Checkout.Session>;
      retrieve(
        id: string,
        input: Stripe.Checkout.SessionRetrieveParams,
      ): Promise<Stripe.Checkout.Session>;
      listLineItems(
        id: string,
        input: Stripe.Checkout.SessionListLineItemsParams,
      ): Promise<Stripe.ApiList<Stripe.LineItem>>;
      expire(id: string): Promise<Stripe.Checkout.Session>;
    };
  };
  paymentIntents?: {
    retrieve(id: string): Promise<Stripe.PaymentIntent>;
  };
}

export interface CheckoutDependencies {
  config: StripeCheckoutConfig;
  provider: CheckoutProvider;
  persistence: CheckoutPersistence;
  pool: Pool;
  now?: () => number;
  hooks?: OrderSettlementHooks<PoolClient>;
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const CHECKOUT_INTENT_KEYS = new Set([
  "operationId",
  "lines",
  "promoCode",
  "voucherCode",
  "referralCode",
]);
const CHECKOUT_CONTROL_CHAR_PATTERN = /[\x00-\x1f\x7f\u2028\u2029]/;

function parseOptionalIntentCode(
  raw: unknown,
  pattern: RegExp,
  message: string,
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (
    typeof raw !== "string" ||
    !raw.isWellFormed() ||
    CHECKOUT_CONTROL_CHAR_PATTERN.test(raw)
  ) {
    throw new CheckoutBoundaryError("INVALID_CHECKOUT", 400, message);
  }
  const normalized = raw.trim().toUpperCase();
  if (!normalized) return undefined;
  if (!pattern.test(normalized)) {
    throw new CheckoutBoundaryError("INVALID_CHECKOUT", 400, message);
  }
  return normalized;
}

export function validateCheckoutIntent(input: unknown): CheckoutIntent {
  const value = record(input);
  const lines = value?.["lines"];
  const seen = new Set<string>();
  if (
    !value ||
    Object.keys(value).some((key) => !CHECKOUT_INTENT_KEYS.has(key)) ||
    !isUuid(value["operationId"]) ||
    !Array.isArray(lines) ||
    lines.length < 1 ||
    lines.length > 20 ||
    lines.some((line: unknown) => {
      const item = record(line);
      if (
        !item ||
        Object.keys(item).some(
          (key) => !["variantKey", "quantity"].includes(key),
        ) ||
        !isRecordKey(item["variantKey"]) ||
        typeof item["quantity"] !== "number" ||
        !Number.isInteger(item["quantity"]) ||
        item["quantity"] < 1 ||
        item["quantity"] > 100 ||
        seen.has(item["variantKey"])
      )
        return true;
      seen.add(item["variantKey"]);
      return false;
    })
  ) {
    throw new CheckoutBoundaryError(
      "INVALID_CHECKOUT",
      400,
      "Provide a UUID intent and 1–20 distinct variants with whole quantities from 1–100.",
    );
  }
  const promoCode = parseOptionalIntentCode(
    value["promoCode"],
    /^[A-Z0-9][A-Z0-9-]{2,31}$/,
    "Promo code must be 3–32 uppercase letters, digits, or hyphens.",
  );
  const voucherCode = parseOptionalIntentCode(
    value["voucherCode"],
    /^[A-Z0-9][A-Z0-9-]{3,39}$/,
    "Voucher code must be 4–40 uppercase letters, digits, or hyphens.",
  );
  const referralCode = parseOptionalIntentCode(
    value["referralCode"],
    /^[A-Z0-9][A-Z0-9-]{3,31}$/,
    "Referral code must be 4–32 uppercase letters, digits, or hyphens.",
  );
  return {
    operationId: value["operationId"].toLowerCase(),
    lines: lines.map((line: { variantKey: string; quantity: number }) => ({
      variantKey: line.variantKey,
      quantity: line.quantity,
    })),
    ...(promoCode !== undefined ? { promoCode } : {}),
    ...(voucherCode !== undefined ? { voucherCode } : {}),
    ...(referralCode !== undefined ? { referralCode } : {}),
  };
}

function validSessionId(
  value: unknown,
  expectedLivemode: boolean,
): value is string {
  const pattern = expectedLivemode
    ? /^cs_live_[a-zA-Z0-9_]{1,240}$/
    : /^cs_test_[a-zA-Z0-9_]{1,240}$/;
  return typeof value === "string" && pattern.test(value);
}

function lineName(line: CheckoutReservation["lines"][number]) {
  return `${line.title} — ${line.label}`;
}

const STRIPE_TAX_CODE_PATTERN = /^txcd_[0-9]{8}$/;
const PAYMENT_INTENT_ID_PATTERN = /^pi_[a-zA-Z0-9_]{1,240}$/;

function extractPaymentIntentId(
  raw: unknown,
  expectedLivemode: boolean,
): { id: string | null; crossMode: boolean; invalid: boolean } {
  if (raw === null || raw === undefined) {
    return { id: null, crossMode: false, invalid: false };
  }
  if (typeof raw === "string") {
    return PAYMENT_INTENT_ID_PATTERN.test(raw)
      ? { id: raw, crossMode: false, invalid: false }
      : { id: null, crossMode: false, invalid: true };
  }
  const object = record(raw);
  if (!object) {
    return { id: null, crossMode: false, invalid: true };
  }
  if (
    object["livemode"] !== undefined &&
    object["livemode"] !== expectedLivemode
  ) {
    return { id: null, crossMode: true, invalid: false };
  }
  const id = object["id"];
  if (typeof id === "string" && PAYMENT_INTENT_ID_PATTERN.test(id)) {
    return { id, crossMode: false, invalid: false };
  }
  return { id: null, crossMode: false, invalid: true };
}

function hashCustomerEmail(email: unknown): string | null {
  if (typeof email !== "string") return null;
  const normalized = email.trim().toLowerCase();
  if (!normalized || normalized.length > 320) return null;
  // Matches computeEmailHash() in src/domain/referrals.ts so orders.customer_email_hash
  // joins identically against customer_accounts.email_hash across loyalty, referrals, and promos.
  return createHash("sha256")
    .update(`true-hive:customer-email:v1:${normalized}`)
    .digest("hex");
}

function validReservation(order: CheckoutReservation): boolean {
  const keys = new Set<string>();
  let subtotal = 0;
  if (
    !isUuid(order.id) ||
    order.currency !== "USD" ||
    !isRecordKey(order.locationKey) ||
    order.paymentChannel !== "stripe" ||
    !Number.isFinite(Date.parse(order.checkoutExpiresAt)) ||
    !Array.isArray(order.lines) ||
    order.lines.length < 1 ||
    order.lines.length > 20
  )
    return false;
  for (const line of order.lines) {
    if (
      !isRecordKey(line.variantKey) ||
      keys.has(line.variantKey) ||
      !Number.isInteger(line.quantity) ||
      line.quantity < 1 ||
      line.quantity > 100 ||
      !Number.isSafeInteger(line.priceMinor) ||
      line.priceMinor < 1 ||
      typeof line.title !== "string" ||
      !line.title.trim() ||
      typeof line.label !== "string" ||
      !line.label.trim() ||
      [...line.title].length > 160 ||
      [...line.label].length > 160 ||
      (line.stripeTaxCode !== undefined &&
        line.stripeTaxCode !== null &&
        (typeof line.stripeTaxCode !== "string" ||
          !STRIPE_TAX_CODE_PATTERN.test(line.stripeTaxCode))) ||
      (line.taxBehavior !== undefined &&
        line.taxBehavior !== null &&
        line.taxBehavior !== "exclusive" &&
        line.taxBehavior !== "inclusive")
    )
      return false;
    keys.add(line.variantKey);
    subtotal += line.priceMinor * line.quantity;
  }
  const netSubtotal = subtotal - order.discountMinor;
  return (
    Number.isSafeInteger(subtotal) &&
    subtotal > 0 &&
    subtotal === order.subtotalMinor &&
    Number.isSafeInteger(order.discountMinor) &&
    order.discountMinor >= 0 &&
    order.discountMinor <= order.subtotalMinor &&
    Number.isSafeInteger(order.taxMinor) &&
    order.taxMinor >= 0 &&
    Number.isSafeInteger(order.refundedMinor) &&
    order.refundedMinor >= 0 &&
    order.refundedMinor <= order.totalMinor &&
    Number.isSafeInteger(order.totalMinor) &&
    netSubtotal >= MIN_TEST_TOTAL_MINOR &&
    order.totalMinor >= netSubtotal &&
    order.totalMinor <= netSubtotal + order.taxMinor &&
    order.taxMinor <= order.totalMinor &&
    order.totalMinor >= MIN_TEST_TOTAL_MINOR &&
    order.totalMinor <= MAX_TEST_TOTAL_MINOR
  );
}

function orderTaxBehaviorFlags(order: CheckoutReservation) {
  let hasInclusive = false;
  let hasExclusive = false;
  for (const line of order.lines) {
    if ((line.taxBehavior ?? "exclusive") === "inclusive") hasInclusive = true;
    else hasExclusive = true;
  }
  return { hasInclusive, hasExclusive };
}

function validSession(
  session: Stripe.Checkout.Session,
  order: CheckoutReservation,
  expectedId: string,
  expectedLivemode: boolean,
  taxEnabled: boolean,
  requireCompleteTax = false,
): boolean {
  if (
    !validReservation(order) ||
    !validSessionId(session.id, expectedLivemode) ||
    session.id !== expectedId ||
    session.object !== "checkout.session" ||
    session.livemode !== expectedLivemode ||
    session.mode !== "payment" ||
    session.client_reference_id !== order.id ||
    session.metadata?.["app"] !== "the-true-hive" ||
    session.metadata?.["orderId"] !== order.id ||
    session.currency !== "usd" ||
    session.expires_at !==
      Math.floor(Date.parse(order.checkoutExpiresAt) / 1000) ||
    session.allowed_payment_method_types?.length !== 1 ||
    session.allowed_payment_method_types[0] !== "card" ||
    session.payment_method_types?.length !== 1 ||
    session.payment_method_types[0] !== "card" ||
    !session.total_details
  )
    return false;
  const amountSubtotal = session.amount_subtotal;
  const amountTotal = session.amount_total;
  const amountDiscount = session.total_details.amount_discount ?? 0;
  const amountShipping = session.total_details.amount_shipping ?? 0;
  const amountTax = session.total_details.amount_tax;
  if (
    amountSubtotal === null ||
    !Number.isSafeInteger(amountSubtotal) ||
    amountSubtotal !== order.subtotalMinor ||
    !Number.isSafeInteger(amountDiscount) ||
    amountDiscount !== order.discountMinor ||
    !Number.isSafeInteger(amountShipping) ||
    amountShipping !== 0 ||
    !Number.isSafeInteger(amountTax) ||
    amountTax < 0 ||
    amountTotal === null ||
    !Number.isSafeInteger(amountTotal) ||
    amountTotal < MIN_TEST_TOTAL_MINOR ||
    amountTotal > MAX_TEST_TOTAL_MINOR
  )
    return false;
  if (!taxEnabled) {
    return (
      session.automatic_tax?.enabled !== true &&
      amountTax === 0 &&
      amountTotal === order.subtotalMinor - order.discountMinor
    );
  }
  const { hasInclusive, hasExclusive } = orderTaxBehaviorFlags(order);
  const netSubtotal = amountSubtotal - amountDiscount;
  const taxTotalMatches = !hasInclusive
    ? amountTotal === netSubtotal + amountTax
    : !hasExclusive
      ? amountTotal === netSubtotal && amountTax <= amountTotal
      : amountTotal >= netSubtotal &&
        amountTotal <= netSubtotal + amountTax &&
        amountTax <= amountTotal;
  if (session.automatic_tax?.enabled !== true || !taxTotalMatches) return false;
  const settled =
    session.status === "complete" && session.payment_status === "paid";
  if (
    (requireCompleteTax || settled) &&
    session.automatic_tax.status !== "complete"
  )
    return false;
  return true;
}

function validLines(
  session: Stripe.Checkout.Session,
  order: CheckoutReservation,
  expectedLivemode: boolean,
  taxEnabled: boolean,
): { ok: true; exclusiveTaxMinor: number } | { ok: false } {
  const items = session.line_items;
  if (
    !items ||
    items.has_more !== false ||
    !Array.isArray(items.data) ||
    items.data.length !== order.lines.length
  )
    return { ok: false };
  const expected = new Map(order.lines.map((line) => [line.variantKey, line]));
  let lineDiscountSum = 0;
  let lineTaxSum = 0;
  let exclusiveTaxSum = 0;
  for (const item of items.data) {
    const price = item.price;
    const product = price?.product;
    if (!price || !product || typeof product === "string" || product.deleted)
      return { ok: false };
    const metadata = record(product.metadata);
    const variantKey = metadata?.["variantKey"];
    const line =
      typeof variantKey === "string" ? expected.get(variantKey) : undefined;
    const expectedLineSubtotal = line ? line.priceMinor * line.quantity : -1;
    const isInclusive = (line?.taxBehavior ?? "exclusive") === "inclusive";
    const lineNet = item.amount_subtotal - item.amount_discount;
    const expectedLineTotal = !taxEnabled
      ? lineNet
      : isInclusive
        ? lineNet
        : lineNet + item.amount_tax;
    if (
      !line ||
      product.livemode !== expectedLivemode ||
      metadata?.["app"] !== "the-true-hive" ||
      product.name !== lineName(line) ||
      price.livemode !== expectedLivemode ||
      price.currency !== "usd" ||
      price.unit_amount !== line.priceMinor ||
      price.type !== "one_time" ||
      price.billing_scheme !== "per_unit" ||
      (taxEnabled &&
        price.tax_behavior !== undefined &&
        price.tax_behavior !== (isInclusive ? "inclusive" : "exclusive")) ||
      item.currency !== "usd" ||
      item.quantity !== line.quantity ||
      item.amount_subtotal !== expectedLineSubtotal ||
      !Number.isSafeInteger(item.amount_discount) ||
      (order.discountMinor === 0
        ? item.amount_discount !== 0
        : item.amount_discount < 0 ||
          item.amount_discount > expectedLineSubtotal) ||
      !Number.isSafeInteger(item.amount_tax) ||
      item.amount_tax < 0 ||
      (!taxEnabled && item.amount_tax !== 0) ||
      (taxEnabled && isInclusive && item.amount_tax > lineNet) ||
      item.amount_total !== expectedLineTotal
    )
      return { ok: false };
    lineDiscountSum += item.amount_discount;
    lineTaxSum += item.amount_tax;
    if (taxEnabled && !isInclusive) exclusiveTaxSum += item.amount_tax;
    expected.delete(line.variantKey);
  }
  const ok =
    expected.size === 0 &&
    lineDiscountSum === order.discountMinor &&
    lineDiscountSum === (session.total_details?.amount_discount ?? 0) &&
    lineTaxSum === (session.total_details?.amount_tax ?? 0) &&
    session.amount_total ===
      order.subtotalMinor - order.discountMinor + exclusiveTaxSum;
  return ok ? { ok: true, exclusiveTaxMinor: exclusiveTaxSum } : { ok: false };
}

function checkoutUrl(session: Stripe.Checkout.Session): string | null {
  if (!session.url || session.url.length > 8192) return null;
  try {
    const url = new URL(session.url);
    return url.protocol === "https:" &&
      url.hostname === "checkout.stripe.com" &&
      !url.port &&
      !url.username &&
      !url.password &&
      !url.search &&
      (url.pathname === `/c/pay/${session.id}` ||
        url.pathname === `/g/pay/${session.id}`)
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function createCheckoutServices(dependencies: CheckoutDependencies) {
  const { config, provider, persistence, pool, hooks } = dependencies;
  if (config.mode !== "stripe-test" && config.mode !== "stripe-live") {
    throw new ConfigurationError("Unsupported checkout mode.");
  }
  const expectedLivemode = config.mode === "stripe-live";
  const taxEnabled = config.taxEnabled === true;
  const now = dependencies.now ?? Date.now;

  function invalidModeError() {
    return new CheckoutBoundaryError(
      "INVALID_MODE",
      400,
      expectedLivemode
        ? "Only Stripe live-mode events are accepted."
        : "Only Stripe test-mode events are accepted.",
    );
  }

  function invalidEventError(message: string) {
    return new CheckoutBoundaryError("INVALID_EVENT", 400, message);
  }

  async function quarantine(order: CheckoutReservation, reason: string) {
    await persistence.markCheckoutReconciliation(pool, order.id, reason);
    return { result: "reconciliation_required" };
  }

  async function retrieve(order: CheckoutReservation) {
    if (!validSessionId(order.checkoutSessionId, expectedLivemode)) return null;
    const session = await provider.checkout.sessions.retrieve(
      order.checkoutSessionId,
      {
        expand: ["line_items.data.price.product"],
      },
    );
    if (!session.line_items || session.line_items.has_more) {
      session.line_items = await provider.checkout.sessions.listLineItems(
        order.checkoutSessionId,
        {
          limit: 100,
          expand: ["data.price.product"],
        },
      );
    }
    return session;
  }

  async function retryIfUnsettledOrder(
    metadata: Record<string, unknown> | null,
    paymentIntentId: string,
  ): Promise<void> {
    let candidateOrderId =
      metadata?.["app"] === "the-true-hive" && isUuid(metadata["orderId"])
        ? metadata["orderId"]
        : null;
    if (!candidateOrderId && provider.paymentIntents?.retrieve) {
      try {
        const intent = await provider.paymentIntents.retrieve(paymentIntentId);
        const piMeta = record(intent?.metadata);
        if (piMeta?.["app"] === "the-true-hive" && isUuid(piMeta["orderId"])) {
          candidateOrderId = piMeta["orderId"];
        }
      } catch {
        // Provider lookup failure for an unrecognized charge should trigger Stripe retry
        // rather than permanently dropping a potentially legitimate refund/dispute.
        throw unavailable();
      }
    }
    if (!candidateOrderId) return;
    const order = await persistence.getCheckoutReservation(
      pool,
      candidateOrderId,
    );
    if (
      order &&
      ["creating", "open", "reconciliation_required"].includes(order.state)
    ) {
      throw unavailable();
    }
  }

  async function settle(
    order: CheckoutReservation,
    session: Stripe.Checkout.Session,
    eventId: string,
  ) {
    const isPaidCompletion =
      session.status === "complete" && session.payment_status === "paid";
    const linesCheck = validLines(session, order, expectedLivemode, taxEnabled);
    if (
      !validSession(
        session,
        order,
        order.checkoutSessionId ?? "",
        expectedLivemode,
        taxEnabled,
        isPaidCompletion,
      ) ||
      !linesCheck.ok
    ) {
      return quarantine(order, "checkout_session_mismatch");
    }
    if (isPaidCompletion) {
      const intent = session.payment_intent;
      const paymentIntentId = typeof intent === "string" ? intent : intent?.id;
      if (
        !paymentIntentId ||
        !/^pi_[a-zA-Z0-9_]{1,240}$/.test(paymentIntentId) ||
        (intent &&
          typeof intent !== "string" &&
          intent.livemode !== expectedLivemode)
      )
        return quarantine(order, "checkout_payment_mismatch");
      const taxMinor = session.total_details?.amount_tax ?? 0;
      const totalMinor = session.amount_total!;
      const rawCustomerEmail =
        session.customer_details?.email ?? session.customer_email ?? null;
      const paymentReceipt: CheckoutPayment = {
        eventId,
        orderId: order.id,
        sessionId: session.id,
        paymentIntentId,
        subtotalMinor: order.subtotalMinor,
        discountMinor: order.discountMinor,
        taxMinor,
        ...(linesCheck.exclusiveTaxMinor !== taxMinor
          ? { exclusiveTaxMinor: linesCheck.exclusiveTaxMinor }
          : {}),
        totalMinor,
        currency: "USD",
        customerEmailHash: hashCustomerEmail(rawCustomerEmail),
        receiptReference: paymentIntentId,
      };
      const result = hooks?.onOrderPaid
        ? await persistence.applyCheckoutPayment(
            pool,
            paymentReceipt,
            hooks.onOrderPaid,
            { customerEmail: rawCustomerEmail },
          )
        : await persistence.applyCheckoutPayment(pool, paymentReceipt);
      return { result };
    }
    if (session.status === "expired" && session.payment_status === "unpaid") {
      const result = await persistence.releaseExpiredCheckout(pool, {
        eventId,
        orderId: order.id,
        sessionId: session.id,
      });
      return { result };
    }
    return quarantine(order, "checkout_unconfirmed_state");
  }

  return {
    async createCheckout(
      input: unknown,
      buyerHash?: string,
    ): Promise<CheckoutResult> {
      const intent = validateCheckoutIntent(input);
      const order = await persistence.reserveCheckout(
        pool,
        intent,
        config.locationKey,
        buyerHash,
      );
      if (
        !validReservation(order) ||
        order.locationKey !== config.locationKey
      ) {
        await quarantine(order, "checkout_reservation_mismatch");
        throw unavailable();
      }
      if (
        order.id.toLowerCase() !== intent.operationId ||
        order.lines.length !== intent.lines.length ||
        !order.lines.every((line) =>
          intent.lines.some(
            (requested) =>
              requested.variantKey === line.variantKey &&
              requested.quantity === line.quantity,
          ),
        )
      ) {
        throw unavailable();
      }
      if (
        [
          "paid",
          "picked_up",
          "partially_refunded",
          "refunded",
          "cancelled",
          "expired",
        ].includes(order.state)
      ) {
        return {
          terminal: {
            outcome: order.state === "expired" ? "released" : "settled",
            operationId: order.id,
            lines: order.lines.map(({ variantKey, quantity }) => ({
              variantKey,
              quantity,
            })),
          },
        };
      }
      if (
        !["creating", "open", "reconciliation_required"].includes(order.state)
      ) {
        throw new CheckoutBoundaryError(
          "CHECKOUT_CONFLICT",
          409,
          "This intent cannot start another payment. Contact the operator if unresolved.",
        );
      }
      if (order.checkoutSessionId) {
        try {
          const existing = await retrieve(order);
          if (
            !existing ||
            !validSession(
              existing,
              order,
              order.checkoutSessionId,
              expectedLivemode,
              taxEnabled,
            ) ||
            !validLines(existing, order, expectedLivemode, taxEnabled).ok ||
            existing.status !== "open" ||
            existing.payment_status !== "unpaid" ||
            existing.expires_at <= now() / 1000 ||
            !checkoutUrl(existing)
          ) {
            await quarantine(order, "checkout_existing_session_unavailable");
            throw unavailable();
          }
          return { checkoutUrl: checkoutUrl(existing)! };
        } catch {
          throw unavailable();
        }
      }
      const expiresAt = Math.floor(Date.parse(order.checkoutExpiresAt) / 1000);
      // A safety margin prevents crossing Stripe's 30-minute minimum in transit.
      if (expiresAt - now() / 1000 < 1860 || expiresAt - now() / 1000 > 86400) {
        await quarantine(order, "checkout_creation_window_elapsed");
        throw unavailable();
      }
      let reason = "checkout_create_uncertain";
      try {
        let discounts:
          Stripe.Checkout.SessionCreateParams.Discount[] | undefined;
        if (order.discountMinor > 0) {
          if (!provider.coupons?.create) {
            reason = "checkout_coupon_unavailable";
            throw unavailable();
          }
          const rawLabel =
            "discountLabel" in order && typeof order.discountLabel === "string"
              ? order.discountLabel.trim()
              : "";
          const discountLabel = (rawLabel || "The True Hive Discount").slice(
            0,
            40,
          );
          reason = "checkout_coupon_create_uncertain";
          const coupon = await provider.coupons.create(
            {
              amount_off: order.discountMinor,
              currency: "usd",
              duration: "once",
              name: discountLabel,
              metadata: { app: "the-true-hive", orderId: order.id },
            },
            { idempotencyKey: `${order.id}:coupon` },
          );
          reason = "checkout_coupon_mismatch";
          if (
            !coupon ||
            typeof coupon.id !== "string" ||
            !coupon.id.trim() ||
            coupon.object !== "coupon" ||
            coupon.livemode !== expectedLivemode ||
            coupon.amount_off !== order.discountMinor ||
            coupon.currency !== "usd" ||
            coupon.duration !== "once" ||
            coupon.valid === false
          ) {
            throw unavailable();
          }
          discounts = [{ coupon: coupon.id }];
        }
        reason = "checkout_create_uncertain";
        const session = await provider.checkout.sessions.create(
          {
            mode: "payment",
            allowed_payment_method_types: ["card"],
            client_reference_id: order.id,
            metadata: { app: "the-true-hive", orderId: order.id },
            payment_intent_data: {
              metadata: { app: "the-true-hive", orderId: order.id },
            },
            expires_at: expiresAt,
            success_url: `${config.siteOrigin}/checkout/return`,
            cancel_url: `${config.siteOrigin}/checkout/cancel`,
            allow_promotion_codes: false,
            ...(discounts ? { discounts } : {}),
            automatic_tax: { enabled: taxEnabled },
            ...(taxEnabled ? { billing_address_collection: "auto" } : {}),
            line_items: [...order.lines]
              .sort((a, b) => (a.variantKey < b.variantKey ? -1 : 1))
              .map((line) => ({
                quantity: line.quantity,
                price_data: {
                  currency: "usd",
                  unit_amount: line.priceMinor,
                  ...(taxEnabled
                    ? { tax_behavior: line.taxBehavior ?? "exclusive" }
                    : {}),
                  product_data: {
                    name: lineName(line),
                    ...(taxEnabled && line.stripeTaxCode
                      ? { tax_code: line.stripeTaxCode }
                      : {}),
                    metadata: {
                      app: "the-true-hive",
                      variantKey: line.variantKey,
                    },
                  },
                },
              })),
          },
          { idempotencyKey: order.id },
        );
        reason = "checkout_create_mismatch";
        if (
          !validSession(
            session,
            order,
            session.id,
            expectedLivemode,
            taxEnabled,
          ) ||
          session.status !== "open" ||
          session.payment_status !== "unpaid" ||
          !checkoutUrl(session)
        )
          throw unavailable();
        reason = "checkout_attach_uncertain";
        await persistence.attachCheckoutSession(
          pool,
          order.id,
          session.id,
          order.checkoutExpiresAt,
        );
        return { checkoutUrl: checkoutUrl(session)! };
      } catch {
        try {
          await quarantine(order, reason);
        } catch {
          // Never acknowledge an uncertain database write or release its hold.
        }
        throw unavailable();
      }
    },
    async handleWebhook(
      raw: Uint8Array,
      signature: string,
    ): Promise<{ result: string }> {
      if (raw.byteLength > STRIPE_WEBHOOK_LIMIT) {
        throw new CheckoutBoundaryError(
          "BODY_TOO_LARGE",
          413,
          "The request body is too large.",
        );
      }
      let event: Stripe.Event;
      try {
        if (!signature || signature.length > 2048) throw new Error();
        event = provider.webhooks.constructEvent(
          raw,
          signature,
          config.webhookSecret,
          300,
          undefined,
          now(),
        );
      } catch {
        throw new CheckoutBoundaryError(
          "INVALID_SIGNATURE",
          400,
          "Invalid Stripe signature.",
        );
      }
      if (event.type === "charge.refunded") {
        if (event.livemode !== expectedLivemode) throw invalidModeError();
        if (
          event.account ||
          event.context ||
          event.api_version !== STRIPE_API_VERSION ||
          typeof event.id !== "string" ||
          !/^evt_[a-zA-Z0-9_]{1,240}$/.test(event.id)
        ) {
          throw invalidEventError("Unsupported Stripe refund event envelope.");
        }
        const charge = record(event.data?.object);
        if (!charge || charge["object"] !== "charge") {
          throw invalidEventError("Invalid Stripe charge payload.");
        }
        if (charge["livemode"] !== expectedLivemode) throw invalidModeError();
        const pi = extractPaymentIntentId(
          charge["payment_intent"],
          expectedLivemode,
        );
        if (pi.crossMode) throw invalidModeError();
        if (pi.invalid) {
          throw invalidEventError("Invalid Stripe payment intent reference.");
        }
        if (!pi.id) return { result: "ignored" };
        if (charge["currency"] !== "usd") {
          throw invalidEventError("Only USD charge refunds are supported.");
        }
        const refundedMinor = charge["amount_refunded"];
        if (
          typeof refundedMinor !== "number" ||
          !Number.isSafeInteger(refundedMinor) ||
          refundedMinor < 0 ||
          refundedMinor > MAX_INTEGER
        ) {
          throw invalidEventError("Invalid Stripe refund amount.");
        }
        try {
          const receipt: OrderRefundReceipt = {
            eventId: event.id,
            paymentIntentId: pi.id,
            refundedMinor,
            currency: "USD",
          };
          const result = hooks?.onOrderRefunded
            ? await persistence.applyOrderRefund(
                pool,
                receipt,
                hooks.onOrderRefunded,
              )
            : await persistence.applyOrderRefund(pool, receipt);
          if (result === "ignored") {
            await retryIfUnsettledOrder(record(charge["metadata"]), pi.id);
          }
          return { result };
        } catch (error) {
          if (error instanceof CheckoutBoundaryError) throw error;
          throw unavailable();
        }
      }
      if (
        event.type === "charge.dispute.created" ||
        event.type === "charge.dispute.updated" ||
        event.type === "charge.dispute.closed"
      ) {
        if (event.livemode !== expectedLivemode) throw invalidModeError();
        if (
          event.account ||
          event.context ||
          event.api_version !== STRIPE_API_VERSION ||
          typeof event.id !== "string" ||
          !/^evt_[a-zA-Z0-9_]{1,240}$/.test(event.id)
        ) {
          throw invalidEventError("Unsupported Stripe dispute event envelope.");
        }
        const dispute = record(event.data?.object);
        if (!dispute || dispute["object"] !== "dispute") {
          throw invalidEventError("Invalid Stripe dispute payload.");
        }
        if (dispute["livemode"] !== expectedLivemode) throw invalidModeError();
        const pi = extractPaymentIntentId(
          dispute["payment_intent"],
          expectedLivemode,
        );
        if (pi.crossMode) throw invalidModeError();
        if (pi.invalid) {
          throw invalidEventError("Invalid Stripe payment intent reference.");
        }
        if (!pi.id) return { result: "ignored" };
        const disputeState = mapStripeDisputeStatus(dispute["status"]);
        if (!disputeState) {
          throw invalidEventError("Unsupported Stripe dispute status.");
        }
        const disputeId =
          typeof dispute["id"] === "string" &&
          /^[a-zA-Z0-9_-]{1,255}$/.test(dispute["id"])
            ? dispute["id"]
            : undefined;
        const dueBy = record(dispute["evidence_details"])?.["due_by"];
        const evidenceDueAt =
          typeof dueBy === "number" &&
          Number.isSafeInteger(dueBy) &&
          dueBy > 1_000_000_000 &&
          dueBy < 4_102_444_800
            ? new Date(dueBy * 1000).toISOString()
            : null;
        try {
          const result = await persistence.applyOrderDispute(pool, {
            eventId: event.id,
            eventType: event.type,
            paymentIntentId: pi.id,
            disputeState,
            ...(disputeId !== undefined ? { disputeId } : {}),
            evidenceDueAt,
          });
          if (result === "ignored") {
            await retryIfUnsettledOrder(record(dispute["metadata"]), pi.id);
          }
          return { result };
        } catch (error) {
          if (error instanceof CheckoutBoundaryError) throw error;
          throw unavailable();
        }
      }
      if (
        !["checkout.session.completed", "checkout.session.expired"].includes(
          event.type,
        )
      ) {
        if (event.livemode !== expectedLivemode) {
          throw invalidModeError();
        }
        return { result: "ignored" };
      }
      try {
        const object = record(event.data?.object);
        const metadata = record(object?.["metadata"]);
        const id = metadata?.["orderId"];
        if (
          !isUuid(id) ||
          typeof event.id !== "string" ||
          !/^evt_[a-zA-Z0-9_]{1,240}$/.test(event.id)
        )
          throw unavailable();
        let order = await persistence.getCheckoutReservation(pool, id);
        if (!order) throw unavailable();
        const sessionId =
          order.checkoutSessionId ??
          (typeof object?.["id"] === "string" ? object["id"] : "");
        if (
          event.livemode !== expectedLivemode ||
          event.account ||
          event.context ||
          event.api_version !== STRIPE_API_VERSION ||
          !object ||
          !validSession(
            object as unknown as Stripe.Checkout.Session,
            order,
            sessionId,
            expectedLivemode,
            taxEnabled,
          )
        )
          return await quarantine(order, "checkout_event_association_mismatch");
        const session = await retrieve({
          ...order,
          checkoutSessionId: sessionId,
        });
        if (!session)
          return await quarantine(order, "checkout_session_unknown");
        if (!order.checkoutSessionId) {
          if (
            !validSession(
              session,
              order,
              sessionId,
              expectedLivemode,
              taxEnabled,
            ) ||
            !validLines(session, order, expectedLivemode, taxEnabled).ok
          )
            return await quarantine(order, "checkout_session_mismatch");
          order = await persistence.recoverCheckoutSession(
            pool,
            order.id,
            session.id,
            order.checkoutExpiresAt,
          );
        }
        return await settle(order, session, event.id);
      } catch {
        throw unavailable();
      }
    },
    async reconcilePending(limit = 25) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new CheckoutBoundaryError(
          "INVALID_BATCH",
          400,
          "Use a batch size from 1–100.",
        );
      }
      const orders = await persistence.listPendingCheckoutReservations(
        pool,
        limit,
      );
      if (orders.length > limit) throw unavailable();
      const summary = {
        checked: 0,
        settled: 0,
        pending: 0,
        quarantined: 0,
        failed: 0,
      };
      for (const order of orders) {
        summary.checked++;
        try {
          let session = await retrieve(order);
          if (!session) {
            await quarantine(order, "checkout_session_unknown");
            summary.quarantined++;
            continue;
          }
          if (
            !validSession(
              session,
              order,
              order.checkoutSessionId ?? "",
              expectedLivemode,
              taxEnabled,
            ) ||
            !validLines(session, order, expectedLivemode, taxEnabled).ok
          ) {
            await quarantine(order, "checkout_session_mismatch");
            summary.quarantined++;
            continue;
          }
          if (
            session.status === "open" &&
            session.payment_status === "unpaid"
          ) {
            if (now() < Date.parse(order.checkoutExpiresAt)) {
              summary.pending++;
              continue;
            }
            try {
              await provider.checkout.sessions.expire(session.id);
            } catch {
              // An expiry conflict/timeout can race payment; only a new read decides.
            }
            session = await retrieve(order);
            if (!session) throw unavailable();
          }
          const action =
            session.status === "complete" && session.payment_status === "paid"
              ? "paid"
              : "expired";
          const eventId = `reconcile_${createHash("sha256").update(`${session.id}:${action}`).digest("hex")}`;
          const outcome = await settle(order, session, eventId);
          if (["paid", "expired", "already_processed"].includes(outcome.result))
            summary.settled++;
          else summary.quarantined++;
        } catch {
          summary.failed++;
          try {
            await quarantine(order, "checkout_reconciliation_uncertain");
          } catch {
            // The failure is reported; no release is inferred from an outage.
          }
        }
      }
      return summary;
    },
  };
}

export type CheckoutServices = ReturnType<typeof createCheckoutServices>;

export function createStripeProvider(config: StripeCheckoutConfig): Stripe {
  return new Stripe(config.secretKey, {
    apiVersion: STRIPE_API_VERSION,
    timeout: 5_000,
    maxNetworkRetries: 1,
    telemetry: false,
  });
}

export async function createOrderSettlementHooks(): Promise<
  OrderSettlementHooks<PoolClient>
> {
  const [
    { awardOrderLoyaltyPoints, clawbackOrderLoyaltyPoints },
    { settleOrderReferral, clawbackOrderReferral },
  ] = await Promise.all([
    import("../growth/loyalty.ts"),
    import("../growth/referrals.ts"),
  ]);
  return {
    async onOrderPaid(client, orderId, totalMinor, meta) {
      const orderRow = (
        await client.query<{
          subtotal_minor: number;
          buyer_hash: string | null;
          applied_referral_code: string | null;
          payment_channel: "stripe" | "reward_voucher";
        }>(
          "SELECT subtotal_minor,buyer_hash,applied_referral_code,payment_channel FROM orders WHERE order_key=$1",
          [orderId],
        )
      ).rows[0];
      if (!orderRow) return;
      const buyerEmail = meta?.customerEmail ?? null;
      // Isolate optional growth enrollment inside a SAVEPOINT so an unusual email
      // format never aborts verified Stripe payment settlement.
      await client.query("SAVEPOINT growth_order_paid_hooks");
      try {
        await awardOrderLoyaltyPoints(client, {
          orderId,
          buyerEmail,
          paymentChannel: orderRow.payment_channel,
          totalMinor,
        });
        if (buyerEmail && orderRow.applied_referral_code) {
          await settleOrderReferral(client, {
            orderId,
            buyerEmail,
            buyerHash: orderRow.buyer_hash,
            orderSubtotalMinor: orderRow.subtotal_minor,
            referralCode: orderRow.applied_referral_code,
          });
        }
        await client.query("RELEASE SAVEPOINT growth_order_paid_hooks");
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT growth_order_paid_hooks");
        await client.query("RELEASE SAVEPOINT growth_order_paid_hooks");
        const name = error instanceof Error ? error.name : "";
        const code =
          typeof error === "object" && error !== null && "code" in error
            ? String((error as { code?: unknown }).code ?? "")
            : "";
        if (name === "ReferralInputError" || code === "INVALID_LOYALTY_INPUT") {
          return;
        }
        throw error;
      }
    },
    async onOrderRefunded(client, orderId, _refundedMinor, fullRefund) {
      if (!fullRefund) return;
      await clawbackOrderReferral(client, orderId);
      await clawbackOrderLoyaltyPoints(client, { orderId });
    },
  };
}

export async function getCheckoutServices(): Promise<CheckoutServices> {
  const config = readCheckoutConfig();
  if (config.mode !== "stripe-test" && config.mode !== "stripe-live")
    throw unavailable();
  const [persistence, { getAdminPool }, hooks] = await Promise.all([
    import("./orders.ts"),
    import("../admin/pool.ts"),
    createOrderSettlementHooks(),
  ]);
  return createCheckoutServices({
    config,
    persistence,
    pool: getAdminPool(),
    provider: createStripeProvider(config),
    hooks,
  });
}
