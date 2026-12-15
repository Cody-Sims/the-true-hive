import type {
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
