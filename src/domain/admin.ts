import type {
  ProductCategory,
  ProductMerchandising,
  ProductPhoto,
} from "./catalog.ts";

export const TEST_INVENTORY_LOCATION_KEY = "stripe-sandbox-pickup";

// Calendar-day filters and day groupings for the store (pickup sites use this zone).
export const STORE_TIME_ZONE = "America/New_York";

export interface AdminActor {
  uid: string;
  actorId: string;
}

export interface AdminDeletionReceipt {
  type: "product" | "variant";
  key: string;
  productKey: string;
  revision: number;
}

export interface AdminLocation {
  key: string;
  name: string;
  publicLabel: string | null;
  active: boolean;
  pickupEnabled: boolean;
  revision: number;
}

export interface AdminInventoryLevel {
  variantKey: string;
  locationKey: string;
  onHand: number;
  held: number;
  committed: number;
  unavailable: number;
  sellable: number;
  revision: number;
}

export interface AdminVariant {
  key: string;
  sku: string;
  label: string;
  scent?: string | null;
  priceMinor: number | null;
  currency: "USD";
  active: boolean;
  levels: AdminInventoryLevel[];
}

export type StripeTaxBehavior = "exclusive" | "inclusive";

export type PaymentChannel = "stripe" | "reward_voucher";

export type OrderDisputeState =
  "needs_response" | "under_review" | "won" | "lost";

export interface AdminProduct {
  key: string;
  slug: string;
  title: string;
  summary: string;
  details: string[];
  ingredients?: string[];
  category: ProductCategory;
  imageKey: "soap" | "honey" | "candle";
  photo?: ProductPhoto | null;
  kind: "draft" | "concept" | "active";
  status: "draft" | "published" | "archived";
  revision: number;
  stripeTaxCode?: string | null;
  taxBehavior?: StripeTaxBehavior | null;
  merchandising?: ProductMerchandising | null;
  variants: AdminVariant[];
}

export interface AdminOrderLine {
  variantKey: string;
  title: string;
  label: string;
  quantity: number;
  priceMinor: number;
  productKey?: string;
}

export type AdminOrderState =
  | "creating"
  | "open"
  | "paid"
  | "expired"
  | "picked_up"
  | "partially_refunded"
  | "refunded"
  | "cancelled"
  | "reconciliation_required";

export interface AdminOrder {
  id: string;
  state: AdminOrderState;
  locationKey: string;
  subtotalMinor?: number;
  discountMinor?: number;
  taxMinor?: number;
  refundedMinor?: number;
  totalMinor: number;
  paymentChannel?: PaymentChannel;
  disputeState?: OrderDisputeState | null;
  evidenceDueAt?: string | null;
  currency: "USD";
  revision: number;
  createdAt: string;
  paidAt: string | null;
  pickedUpAt: string | null;
  reconciliationReason: string | null;
  lines: AdminOrderLine[];
}

export const ADMIN_ORDER_STATES: readonly AdminOrderState[] = [
  "creating",
  "open",
  "paid",
  "expired",
  "picked_up",
  "partially_refunded",
  "refunded",
  "cancelled",
  "reconciliation_required",
];

export type AdminOrderStateFilter = AdminOrderState | "attention";

export interface AdminOrderPickup {
  siteKey: string;
  siteLabel: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  status: "scheduled" | "needs_review";
}

export interface AdminOrderSummary extends AdminOrder {
  locationName: string;
  pickup: AdminOrderPickup | null;
  discountReason: string | null;
}

export type AdminOrderEventKind =
  | "created"
  | "paid"
  | "expired"
  | "pickup_scheduled"
  | "pickup_rescheduled"
  | "pickup_access_revoked"
  | "picked_up"
  | "refund"
  | "dispute"
  | "release"
  | "reconciliation";

export interface AdminOrderEvent {
  at: string;
  kind: AdminOrderEventKind;
  label: string;
  actor: string | null;
  detail?: string;
}

export interface AdminOrderDetail extends AdminOrderSummary {
  events: AdminOrderEvent[];
}

export interface AdminOrderCounts {
  total: number;
  attention: number;
  byState: Record<AdminOrderState, number>;
}

export interface AdminMovement {
  operationId: string;
  variantKey: string;
  locationKey: string;
  delta: number;
  actorId: string;
  reason: string;
  movementType?: string;
  beforeOnHand: number;
  onHand: number;
  createdAt: string;
  orderId: string | null;
  batchId: string | null;
  saleId: string | null;
  sampleId: string | null;
  voucherId: string | null;
  variantLabel: string | null;
  productTitle: string | null;
  locationName: string | null;
  actorLabel: string;
}

export interface AdminHistoryFilters {
  variantKey?: string;
  locationKey?: string;
  movementType?: string;
  orderId?: string;
  from?: string;
  to?: string;
  q?: string;
  limit: number;
  offset: number;
}

export interface AdminHistoryPage {
  movements: AdminMovement[];
  total: number;
}

export interface AdminHistoryFilterOptions {
  locations: { key: string; name: string }[];
  variants: { key: string; label: string; productTitle: string }[];
}
