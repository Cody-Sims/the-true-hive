import type { OperatorPickupOrder, PickupBooking } from "../domain/pickup.ts";
import { formatPickupWindow, viewerZone } from "../domain/pickup-display.ts";
import type { StatusIcon } from "../components/admin/presentation.ts";

export type DeskGroupKey =
  "attention" | "needs-appointment" | "scheduled" | "picked-up" | "other";
export type DeskTone = "ok" | "info" | "warn" | "bad" | "neutral";

export const deskGroups: readonly {
  key: DeskGroupKey;
  chip: string;
  title: string;
  description: string;
}[] = [
  {
    key: "attention",
    chip: "Needs attention",
    title: "Needs attention",
    description: "Pickup help was requested or an appointment needs review.",
  },
  {
    key: "needs-appointment",
    chip: "Needs appointment",
    title: "Needs appointment",
    description: "Paid orders with no pickup time booked yet.",
  },
  {
    key: "scheduled",
    chip: "Scheduled",
    title: "Scheduled",
    description: "A time is booked. Physical pickup is not yet recorded.",
  },
  {
    key: "picked-up",
    chip: "Picked up",
    title: "Picked up",
    description: "Physical pickup has been recorded on the order.",
  },
  {
    key: "other",
    chip: "Other",
    title: "Other pickup records",
    description: "Refunded or otherwise inactive orders that kept a booking.",
  },
];

export interface DeskStatus {
  group: DeskGroupKey;
  label: string;
  tone: DeskTone;
  icon: StatusIcon;
}

export function classifyOrder(order: OperatorPickupOrder): DeskStatus {
  if (order.helpRequested)
    return {
      group: "attention",
      label: "Help requested",
      tone: "warn",
      icon: "alert",
    };
  if (order.booking?.status === "needs_review" && order.state !== "picked_up")
    return {
      group: "attention",
      label: "Needs review",
      tone: "warn",
      icon: "alert",
    };
  if (order.state === "picked_up")
    return {
      group: "picked-up",
      label: "Picked up",
      tone: "ok",
      icon: "check",
    };
  if (order.state === "paid" && !order.booking)
    return {
      group: "needs-appointment",
      label: "Needs appointment",
      tone: "info",
      icon: "hourglass",
    };
  if (
    order.booking?.status === "scheduled" &&
    (order.state === "paid" || order.state === "partially_refunded")
  )
    return {
      group: "scheduled",
      label: "Scheduled",
      tone: "ok",
      icon: "clock",
    };
  return {
    group: "other",
    label: order.state.replaceAll("_", " "),
    tone: "neutral",
    icon: "minus",
  };
}

/**
 * "Fri, Dec 18 · 10:00–10:30 AM" in the viewer's zone, with the pickup point's
 * own clock in brackets only when it differs. With no DOM (server render) the
 * point's zone is the viewer, so the no-JS text never guesses a device zone.
 */
export function appointmentWindow(
  booking: Pick<PickupBooking, "startsAt" | "endsAt" | "timezone">,
  viewer: string = typeof document === "undefined"
    ? booking.timezone
    : viewerZone(),
): string {
  const { primary, secondary } = formatPickupWindow(
    booking.startsAt,
    booking.endsAt,
    booking.timezone,
    viewer,
  );
  return secondary ? `${primary} (${secondary})` : primary;
}

export function parseDeskFilter(
  search: string,
  available: readonly string[],
): string {
  const value = new URLSearchParams(search).get("status") ?? "";
  return available.includes(value) ? value : "all";
}

export function deskFilterHref(filter: string): string {
  return filter === "all" ? "?" : `?status=${encodeURIComponent(filter)}`;
}

export function bookingTime(order: OperatorPickupOrder): number | null {
  const at = order.booking ? Date.parse(order.booking.startsAt) : NaN;
  return Number.isFinite(at) ? at : null;
}

/** Upcoming work reads earliest first; finished records read most recent first. */
export function sortDeskOrders(
  group: DeskGroupKey,
  orders: OperatorPickupOrder[],
): OperatorPickupOrder[] {
  const direction = group === "picked-up" || group === "other" ? -1 : 1;
  return [...orders].sort((a, b) => {
    const left = bookingTime(a);
    const right = bookingTime(b);
    if (left === null || right === null) {
      if (left === right) return 0;
      return left === null ? 1 : -1;
    }
    return (left - right) * direction;
  });
}

export function customerLabel(order: OperatorPickupOrder): string {
  return order.customerFirstName?.trim() || "Guest";
}

export function searchText(order: OperatorPickupOrder, id: string): string {
  return [
    order.id.replaceAll("-", ""),
    order.customerFirstName ?? "",
    ...order.lines.map((line) => line.title),
    id,
  ]
    .join(" ")
    .toLowerCase();
}

/** Whether the appointment starts today in the pickup point's own time zone. */
export function isToday(order: OperatorPickupOrder, now = new Date()): boolean {
  if (!order.booking || order.state === "picked_up") return false;
  const day = (at: Date) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone: order.booking!.timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(at);
  return day(new Date(order.booking.startsAt)) === day(now);
}
