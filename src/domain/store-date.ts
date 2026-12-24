import { STORE_TIME_ZONE } from "./admin.ts";

// `new Date().toISOString().slice(0, 10)` is the UTC date: after about 7 PM in
// the store zone it already names tomorrow. Use these helpers for every date
// default, `min`/`max` and calendar-day comparison in admin forms.

const DATE_INPUT = /^(?!0000)\d{4}-\d{2}-\d{2}$/;

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string) {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(timeZone, found);
  }
  return found;
}

/** The store-zone calendar date ("YYYY-MM-DD") of an instant; "" if invalid. */
export function storeDateOf(
  value: Date | string | number,
  timeZone: string = STORE_TIME_ZONE,
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const parts = formatter(timeZone).formatToParts(date);
  const pick = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** Today's date in the store zone, in the format `<input type="date">` uses. */
export function todayInStoreZone(
  now: Date = new Date(),
  timeZone: string = STORE_TIME_ZONE,
): string {
  return storeDateOf(now, timeZone);
}

/** True for a real calendar date written YYYY-MM-DD (rejects 2026-02-30). */
export function isDateInput(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length !== 10 ||
    !DATE_INPUT.test(value)
  )
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

/** Calendar arithmetic on a YYYY-MM-DD string (no time zone involved). */
export function shiftDateInput(value: string, days: number): string {
  if (!isDateInput(value) || !Number.isInteger(days)) return "";
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  const shifted = Number.isNaN(date.getTime())
    ? ""
    : date.toISOString().split("T")[0];
  return isDateInput(shifted) ? shifted : "";
}

/** "Dec 18, 2026" for a YYYY-MM-DD value (display only). */
export function formatDateInput(value: string): string {
  if (!isDateInput(value)) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(new Date(`${value}T00:00:00Z`));
}
