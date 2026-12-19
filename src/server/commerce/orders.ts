import { createHash } from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { lockPickupScheduling } from "../pickup/lock.ts";
import {
  ADMIN_ORDER_STATES,
  STORE_TIME_ZONE,
  type AdminOrder,
  type AdminOrderCounts,
  type AdminOrderDetail,
  type AdminOrderEvent,
  type AdminOrderLine,
  type AdminOrderPickup,
  type AdminOrderState,
  type AdminOrderSummary,
  type OrderDisputeState,
  type PaymentChannel,
  type StripeTaxBehavior,
} from "../../domain/admin.ts";
import type {
  CheckoutReservation,
  CheckoutReservationLine,
  CheckoutPayment,
  CheckoutExpiry,
  CheckoutSettlement,
  OrderDisputeReceipt,
  OrderDisputeSettlement,
  OrderPaidHook,
  OrderRefundReceipt,
  OrderRefundSettlement,
  OrderRefundedHook,
  OrderReleaseResolution,
  OrderReleaseResult,
  OrderSettlementHooks,
} from "../../domain/commerce.ts";
import type { QuoteLineInput } from "../../domain/promotions.ts";
import {
  MAX_INTEGER,
  MIN_TEST_TOTAL_MINOR,
  MAX_TEST_TOTAL_MINOR,
  OrderConflictError,
  OrderNotFoundError,
  StoreClosedError,
  requestHash,
  validateCheckout,
  validateFreeBarRedemption,
  optionalPromoCode,
  optionalVoucherCode,
  optionalReferralCode,
  sha256Hex,
  uuid,
  providerId,
  expiryDate,
  reconciliationReason,
  positiveInteger,
  orderFilters,
  orderQuery,
  type OrderFilters,
  validatePayment,
  validateExpiry,
  validatePickup,
  validateRefund,
  validateDispute,
  validateOrderRelease,
} from "./rules.ts";
import { ORDER_ATTENTION_SQL } from "./order-attention.ts";
import { evaluateCheckoutQuoteWithClient } from "./promotions.ts";

export interface ReserveCheckoutOptions {
  promoCode?: string | null | undefined;
  voucherCode?: string | null | undefined;
  referralCode?: string | null | undefined;
  customerEmailHash?: string | null | undefined;
}

interface OrderRow extends QueryResultRow {
  order_key: string;
  state: AdminOrderState;
  location_key: string;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  refunded_minor: number;
  total_minor: number;
  payment_channel: PaymentChannel;
  customer_email_hash: string | null;
  receipt_reference: string | null;
  dispute_state: OrderDisputeState | null;
  evidence_due_at?: Date | null;
  currency: "USD";
  checkout_session_id: string | null;
  payment_intent_id: string | null;
  checkout_expires_at: Date | null;
  request_hash: string;
  revision: number;
  created_at: Date;
  paid_at: Date | null;
  picked_up_at: Date | null;
  reconciliation_reason: string | null;
  buyer_hash: string | null;
  buyer_access_expires_at: Date | null;
  customer_id: string | null;
  applied_promotion_key: string | null;
  applied_voucher_id: string | null;
  applied_referral_code: string | null;
}

interface LineRow extends QueryResultRow {
  variant_key: string;
  quantity: number;
  price_minor: number;
  title: string;
  label: string;
  product_key?: string;
}

interface StockRow extends QueryResultRow {
  variant_key: string;
  on_hand: number;
  held: number;
  committed: number;
  unavailable: number;
  revision: number;
}

async function transaction<T>(
  pool: Pool,
  action: (client: PoolClient) => Promise<T>,
  readOnly = false,
): Promise<T> {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query(
      readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN",
    );
    const result = await action(client);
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

async function lockIdentity(client: PoolClient, identity: string) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",
    [identity],
  );
}

async function findOrder(
  client: PoolClient,
  id: string,
  lock = false,
): Promise<OrderRow | null> {
  return (
    (
      await client.query<OrderRow>(
        `SELECT * FROM orders WHERE order_key=$1${lock ? " FOR UPDATE" : ""}`,
        [id],
      )
    ).rows[0] ?? null
  );
}

async function requireOrder(client: PoolClient, id: string): Promise<OrderRow> {
  const row = await findOrder(client, id, true);
  if (!row) throw new OrderNotFoundError("The order does not exist.");
  return row;
}

async function orderLines(
  client: PoolClient,
  id: string,
): Promise<AdminOrderLine[]> {
  const rows = (
    await client.query<LineRow>(
      `SELECT ol.variant_key,ol.quantity,ol.price_minor,ol.title,ol.label,v.product_key
       FROM order_lines ol JOIN product_variants v ON v.variant_key=ol.variant_key
       WHERE ol.order_key=$1 ORDER BY ol.variant_key COLLATE "C"`,
      [id],
    )
  ).rows;
  return rows.map(toLine);
}

function toLine(row: LineRow): AdminOrderLine {
  return {
    variantKey: row.variant_key,
    quantity: row.quantity,
    priceMinor: row.price_minor,
    title: row.title,
    label: row.label,
    ...(row.product_key ? { productKey: row.product_key } : {}),
  };
}

async function reservationLines(
  client: PoolClient,
  id: string,
): Promise<CheckoutReservationLine[]> {
  const rows = (
    await client.query<
      LineRow & {
        stripe_tax_code: string | null;
        tax_behavior: StripeTaxBehavior | null;
      }
    >(
      `SELECT ol.variant_key,ol.quantity,ol.price_minor,ol.title,ol.label,
              p.stripe_tax_code,COALESCE(ol.tax_behavior,p.tax_behavior) AS tax_behavior
       FROM order_lines ol
       JOIN product_variants v ON v.variant_key=ol.variant_key
       JOIN products p ON p.product_key=v.product_key
       WHERE ol.order_key=$1 ORDER BY ol.variant_key COLLATE "C"`,
      [id],
    )
  ).rows;
  return rows.map((row) => ({
    variantKey: row.variant_key,
    quantity: row.quantity,
    priceMinor: row.price_minor,
    title: row.title,
    label: row.label,
    ...(row.stripe_tax_code ? { stripeTaxCode: row.stripe_tax_code } : {}),
    ...(row.tax_behavior ? { taxBehavior: row.tax_behavior } : {}),
  }));
}

async function reservation(
  client: PoolClient,
  row: OrderRow,
): Promise<CheckoutReservation> {
  if (!row.checkout_expires_at)
    throw new OrderConflictError("The reservation needs reconciliation.");
  return {
    id: row.order_key,
    state: row.state,
    locationKey: row.location_key,
    subtotalMinor: row.subtotal_minor,
    discountMinor: row.discount_minor,
    taxMinor: row.tax_minor,
    refundedMinor: row.refunded_minor,
    totalMinor: row.total_minor,
    paymentChannel: row.payment_channel,
    disputeState: row.dispute_state,
    currency: row.currency,
    lines: await reservationLines(client, row.order_key),
    checkoutSessionId: row.checkout_session_id,
    checkoutExpiresAt: row.checkout_expires_at.toISOString(),
    requestHash: row.request_hash,
    createdAt: row.created_at.toISOString(),
  };
}

async function adminOrder(
  client: PoolClient,
  row: OrderRow,
): Promise<AdminOrder> {
  return toAdminOrder(row, await orderLines(client, row.order_key));
}

function toAdminOrder(row: OrderRow, lines: AdminOrderLine[]): AdminOrder {
  return {
    id: row.order_key,
    state: row.state,
    locationKey: row.location_key,
    subtotalMinor: row.subtotal_minor,
    discountMinor: row.discount_minor,
    taxMinor: row.tax_minor,
    refundedMinor: row.refunded_minor,
    totalMinor: row.total_minor,
    paymentChannel: row.payment_channel,
    disputeState: row.dispute_state,
    evidenceDueAt: row.evidence_due_at?.toISOString() ?? null,
    currency: row.currency,
    revision: row.revision,
    createdAt: row.created_at.toISOString(),
    paidAt: row.paid_at?.toISOString() ?? null,
    pickedUpAt: row.picked_up_at?.toISOString() ?? null,
    reconciliationReason: row.reconciliation_reason,
    lines,
  };
}

async function quarantine(client: PoolClient, row: OrderRow, reason: string) {
  const state =
    row.state === "paid" ||
    row.state === "picked_up" ||
    row.state === "partially_refunded" ||
    row.state === "refunded" ||
    row.state === "cancelled"
      ? row.state
      : "reconciliation_required";
  if (row.state === state && row.reconciliation_reason === reason) return;
  nextRevision(row.revision);
  await client.query(
    "UPDATE orders SET state=$2,reconciliation_reason=$3,revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE order_key=$1",
    [row.order_key, state, reason],
  );
}

function nextRevision(revision: number) {
  if (revision >= MAX_INTEGER)
    throw new OrderConflictError("The revision limit was reached.");
}

async function lockStock(
  client: PoolClient,
  lines: AdminOrderLine[],
  location: string,
): Promise<StockRow[]> {
  const rows = (
    await client.query<StockRow>(
      `SELECT variant_key,on_hand,held,committed,unavailable,revision FROM inventory_levels
     WHERE variant_key=ANY($1::text[]) AND location_key=$2
     ORDER BY variant_key COLLATE "C",location_key COLLATE "C" FOR UPDATE`,
      [lines.map((line) => line.variantKey), location],
    )
  ).rows;
  if (rows.length !== lines.length)
    throw new OrderConflictError("The stock records are unavailable.");
  for (const row of rows) nextRevision(row.revision);
  return rows;
}

export async function reserveCheckout(
  pool: Pool,
  input: unknown,
  locationKey: string,
  buyerHash?: string,
  options?: ReserveCheckoutOptions,
): Promise<CheckoutReservation> {
  if (
    buyerHash !== undefined &&
    (typeof buyerHash !== "string" || !/^[0-9a-f]{64}$/.test(buyerHash))
  )
    throw new OrderConflictError(
      "Browser checkout access could not be verified.",
    );
  const intent = validateCheckout(input, locationKey);
  const promoCode =
    options?.promoCode !== undefined
      ? optionalPromoCode(options.promoCode)
      : intent.promoCode;
  const voucherCode =
    options?.voucherCode !== undefined
      ? optionalVoucherCode(options.voucherCode)
      : intent.voucherCode;
  const referralCode =
    options?.referralCode !== undefined
      ? optionalReferralCode(options.referralCode)
      : intent.referralCode;
  const customerEmailHash =
    options?.customerEmailHash !== undefined &&
    options.customerEmailHash !== null
      ? sha256Hex(options.customerEmailHash)
      : undefined;
  const hash = requestHash({
    locationKey: intent.locationKey,
    lines: intent.lines,
    ...(promoCode !== undefined ? { promoCode } : {}),
    ...(voucherCode !== undefined ? { voucherCode } : {}),
    ...(referralCode !== undefined ? { referralCode } : {}),
  });
  return transaction(pool, async (client) => {
    await lockIdentity(client, intent.operationId);
    const old = await findOrder(client, intent.operationId, true);
    if (old) {
      if (
        old.buyer_hash &&
        (old.buyer_hash !== buyerHash ||
          !old.buyer_access_expires_at ||
          old.buyer_access_expires_at.getTime() <= Date.now())
      )
        throw new OrderConflictError(
          "This checkout requires its original authorized browser.",
        );
      if (old.request_hash !== hash)
        throw new OrderConflictError(
          "This operation ID was used for a different checkout.",
        );
      return reservation(client, old);
    }

    const settings = await client.query(
      "SELECT purchases_enabled FROM storefront_settings WHERE id=1 FOR SHARE",
    );
    if (settings.rows[0]?.purchases_enabled !== true)
      throw new StoreClosedError();

    const keys = intent.lines.map((line) => line.variantKey);
    // Eligibility rows are locked before stock, so a concurrent archive or price edit
    // cannot invalidate the snapshots while this reservation is being written.
    const products = (
      await client.query<{ product_key: string }>(
        `SELECT p.product_key FROM products p
       WHERE p.product_key IN (SELECT product_key FROM product_variants WHERE variant_key=ANY($1::text[]))
       ORDER BY p.product_key COLLATE "C" FOR UPDATE`,
        [keys],
      )
    ).rows.map((row) => row.product_key);
    const variants = (
      await client.query<
        LineRow & {
          product_key: string;
          scent: string | null;
          active: boolean;
          currency: string;
          recipe_bar_equivalent: string | number | null;
        }
      >(
        `SELECT variant_key,product_key,label,to_jsonb(product_variants)->>'scent' AS scent,price_minor,active,currency,recipe_bar_equivalent FROM product_variants
       WHERE variant_key=ANY($1::text[]) ORDER BY variant_key COLLATE "C" FOR UPDATE`,
        [keys],
      )
    ).rows;
    const location = (
      await client.query<{ active: boolean; pickup_enabled: boolean }>(
        "SELECT active,pickup_enabled FROM inventory_locations WHERE location_key=$1 FOR UPDATE",
        [intent.locationKey],
      )
    ).rows[0];
    if (
      !location?.active ||
      !location.pickup_enabled ||
      variants.length !== keys.length
    )
      throw new OrderConflictError("The requested checkout is not available.");
    const eligible = (
      await client.query<{
        product_key: string;
        title: string;
        category: string;
      }>(
        "SELECT product_key,title,category FROM products WHERE product_key=ANY($1::text[]) AND published AND kind='active' AND NOT archived",
        [products],
      )
    ).rows;
    const quoteLines: QuoteLineInput[] = [];
    const lines: AdminOrderLine[] = intent.lines.map((line) => {
      const variant = variants.find(
        (row) => row.variant_key === line.variantKey,
      );
      const product = eligible.find(
        (row) => row.product_key === variant?.product_key,
      );
      if (
        !variant?.active ||
        !product ||
        variant.currency !== "USD" ||
        !variant.price_minor ||
        variant.price_minor < 1
      )
        throw new OrderConflictError(
          "The requested merchandise is not eligible for checkout.",
        );
      const barEq =
        variant.recipe_bar_equivalent === null
          ? null
          : Number(variant.recipe_bar_equivalent);
      const displayLabel = variant.scent?.trim()
        ? `${variant.scent.trim()} · ${variant.label}`
        : variant.label;
      quoteLines.push({
        variantKey: line.variantKey,
        productKey: product.product_key,
        category: product.category,
        label: displayLabel,
        quantity: line.quantity,
        priceMinor: variant.price_minor,
        barEquivalent: barEq !== null && Number.isFinite(barEq) ? barEq : null,
      });
      return {
        ...line,
        priceMinor: variant.price_minor,
        title: product.title,
        label: displayLabel,
      };
    });
    const subtotal = lines.reduce(
      (sum, line) => sum + line.quantity * line.priceMinor,
      0,
    );
    if (
      !Number.isSafeInteger(subtotal) ||
      subtotal < MIN_TEST_TOTAL_MINOR ||
      subtotal > MAX_TEST_TOTAL_MINOR
    )
      throw new OrderConflictError(
        "The checkout total is outside the supported USD test-payment range.",
      );
    const resolvedQuote = await evaluateCheckoutQuoteWithClient(client, {
      quoteLines,
      code: promoCode,
      voucherCode,
      referralCode,
      customerEmailHash,
      buyerHash,
      lockVoucher: true,
    });
    if (resolvedQuote.voucherRequestedUnavailable)
      throw new OrderConflictError(
        "The reward voucher is unavailable or expired.",
      );
    if (resolvedQuote.quote.standaloneFreeBarEligible)
      throw new OrderConflictError(
        "Use the free bar reward redemption flow for standalone $0 vouchers.",
      );
    const discount = resolvedQuote.quote.discountMinor;
    const total = subtotal - discount;
    if (
      resolvedQuote.quote.subtotalMinor !== subtotal ||
      resolvedQuote.quote.totalMinor !== total ||
      total < MIN_TEST_TOTAL_MINOR ||
      total > MAX_TEST_TOTAL_MINOR
    )
      throw new OrderConflictError(
        "The checkout total is outside the supported USD test-payment range.",
      );
    const appliedPromotionKey =
      resolvedQuote.quote.appliedKind === "promotion"
        ? resolvedQuote.quote.appliedKey
        : null;
    const appliedVoucherId =
      resolvedQuote.quote.appliedKind === "voucher"
        ? resolvedQuote.quote.appliedKey
        : null;
    const appliedReferralCode =
      resolvedQuote.quote.appliedKind === "referral"
        ? resolvedQuote.quote.appliedCode
        : null;
    // Never bind an unpaid reservation to a voucher owner's customer_id;
    // customer_id is established only from verified Stripe payment settlement.
    const customerId: string | null = null;
    if (appliedPromotionKey) {
      const promoLock = (
        await client.query<{
          active: boolean;
          max_redemptions: number | null;
          redemption_count: number;
        }>(
          "SELECT active,max_redemptions,redemption_count FROM promotions WHERE promo_key=$1 FOR UPDATE",
          [appliedPromotionKey],
        )
      ).rows[0];
      if (!promoLock?.active)
        throw new OrderConflictError("This promotion is no longer available.");
      if (promoLock.max_redemptions !== null) {
        const reservedCount = (
          await client.query<{ active_reserved: number }>(
            `SELECT count(*)::int AS active_reserved
             FROM orders
             WHERE applied_promotion_key=$1
               AND state IN ('creating','open','reconciliation_required')`,
            [appliedPromotionKey],
          )
        ).rows[0]!.active_reserved;
        if (
          promoLock.redemption_count + reservedCount >=
          promoLock.max_redemptions
        )
          throw new OrderConflictError(
            "This promotion has reached its redemption limit.",
          );
      }
    }
    if (appliedVoucherId) {
      const voucher = resolvedQuote.voucherRow;
      if (
        !voucher ||
        voucher.voucherId !== appliedVoucherId ||
        voucher.state !== "active" ||
        voucher.reservedOrderKey !== null ||
        voucher.redeemedOrderKey !== null ||
        (voucher.expiresAt !== null &&
          voucher.expiresAt.getTime() <= Date.now())
      )
        throw new OrderConflictError(
          "The reward voucher is unavailable or expired.",
        );
      nextRevision(voucher.revision);
    }
    const stocks = await lockStock(client, lines, intent.locationKey);
    for (const line of lines) {
      const stock = stocks.find((row) => row.variant_key === line.variantKey)!;
      if (
        stock.on_hand - stock.held - stock.committed - stock.unavailable <
        line.quantity
      )
        throw new OrderConflictError(
          "The requested quantity is not available.",
        );
    }
    const row = (
      await client.query<OrderRow>(
        `INSERT INTO orders (
           order_key,request_hash,location_key,
           subtotal_minor,discount_minor,tax_minor,total_minor,
           checkout_expires_at,buyer_hash,buyer_access_expires_at,
           customer_id,applied_promotion_key,applied_voucher_id,applied_referral_code
         )
         VALUES ($1,$2,$3,$4,$5,0,$6,clock_timestamp() + interval '1 hour',$7,
           CASE WHEN $7::text IS NULL THEN NULL ELSE CURRENT_TIMESTAMP + interval '720 hours' END,
           $8,$9,$10,$11)
         RETURNING *`,
        [
          intent.operationId,
          hash,
          intent.locationKey,
          subtotal,
          discount,
          total,
          buyerHash ?? null,
          customerId,
          appliedPromotionKey,
          appliedVoucherId,
          appliedReferralCode,
        ],
      )
    ).rows[0]!;
    if (appliedVoucherId) {
      const voucherUpdate = await client.query(
        `UPDATE reward_vouchers
         SET state='reserved',
             reserved_order_key=$2,
             revision=revision+1,
             updated_at=CURRENT_TIMESTAMP
         WHERE voucher_id=$1
           AND state='active'
           AND reserved_order_key IS NULL
           AND redeemed_order_key IS NULL`,
        [appliedVoucherId, row.order_key],
      );
      if (voucherUpdate.rowCount !== 1)
        throw new OrderConflictError(
          "The reward voucher is no longer available.",
        );
    }
    for (const line of lines) {
      await client.query(
        `INSERT INTO order_lines (order_key,variant_key,quantity,price_minor,title,label,tax_behavior)
         VALUES ($1,$2,$3,$4,$5,$6,(
           SELECT COALESCE(p.tax_behavior,'exclusive') FROM product_variants v
           JOIN products p ON p.product_key=v.product_key WHERE v.variant_key=$2
         ))`,
        [
          row.order_key,
          line.variantKey,
          line.quantity,
          line.priceMinor,
          line.title,
          line.label,
        ],
      );
      await client.query(
        "UPDATE inventory_levels SET held=held+$3,revision=revision+1 WHERE variant_key=$1 AND location_key=$2",
        [line.variantKey, intent.locationKey, line.quantity],
      );
    }
    return reservation(client, row);
  });
}

export async function attachCheckoutSession(
  pool: Pool,
  orderId: string,
  sessionId: string,
  expiresAt: string,
): Promise<CheckoutReservation> {
  return associateCheckoutSession(pool, orderId, sessionId, expiresAt, false);
}

export async function recoverCheckoutSession(
  pool: Pool,
  orderId: string,
  sessionId: string,
  expiresAt: string,
): Promise<CheckoutReservation> {
  return associateCheckoutSession(pool, orderId, sessionId, expiresAt, true);
}

async function associateCheckoutSession(
  pool: Pool,
  orderId: string,
  sessionId: string,
  expiresAt: string,
  verifiedRecovery: boolean,
): Promise<CheckoutReservation> {
  const id = uuid(orderId);
  const session = providerId(sessionId);
  const expiry = expiryDate(expiresAt);
  return transaction(pool, async (client) => {
    await lockIdentity(client, `session:${session}`);
    const row = await requireOrder(client, id);
    if (
      !row.checkout_expires_at ||
      row.checkout_expires_at.getTime() !== expiry.getTime()
    )
      throw new OrderConflictError(
        "The original checkout expiry cannot be changed.",
      );
    if (row.checkout_session_id) {
      if (row.checkout_session_id !== session)
        throw new OrderConflictError(
          "The order already has a different checkout session.",
        );
      return reservation(client, row);
    }
    if (
      (row.state !== "creating" && row.state !== "reconciliation_required") ||
      (!verifiedRecovery && row.checkout_expires_at.getTime() <= Date.now())
    )
      throw new OrderConflictError(
        "The reservation cannot attach a new checkout session.",
      );
    const existing = await client.query(
      "SELECT order_key FROM orders WHERE checkout_session_id=$1",
      [session],
    );
    if (existing.rowCount)
      throw new OrderConflictError(
        "The checkout session is already associated with an order.",
      );
    nextRevision(row.revision);
    const updated = (
      await client.query<OrderRow>(
        `UPDATE orders SET checkout_session_id=$2,state=CASE WHEN state='creating' THEN 'open' ELSE state END,
       revision=revision+1,updated_at=CURRENT_TIMESTAMP WHERE order_key=$1 RETURNING *`,
        [id, session],
      )
    ).rows[0]!;
    return reservation(client, updated);
  });
}
export async function getCheckoutReservation(
  pool: Pool,
  orderId: string,
): Promise<CheckoutReservation | null> {
  const id = uuid(orderId);
  return transaction(
    pool,
    async (client) => {
      const row = await findOrder(client, id);
      return row ? reservation(client, row) : null;
    },
    true,
  );
}
export async function applyCheckoutPayment(
  pool: Pool,
  input: CheckoutPayment,
  hooks?:
    | OrderPaidHook<PoolClient>
    | Pick<OrderSettlementHooks<PoolClient>, "onOrderPaid">,
  meta?: { customerEmail?: string | null },
): Promise<CheckoutSettlement> {
  const receipt = validatePayment(input);
  const onOrderPaid = typeof hooks === "function" ? hooks : hooks?.onOrderPaid;
  return processEvent(
    pool,
    receipt,
    "checkout.session.completed",
    async (client, row) => {
      const taxMinor = receipt.taxMinor ?? 0;
      const exclusiveTaxMinor = receipt.exclusiveTaxMinor ?? taxMinor;
      const expectedTotal =
        row.subtotal_minor - row.discount_minor + exclusiveTaxMinor;
      if (
        row.checkout_session_id !== receipt.sessionId ||
        row.currency !== receipt.currency ||
        (row.payment_intent_id !== null &&
          row.payment_intent_id !== receipt.paymentIntentId) ||
        (receipt.subtotalMinor !== undefined &&
          receipt.subtotalMinor !== row.subtotal_minor) ||
        (receipt.discountMinor !== undefined &&
          receipt.discountMinor !== row.discount_minor) ||
        exclusiveTaxMinor > taxMinor ||
        taxMinor > expectedTotal ||
        expectedTotal < MIN_TEST_TOTAL_MINOR ||
        expectedTotal > MAX_TEST_TOTAL_MINOR ||
        receipt.totalMinor !== expectedTotal
      ) {
        await quarantine(
          client,
          row,
          "Payment association does not match the reserved checkout.",
        );
        return "reconciliation_required";
      }
      if (
        row.state === "paid" ||
        row.state === "picked_up" ||
        row.state === "partially_refunded" ||
        row.state === "refunded" ||
        row.state === "cancelled"
      ) {
        if (
          row.total_minor !== receipt.totalMinor ||
          row.tax_minor !== taxMinor
        ) {
          await quarantine(
            client,
            row,
            "Payment totals do not match the settled order.",
          );
          return "reconciliation_required";
        }
        return "already_processed";
      }
      if (await wasReleased(client, row)) {
        await quarantine(
          client,
          row,
          "Payment was reported after the checkout allocation was released.",
        );
        return "reconciliation_required";
      }
      if (
        !["creating", "open", "reconciliation_required"].includes(row.state)
      ) {
        await quarantine(
          client,
          row,
          "Payment cannot be applied to the current order state.",
        );
        return "reconciliation_required";
      }
      const lines = await orderLines(client, row.order_key);
      const stocks = await settlementStock(client, row, lines);
      if (
        !stocks ||
        lines.some((line) => {
          const stock = stocks.find(
            (balance) => balance.variant_key === line.variantKey,
          )!;
          return (
            stock.held < line.quantity ||
            stock.committed + line.quantity > MAX_INTEGER
          );
        })
      ) {
        await quarantine(
          client,
          row,
          "The checkout allocation needs inventory reconciliation.",
        );
        return "reconciliation_required";
      }
      if (row.applied_voucher_id) {
        const voucherRow = (
          await client.query<{
            voucher_id: string;
            state: string;
            reserved_order_key: string | null;
            revision: number;
          }>(
            "SELECT voucher_id,state,reserved_order_key,revision FROM reward_vouchers WHERE voucher_id=$1 FOR UPDATE",
            [row.applied_voucher_id],
          )
        ).rows[0];
        if (
          !voucherRow ||
          voucherRow.state !== "reserved" ||
          voucherRow.reserved_order_key !== row.order_key ||
          voucherRow.revision >= MAX_INTEGER
        ) {
          await quarantine(
            client,
            row,
            "The reserved reward voucher needs reconciliation.",
          );
          return "reconciliation_required";
        }
      }
      nextRevision(row.revision);
      for (const line of lines) {
        await client.query(
          `UPDATE inventory_levels SET held=held-$3,committed=committed+$3,revision=revision+1
         WHERE variant_key=$1 AND location_key=$2`,
          [line.variantKey, row.location_key, line.quantity],
        );
      }
      await client.query(
        `UPDATE orders
         SET state='paid',
             payment_intent_id=$2,
             tax_minor=$3,
             total_minor=$4,
             customer_email_hash=COALESCE($5,customer_email_hash),
             receipt_reference=COALESCE($6,receipt_reference),
             paid_at=CURRENT_TIMESTAMP,
             reconciliation_reason=NULL,
             revision=revision+1,
             updated_at=CURRENT_TIMESTAMP
         WHERE order_key=$1`,
        [
          row.order_key,
          receipt.paymentIntentId,
          taxMinor,
          receipt.totalMinor,
          receipt.customerEmailHash ?? null,
          receipt.receiptReference ?? null,
        ],
      );
      if (row.applied_voucher_id) {
        await client.query(
          `UPDATE reward_vouchers
           SET state='redeemed',
               redeemed_order_key=$2,
               revision=revision+1,
               updated_at=CURRENT_TIMESTAMP
           WHERE voucher_id=$1
             AND state='reserved'
             AND reserved_order_key=$2`,
          [row.applied_voucher_id, row.order_key],
        );
      }
      if (row.applied_promotion_key) {
        await client.query(
          `UPDATE promotions
           SET redemption_count=redemption_count+1,
               revision=revision+1,
               updated_at=CURRENT_TIMESTAMP
           WHERE promo_key=$1
             AND (max_redemptions IS NULL OR redemption_count < max_redemptions)`,
          [row.applied_promotion_key],
        );
      }
      if (onOrderPaid) {
        await onOrderPaid(client, row.order_key, receipt.totalMinor, meta);
      }
      return "paid";
    },
  );
}
export async function releaseExpiredCheckout(
  pool: Pool,
  input: CheckoutExpiry,
): Promise<CheckoutSettlement> {
  const receipt = validateExpiry(input);
  return processEvent(
    pool,
    receipt,
    "checkout.session.expired",
    async (client, row) => {
      if (row.checkout_session_id !== receipt.sessionId) {
        await quarantine(
          client,
          row,
          "Expiry association does not match the reserved checkout.",
        );
        return "reconciliation_required";
      }
      if (
        row.state === "paid" ||
        row.state === "picked_up" ||
        row.state === "partially_refunded" ||
        row.state === "refunded" ||
        (await wasReleased(client, row))
      )
        return "already_processed";
      if (
        !["creating", "open", "reconciliation_required"].includes(row.state)
      ) {
        await quarantine(
          client,
          row,
          "Expiry cannot be applied to the current order state.",
        );
        return "reconciliation_required";
      }
      const lines = await orderLines(client, row.order_key);
      const stocks = await settlementStock(client, row, lines);
      if (
        !stocks ||
        lines.some(
          (line) =>
            stocks.find((balance) => balance.variant_key === line.variantKey)!
              .held < line.quantity,
        )
      ) {
        await quarantine(
          client,
          row,
          "The checkout allocation needs inventory reconciliation.",
        );
        return "reconciliation_required";
      }
      nextRevision(row.revision);
      for (const line of lines) {
        await client.query(
          "UPDATE inventory_levels SET held=held-$3,revision=revision+1 WHERE variant_key=$1 AND location_key=$2",
          [line.variantKey, row.location_key, line.quantity],
        );
      }
      await client.query(
        `UPDATE orders SET state='expired',reconciliation_reason=NULL,revision=revision+1,
       updated_at=CURRENT_TIMESTAMP WHERE order_key=$1`,
        [row.order_key],
      );
      if (row.applied_voucher_id) {
        await client.query(
          `UPDATE reward_vouchers
           SET state='active',
               reserved_order_key=NULL,
               revision=revision+1,
               updated_at=CURRENT_TIMESTAMP
           WHERE voucher_id=$1
             AND state='reserved'
             AND reserved_order_key=$2`,
          [row.applied_voucher_id, row.order_key],
        );
      }
      return "expired";
    },
  );
}

export async function createFreeBarRedemptionOrder(
  pool: Pool,
  input: {
    operationId: string;
    variantKey: string;
    voucherCode: string;
    locationKey: string;
    buyerHash?: string | undefined;
  },
): Promise<{ order: AdminOrder; replayed: boolean }> {
  const intent = validateFreeBarRedemption(input);
  const hash = requestHash({
    action: "free_bar_redemption",
    locationKey: intent.locationKey,
    variantKey: intent.variantKey,
    voucherCode: intent.voucherCode,
  });
  return transaction(pool, async (client) => {
    await lockIdentity(client, intent.operationId);
    const old = await findOrder(client, intent.operationId, true);
    if (old) {
      if (
        old.buyer_hash &&
        (old.buyer_hash !== intent.buyerHash ||
          !old.buyer_access_expires_at ||
          old.buyer_access_expires_at.getTime() <= Date.now())
      )
        throw new OrderConflictError(
          "This redemption requires its original authorized browser.",
        );
      if (old.request_hash !== hash)
        throw new OrderConflictError(
          "This operation ID was used for a different order.",
        );
      return { order: await adminOrder(client, old), replayed: true };
    }

    const settings = await client.query(
      "SELECT purchases_enabled FROM storefront_settings WHERE id=1 FOR SHARE",
    );
    if (settings.rows[0]?.purchases_enabled !== true)
      throw new StoreClosedError();

    const productRow = (
      await client.query<{
        product_key: string;
        title: string;
        category: string;
        published: boolean;
        kind: string;
        archived: boolean;
      }>(
        `SELECT p.product_key,p.title,p.category,p.published,p.kind,p.archived
         FROM products p
         WHERE p.product_key = (SELECT product_key FROM product_variants WHERE variant_key=$1)
         FOR UPDATE`,
        [intent.variantKey],
      )
    ).rows[0];
    const variantRow = (
      await client.query<{
        variant_key: string;
        product_key: string;
        label: string;
        price_minor: number | null;
        active: boolean;
        currency: string;
      }>(
        `SELECT variant_key,product_key,label,price_minor,active,currency
         FROM product_variants
         WHERE variant_key=$1
         FOR UPDATE`,
        [intent.variantKey],
      )
    ).rows[0];
    const location = (
      await client.query<{ active: boolean; pickup_enabled: boolean }>(
        "SELECT active,pickup_enabled FROM inventory_locations WHERE location_key=$1 FOR UPDATE",
        [intent.locationKey],
      )
    ).rows[0];
    if (
      !location?.active ||
      !location.pickup_enabled ||
      !productRow ||
      !variantRow ||
      !variantRow.active ||
      variantRow.currency !== "USD" ||
      !variantRow.price_minor ||
      variantRow.price_minor < 1 ||
      !productRow.published ||
      productRow.kind !== "active" ||
      productRow.archived ||
      productRow.category !== "soap"
    )
      throw new OrderConflictError(
        "The selected item is not eligible for free bar redemption.",
      );

    const voucher = (
      await client.query<{
        voucher_id: string;
        customer_id: string;
        kind: string;
        max_value_minor: number | null;
        state: string;
        reserved_order_key: string | null;
        redeemed_order_key: string | null;
        expires_at: Date | null;
        revision: number;
      }>(
        `SELECT voucher_id,customer_id,kind,max_value_minor,state,
                reserved_order_key,redeemed_order_key,expires_at,revision
         FROM reward_vouchers
         WHERE code=$1
         FOR UPDATE`,
        [intent.voucherCode],
      )
    ).rows[0];
    if (
      !voucher ||
      voucher.kind !== "free_bar" ||
      voucher.state !== "active" ||
      voucher.reserved_order_key !== null ||
      voucher.redeemed_order_key !== null ||
      (voucher.expires_at !== null &&
        voucher.expires_at.getTime() <= Date.now()) ||
      voucher.max_value_minor === null ||
      variantRow.price_minor > voucher.max_value_minor
    )
      throw new OrderConflictError(
        "The reward voucher is unavailable, expired, or does not cover this bar.",
      );
    nextRevision(voucher.revision);

    const line: AdminOrderLine = {
      variantKey: variantRow.variant_key,
      quantity: 1,
      priceMinor: variantRow.price_minor,
      title: productRow.title,
      label: variantRow.label,
    };
    const stocks = await lockStock(client, [line], intent.locationKey);
    const stock = stocks[0]!;
    if (
      stock.on_hand - stock.held - stock.committed - stock.unavailable < 1 ||
      stock.committed + 1 > MAX_INTEGER
    )
      throw new OrderConflictError(
        "The requested item is currently out of stock.",
      );

    await client.query(
      `UPDATE inventory_levels
       SET committed=committed+1,revision=revision+1
       WHERE variant_key=$1 AND location_key=$2`,
      [line.variantKey, intent.locationKey],
    );
    const orderRow = (
      await client.query<OrderRow>(
        `INSERT INTO orders (
           order_key,request_hash,location_key,state,
           subtotal_minor,discount_minor,tax_minor,total_minor,
           payment_channel,paid_at,
           applied_voucher_id,customer_id,
           buyer_hash,buyer_access_expires_at
         )
         VALUES (
           $1,$2,$3,'paid',
           $4,$4,0,0,
           'reward_voucher',CURRENT_TIMESTAMP,
           $5,$6,
           $7,
           CASE WHEN $7::text IS NULL THEN NULL ELSE CURRENT_TIMESTAMP + interval '720 hours' END
         )
         RETURNING *`,
        [
          intent.operationId,
          hash,
          intent.locationKey,
          line.priceMinor,
          voucher.voucher_id,
          voucher.customer_id,
          intent.buyerHash ?? null,
        ],
      )
    ).rows[0]!;
    await client.query(
      "INSERT INTO order_lines (order_key,variant_key,quantity,price_minor,title,label) VALUES ($1,$2,1,$3,$4,$5)",
      [
        orderRow.order_key,
        line.variantKey,
        line.priceMinor,
        line.title,
        line.label,
      ],
    );
    const voucherUpdate = await client.query(
      `UPDATE reward_vouchers
       SET state='redeemed',
           redeemed_order_key=$2,
           revision=revision+1,
           updated_at=CURRENT_TIMESTAMP
       WHERE voucher_id=$1
         AND state='active'
         AND reserved_order_key IS NULL
         AND redeemed_order_key IS NULL`,
      [voucher.voucher_id, orderRow.order_key],
    );
    if (voucherUpdate.rowCount !== 1)
      throw new OrderConflictError(
        "The reward voucher is no longer available.",
      );
    return { order: await adminOrder(client, orderRow), replayed: false };
  });
}

async function wasReleased(
  client: PoolClient,
  row: OrderRow,
): Promise<boolean> {
  // Reconciliation can change an expired order's display state. The immutable
  // release receipt, not that display state or a local timer, proves release.
  return (
    row.state === "expired" ||
    Boolean(
      (
        await client.query(
          "SELECT 1 FROM payment_events WHERE order_key=$1 AND result='expired' LIMIT 1",
          [row.order_key],
        )
      ).rowCount,
    )
  );
}

async function settlementStock(
  client: PoolClient,
  row: OrderRow,
  lines: AdminOrderLine[],
): Promise<StockRow[] | null> {
  if (!lines.length || lines.length > 20) return null;
  try {
    return await lockStock(client, lines, row.location_key);
  } catch (error) {
    if (error instanceof OrderConflictError) return null;
    throw error;
  }
}

async function processEvent(
  pool: Pool,
  receipt: CheckoutExpiry,
  type: string,
  settle: (client: PoolClient, row: OrderRow) => Promise<CheckoutSettlement>,
): Promise<CheckoutSettlement> {
  const hash = requestHash({ type, ...receipt });
  return transaction(pool, async (client) => {
    await lockIdentity(client, `event:${receipt.eventId}`);
    const previous = (
      await client.query<{
        event_type: string;
        order_key: string;
        request_hash: string;
        result: CheckoutSettlement;
      }>(
        "SELECT event_type,order_key,request_hash,result FROM payment_events WHERE event_key=$1",
        [receipt.eventId],
      )
    ).rows[0];
    if (previous) {
      if (
        previous.event_type !== type ||
        previous.order_key !== receipt.orderId ||
        previous.request_hash !== hash
      )
        throw new OrderConflictError(
          "The event identity was already used for a different receipt.",
        );
      return previous.result === "reconciliation_required"
        ? "reconciliation_required"
        : "already_processed";
    }
    const row = await requireOrder(client, receipt.orderId);
    const result = await settle(client, row);
    await client.query(
      "INSERT INTO payment_events (event_key,event_type,order_key,request_hash,result) VALUES ($1,$2,$3,$4,$5)",
      [receipt.eventId, type, receipt.orderId, hash, result],
    );
    return result;
  });
}
export async function markCheckoutReconciliation(
  pool: Pool,
  orderId: string,
  reason: string,
): Promise<void> {
  const id = uuid(orderId);
  const safeReason = reconciliationReason(reason);
  await transaction(pool, async (client) => {
    await quarantine(client, await requireOrder(client, id), safeReason);
  });
}
export async function listPendingCheckoutReservations(
  pool: Pool,
  limit: number,
): Promise<CheckoutReservation[]> {
  const bounded = positiveInteger(limit, 100);
  return transaction(pool, async (client) => {
    const rows = (
      await client.query<OrderRow>(
        `SELECT * FROM orders WHERE state IN ('creating','open','reconciliation_required')
       ORDER BY updated_at,order_key LIMIT $1 FOR UPDATE SKIP LOCKED`,
        [bounded],
      )
    ).rows;
    // Rotate every selected batch, including open/unknown sessions, without changing holds.
    if (rows.length)
      await client.query(
        "UPDATE orders SET updated_at=clock_timestamp() WHERE order_key=ANY($1::uuid[])",
        [rows.map((row) => row.order_key)],
      );
    const reservations: CheckoutReservation[] = [];
    for (const row of rows) reservations.push(await reservation(client, row));
    return reservations;
  });
}
interface SummaryExtras extends QueryResultRow {
  location_name: string;
  pickup_site_key: string | null;
  pickup_site_label: string | null;
  pickup_starts_at: Date | null;
  pickup_ends_at: Date | null;
  pickup_timezone: string | null;
  pickup_status: "scheduled" | "needs_review" | null;
  promo_kind: string | null;
  promo_title: string | null;
  promo_bundle_qty: number | null;
  promo_bundle_price_minor: number | null;
  voucher_kind: "free_bar" | "percent_off" | null;
  voucher_source: string | null;
}

const PICKUP_COLUMNS = `pb.site_key AS pickup_site_key,pb.site_label AS pickup_site_label,
       pb.starts_at AS pickup_starts_at,pb.ends_at AS pickup_ends_at,
       pb.timezone AS pickup_timezone,pb.status AS pickup_status`;

const DISCOUNT_COLUMNS = `pr.kind AS promo_kind,pr.title AS promo_title,
       pr.bundle_qty AS promo_bundle_qty,pr.bundle_price_minor AS promo_bundle_price_minor,
       rv.kind AS voucher_kind,rv.source AS voucher_source`;

const VOUCHER_SOURCE_LABELS: Record<string, string> = {
  referral_reward: "Referral reward",
  loyalty_500: "Loyalty reward",
  feedback_promo: "Feedback reward",
  admin_comp: "Complimentary reward",
};

function money(minor: number): string {
  return `$${(minor / 100).toFixed(minor % 100 === 0 ? 0 : 2)}`;
}

// Labels only: promotion codes and voucher codes are never exposed.
function discountReason(row: OrderRow, extras: SummaryExtras): string | null {
  if (row.discount_minor <= 0) return null;
  if (extras.promo_kind === "bundle_fixed_price")
    return `${extras.promo_bundle_qty}-for-${money(extras.promo_bundle_price_minor!)} bundle`;
  if (extras.promo_title) return extras.promo_title;
  if (extras.voucher_source === "referral_reward") return "Referral reward";
  if (extras.voucher_kind === "free_bar") return "Free bar";
  if (extras.voucher_source)
    return VOUCHER_SOURCE_LABELS[extras.voucher_source] ?? "Reward voucher";
  if (row.applied_referral_code) return "Referral discount";
  return "Discount";
}

function toPickup(row: SummaryExtras): AdminOrderPickup | null {
  if (!row.pickup_site_key) return null;
  return {
    siteKey: row.pickup_site_key,
    siteLabel: row.pickup_site_label!,
    startsAt: row.pickup_starts_at!.toISOString(),
    endsAt: row.pickup_ends_at!.toISOString(),
    timezone: row.pickup_timezone!,
    status: row.pickup_status!,
  };
}

function orderWhere(filters: OrderFilters, includeState = true) {
  const values: unknown[] = [];
  const parts: string[] = [];
  const bind = (value: unknown) => `$${values.push(value)}`;
  if (includeState && filters.state === "attention")
    parts.push(`(${ORDER_ATTENTION_SQL})`);
  else if (includeState && filters.state)
    parts.push(`state=${bind(filters.state)}::text`);
  if (filters.locationKey)
    parts.push(`location_key=${bind(filters.locationKey)}::text`);
  if (filters.idRange)
    parts.push(
      `order_key BETWEEN ${bind(filters.idRange.from)}::uuid AND ${bind(filters.idRange.to)}::uuid`,
    );
  if (filters.from || filters.to) {
    const zone = bind(STORE_TIME_ZONE);
    if (filters.from)
      parts.push(
        `created_at >= (${bind(filters.from)}::date)::timestamp AT TIME ZONE ${zone}::text`,
      );
    if (filters.to)
      parts.push(
        `created_at < ((${bind(filters.to)}::date + 1)::timestamp AT TIME ZONE ${zone}::text)`,
      );
  }
  return {
    sql: parts.length ? `WHERE ${parts.join(" AND ")}` : "",
    values,
  };
}

export async function listAdminOrders(
  pool: Pool,
  query?: unknown,
): Promise<{ orders: AdminOrderSummary[]; total: number }> {
  const params = orderQuery(query);
  return transaction(
    pool,
    async (client) => {
      const where = orderWhere(params);
      const total = (
        await client.query<{ total: number }>(
          `SELECT count(*)::int AS total FROM orders ${where.sql}`,
          where.values,
        )
      ).rows[0]!.total;
      const n = where.values.length;
      const rows = (
        await client.query<OrderRow & SummaryExtras>(
          `SELECT o.*,l.name AS location_name,${PICKUP_COLUMNS},${DISCOUNT_COLUMNS}
           FROM (SELECT * FROM orders ${where.sql}
                 ORDER BY created_at DESC,order_key DESC LIMIT $${n + 1} OFFSET $${n + 2}) o
           JOIN inventory_locations l ON l.location_key=o.location_key
           LEFT JOIN pickup_bookings pb ON pb.order_key=o.order_key
           LEFT JOIN promotions pr ON pr.promo_key=o.applied_promotion_key
           LEFT JOIN reward_vouchers rv ON rv.voucher_id=o.applied_voucher_id
           ORDER BY o.created_at DESC,o.order_key DESC`,
          [...where.values, params.limit, params.offset],
        )
      ).rows;
      const lines = new Map<string, AdminOrderLine[]>();
      if (rows.length) {
        const lineRows = (
          await client.query<LineRow & { order_key: string }>(
            `SELECT ol.order_key,ol.variant_key,ol.quantity,ol.price_minor,ol.title,ol.label,v.product_key
             FROM order_lines ol JOIN product_variants v ON v.variant_key=ol.variant_key
             WHERE ol.order_key=ANY($1::uuid[]) ORDER BY ol.order_key,ol.variant_key COLLATE "C"`,
            [rows.map((row) => row.order_key)],
          )
        ).rows;
        for (const line of lineRows) {
          const list = lines.get(line.order_key) ?? [];
          list.push(toLine(line));
          lines.set(line.order_key, list);
        }
      }
      return {
        orders: rows.map((row) => ({
          ...toAdminOrder(row, lines.get(row.order_key) ?? []),
          locationName: row.location_name,
          pickup: toPickup(row),
          discountReason: discountReason(row, row),
        })),
        total,
      };
    },
    true,
  );
}

export async function countOrdersByState(
  pool: Pick<Pool, "query">,
  query?: unknown,
): Promise<AdminOrderCounts> {
  // A state in `query` is ignored: counts are per state for the other filters.
  const where = orderWhere(orderFilters(query), false);
  const rows = (
    await pool.query<{
      state: AdminOrderState;
      total: number;
      attention: number;
    }>(
      `SELECT state,count(*)::int AS total,
              (count(*) FILTER (WHERE ${ORDER_ATTENTION_SQL}))::int AS attention
       FROM orders ${where.sql} GROUP BY state`,
      where.values,
    )
  ).rows;
  const byState = Object.fromEntries(
    ADMIN_ORDER_STATES.map((state) => [state, 0]),
  ) as Record<AdminOrderState, number>;
  let total = 0;
  let attention = 0;
  for (const row of rows) {
    byState[row.state] = Number(row.total);
    total += Number(row.total);
    attention += Number(row.attention);
  }
  return { total, attention, byState };
}

const MAX_ORDER_EVENTS = 100;

function eventActor(actorKey: string): string {
  return /^(system|scheduler|reconcil)/i.test(actorKey) ? "System" : "Staff";
}

const DISPUTE_EVENT_LABELS: Record<string, string> = {
  "charge.dispute.created": "Dispute opened",
  "charge.dispute.updated": "Dispute updated",
  "charge.dispute.closed": "Dispute closed",
};

async function orderEvents(
  client: PoolClient,
  row: OrderRow,
  pickup: AdminOrderPickup | null,
  bookingRow: { created_at: Date; updated_at: Date; revision: number } | null,
): Promise<AdminOrderEvent[]> {
  const events: AdminOrderEvent[] = [
    {
      at: row.created_at.toISOString(),
      kind: "created",
      label: "Order placed",
      actor: null,
    },
  ];
  if (row.paid_at)
    events.push({
      at: row.paid_at.toISOString(),
      kind: "paid",
      label:
        row.payment_channel === "reward_voucher"
          ? "Reward voucher redeemed"
          : "Payment received",
      actor: null,
    });
  if (pickup && bookingRow) {
    events.push({
      at: bookingRow.created_at.toISOString(),
      kind: "pickup_scheduled",
      label: "Pickup scheduled",
      actor: null,
      detail: pickup.siteLabel,
    });
    if (bookingRow.revision > 1)
      events.push({
        at: bookingRow.updated_at.toISOString(),
        kind: "pickup_rescheduled",
        label: "Pickup rescheduled",
        actor: null,
        detail: pickup.siteLabel,
      });
  }
  const operations = (
    await client.query<{
      action: string;
      actor_key: string;
      created_at: Date;
      resolution: string | null;
      reason: string | null;
    }>(
      `SELECT action,actor_key,created_at,result->>'resolution' AS resolution,
              after_data->>'reason' AS reason
       FROM admin_operations
       WHERE resource_key=$1 AND action IN ('pickup','order_release','revoke_pickup_access')
       ORDER BY created_at,operation_id LIMIT ${MAX_ORDER_EVENTS}`,
      [row.order_key],
    )
  ).rows;
  let pickedUpActor: string | null = null;
  for (const operation of operations) {
    const actor = eventActor(operation.actor_key);
    if (operation.action === "pickup") pickedUpActor = actor;
    else if (operation.action === "revoke_pickup_access")
      events.push({
        at: operation.created_at.toISOString(),
        kind: "pickup_access_revoked",
        label: "Customer pickup link revoked",
        actor,
      });
    else
      events.push({
        at: operation.created_at.toISOString(),
        kind: "release",
        label:
          operation.resolution === "write_off"
            ? "Stock written off"
            : "Stock released to sellable",
        actor,
        ...(operation.reason ? { detail: operation.reason.slice(0, 200) } : {}),
      });
  }
  if (row.picked_up_at)
    events.push({
      at: row.picked_up_at.toISOString(),
      kind: "picked_up",
      label: "Picked up",
      actor: pickedUpActor,
    });
  const payments = (
    await client.query<{
      event_type: string;
      result: string;
      created_at: Date;
    }>(
      `SELECT event_type,result,created_at FROM payment_events
       WHERE order_key=$1 ORDER BY created_at,event_key LIMIT ${MAX_ORDER_EVENTS}`,
      [row.order_key],
    )
  ).rows;
  let lastReconciliation: AdminOrderEvent | null = null;
  for (const payment of payments) {
    const at = payment.created_at.toISOString();
    if (payment.result === "reconciliation_required") {
      lastReconciliation = {
        at,
        kind: "reconciliation",
        label: "Flagged for reconciliation",
        actor: null,
      };
      events.push(lastReconciliation);
    } else if (
      payment.event_type === "checkout.session.expired" &&
      payment.result === "expired"
    )
      events.push({
        at,
        kind: "expired",
        label: "Checkout expired",
        actor: null,
      });
    else if (payment.event_type === "charge.refunded") {
      if (payment.result === "refunded")
        events.push({
          at,
          kind: "refund",
          label: "Refunded in full",
          actor: null,
        });
      else if (payment.result === "partially_refunded")
        events.push({
          at,
          kind: "refund",
          label: "Partially refunded",
          actor: null,
        });
    } else if (
      payment.result === "dispute_updated" &&
      DISPUTE_EVENT_LABELS[payment.event_type]
    )
      events.push({
        at,
        kind: "dispute",
        label: DISPUTE_EVENT_LABELS[payment.event_type]!,
        actor: null,
      });
  }
  if (row.reconciliation_reason) {
    const detail = row.reconciliation_reason.slice(0, 300);
    if (lastReconciliation) lastReconciliation.detail = detail;
    else
      events.push({
        at: (row["updated_at"] as Date).toISOString(),
        kind: "reconciliation",
        label: "Flagged for reconciliation",
        actor: null,
        detail,
      });
  }
  return events
    .map((event, index) => ({ event, index }))
    .sort(
      (a, b) =>
        Date.parse(a.event.at) - Date.parse(b.event.at) || a.index - b.index,
    )
    .map(({ event }) => event)
    .slice(-MAX_ORDER_EVENTS);
}

export async function getAdminOrder(
  pool: Pool,
  orderId: string,
): Promise<AdminOrderDetail | null> {
  const id = uuid(orderId);
  return transaction(
    pool,
    async (client) => {
      const row = await findOrder(client, id);
      if (!row) return null;
      const extras = (
        await client.query<
          SummaryExtras & {
            booking_created_at: Date | null;
            booking_updated_at: Date | null;
            booking_revision: number | null;
          }
        >(
          `SELECT l.name AS location_name,${PICKUP_COLUMNS},${DISCOUNT_COLUMNS},
                  pb.created_at AS booking_created_at,pb.updated_at AS booking_updated_at,
                  pb.revision AS booking_revision
           FROM inventory_locations l
           LEFT JOIN pickup_bookings pb ON pb.order_key=$1
           LEFT JOIN promotions pr ON pr.promo_key=$3::text
           LEFT JOIN reward_vouchers rv ON rv.voucher_id=$4::uuid
           WHERE l.location_key=$2`,
          [
            id,
            row.location_key,
            row.applied_promotion_key,
            row.applied_voucher_id,
          ],
        )
      ).rows[0]!;
      const pickup = toPickup(extras);
      const base = await adminOrder(client, row);
      return {
        ...base,
        locationName: extras.location_name,
        pickup,
        discountReason: discountReason(row, extras),
        events: await orderEvents(
          client,
          row,
          pickup,
          pickup
            ? {
                created_at: extras.booking_created_at!,
                updated_at: extras.booking_updated_at!,
                revision: extras.booking_revision!,
              }
            : null,
        ),
      };
    },
    true,
  );
}
export async function recordOrderPickup(
  pool: Pool,
  orderId: string,
  input: unknown,
  actorId: string,
  bookingScope?: {
    siteKey: string;
    locationKey: string;
    checkoutSessionId: string;
  },
): Promise<{ order: AdminOrder; replayed: boolean }> {
  const id = uuid(orderId);
  const intent = validatePickup(input, actorId);
  const hash = requestHash({
    action: "pickup",
    orderId: id,
    expectedRevision: intent.expectedRevision,
    actorId: intent.actorId,
    ...(bookingScope ? { bookingScope } : {}),
  });
  return transaction(pool, async (client) => {
    if (bookingScope) await lockPickupScheduling(client);
    await lockIdentity(client, intent.operationId);
    const old = (
      await client.query<{
        action: string;
        actor_key: string;
        resource_key: string;
        request_hash: string;
        result: { order: AdminOrder };
      }>(
        "SELECT action,actor_key,resource_key,request_hash,result FROM admin_operations WHERE operation_id=$1",
        [intent.operationId],
      )
    ).rows[0];
    if (old) {
      if (
        old.action !== "pickup" ||
        old.actor_key !== intent.actorId ||
        old.resource_key !== id ||
        old.request_hash !== hash
      )
        throw new OrderConflictError(
          "This operation ID was already used for a different admin operation.",
        );
      return { order: old.result.order, replayed: true };
    }
    const row = await requireOrder(client, id);
    if (bookingScope) {
      const booking = await client.query(
        "SELECT 1 FROM pickup_bookings WHERE order_key=$1 AND site_key=$2 AND status='scheduled' FOR UPDATE",
        [id, bookingScope.siteKey],
      );
      if (
        row.state !== "paid" ||
        row.location_key !== bookingScope.locationKey ||
        row.checkout_session_id !== bookingScope.checkoutSessionId ||
        booking.rowCount !== 1
      )
        throw new OrderConflictError(
          "The paid rehearsal order no longer has the authorized pickup booking.",
        );
    }
    if (
      row.state !== "paid" &&
      !(row.state === "partially_refunded" && row.picked_up_at === null)
    )
      throw new OrderConflictError(
        "Only a paid or unpicked partially refunded order can be recorded as picked up.",
      );
    if (row.revision !== intent.expectedRevision)
      throw new OrderConflictError(
        "The order revision changed. Review the current order before pickup.",
      );
    nextRevision(row.revision);
    const before = await adminOrder(client, row);
    if (!before.lines.length || before.lines.length > 20)
      throw new OrderConflictError(
        "The order merchandise needs reconciliation.",
      );
    const stocks = await lockStock(client, before.lines, row.location_key);
    for (const line of before.lines) {
      const stock = stocks.find(
        (balance) => balance.variant_key === line.variantKey,
      )!;
      if (stock.committed < line.quantity || stock.on_hand < line.quantity)
        throw new OrderConflictError(
          "The paid inventory allocation needs reconciliation.",
        );
    }
    let movementType:
      "order_pickup" | "loyalty_redemption" | "referral_redemption" =
      "order_pickup";
    let voucherId: string | null = null;
    if (row.payment_channel === "reward_voucher" || row.applied_voucher_id) {
      voucherId = row.applied_voucher_id;
      if (voucherId) {
        const voucherSource = (
          await client.query<{ source: string }>(
            "SELECT source FROM reward_vouchers WHERE voucher_id=$1",
            [voucherId],
          )
        ).rows[0]?.source;
        movementType =
          voucherSource === "referral_reward"
            ? "referral_redemption"
            : "loyalty_redemption";
      } else {
        movementType = "loyalty_redemption";
      }
    }
    const afterStocks = [];
    for (const line of before.lines) {
      const stock = stocks.find(
        (balance) => balance.variant_key === line.variantKey,
      )!;
      await client.query(
        `UPDATE inventory_levels SET committed=committed-$3,on_hand=on_hand-$3,revision=revision+1
         WHERE variant_key=$1 AND location_key=$2`,
        [line.variantKey, row.location_key, line.quantity],
      );
      await client.query(
        `INSERT INTO inventory_movements (operation_id,variant_key,location_key,delta,actor_id,reason,
         before_on_hand,after_on_hand,before_revision,after_revision,movement_type,voucher_id,order_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          pickupMovementId(intent.operationId, line.variantKey),
          line.variantKey,
          row.location_key,
          -line.quantity,
          intent.actorId,
          `Order pickup ${id}; operation ${intent.operationId}`,
          stock.on_hand,
          stock.on_hand - line.quantity,
          stock.revision,
          stock.revision + 1,
          movementType,
          voucherId,
          id,
        ],
      );
      afterStocks.push({
        ...stock,
        committed: stock.committed - line.quantity,
        on_hand: stock.on_hand - line.quantity,
        revision: stock.revision + 1,
      });
    }
    const updated = (
      await client.query<OrderRow>(
        `UPDATE orders SET state='picked_up',picked_up_at=CURRENT_TIMESTAMP,revision=revision+1,
       updated_at=CURRENT_TIMESTAMP WHERE order_key=$1 RETURNING *`,
        [id],
      )
    ).rows[0]!;
    const order = await adminOrder(client, updated);
    await client.query(
      `INSERT INTO admin_operations (operation_id,actor_key,action,resource_key,request_hash,before_data,after_data,result)
       VALUES ($1,$2,'pickup',$3,$4,$5::jsonb,$6::jsonb,$7::jsonb)`,
      [
        intent.operationId,
        intent.actorId,
        id,
        hash,
        JSON.stringify({ order: before, levels: stocks }),
        JSON.stringify({ order, levels: afterStocks }),
        JSON.stringify({ order }),
      ],
    );
    return { order, replayed: false };
  });
}

function pickupMovementId(operationId: string, variantKey: string): string {
  // The legacy movement primary key allows one row per UUID. A deterministic
  // UUIDv8 per pickup line links multi-line receipts without reusing that key.
  const bytes = createHash("sha256")
    .update(JSON.stringify(["pickup", operationId, variantKey]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function releaseMovementId(operationId: string, variantKey: string): string {
  const bytes = createHash("sha256")
    .update(JSON.stringify(["order_release", operationId, variantKey]))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function writeOffMovementReason(
  orderId: string,
  reason: string,
  operationId: string,
): string {
  const prefix = `Order write-off ${orderId}: `;
  const suffix = `; operation ${operationId}`;
  const maxReasonLength = 500 - prefix.length - suffix.length;
  const bounded =
    reason.length <= maxReasonLength
      ? reason
      : reason.slice(0, maxReasonLength).trimEnd();
  return `${prefix}${bounded}${suffix}`;
}

async function findOrderByPaymentIntent(
  client: PoolClient,
  paymentIntentId: string,
): Promise<OrderRow | null> {
  const rows = (
    await client.query<OrderRow>(
      "SELECT * FROM orders WHERE payment_intent_id=$1 ORDER BY order_key FOR UPDATE",
      [paymentIntentId],
    )
  ).rows;
  if (rows.length > 1)
    throw new OrderConflictError(
      "Multiple orders match the same payment intent.",
    );
  return rows[0] ?? null;
}

function isPostPaymentOrder(row: OrderRow): boolean {
  if (
    row.state === "paid" ||
    row.state === "picked_up" ||
    row.state === "partially_refunded" ||
    row.state === "refunded"
  )
    return true;
  if (
    (row.state === "cancelled" || row.state === "reconciliation_required") &&
    (row.paid_at !== null || row.refunded_minor > 0)
  )
    return true;
  return false;
}

export async function applyOrderRefund(
  pool: Pool,
  input: OrderRefundReceipt,
  hooks?:
    | OrderRefundedHook<PoolClient>
    | Pick<OrderSettlementHooks<PoolClient>, "onOrderRefunded">,
): Promise<OrderRefundSettlement> {
  const receipt = validateRefund(input);
  const onOrderRefunded =
    typeof hooks === "function" ? hooks : hooks?.onOrderRefunded;
  const hash = requestHash({ type: "charge.refunded", ...receipt });
  return transaction(pool, async (client) => {
    await lockIdentity(client, `event:${receipt.eventId}`);
    const previous = (
      await client.query<{
        event_type: string;
        order_key: string;
        request_hash: string;
        result: OrderRefundSettlement;
      }>(
        "SELECT event_type,order_key,request_hash,result FROM payment_events WHERE event_key=$1",
        [receipt.eventId],
      )
    ).rows[0];
    if (previous) {
      if (
        previous.event_type !== "charge.refunded" ||
        previous.request_hash !== hash
      )
        throw new OrderConflictError(
          "The event identity was already used for a different receipt.",
        );
      return previous.result === "reconciliation_required"
        ? "reconciliation_required"
        : "already_processed";
    }
    const row = await findOrderByPaymentIntent(client, receipt.paymentIntentId);
    if (!row) return "ignored";
    const recordEvent = async (result: OrderRefundSettlement) => {
      await client.query(
        "INSERT INTO payment_events (event_key,event_type,order_key,request_hash,result) VALUES ($1,$2,$3,$4,$5)",
        [receipt.eventId, "charge.refunded", row.order_key, hash, result],
      );
      return result;
    };
    if (row.currency !== receipt.currency) {
      await quarantine(
        client,
        row,
        "Refund currency does not match the settled order.",
      );
      return recordEvent("reconciliation_required");
    }
    if (!isPostPaymentOrder(row)) {
      await quarantine(
        client,
        row,
        "Refund cannot be applied to an unpaid order.",
      );
      return recordEvent("reconciliation_required");
    }
    if (receipt.refundedMinor > row.total_minor) {
      await quarantine(client, row, "Refund amount exceeds the order total.");
      return recordEvent("reconciliation_required");
    }
    if (receipt.refundedMinor === 0 && row.refunded_minor === 0) {
      return recordEvent("ignored");
    }
    if (receipt.refundedMinor <= row.refunded_minor) {
      return recordEvent("already_processed");
    }
    // D25 invariant: refunds never mutate inventory_levels or inventory_movements.
    const nextRefundedMinor = Math.max(
      row.refunded_minor,
      receipt.refundedMinor,
    );
    const fullRefund = nextRefundedMinor === row.total_minor;
    const nextState: AdminOrderState =
      row.state === "cancelled"
        ? "cancelled"
        : fullRefund
          ? "refunded"
          : "partially_refunded";
    nextRevision(row.revision);
    await client.query(
      `UPDATE orders
       SET refunded_minor=GREATEST(refunded_minor,$2),
           state=$3,
           revision=revision+1,
           updated_at=CURRENT_TIMESTAMP
       WHERE order_key=$1`,
      [row.order_key, receipt.refundedMinor, nextState],
    );
    const result: OrderRefundSettlement = fullRefund
      ? "refunded"
      : "partially_refunded";
    await recordEvent(result);
    if (onOrderRefunded) {
      await onOrderRefunded(
        client,
        row.order_key,
        nextRefundedMinor,
        fullRefund,
      );
    }
    return result;
  });
}

export async function applyOrderDispute(
  pool: Pool,
  input: OrderDisputeReceipt,
): Promise<OrderDisputeSettlement> {
  const receipt = validateDispute(input);
  // The deadline is excluded so a redelivery of an event stored before it was captured still matches.
  const { evidenceDueAt: _due, ...identity } = receipt;
  const hash = requestHash({ type: receipt.eventType, ...identity });
  return transaction(pool, async (client) => {
    await lockIdentity(client, `event:${receipt.eventId}`);
    const previous = (
      await client.query<{
        event_type: string;
        order_key: string;
        request_hash: string;
        result: OrderDisputeSettlement;
      }>(
        "SELECT event_type,order_key,request_hash,result FROM payment_events WHERE event_key=$1",
        [receipt.eventId],
      )
    ).rows[0];
    if (previous) {
      if (
        previous.event_type !== receipt.eventType ||
        previous.request_hash !== hash
      )
        throw new OrderConflictError(
          "The event identity was already used for a different receipt.",
        );
      return previous.result === "reconciliation_required"
        ? "reconciliation_required"
        : "already_processed";
    }
    const row = await findOrderByPaymentIntent(client, receipt.paymentIntentId);
    if (!row) return "ignored";
    const recordEvent = async (result: OrderDisputeSettlement) => {
      await client.query(
        "INSERT INTO payment_events (event_key,event_type,order_key,request_hash,result) VALUES ($1,$2,$3,$4,$5)",
        [receipt.eventId, receipt.eventType, row.order_key, hash, result],
      );
      return result;
    };
    if (!isPostPaymentOrder(row)) {
      await quarantine(
        client,
        row,
        "Dispute cannot be applied to an unpaid order.",
      );
      return recordEvent("reconciliation_required");
    }
    // Guard against stale out-of-order created/updated events after a closed dispute,
    // while allowing a brand-new chargeback escalation (new disputeId + needs_response)
    // after a prior closed inquiry (warning_closed -> won) to alert operators cleanly.
    if (
      row.dispute_state === "lost" &&
      (receipt.eventType === "charge.dispute.created" ||
        receipt.eventType === "charge.dispute.updated")
    ) {
      return recordEvent("already_processed");
    }
    if (
      row.dispute_state === "won" &&
      receipt.eventType === "charge.dispute.updated"
    ) {
      return recordEvent("already_processed");
    }
    if (
      row.dispute_state === "won" &&
      receipt.eventType === "charge.dispute.created" &&
      (!receipt.disputeId || receipt.disputeState !== "needs_response")
    ) {
      return recordEvent("already_processed");
    }
    const closed =
      receipt.disputeState === "won" || receipt.disputeState === "lost";
    const currentDue = row.evidence_due_at ?? null;
    const nextDue = closed
      ? null
      : receipt.evidenceDueAt === undefined
        ? currentDue
        : receipt.evidenceDueAt === null
          ? null
          : new Date(receipt.evidenceDueAt);
    if (
      row.dispute_state === receipt.disputeState &&
      (nextDue?.getTime() ?? null) === (currentDue?.getTime() ?? null)
    ) {
      return recordEvent("already_processed");
    }
    nextRevision(row.revision);
    await client.query(
      `UPDATE orders
       SET dispute_state=$2,
           evidence_due_at=$3,
           revision=revision+1,
           updated_at=CURRENT_TIMESTAMP
       WHERE order_key=$1`,
      [row.order_key, receipt.disputeState, nextDue],
    );
    return recordEvent("dispute_updated");
  });
}

export async function releaseRefundedCommitment(
  pool: Pool,
  orderId: string,
  input: unknown,
  actorId: string,
): Promise<OrderReleaseResult> {
  const id = uuid(orderId);
  const intent = validateOrderRelease(input, actorId);
  const hash = requestHash({
    action: "order_release",
    orderId: id,
    expectedRevision: intent.expectedRevision,
    resolution: intent.resolution,
    reason: intent.reason,
    actorId: intent.actorId,
  });
  return transaction(pool, async (client) => {
    await lockIdentity(client, intent.operationId);
    const old = (
      await client.query<{
        action: string;
        actor_key: string;
        resource_key: string;
        request_hash: string;
        result: { order: AdminOrder; resolution: OrderReleaseResolution };
      }>(
        "SELECT action,actor_key,resource_key,request_hash,result FROM admin_operations WHERE operation_id=$1",
        [intent.operationId],
      )
    ).rows[0];
    if (old) {
      if (
        old.action !== "order_release" ||
        old.actor_key !== intent.actorId ||
        old.resource_key !== id ||
        old.request_hash !== hash
      )
        throw new OrderConflictError(
          "This operation ID was already used for a different admin operation.",
        );
      return {
        order: old.result.order,
        resolution: old.result.resolution,
        replayed: true,
      };
    }
    const row = await requireOrder(client, id);
    if (row.state !== "refunded" && row.state !== "cancelled")
      throw new OrderConflictError(
        "Only a fully refunded or cancelled order can release committed stock.",
      );
    if (row.picked_up_at !== null)
      throw new OrderConflictError(
        "A physically picked-up order cannot release committed stock.",
      );
    const priorRelease = await client.query(
      "SELECT 1 FROM admin_operations WHERE action='order_release' AND resource_key=$1 LIMIT 1",
      [id],
    );
    if (priorRelease.rowCount)
      throw new OrderConflictError(
        "Committed stock for this order has already been released.",
      );
    if (row.revision !== intent.expectedRevision)
      throw new OrderConflictError(
        "The order revision changed. Review the current order before releasing stock.",
      );
    nextRevision(row.revision);
    const before = await adminOrder(client, row);
    if (!before.lines.length || before.lines.length > 20)
      throw new OrderConflictError(
        "The order merchandise needs reconciliation.",
      );
    const stocks = await lockStock(client, before.lines, row.location_key);
    for (const line of before.lines) {
      const stock = stocks.find(
        (balance) => balance.variant_key === line.variantKey,
      )!;
      if (stock.committed < line.quantity)
        throw new OrderConflictError(
          "The committed inventory allocation needs reconciliation.",
        );
      if (intent.resolution === "write_off" && stock.on_hand < line.quantity)
        throw new OrderConflictError(
          "The physical on-hand inventory needs reconciliation.",
        );
    }
    const afterStocks = [];
    for (const line of before.lines) {
      const stock = stocks.find(
        (balance) => balance.variant_key === line.variantKey,
      )!;
      if (intent.resolution === "release_to_sellable") {
        await client.query(
          `UPDATE inventory_levels SET committed=committed-$3,revision=revision+1
           WHERE variant_key=$1 AND location_key=$2`,
          [line.variantKey, row.location_key, line.quantity],
        );
        afterStocks.push({
          ...stock,
          committed: stock.committed - line.quantity,
          revision: stock.revision + 1,
        });
      } else {
        await client.query(
          `UPDATE inventory_levels SET committed=committed-$3,on_hand=on_hand-$3,revision=revision+1
           WHERE variant_key=$1 AND location_key=$2`,
          [line.variantKey, row.location_key, line.quantity],
        );
        await client.query(
          `INSERT INTO inventory_movements (operation_id,variant_key,location_key,delta,actor_id,reason,
           before_on_hand,after_on_hand,before_revision,after_revision,order_key)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            releaseMovementId(intent.operationId, line.variantKey),
            line.variantKey,
            row.location_key,
            -line.quantity,
            intent.actorId,
            writeOffMovementReason(id, intent.reason, intent.operationId),
            stock.on_hand,
            stock.on_hand - line.quantity,
            stock.revision,
            stock.revision + 1,
            id,
          ],
        );
        afterStocks.push({
          ...stock,
          committed: stock.committed - line.quantity,
          on_hand: stock.on_hand - line.quantity,
          revision: stock.revision + 1,
        });
      }
    }
    const updated = (
      await client.query<OrderRow>(
        `UPDATE orders SET state='cancelled',revision=revision+1,
         updated_at=CURRENT_TIMESTAMP WHERE order_key=$1 RETURNING *`,
        [id],
      )
    ).rows[0]!;
    const order = await adminOrder(client, updated);
    await client.query(
      `INSERT INTO admin_operations (operation_id,actor_key,action,resource_key,request_hash,before_data,after_data,result)
       VALUES ($1,$2,'order_release',$3,$4,$5::jsonb,$6::jsonb,$7::jsonb)`,
      [
        intent.operationId,
        intent.actorId,
        id,
        hash,
        JSON.stringify({ order: before, levels: stocks }),
        JSON.stringify({
          order,
          resolution: intent.resolution,
          reason: intent.reason,
          levels: afterStocks,
        }),
        JSON.stringify({ order, resolution: intent.resolution }),
      ],
    );
    return { order, resolution: intent.resolution, replayed: false };
  });
}
