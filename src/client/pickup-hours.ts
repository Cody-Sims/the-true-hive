export interface HoursWindow {
  start: string;
  end: string;
}
export interface HoursLine {
  days: string;
  hours: string;
}
export interface PolicyFields {
  slotMinutes: number;
  capacity: number;
  noticeHours: number;
  horizonDays: number;
  rescheduleCutoffHours: number;
  travelBufferMinutes: number;
}

const DAYS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const count = (value: number, unit: string) =>
  `${value} ${unit}${value === 1 ? "" : "s"}`;

/** "17:00" -> "5:00 PM"; anything unparseable is returned unchanged. */
export function formatClock(value: string): string {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return value;
  const hour = Number(match[1]);
  if (hour > 23) return value;
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? "AM" : "PM"}`;
}

export function windowsLabel(windows: readonly HoursWindow[]): string {
  return windows.length
    ? windows
        .map(
          (window) => `${formatClock(window.start)}–${formatClock(window.end)}`,
        )
        .join(", ")
    : "Closed";
}

/** Merges consecutive days with identical hours: "Mon–Fri", or "Every day". */
export function summarizeWeek(
  weekly: Record<number, readonly HoursWindow[]>,
): HoursLine[] {
  const labels = DAYS.map((_, day) => windowsLabel(weekly[day] ?? []));
  if (labels.every((label) => label === labels[0]))
    return [{ days: "Every day", hours: labels[0]! }];
  const lines: HoursLine[] = [];
  for (let day = 0; day < 7;) {
    let end = day;
    while (end + 1 < 7 && labels[end + 1] === labels[day]) end++;
    lines.push({
      days:
        end === day
          ? DAYS[day]!
          : `${DAYS[day]!.slice(0, 3)}–${DAYS[end]!.slice(0, 3)}`,
      hours: labels[day]!,
    });
    day = end + 1;
  }
  return lines;
}

export function describePolicy(fields: PolicyFields): {
  label: string;
  value: string;
}[] {
  return [
    {
      label: "Time slots",
      value: `${fields.slotMinutes} minutes, ${fields.capacity} ${fields.capacity === 1 ? "pickup" : "pickups"} at a time`,
    },
    {
      label: "Notice needed",
      value: fields.noticeHours
        ? count(fields.noticeHours, "hour")
        : "None, same-day pickup is allowed",
    },
    {
      label: "Booking window",
      value: `Up to ${count(fields.horizonDays, "day")} ahead`,
    },
    {
      label: "Rescheduling",
      value: fields.rescheduleCutoffHours
        ? `Closes ${count(fields.rescheduleCutoffHours, "hour")} before the slot`
        : "Open until the slot starts",
    },
    {
      label: "Travel buffer",
      value: fields.travelBufferMinutes
        ? `${count(fields.travelBufferMinutes, "minute")} between pickups`
        : "None",
    },
  ];
}
