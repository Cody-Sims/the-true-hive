import type {
  AdminOrder,
  AdminOrderDetail,
  AdminOrderEventKind,
  AdminOrderLine,
  OrderDisputeState,
} from "../../domain/admin.ts";
import type { StatusTone } from "../../domain/order-states.ts";
import { STORE_TIME_ZONE, formatStamp } from "./presentation.ts";

export type OrderViewLine = AdminOrderLine & {
  productKey?: string | null | undefined;
};

/** A plain AdminOrder renders; the detail extras and a discount reason are optional. */
export type OrderViewModel = Omit<AdminOrder, "lines"> &
  Partial<Pick<AdminOrderDetail, "locationName" | "pickup" | "events">> & {
    lines: OrderViewLine[];
    discountReason?: string | null | undefined;
  };

export function isPickupEligible(order: OrderViewModel): boolean {
  return (
    order.state === "paid" ||
    (order.state === "partially_refunded" && !order.pickedUpAt)
  );
}

export function canReleaseStock(
  order: OrderViewModel,
  commitmentReleased = false,
): boolean {
  return order.state === "refunded" && !order.pickedUpAt && !commitmentReleased;
}

export function lineTotalMinor(line: AdminOrderLine): number {
  return line.quantity * line.priceMinor;
}

export function unitCount(lines: readonly AdminOrderLine[]): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function channelLabel(channel: AdminOrder["paymentChannel"]) {
  if (channel === "stripe") return "Stripe";
  if (channel === "reward_voucher") return "Reward voucher";
  return null;
}

export function discountReasonOf(order: OrderViewModel): string | null {
  const explicit = order.discountReason?.trim();
  // The server's generic "Discount" label repeats the row title and adds nothing.
  if (explicit && explicit !== "Discount") return explicit;
  if (
    order.paymentChannel === "reward_voucher" ||
    order.events?.some((event) => /reward voucher/i.test(event.label))
  )
    return "Loyalty reward";
  return null;
}

/** Explains a $0 total so it does not read like a data error. */
export function zeroTotalNote(order: OrderViewModel): string | null {
  if (order.totalMinor !== 0) return null;
  if (
    !["paid", "picked_up", "partially_refunded", "refunded"].includes(
      order.state,
    )
  )
    return null;
  if (order.paymentChannel === "reward_voucher")
    return "No card payment: this order was paid with a loyalty reward.";
  if ((order.discountMinor ?? 0) > 0)
    return "No card payment: discounts covered the full amount.";
  return null;
}

export interface TimelineEntry {
  at: string | null;
  label: string;
  detail: string;
  tone: StatusTone | undefined;
  pending: boolean;
}

const EVENT_TONES: Record<AdminOrderEventKind, StatusTone | undefined> = {
  created: undefined,
  paid: "ok",
  expired: "neutral",
  pickup_scheduled: "info",
  pickup_rescheduled: "info",
  pickup_access_revoked: "warn",
  picked_up: "ok",
  refund: "warn",
  dispute: "warn",
  release: "warn",
  reconciliation: "bad",
};

export function timelineOf(order: OrderViewModel): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  if (order.events && order.events.length > 0) {
    for (const event of order.events) {
      entries.push({
        at: event.at,
        label: event.label,
        detail: [event.detail, event.actor ? `by ${event.actor}` : ""]
          .filter(Boolean)
          .join(" · "),
        tone: EVENT_TONES[event.kind],
        pending: false,
      });
    }
  } else {
    entries.push({
      at: order.createdAt,
      label: "Order placed",
      detail: "",
      tone: undefined,
      pending: false,
    });
    if (order.paidAt)
      entries.push({
        at: order.paidAt,
        label: "Payment received",
        detail: "",
        tone: "ok",
        pending: false,
      });
    if (order.pickedUpAt)
      entries.push({
        at: order.pickedUpAt,
        label: "Picked up",
        detail: "",
        tone: "ok",
        pending: false,
      });
  }
  const pendingLabel =
    order.state === "open" || order.state === "creating"
      ? "Waiting for payment"
      : isPickupEligible(order)
        ? "Waiting for pickup"
        : null;
  if (pendingLabel)
    entries.push({
      at: null,
      label: pendingLabel,
      detail: "",
      tone: undefined,
      pending: true,
    });
  return entries;
}

export interface OrderNotice {
  tone: StatusTone;
  title: string;
  body: string;
}

/** State-appropriate copy. The payment gate is only ever shown before payment. */
export function noticeOf(
  order: OrderViewModel,
  commitmentReleased = false,
): OrderNotice | null {
  switch (order.state) {
    case "creating":
      return {
        tone: "info",
        title: "Checkout is being set up",
        body: "No payment has been taken. Pickup can be recorded only after the server confirms payment.",
      };
    case "open":
      return {
        tone: "info",
        title: "Waiting for payment",
        body: "Pickup can be recorded only after the server confirms payment. Browser callbacks do not prove payment.",
      };
    case "expired":
      return {
        tone: "neutral",
        title: "Checkout expired",
        body: "The customer did not finish paying, so reserved stock was released. There is nothing to hand over.",
      };
    case "picked_up":
      return {
        tone: "ok",
        title: "Picked up",
        body: order.pickedUpAt
          ? `Collected ${formatStamp(order.pickedUpAt)}. Nothing more to do on this order.`
          : "Collected. Nothing more to do on this order.",
      };
    case "reconciliation_required":
      return {
        tone: "bad",
        title: "Needs review",
        body: "Pickup stays locked until payment is confirmed. Refresh the payment status, or review the payment in Stripe.",
      };
    case "partially_refunded":
      return order.pickedUpAt
        ? null
        : {
            tone: "warn",
            title: "Partly refunded",
            body: "Partially refunded orders keep their committed stock until they are fully refunded or reconciled manually.",
          };
    case "refunded":
      if (order.pickedUpAt)
        return {
          tone: "neutral",
          title: "Already picked up",
          body: "Committed stock was fulfilled at handover and cannot be released back to sellable.",
        };
      return commitmentReleased
        ? {
            tone: "neutral",
            title: "Stock disposition recorded",
            body: "Post-refund stock disposition has already been recorded for this order.",
          }
        : null;
    case "cancelled": {
      const release = order.events?.find((event) => event.kind === "release");
      return {
        tone: "neutral",
        title: "Cancelled",
        body: release
          ? `${release.label}. No further stock action is needed.`
          : "Post-refund stock disposition has already been recorded for this order.",
      };
    }
    default:
      return null;
  }
}

export interface DisputeCopy {
  heading: string;
  action: string;
  tone: StatusTone;
  urgent: boolean;
  dashboard: boolean;
}

export const DISPUTE_COPY: Record<OrderDisputeState, DisputeCopy> = {
  needs_response: {
    heading: "Respond to this payment dispute",
    action:
      "The customer disputed this payment. Submit evidence in the Stripe Dashboard before the deadline. Physical inventory is never auto-restocked.",
    tone: "bad",
    urgent: true,
    dashboard: true,
  },
  under_review: {
    heading: "Dispute under review",
    action:
      "Evidence was submitted and the card network is deciding. No action is needed now. Physical inventory is never auto-restocked.",
    tone: "warn",
    urgent: false,
    dashboard: true,
  },
  won: {
    heading: "Dispute won",
    action: "The dispute closed in the store's favour.",
    tone: "ok",
    urgent: false,
    dashboard: false,
  },
  lost: {
    heading: "Dispute lost",
    action:
      "The card network took the funds back. Review fulfilment separately; inventory is never auto-restocked.",
    tone: "bad",
    urgent: true,
    dashboard: false,
  },
};

export interface EvidenceDeadline {
  text: string;
  tone: StatusTone;
  daysLeft: number;
}

/** "Respond by Dec 20, 5:00 PM (2 days left)" for a dispute that still needs a response. */
export function evidenceDeadline(
  disputeState: string | null | undefined,
  dueAt: string | null | undefined,
  now: Date = new Date(),
): EvidenceDeadline | null {
  if (disputeState !== "needs_response" || !dueAt) return null;
  const due = new Date(dueAt);
  if (Number.isNaN(due.getTime())) return null;
  const remaining = due.getTime() - now.getTime();
  const daysLeft = Math.max(0, Math.ceil(remaining / 86_400_000));
  const left =
    remaining <= 0
      ? "past due"
      : daysLeft === 1
        ? "1 day left"
        : `${daysLeft} days left`;
  return {
    text: `Respond by ${formatStamp(dueAt, STORE_TIME_ZONE, now)} (${left})`,
    tone: daysLeft <= 2 ? "bad" : daysLeft <= 7 ? "warn" : "neutral",
    daysLeft,
  };
}
