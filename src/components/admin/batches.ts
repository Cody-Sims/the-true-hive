import { humanizeToken } from "../../domain/order-states.ts";
import type { StatusTone } from "../../domain/order-states.ts";
import type { StatusIcon } from "./presentation.ts";
import type { MakerBatch } from "../../server/inventory/maker.ts";

const DAY_MS = 86_400_000;
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayNumber(date: string): number | null {
  const match = DATE_ONLY.exec(date);
  if (!match) return null;
  const value = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
  );
  return Number.isNaN(value) ? null : Math.round(value / DAY_MS);
}

/** "Dec 30" (adds the year when it differs from `today`'s). Plain dates carry no zone, so they are formatted as UTC. */
export function formatCureDate(date: string, today: string): string {
  const day = dayNumber(date);
  if (day === null) return "Unknown date";
  const sameYear = date.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(new Date(day * DAY_MS));
}

export interface BatchStatusView {
  label: string;
  tone: StatusTone;
  icon: StatusIcon;
}

/** Human label for production_batches.curing_status; unknown values are humanised, not printed raw. */
export function batchStatusView(status: string): BatchStatusView {
  if (status === "curing")
    return { label: "Curing", tone: "info", icon: "hourglass" };
  if (status === "released")
    return { label: "Released from curing", tone: "ok", icon: "check" };
  if (status === "immediate")
    return { label: "Available at once", tone: "ok", icon: "check" };
  return {
    label: humanizeToken(status) || "Unknown",
    tone: "neutral",
    icon: "info",
  };
}

export type CureTiming = "overdue" | "today" | "upcoming" | "undated";
export interface CureReadiness {
  timing: CureTiming;
  label: string;
  tone: StatusTone;
  icon: StatusIcon;
  /** Positive: days until ready. Negative: days overdue. Null without a target date. */
  days: number | null;
}

const plural = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;

export function cureReadiness(
  cureTargetDate: string | null,
  today: string,
): CureReadiness {
  const target = cureTargetDate ? dayNumber(cureTargetDate) : null;
  const now = dayNumber(today);
  if (target === null || now === null)
    return {
      timing: "undated",
      label: "No ready date set",
      tone: "neutral",
      icon: "info",
      days: null,
    };
  const days = target - now;
  if (days < 0)
    return {
      timing: "overdue",
      label: `Overdue by ${plural(-days)}`,
      tone: "warn",
      icon: "alert",
      days,
    };
  if (days === 0)
    return {
      timing: "today",
      label: "Ready today",
      tone: "ok",
      icon: "check",
      days,
    };
  return {
    timing: "upcoming",
    label: `Ready in ${plural(days)}`,
    tone: "info",
    icon: "clock",
    days,
  };
}

export interface CuringQueueItem {
  batch: MakerBatch;
  readiness: CureReadiness;
}

/** Most urgent first: overdue (oldest target first), today, upcoming (soonest first), then undated. */
export function curingQueue(
  batches: readonly MakerBatch[],
  today: string,
): CuringQueueItem[] {
  const rank = (item: CuringQueueItem) =>
    item.readiness.days === null
      ? Number.POSITIVE_INFINITY
      : item.readiness.days;
  return batches
    .map((batch) => ({
      batch,
      readiness: cureReadiness(batch.cureTargetDate, today),
    }))
    .sort((a, b) => {
      const [ra, rb] = [rank(a), rank(b)];
      if (ra !== rb) return ra < rb ? -1 : 1;
      return a.batch.code.localeCompare(b.batch.code, "en");
    });
}

export function isDueNow(item: CuringQueueItem): boolean {
  return (
    item.readiness.timing === "overdue" || item.readiness.timing === "today"
  );
}
