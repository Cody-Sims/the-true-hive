import type { AdminOrderState, OrderDisputeState } from "./admin.ts";
import type { StatusIcon } from "../components/admin/presentation.ts";

export type StatusTone = "ok" | "info" | "warn" | "bad" | "neutral";

export interface StatusView {
  label: string;
  tone: StatusTone;
  icon: StatusIcon;
  summary: string;
}

export const ORDER_STATES = [
  "creating",
  "open",
  "paid",
  "picked_up",
  "partially_refunded",
  "refunded",
  "cancelled",
  "expired",
  "reconciliation_required",
] as const satisfies readonly AdminOrderState[];

const ORDER_STATE_VIEWS: Record<AdminOrderState, StatusView> = {
  creating: {
    label: "Starting checkout",
    tone: "neutral",
    icon: "clock",
    summary: "Checkout is being set up. No payment has been taken.",
  },
  open: {
    label: "Awaiting payment",
    tone: "info",
    icon: "clock",
    summary: "The customer has not finished paying. Nothing to hand over yet.",
  },
  paid: {
    label: "Paid · ready for pickup",
    tone: "ok",
    icon: "check",
    summary: "Payment is confirmed. Hand the items over and record the pickup.",
  },
  picked_up: {
    label: "Picked up",
    tone: "ok",
    icon: "check",
    summary: "The customer collected this order.",
  },
  partially_refunded: {
    label: "Partly refunded",
    tone: "warn",
    icon: "undo",
    summary: "Part of the payment was returned to the customer.",
  },
  refunded: {
    label: "Refunded",
    tone: "neutral",
    icon: "undo",
    summary: "The full payment was returned to the customer.",
  },
  cancelled: {
    label: "Cancelled",
    tone: "neutral",
    icon: "ban",
    summary: "This order was cancelled and will not be fulfilled.",
  },
  expired: {
    label: "Expired",
    tone: "neutral",
    icon: "hourglass",
    summary: "Checkout was not completed in time and was released.",
  },
  reconciliation_required: {
    label: "Needs review",
    tone: "bad",
    icon: "alert",
    summary: "Payment and stock records disagree. Review before acting.",
  },
};

const DISPUTE_STATE_VIEWS: Record<OrderDisputeState, StatusView> = {
  needs_response: {
    label: "Dispute · respond",
    tone: "bad",
    icon: "flag",
    summary: "The customer disputed this payment and evidence is due.",
  },
  under_review: {
    label: "Dispute · under review",
    tone: "warn",
    icon: "flag",
    summary: "Evidence was submitted and the bank is deciding.",
  },
  won: {
    label: "Dispute won",
    tone: "ok",
    icon: "check",
    summary: "The dispute was decided in the store's favour.",
  },
  lost: {
    label: "Dispute lost",
    tone: "bad",
    icon: "flag",
    summary: "The dispute was decided against the store.",
  },
};

const RECONCILIATION_VIEW: StatusView =
  ORDER_STATE_VIEWS.reconciliation_required;

/** "some_new_state" -> "Some new state". */
export function humanizeToken(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  const spaced = text.replace(/[_\-\s]+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : "Unknown";
}

function unknownView(value: unknown): StatusView {
  return {
    label: humanizeToken(value),
    tone: "neutral",
    icon: "info",
    summary: "This status is not recognised by this version of the app.",
  };
}

export function orderStateView(state: string | null | undefined): StatusView {
  return state && Object.hasOwn(ORDER_STATE_VIEWS, state)
    ? ORDER_STATE_VIEWS[state as AdminOrderState]
    : unknownView(state);
}

export function disputeStateView(state: string | null | undefined): StatusView {
  return state && Object.hasOwn(DISPUTE_STATE_VIEWS, state)
    ? DISPUTE_STATE_VIEWS[state as OrderDisputeState]
    : unknownView(state);
}

export function reconciliationView(): StatusView {
  return RECONCILIATION_VIEW;
}

/** A dispute still needs the operator unless it is resolved. */
export function disputeNeedsAttention(state: string | null | undefined) {
  return state === "needs_response" || state === "under_review";
}

export interface OrderStateChip {
  /** Value of the `state` query parameter; "" is the unfiltered list. */
  key: string;
  label: string;
  states: readonly AdminOrderState[];
  /** True when the key is not an order state (server-side attention filter). */
  pseudo?: boolean;
}

export const ATTENTION_FILTER = "attention";

export const ORDER_STATE_CHIPS: readonly OrderStateChip[] = [
  { key: "", label: "All", states: [] },
  {
    key: ATTENTION_FILTER,
    label: "Needs attention",
    states: ["reconciliation_required"],
    pseudo: true,
  },
  { key: "paid", label: "Ready for pickup", states: ["paid"] },
  { key: "open", label: "Awaiting payment", states: ["open"] },
  { key: "picked_up", label: "Picked up", states: ["picked_up"] },
  {
    key: "partially_refunded",
    label: "Partly refunded",
    states: ["partially_refunded"],
  },
  { key: "refunded", label: "Refunded", states: ["refunded"] },
  { key: "cancelled", label: "Cancelled", states: ["cancelled"] },
  { key: "expired", label: "Expired", states: ["expired"] },
];

/** Validates a `state` query value: an order state, "attention", or null for unfiltered/unknown. */
export function parseOrderStateFilter(
  value: unknown,
): AdminOrderState | typeof ATTENTION_FILTER | null {
  if (value === ATTENTION_FILTER) return ATTENTION_FILTER;
  return typeof value === "string" &&
    (ORDER_STATES as readonly string[]).includes(value)
    ? (value as AdminOrderState)
    : null;
}
