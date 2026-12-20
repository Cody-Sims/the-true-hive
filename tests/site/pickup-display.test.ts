import test from "node:test";
import assert from "node:assert/strict";
import {
  dayChipLabel,
  formatPickupClock,
  formatPickupInstant,
  formatPickupWindow,
  partOfDay,
  viewerZone,
} from "../../src/domain/pickup-display.ts";
import {
  pickupTime,
  siteDate,
  shiftDate,
} from "../../src/client/pickup-state.ts";

const forbidden =
  /GMT|UTC|[ECMP][SD]T\b|[+−-]\d\d:\d\d|America\/|Asia\/|Pacific\//;
const NY = "America/New_York";

function clean(value: { primary: string; secondary?: string }) {
  assert.doesNotMatch(value.primary, forbidden);
  if (value.secondary) assert.doesNotMatch(value.secondary, forbidden);
  return value;
}

test("viewer equal to the pickup point shows one plain line", () => {
  assert.deepEqual(
    clean(
      formatPickupWindow(
        "2026-12-19T19:00:00Z",
        "2026-12-19T19:30:00Z",
        NY,
        NY,
      ),
    ),
    { primary: "Sat, Dec 19 · 2:00–2:30 PM" },
  );
});

test("zones that read the same clock add no secondary line", () => {
  assert.equal(
    formatPickupWindow(
      "2026-12-19T19:00:00Z",
      "2026-12-19T19:30:00Z",
      NY,
      "America/Toronto",
    ).secondary,
    undefined,
  );
});

test("a different viewer zone shifts the primary time and names the point's own clock plainly", () => {
  assert.deepEqual(
    clean(
      formatPickupWindow(
        "2026-12-19T19:00:00Z",
        "2026-12-19T19:30:00Z",
        NY,
        "America/Los_Angeles",
      ),
    ),
    {
      primary: "Sat, Dec 19 · 11:00–11:30 AM",
      secondary: "2:00–2:30 PM at the pickup point",
    },
  );
});

test("AM/PM is shown once when both ends share it and twice when they do not", () => {
  const window = (start: string, end: string) =>
    formatPickupWindow(start, end, NY, NY).primary;
  assert.equal(
    window("2026-12-19T16:00:00Z", "2026-12-19T16:30:00Z"),
    "Sat, Dec 19 · 11:00–11:30 AM",
  );
  assert.equal(
    window("2026-12-19T16:30:00Z", "2026-12-19T17:30:00Z"),
    "Sat, Dec 19 · 11:30 AM–12:30 PM",
  );
  assert.equal(
    window("2026-12-19T04:30:00Z", "2026-12-19T05:30:00Z"),
    "Fri, Dec 18 · 11:30 PM – Sat, Dec 19 · 12:30 AM",
  );
});

test("a window that crosses midnight in the viewer's zone names both days", () => {
  const parts = clean(
    formatPickupWindow(
      "2026-12-19T04:30:00Z",
      "2026-12-19T05:30:00Z",
      NY,
      "UTC",
    ),
  );
  assert.equal(parts.primary, "Sat, Dec 19 · 4:30–5:30 AM");
  const crossing = formatPickupWindow(
    "2026-12-19T23:30:00Z",
    "2026-12-20T00:30:00Z",
    "UTC",
    "UTC",
  );
  assert.equal(
    crossing.primary,
    "Sat, Dec 19 · 11:30 PM – Sun, Dec 20 · 12:30 AM",
  );
  assert.equal(crossing.secondary, undefined);
});

test("viewers across the date line see the right day and the point's own day", () => {
  const ahead = clean(
    formatPickupWindow(
      "2026-12-19T19:00:00Z",
      "2026-12-19T19:30:00Z",
      NY,
      "Pacific/Kiritimati",
    ),
  );
  assert.deepEqual(ahead, {
    primary: "Sun, Dec 20 · 9:00–9:30 AM",
    secondary: "Sat, Dec 19 · 2:00–2:30 PM at the pickup point",
  });
  const behind = clean(
    formatPickupWindow(
      "2026-12-20T03:00:00Z",
      "2026-12-20T03:30:00Z",
      "Pacific/Auckland",
      "Pacific/Pago_Pago",
    ),
  );
  assert.deepEqual(behind, {
    primary: "Sat, Dec 19 · 4:00–4:30 PM",
    secondary: "Sun, Dec 20 · 4:00–4:30 PM at the pickup point",
  });
  const tokyo = formatPickupWindow(
    "2026-12-19T19:00:00Z",
    "2026-12-19T19:30:00Z",
    NY,
    "Asia/Tokyo",
  );
  assert.equal(tokyo.primary, "Sun, Dec 20 · 4:00–4:30 AM");
  assert.doesNotMatch(JSON.stringify(tokyo), forbidden);
});

test("daylight saving days are read from the instant, not a fixed offset", () => {
  // US spring forward 2026-03-08, fall back 2026-11-01.
  assert.equal(
    formatPickupWindow("2026-03-08T13:00:00Z", "2026-03-08T13:30:00Z", NY, NY)
      .primary,
    "Sun, Mar 8 · 9:00–9:30 AM",
  );
  assert.equal(
    formatPickupWindow("2026-03-07T14:00:00Z", "2026-03-07T14:30:00Z", NY, NY)
      .primary,
    "Sat, Mar 7 · 9:00–9:30 AM",
  );
  assert.equal(
    formatPickupWindow("2026-11-01T14:00:00Z", "2026-11-01T14:30:00Z", NY, NY)
      .primary,
    "Sun, Nov 1 · 9:00–9:30 AM",
  );
  // London is on GMT in winter and BST in summer, but the text never says so.
  const summer = clean(
    formatPickupWindow(
      "2026-07-04T13:00:00Z",
      "2026-07-04T13:30:00Z",
      NY,
      "Europe/London",
    ),
  );
  assert.equal(summer.primary, "Sat, Jul 4 · 2:00–2:30 PM");
  assert.equal(summer.secondary, "9:00–9:30 AM at the pickup point");
});

test("a single instant follows the same rules", () => {
  assert.deepEqual(clean(formatPickupInstant("2026-12-19T19:00:00Z", NY, NY)), {
    primary: "Sat, Dec 19 · 2:00 PM",
  });
  assert.deepEqual(
    clean(formatPickupInstant("2026-12-19T19:00:00Z", NY, "Asia/Tokyo")),
    {
      primary: "Sun, Dec 20 · 4:00 AM",
      secondary: "Sat, Dec 19 · 2:00 PM at the pickup point",
    },
  );
  assert.equal(
    pickupTime("2026-12-19T19:00:00Z", NY, "America/Chicago"),
    "Sat, Dec 19 · 1:00 PM",
  );
  assert.equal(
    formatPickupInstant("not a time", NY, NY).primary,
    "Time unavailable",
  );
});

test("slot labels show the clock, the viewer's day only when it moves, and the point's clock only when it differs", () => {
  assert.deepEqual(
    formatPickupClock("2026-12-19T19:00:00Z", "2026-12-19T19:30:00Z", NY, NY),
    { clock: "2:00–2:30 PM" },
  );
  assert.deepEqual(
    formatPickupClock(
      "2026-12-19T19:00:00Z",
      "2026-12-19T19:30:00Z",
      NY,
      "Asia/Tokyo",
    ),
    {
      clock: "4:00–4:30 AM",
      day: "Sun, Dec 20",
      secondary: "2:00–2:30 PM at the pickup point",
    },
  );
});

test("day chips use the pickup point's calendar date without time-zone drift", () => {
  assert.deepEqual(dayChipLabel("2026-12-19"), {
    weekday: "Sat",
    day: "19",
    month: "Dec",
  });
  assert.deepEqual(dayChipLabel("2026-03-08"), {
    weekday: "Sun",
    day: "8",
    month: "Mar",
  });
  assert.equal(dayChipLabel("garbage").weekday, "");
  assert.equal(shiftDate("2026-03-07", 2), "2026-03-09");
  assert.equal(siteDate(NY, new Date("2026-12-19T03:00:00Z")), "2026-12-18");
});

test("parts of the day follow the pickup point's local hour", () => {
  const at = (iso: string, zone = NY) => partOfDay(iso, zone);
  assert.equal(at("2026-12-19T15:59:00Z"), "Morning"); // 10:59
  assert.equal(at("2026-12-19T16:59:00Z"), "Morning"); // 11:59
  assert.equal(at("2026-12-19T17:00:00Z"), "Afternoon"); // 12:00
  assert.equal(at("2026-12-19T21:59:00Z"), "Afternoon"); // 16:59
  assert.equal(at("2026-12-19T22:00:00Z"), "Evening"); // 17:00
  assert.equal(at("2026-12-19T05:00:00Z"), "Morning"); // 00:00, not 24
  assert.equal(at("2026-12-19T05:00:00Z", "Asia/Tokyo"), "Afternoon"); // 14:00
});

test("the viewer zone is a real zone and bad input degrades without throwing", () => {
  assert.ok(viewerZone().length > 0);
  assert.equal(
    formatPickupWindow(
      "2026-12-19T19:00:00Z",
      "2026-12-19T19:30:00Z",
      "Not/AZone",
      "Also/Not",
    ).primary,
    "Sat, Dec 19 · 7:00–7:30 PM",
  );
});

test("a slot label carries the viewer's day whenever it is not the chosen day's date", () => {
  // The chip is the pickup point's date; 1 PM EST is 3 AM the next day in Tokyo.
  assert.equal(
    formatPickupClock(
      "2026-12-19T18:00:00Z",
      "2026-12-19T18:30:00Z",
      NY,
      "Asia/Tokyo",
      "2026-12-19",
    ).day,
    "Sun, Dec 20",
  );
  assert.equal(
    formatPickupClock(
      "2026-12-19T14:00:00Z",
      "2026-12-19T14:30:00Z",
      NY,
      "Asia/Tokyo",
      "2026-12-19",
    ).day,
    undefined,
  );
  // Behind the point: 1 AM EST on the 20th is still the 19th in Los Angeles.
  assert.equal(
    formatPickupClock(
      "2026-12-20T06:00:00Z",
      "2026-12-20T06:30:00Z",
      NY,
      "America/Los_Angeles",
      "2026-12-20",
    ).day,
    "Sat, Dec 19",
  );
  // Grouping by the viewer's hour: the same instant is Evening in Tokyo, Afternoon in New York.
  assert.equal(partOfDay("2026-12-19T14:00:00Z", "Asia/Tokyo"), "Evening");
  assert.equal(partOfDay("2026-12-19T14:00:00Z", NY), "Morning");
});
