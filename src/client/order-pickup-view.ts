import type { StatusTone } from "../domain/order-states.ts";
import type { StatusIcon } from "../components/admin/presentation.ts";

export interface PickupBadgeView {
  label: string;
  tone: StatusTone;
  icon: StatusIcon;
}

/** The order page's pickup badge. Pure so the server render and the client refresh agree. */
export function pickupBadge(
  booking: { status: string } | null,
  orderState: string,
  canSchedule: boolean,
): PickupBadgeView {
  if (orderState === "picked_up" || booking?.status === "completed")
    return { label: "Completed", tone: "ok", icon: "check" };
  if (booking?.status === "needs_review")
    return { label: "Needs review", tone: "warn", icon: "alert" };
  if (booking) return { label: "Scheduled", tone: "ok", icon: "clock" };
  return canSchedule
    ? { label: "No time booked", tone: "info", icon: "hourglass" }
    : { label: "No time booked", tone: "neutral", icon: "minus" };
}

export const REVOKE_COPY = {
  title: "Revoke buyer access?",
  message:
    "This order will no longer open in the buyer's original browser. It cannot be undone here. Payment and appointments are not cancelled.",
  confirmLabel: "Confirm access revocation",
} as const;

export const UNKNOWN_OUTCOME_MESSAGE =
  "The outcome is unknown. The server may have saved this request. Edits are locked; use Retry exact request to send the same operation and bytes. Refresh to inspect current truth. Reloading this page loses this in-memory retry, not the server's records.";
