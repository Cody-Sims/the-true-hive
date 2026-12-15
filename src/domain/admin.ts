import type {
  ProductCategory,
  ProductMerchandising,
  ProductPhoto,
} from "./catalog.ts";

export const TEST_INVENTORY_LOCATION_KEY = "stripe-sandbox-pickup";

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

export interface AdminLineDeletionReceipt {
  type: "line";
  key: string;
  revision: number;
}

export interface BaseRecipeTemplateIngredient {
  supplyKey: string;
  quantity: number;
  unit: "oz" | "g";
}

export interface BaseRecipeTemplate {
  yieldBarsPerLoaf?: number;
  standardBarOz?: number;
  notes?: string;
  ingredients?: BaseRecipeTemplateIngredient[];
}

export interface AdminProductLine {
  key: string;
  slug: string;
  title: string;
  baseSummary: string;
  baseDescription: string;
  category: ProductCategory;
  baseRecipeTemplate: BaseRecipeTemplate | null;
  displayOrder: number;
  active: boolean;
  published: boolean;
  revision: number;
  productCount?: number;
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
  lineKey?: string | null;
  scentLabel?: string | null;
  merchandising?: ProductMerchandising | null;
  variants: AdminVariant[];
}

export interface AdminOrderLine {
  variantKey: string;
  title: string;
  label: string;
  quantity: number;
  priceMinor: number;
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
  currency: "USD";
  revision: number;
  createdAt: string;
  paidAt: string | null;
  pickedUpAt: string | null;
  reconciliationReason: string | null;
  lines: AdminOrderLine[];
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
}
