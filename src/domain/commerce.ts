import type {
  AdminOrder,
  AdminOrderLine,
  AdminOrderState,
  OrderDisputeState,
  PaymentChannel,
  StripeTaxBehavior,
} from "./admin.ts";

export interface CheckoutReservationLine extends AdminOrderLine {
  stripeTaxCode?: string | null;
  taxBehavior?: StripeTaxBehavior | null;
}

export interface CheckoutReservation {
  id: string;
  state: AdminOrderState;
  locationKey: string;
  subtotalMinor: number;
  discountMinor: number;
  taxMinor: number;
  refundedMinor: number;
  totalMinor: number;
  paymentChannel: PaymentChannel;
  disputeState: OrderDisputeState | null;
  currency: "USD";
  lines: CheckoutReservationLine[];
  checkoutSessionId: string | null;
  checkoutExpiresAt: string;
  requestHash: string;
  createdAt: string;
}

export interface CheckoutPayment {
  eventId: string;
  orderId: string;
  sessionId: string;
  paymentIntentId: string | null;
  subtotalMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  exclusiveTaxMinor?: number;
  totalMinor: number;
  currency: "USD";
  customerEmailHash?: string | null;
  receiptReference?: string | null;
}

export interface CheckoutExpiry {
  eventId: string;
  orderId: string;
  sessionId: string;
}

export type CheckoutSettlement =
  "paid" | "expired" | "already_processed" | "reconciliation_required";

export interface OrderRefundReceipt {
  eventId: string;
  paymentIntentId: string;
  refundedMinor: number;
  currency: "USD";
}

export type OrderRefundSettlement =
  | "partially_refunded"
  | "refunded"
  | "already_processed"
  | "ignored"
  | "reconciliation_required";

export interface OrderDisputeReceipt {
  eventId: string;
  eventType:
    | "charge.dispute.created"
    | "charge.dispute.updated"
    | "charge.dispute.closed";
  paymentIntentId: string;
  disputeState: OrderDisputeState;
  disputeId?: string;
  /** ISO time Stripe needs evidence by; omitted when the event did not carry it. */
  evidenceDueAt?: string | null;
}

export type OrderDisputeSettlement =
  | "dispute_updated"
  | "already_processed"
  | "ignored"
  | "reconciliation_required";

export type OrderReleaseResolution = "release_to_sellable" | "write_off";

export interface OrderReleaseInput {
  operationId: string;
  expectedRevision: number;
  resolution: OrderReleaseResolution;
  reason: string;
}

export interface OrderReleaseResult {
  order: AdminOrder;
  resolution: OrderReleaseResolution;
  replayed: boolean;
}

export interface OrderPaidHookMeta {
  customerEmail?: string | null;
}

export type OrderPaidHook<TClient = unknown> = (
  client: TClient,
  orderId: string,
  totalMinor: number,
  meta?: OrderPaidHookMeta,
) => Promise<void>;

export type OrderRefundedHook<TClient = unknown> = (
  client: TClient,
  orderId: string,
  refundedMinor: number,
  fullRefund: boolean,
) => Promise<void>;

export interface OrderSettlementHooks<TClient = unknown> {
  onOrderPaid?: OrderPaidHook<TClient>;
  onOrderRefunded?: OrderRefundedHook<TClient>;
}
