/*
 * Pickup time display. Every instant is shown in the viewer's own time zone as
 * plain clock text: no zone names, abbreviations or offsets ever reach the
 * screen. When the pickup point's own clock or day differs from the viewer's, a
 * plain secondary line gives the point's local time ("1:00–1:30 PM at the
 * pickup point"). Pure: no DOM, safe on the server and in the browser.
 */

export interface TimeParts {
  primary: string;
  secondary?: string;
}

export const AT_THE_POINT = "at the pickup point";

const zones = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string, kind: "day" | "clock" | "hour") {
  const key = `${kind}|${zone}`;
  let value = zones.get(key);
  if (!value) {
    value = new Intl.DateTimeFormat(
      "en-US",
      kind === "day"
        ? {
            timeZone: zone,
            weekday: "short",
            month: "short",
            day: "numeric",
          }
        : kind === "clock"
          ? {
              timeZone: zone,
              hour: "numeric",
              minute: "2-digit",
              hourCycle: "h12",
            }
          : { timeZone: zone, hour: "numeric", hourCycle: "h23" },
    );
    zones.set(key, value);
  }
  return value;
}

function usable(zone: string | undefined): string | null {
  if (!zone) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

/** The viewer's device zone. Used only to compute times; never displayed. */
export function viewerZone(): string {
  try {
    return usable(Intl.DateTimeFormat().resolvedOptions().timeZone) ?? "UTC";
  } catch {
    return "UTC";
  }
}

interface Clock {
  hour: string;
  minute: string;
  period: "AM" | "PM";
}

function clock(instant: Date, zone: string): Clock {
  const parts = formatter(zone, "clock").formatToParts(instant);
  const find = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    hour: find("hour"),
    minute: find("minute"),
    period: find("dayPeriod").toUpperCase() === "PM" ? "PM" : "AM",
  };
}

const plain = (value: Clock, period = true) =>
  `${value.hour}:${value.minute}${period ? ` ${value.period}` : ""}`;

function validInstant(value: string): Date | null {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

interface Rendered {
  day: string;
  endDay: string;
  start: string;
  end: string;
  /** "2:00–2:30 PM": the period appears once when both ends share it. */
  range: string;
}

function render(start: Date, end: Date, zone: string): Rendered {
  const safe = usable(zone) ?? "UTC";
  const day = formatter(safe, "day").format(start);
  const endDay = formatter(safe, "day").format(end);
  const from = clock(start, safe);
  const to = clock(end, safe);
  const merged = day === endDay && from.period === to.period;
  return {
    day,
    endDay,
    start: plain(from),
    end: plain(to),
    range: `${plain(from, !merged)}–${plain(to)}`,
  };
}

function pointLine(point: Rendered, mine: Rendered): string {
  if (point.day !== point.endDay)
    return `${point.day} · ${point.start} – ${point.endDay} · ${point.end} ${AT_THE_POINT}`;
  return point.day === mine.day
    ? `${point.range} ${AT_THE_POINT}`
    : `${point.day} · ${point.range} ${AT_THE_POINT}`;
}

function same(a: Rendered, b: Rendered) {
  return a.day === b.day && a.endDay === b.endDay && a.range === b.range;
}

/**
 * The window in the viewer's zone, plus the pickup point's own clock when it
 * reads differently ("Sat, Dec 19 · 2:00–2:30 PM" / "1:00–1:30 PM at the
 * pickup point").
 */
export function formatPickupWindow(
  startsAt: string,
  endsAt: string,
  siteZone: string,
  viewer: string = viewerZone(),
): TimeParts {
  const start = validInstant(startsAt);
  const end = validInstant(endsAt);
  if (!start || !end) return { primary: "Time unavailable" };
  const mine = render(start, end, viewer);
  const primary =
    mine.day === mine.endDay
      ? `${mine.day} · ${mine.range}`
      : `${mine.day} · ${mine.start} – ${mine.endDay} · ${mine.end}`;
  const point = render(start, end, siteZone);
  return same(point, mine)
    ? { primary }
    : { primary, secondary: pointLine(point, mine) };
}

/** One instant in the viewer's zone ("Sat, Dec 19 · 2:00 PM"). */
export function formatPickupInstant(
  instant: string,
  siteZone: string,
  viewer: string = viewerZone(),
): TimeParts {
  const at = validInstant(instant);
  if (!at) return { primary: "Time unavailable" };
  const one = (zone: string) => {
    const safe = usable(zone) ?? "UTC";
    return {
      day: formatter(safe, "day").format(at),
      clock: plain(clock(at, safe)),
    };
  };
  const mine = one(viewer);
  const point = one(siteZone);
  const primary = `${mine.day} · ${mine.clock}`;
  if (point.day === mine.day && point.clock === mine.clock) return { primary };
  return {
    primary,
    secondary:
      point.day === mine.day
        ? `${point.clock} ${AT_THE_POINT}`
        : `${point.day} · ${point.clock} ${AT_THE_POINT}`,
  };
}

export interface PickupClock {
  /** "2:00–2:30 PM" in the viewer's zone. */
  clock: string;
  /** The viewer's weekday and date, only when it is not the pickup point's date. */
  day?: string;
  /** The point's own clock ("1:00–1:30 PM at the pickup point") when it differs. */
  secondary?: string;
}

function isoDate(at: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: usable(zone) ?? "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);
  const find = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return `${find("year")}-${find("month")}-${find("day")}`;
}

/**
 * Compact slot label: the clock alone, since the day is already chosen. The
 * viewer's day is added when it is not the chosen day: the pickup point's
 * calendar date (`chipDate`, default: the start's date at the point).
 */
export function formatPickupClock(
  startsAt: string,
  endsAt: string,
  siteZone: string,
  viewer: string = viewerZone(),
  chipDate?: string,
): PickupClock {
  const start = validInstant(startsAt);
  const end = validInstant(endsAt);
  if (!start || !end) return { clock: "Time unavailable" };
  const mine = render(start, end, viewer);
  const point = render(start, end, siteZone);
  const result: PickupClock = {
    clock: mine.day === mine.endDay ? mine.range : `${mine.start}–${mine.end}`,
  };
  if (isoDate(start, viewer) !== (chipDate ?? isoDate(start, siteZone)))
    result.day = mine.day;
  if (!same(point, mine))
    result.secondary =
      point.day === point.endDay
        ? `${point.range} ${AT_THE_POINT}`
        : `${point.start}–${point.end} ${AT_THE_POINT}`;
  return result;
}

const calendar = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  day: "numeric",
  month: "short",
});

/** Labels for the pickup point's calendar date ("2026-12-19" → Sat / 19 / Dec). */
export function dayChipLabel(isoDate: string): {
  weekday: string;
  day: string;
  month: string;
} {
  const date = new Date(`${isoDate}T12:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || !Number.isFinite(date.getTime()))
    return { weekday: "", day: isoDate, month: "" };
  const parts = calendar.formatToParts(date);
  const find = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";
  return {
    weekday: find("weekday"),
    day: find("day"),
    month: find("month"),
  };
}

/** Morning / Afternoon / Evening by the pickup point's own local hour. */
export function partOfDay(
  startsAt: string,
  siteZone: string,
): "Morning" | "Afternoon" | "Evening" {
  const at = validInstant(startsAt);
  const zone = usable(siteZone);
  if (!at || !zone) return "Morning";
  const hour = Number(
    formatter(zone, "hour")
      .formatToParts(at)
      .find((part) => part.type === "hour")?.value,
  );
  return hour < 12 ? "Morning" : hour < 17 ? "Afternoon" : "Evening";
}
