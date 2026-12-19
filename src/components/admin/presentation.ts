export function pageQuery(url: URL) {
  const raw = url.searchParams.get("offset") ?? "0";
  const offset = /^\d{1,5}$/.test(raw)
    ? Math.min(10000, Math.floor(Number(raw) / 20) * 20)
    : 0;
  return {
    limit: 20,
    offset,
    search: (url.searchParams.get("search") ?? "").trim().slice(0, 160),
  };
}

export function money(minor: number | null) {
  return minor === null
    ? "No price"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
      }).format(minor / 100);
}

export function pageHref(
  path: string,
  offset: number,
  search = "",
  filters: Record<string, string> = {},
) {
  const query = new URLSearchParams({ offset: String(offset) });
  if (search) query.set("search", search);
  for (const [key, value] of Object.entries(filters)) {
    if (value && key !== "offset" && key !== "search") query.set(key, value);
  }
  return `${path}?${query}`;
}

/*
 * The store's operating time zone. Admin timestamps are shown in this zone so
 * an operator sees the same wall clock on every device and server. The seeded
 * pickup site (US-411, Eastern Tennessee) uses America/New_York; pickup sites
 * carry their own IANA `timezone` (see src/domain/pickup.ts) but no store-wide
 * setting exists, so this constant is the single admin default.
 */
export const STORE_TIME_ZONE = "America/New_York";

const UNKNOWN_TIME = "Unknown time";
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const formatters = new Map<string, Intl.DateTimeFormat>();

interface Wall {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  weekday: number;
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value !== "string" || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function wallClock(date: Date, timeZone: string): Wall | null {
  try {
    let formatter = formatters.get(timeZone);
    if (!formatter) {
      formatter = new Intl.DateTimeFormat("en-US", {
        timeZone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        weekday: "short",
      });
      formatters.set(timeZone, formatter);
    }
    const parts: Record<string, string> = {};
    for (const part of formatter.formatToParts(date))
      parts[part.type] = part.value;
    return {
      year: Number(parts["year"]),
      month: Number(parts["month"]),
      day: Number(parts["day"]),
      hour: Number(parts["hour"]) % 24,
      minute: Number(parts["minute"]),
      weekday: Math.max(0, WEEKDAYS.indexOf(parts["weekday"] ?? "")),
    };
  } catch {
    return null;
  }
}

function resolveZone(timeZone: string | undefined) {
  return timeZone || STORE_TIME_ZONE;
}

function wallOf(value: unknown, timeZone?: string) {
  const date = toDate(value);
  if (!date) return null;
  const zone = resolveZone(timeZone);
  return wallClock(date, zone) ?? wallClock(date, "UTC");
}

function monthDay(wall: Wall, now: Wall | null) {
  const year = now && now.year !== wall.year ? `, ${wall.year}` : "";
  return `${MONTHS[wall.month - 1]} ${wall.day}${year}`;
}

function currentWall(now: Date | string | undefined, timeZone?: string) {
  return wallOf(now ?? new Date(), timeZone);
}

/** "Dec 18, 9:23 PM" in the store time zone; the year appears only when it differs from `now`'s. */
export function formatStamp(
  iso: unknown,
  timeZone?: string,
  now?: Date | string,
): string {
  const wall = wallOf(iso, timeZone);
  if (!wall) return UNKNOWN_TIME;
  const hour12 = wall.hour % 12 === 0 ? 12 : wall.hour % 12;
  const minute = String(wall.minute).padStart(2, "0");
  return `${monthDay(wall, currentWall(now, timeZone))}, ${hour12}:${minute} ${wall.hour < 12 ? "AM" : "PM"}`;
}

/** "2026-12-18" calendar day in the store time zone; "" when the input is invalid. */
export function dayKey(iso: unknown, timeZone?: string): string {
  const wall = wallOf(iso, timeZone);
  if (!wall) return "";
  return `${wall.year}-${String(wall.month).padStart(2, "0")}-${String(wall.day).padStart(2, "0")}`;
}

/** "Thu, Dec 18" for grouping lists by day (year added when it differs from `now`'s). */
export function dayHeading(
  iso: unknown,
  timeZone?: string,
  now?: Date | string,
): string {
  const wall = wallOf(iso, timeZone);
  if (!wall) return UNKNOWN_TIME;
  return `${WEEKDAYS[wall.weekday]}, ${monthDay(wall, currentWall(now, timeZone))}`;
}

function dayNumber(wall: Wall) {
  return Math.floor(Date.UTC(wall.year, wall.month - 1, wall.day) / 86_400_000);
}

/** "Just now" | "5 min ago" | "2 h ago" | "Yesterday" | "Dec 12" (and "in 5 min" for the near future). */
export function relativeTime(
  iso: unknown,
  now: Date | string = new Date(),
  timeZone?: string,
): string {
  const date = toDate(iso);
  const nowDate = toDate(now);
  if (!date || !nowDate) return "";
  const wall = wallOf(date, timeZone);
  const nowWall = wallOf(nowDate, timeZone);
  if (!wall || !nowWall) return "";
  const minutes = Math.round((nowDate.getTime() - date.getTime()) / 60_000);
  if (minutes < 0) {
    if (minutes >= -59) return `in ${-minutes} min`;
    return monthDay(wall, nowWall);
  }
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes} min ago`;
  const days = dayNumber(nowWall) - dayNumber(wall);
  if (days === 0) return `${Math.floor(minutes / 60)} h ago`;
  if (days === 1) return "Yesterday";
  return monthDay(wall, nowWall);
}

/** "#A1B2C3D4": the first eight hex characters of an order id, upper-cased. */
export function shortOrderId(id: unknown): string {
  if (typeof id !== "string") return "#UNKNOWN";
  const compact = id.replace(/[^0-9a-z]/gi, "").slice(0, 8);
  return compact ? `#${compact.toUpperCase()}` : "#UNKNOWN";
}

/** "3 units", "1 unit". `many` defaults to `one` + "s". */
export function pluralize(count: number, one: string, many = `${one}s`) {
  return `${count} ${Math.abs(count) === 1 ? one : many}`;
}

export interface ItemSummaryLine {
  title: string;
  quantity: number;
}

/** "2x The True Soap, 1x Honey +1 more". */
export function itemsSummary(
  lines: readonly ItemSummaryLine[] | null | undefined,
  max = 2,
): string {
  const items = (lines ?? []).filter((line) => line && line.title);
  if (!items.length) return "No items";
  const shown = Math.max(1, Math.floor(max));
  const parts = items.slice(0, shown).map((line) => {
    const quantity = Number.isFinite(line.quantity)
      ? Math.max(0, Math.floor(line.quantity))
      : 0;
    return `${quantity}x ${line.title}`;
  });
  const rest = items.length - parts.length;
  return rest > 0 ? `${parts.join(", ")} +${rest} more` : parts.join(", ");
}

export type StatusIcon =
  | "check"
  | "clock"
  | "hourglass"
  | "undo"
  | "ban"
  | "alert"
  | "flag"
  | "info"
  | "arrow-up"
  | "arrow-down"
  | "minus";

/** 16x16 stroke paths for `<svg viewBox="0 0 16 16">`; always render with aria-hidden. */
export const STATUS_ICON_PATHS: Record<StatusIcon, string> = {
  check: "M3 8.5l3.2 3.2L13 4.8",
  clock: "M8 3.5V8l3 1.8M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13z",
  hourglass: "M4 2h8M4 14h8M5 2c0 3 3 4 3 6s-3 3-3 6M11 2c0 3-3 4-3 6s3 3 3 6",
  undo: "M5.5 3.5L2.5 6.5l3 3M2.5 6.5h6a4.5 4.5 0 0 1 0 9H6",
  ban: "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM3.4 3.4l9.2 9.2",
  alert: "M8 2L1.5 13.5h13L8 2zM8 6.5v3.2M8 11.6v.4",
  flag: "M3.5 14V2.5M3.5 3h8l-1.8 2.8L11.5 8.5h-8",
  info: "M8 1.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13zM8 7.2V11M8 4.8v.4",
  "arrow-up": "M8 13V3M3.8 7.2L8 3l4.2 4.2",
  "arrow-down": "M8 3v10M3.8 8.8L8 13l4.2-4.2",
  minus: "M3.5 8h9",
};

/** Default icon for a tone when a badge or notice does not name one. */
export const TONE_ICONS = {
  ok: "check",
  info: "info",
  warn: "alert",
  bad: "alert",
  neutral: "info",
} as const satisfies Record<string, StatusIcon>;

/** Element ids that a Field wires to its control: `describedBy("sku", { help: true })` -> "sku-help". */
export function describedBy(
  id: string,
  parts: { help?: unknown; error?: unknown },
): string | undefined {
  const ids = [parts.help && `${id}-help`, parts.error && `${id}-error`].filter(
    Boolean,
  );
  return ids.length ? ids.join(" ") : undefined;
}
