import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import type { Browser, BrowserContext, Page } from "@playwright/test";

const root = new URL("../../", import.meta.url);
const screenshots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
const forbidden = /GMT|UTC|[ECMP][SD]T\b|[+−-]\d\d:\d\d|America\/|Asia\//;

let browser: Browser;
test.before(async () => {
  if (process.env["INVENTORY_UI_BROWSER_TESTS"] !== "1") return;
  const { chromium } = await import("@playwright/test");
  browser = await chromium.launch({
    env: { ...process.env, TMPDIR: root.pathname },
    timeout: 10000,
  });
});
test.after(async () => {
  await browser?.close();
});

const NY = {
  key: "nyc",
  label: "Brooklyn pickup",
  area: "Fixture area",
  timezone: "America/New_York",
  revision: 1,
};
const LA = {
  key: "lax",
  label: "Los Angeles pickup",
  area: "Fixture area",
  timezone: "America/Los_Angeles",
  revision: 1,
};
const TODAY = "2026-12-19";

// Slots are written as the pickup point's own wall clock (December: EST -05:00, PST -08:00).
function slot(
  site: typeof NY,
  date: string,
  clock: string,
  minutes = 30,
): Record<string, unknown> {
  const offset = site.timezone === NY.timezone ? "-05:00" : "-08:00";
  const start = new Date(`${date}T${clock}:00${offset}`);
  const end = new Date(start.getTime() + minutes * 60_000);
  return {
    id: `${site.key}-${date}-${clock}`,
    siteKey: site.key,
    siteRevision: 1,
    date,
    timezone: site.timezone,
    startsAt: start.toISOString(),
    endsAt: end.toISOString(),
    label: "server label",
  };
}
const nyc = [
  slot(NY, "2026-12-19", "09:00"),
  slot(NY, "2026-12-19", "09:30"),
  slot(NY, "2026-12-19", "13:00"),
  slot(NY, "2026-12-19", "18:00"),
  slot(NY, "2026-12-21", "10:00"),
  slot(NY, "2026-12-21", "14:00"),
  slot(NY, "2026-12-24", "11:00"),
  slot(NY, "2026-12-28", "09:00"),
];
const lax = [slot(LA, "2026-12-19", "09:00"), slot(LA, "2026-12-30", "15:00")];

declare global {
  interface Window {
    fixtureReady?: boolean;
    mount(config: unknown): void;
    calls: { siteKey: string; from: string }[];
    confirms: { id: string; revision: number }[];
    helped: number;
    control: {
      load: "ok" | "fail";
      confirm: "ok" | "error" | "hold";
      release: (() => void) | null;
    };
  }
}

type Config = {
  mode?: "operator" | "customer";
  sites?: (typeof NY)[];
  current?: { siteKey: string; startsAt: string; endsAt: string } | null;
  disabledReason?: string;
  help?: boolean;
  slots?: Record<string, unknown[]>;
};

const fixtureScript = `
import { mountSlotPicker } from "/src/client/slot-picker.ts";
const add = (date, days) => {
  const value = new Date(date + "T12:00:00Z");
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
window.control = { load: "ok", confirm: "ok", release: null };
window.mount = (cfg) => {
  window.calls = [];
  window.confirms = [];
  window.helped = 0;
  window.picker = mountSlotPicker(document.getElementById("host"), {
    mode: cfg.mode,
    sites: cfg.sites,
    current: cfg.current,
    disabledReason: cfg.disabledReason,
    requestHelp: cfg.help ? () => { window.helped += 1; } : undefined,
    today: () => cfg.today,
    loadWeek: async (siteKey, from) => {
      window.calls.push({ siteKey, from });
      if (window.control.load === "fail") throw new Error("Times could not be loaded. Check your connection.");
      const last = add(from, 6);
      return {
        site: cfg.sites.find((site) => site.key === siteKey),
        settingsRevision: 1, orderRevision: 1, bookingRevision: null,
        slots: (cfg.slots[siteKey] ?? []).filter((item) => item.date >= from && item.date <= last),
      };
    },
    confirm: async (chosen, availability) => {
      window.confirms.push({ id: chosen.id, revision: availability.orderRevision });
      if (window.control.confirm === "error") throw new Error("That time was just taken. Refresh the times and choose another.");
      if (window.control.confirm === "hold") await new Promise((resolve) => { window.control.release = resolve; });
    },
  });
};
window.dispatchEvent(new Event("fixture-ready"));
window.fixtureReady = true;
`;

type Harness = "inventory" | "public";
const styles = async (names: string[]) =>
  (
    await Promise.all(
      names.map((name) =>
        readFile(new URL(`src/styles/${name}`, root), "utf8"),
      ),
    )
  ).join("\n");

async function open(
  harness: Harness,
  config: Config = {},
  context: { width?: number; timezoneId?: string; height?: number } = {},
): Promise<{ page: Page; context: BrowserContext }> {
  const css =
    harness === "inventory"
      ? await styles([
          "admin.css",
          "inventory-tokens.css",
          "inventory-theme.css",
          "inventory-controls.css",
          "inventory-primitives.css",
          "inventory-pickups.css",
          "slot-picker.css",
        ])
      : // The public site loads pickup.css and no inventory tokens.
        await styles(["pickup.css", "slot-picker.css"]);
  const body =
    harness === "inventory"
      ? `<div class="inventory-pages"><div id="host"></div></div>`
      : `<main class="pickup-app pickup-customer"><section class="pickup-card"><div id="host"></div></section></main>`;
  const browserContext = await browser.newContext({
    viewport: { width: context.width ?? 390, height: context.height ?? 844 },
    timezoneId: context.timezoneId ?? "America/New_York",
    locale: "en-US",
  });
  const page = await browserContext.newPage();
  page.setDefaultTimeout(5000);
  await page.route("https://picker.example.invalid/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".ts"))
      return route.fulfill({
        contentType: "text/javascript",
        body: stripTypeScriptTypes(
          await readFile(new URL(path.slice(1), root), "utf8"),
          { mode: "transform" },
        ),
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Slot picker fixture</title><style>body{margin:0;padding:16px;font-family:Arial,sans-serif}${css}</style></head><body class="${harness === "inventory" ? "admin-app inventory-themed" : ""}">${body}<script type="module">${fixtureScript}</script></body></html>`,
    });
  });
  await page.goto("https://picker.example.invalid/fixture");
  await page.waitForFunction(() => window.fixtureReady === true);
  const sites = config.sites ?? [NY];
  const slots = config.slots ?? { nyc, lax };
  await page.evaluate((cfg) => window.mount(cfg), {
    mode: "customer",
    current: null,
    today: TODAY,
    ...config,
    sites,
    slots,
  } as never);
  return { page, context: browserContext };
}

const days = (page: Page) => page.locator(".sp-day");
const times = (page: Page) => page.locator(".sp-time");
async function ready(page: Page) {
  await page.waitForFunction(
    () => !document.querySelector(".sp-times[aria-busy='true']"),
  );
}
const calls = (page: Page) => page.evaluate(() => window.calls);

async function audit(page: Page) {
  return page.evaluate(() => {
    const visible = (node: Element) => {
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.height > 0;
    };
    const targets = [
      ...document.querySelectorAll(
        ".slot-picker .sp-day, .slot-picker .sp-time, .slot-picker button, .slot-picker select",
      ),
    ].filter(visible);
    const name = (node: Element) =>
      (node.textContent || node.tagName).trim().slice(0, 24);
    const rects = targets.map((node) => ({
      node,
      box: node.getBoundingClientRect(),
    }));
    const overlaps: string[] = [];
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i]!.box;
        const b = rects[j]!.box;
        if (
          Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
          Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
        )
          overlaps.push(`${name(rects[i]!.node)} x ${name(rects[j]!.node)}`);
      }
    return {
      pageOverflow:
        document.documentElement.scrollWidth > window.innerWidth ||
        document.body.scrollWidth > window.innerWidth,
      outside: rects
        .filter(
          ({ box }) => box.left < -0.5 || box.right > window.innerWidth + 0.5,
        )
        .map(({ node }) => name(node)),
      small: rects
        .filter(({ box }) => box.width < 43.5 || box.height < 43.5)
        .map(({ node, box }) => `${name(node)} ${box.width}x${box.height}`),
      clipped: [...document.querySelectorAll(".slot-picker *:not(.sp-sr)")]
        .filter(
          (node) => node.scrollWidth > node.clientWidth + 1 && visible(node),
        )
        .filter((node) => getComputedStyle(node).display !== "inline")
        .map(name),
      overlaps,
      count: targets.length,
    };
  });
}

domTest(
  "a single pickup point hides the chooser and offers a week of day chips",
  async () => {
    const { page, context } = await open("public");
    try {
      await ready(page);
      assert.equal(await page.locator(".sp-select").isVisible(), false);
      assert.equal(await days(page).count(), 7);
      assert.deepEqual(await calls(page), [{ siteKey: "nyc", from: TODAY }]);
      const first = days(page).first();
      assert.match(await first.innerText(), /Today\s+19\s+Dec\s+4 times/);
      const empty = days(page).nth(1);
      assert.match(await empty.innerText(), /None/);
      assert.equal(await empty.locator("input").isDisabled(), true);
      // Today is preselected; times are grouped by the point's part of day.
      assert.equal(await first.locator("input").isChecked(), true);
      assert.deepEqual(
        await page.locator(".sp-group .sp-legend").allInnerTexts(),
        ["Morning", "Afternoon", "Evening"],
      );
      assert.deepEqual(
        (await times(page).allInnerTexts()).map((text) => text.trim()),
        ["9:00–9:30 AM", "9:30–10:00 AM", "1:00–1:30 PM", "6:00–6:30 PM"],
      );
      assert.equal(await page.locator(".sp-summary").isVisible(), false);
    } finally {
      await context.close();
    }
  },
);

domTest(
  "several pickup points show a chooser and each point loads its own week",
  async () => {
    const { page, context } = await open("inventory", { sites: [NY, LA] });
    try {
      await ready(page);
      const select = page.locator(".sp-select");
      assert.equal(await select.isVisible(), true);
      assert.equal(await select.inputValue(), "nyc");
      await select.selectOption("lax");
      await page.waitForFunction(() => window.calls.length === 2);
      await ready(page);
      assert.deepEqual(await calls(page), [
        { siteKey: "nyc", from: TODAY },
        { siteKey: "lax", from: TODAY },
      ]);
      // 9:00 AM at the Los Angeles point is 12:00 PM for a New York viewer.
      assert.equal(await times(page).count(), 1);
      assert.match(await times(page).first().innerText(), /12:00–12:30 PM/);
      assert.match(
        await times(page).first().innerText(),
        /9:00–9:30 AM at the pickup point/,
      );
    } finally {
      await context.close();
    }
  },
);

domTest(
  "weeks page forward and back in seven-day steps and stop at the horizon",
  async () => {
    const { page, context } = await open("public", { help: true });
    try {
      await ready(page);
      const previous = page.getByRole("button", {
        name: "Previous week",
        exact: true,
      });
      const next = page.getByRole("button", { name: "Next week", exact: true });
      assert.equal(await previous.isDisabled(), true);
      assert.match(
        await page.locator(".sp-range").innerText(),
        /Dec 19 – Dec 25/,
      );
      await next.click();
      await ready(page);
      assert.match(
        await page.locator(".sp-range").innerText(),
        /Dec 26 – Jan 1/,
      );
      assert.equal(await previous.isEnabled(), true);
      // Dec 28 is the first day with openings in week two and is chosen for you.
      assert.match(
        (await times(page).first().innerText()).trim(),
        /9:00–9:30 AM/,
      );
      await next.click();
      await ready(page);
      await next.click();
      await ready(page);
      assert.equal(await next.isDisabled(), true);
      assert.match(
        await page.locator(".sp-range").innerText(),
        /Jan 9 – Jan 15/,
      );
      assert.deepEqual(
        (await calls(page)).map((call) => call.from),
        [TODAY, "2026-12-26", "2027-01-02", "2027-01-09"],
      );
      // Focus never falls to the page when the clicked button turns off.
      assert.equal(
        await page.evaluate(() => document.activeElement === document.body),
        false,
      );
      await previous.click();
      await ready(page);
      assert.match(
        await page.locator(".sp-range").innerText(),
        /Jan 2 – Jan 8/,
      );
    } finally {
      await context.close();
    }
  },
);

domTest(
  "an empty week says so, offers the next week and help, and recovers",
  async () => {
    const { page, context } = await open("public", { help: true });
    try {
      await ready(page);
      await page
        .getByRole("button", { name: "Next week", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Next week", exact: true })
        .click();
      await ready(page);
      const state = page.locator(".sp-state");
      assert.match(
        await state.innerText(),
        /No openings this week\. Try next week\./,
      );
      assert.equal(await times(page).count(), 0);
      for (let index = 0; index < 7; index++)
        assert.equal(
          await days(page).nth(index).locator("input").isDisabled(),
          true,
        );
      await page.getByRole("button", { name: "Request help" }).click();
      assert.equal(await page.evaluate(() => window.helped), 1);
      await page.getByRole("button", { name: "Look at next week" }).click();
      await ready(page);
      assert.equal((await calls(page)).at(-1)?.from, "2027-01-09");
      assert.match(
        await page.locator(".sp-state").innerText(),
        /no later weeks/,
      );
      assert.equal(
        await page.getByRole("button", { name: "Request help" }).count(),
        1,
      );
    } finally {
      await context.close();
    }
  },
);

domTest(
  "a load failure shows a retry; help appears only when the caller provides it",
  async () => {
    const { page, context } = await open("public");
    try {
      await ready(page);
      await page.evaluate(() => (window.control.load = "fail"));
      await page
        .getByRole("button", { name: "Next week", exact: true })
        .click();
      await page.getByText("Times could not be loaded").waitFor();
      assert.equal(
        await page.getByRole("button", { name: "Request help" }).count(),
        0,
      );
      await page.evaluate(() => (window.control.load = "ok"));
      await page.getByRole("button", { name: "Try again" }).click();
      await ready(page);
      assert.equal(await times(page).count(), 1);
    } finally {
      await context.close();
    }
  },
);

domTest(
  "choosing and changing a time updates one summary and one confirm button",
  async () => {
    const { page, context } = await open("public");
    try {
      await ready(page);
      const confirm = page.locator(".sp-summary .sp-primary");
      await times(page).nth(0).click();
      const summary = page.locator(".sp-summary");
      assert.equal(await summary.isVisible(), true);
      assert.match(await summary.innerText(), /Your pickup time/);
      assert.match(await summary.innerText(), /Sat, Dec 19 · 9:00–9:30 AM/);
      assert.match(await summary.innerText(), /Brooklyn pickup/);
      assert.equal((await confirm.innerText()).trim(), "Confirm pickup time");
      await times(page).nth(2).click();
      assert.match(await summary.innerText(), /Sat, Dec 19 · 1:00–1:30 PM/);
      assert.equal(await page.locator(".sp-time input:checked").count(), 1);
      // Another day clears the choice: nothing is selected until you pick a time.
      await days(page).nth(2).click();
      assert.equal(await summary.isVisible(), false);
      await times(page).nth(0).click();
      assert.match(await summary.innerText(), /Mon, Dec 21 · 10:00–10:30 AM/);
      // Nothing was reserved by choosing.
      assert.equal(await page.evaluate(() => window.confirms.length), 0);
      assert.equal(await page.getByRole("checkbox").count(), 0);
    } finally {
      await context.close();
    }
  },
);

domTest("operator copy never says 'your'; customer copy does", async () => {
  const operator = await open("inventory", { mode: "operator" });
  try {
    await ready(operator.page);
    await times(operator.page).first().click();
    const text = await operator.page.locator(".sp-summary").innerText();
    assert.match(text, /Pickup time/);
    assert.doesNotMatch(text, /[Yy]our/);
  } finally {
    await operator.context.close();
  }
  const current = {
    siteKey: "nyc",
    startsAt: String(nyc[0]!["startsAt"]),
    endsAt: String(nyc[0]!["endsAt"]),
  };
  for (const mode of ["operator", "customer"] as const) {
    const { page, context } = await open("public", { mode, current });
    try {
      await ready(page);
      await times(page).first().click();
      assert.equal(
        (await page.locator(".sp-summary .sp-primary").innerText()).trim(),
        mode === "operator"
          ? "Already the booked time"
          : "This is already your pickup time",
      );
    } finally {
      await context.close();
    }
  }
});

domTest("a booked time is marked and moving it says so", async () => {
  const current = {
    siteKey: "nyc",
    startsAt: String(nyc[2]!["startsAt"]),
    endsAt: String(nyc[2]!["endsAt"]),
  };
  const { page, context } = await open("inventory", {
    current,
    mode: "operator",
  });
  try {
    await ready(page);
    assert.match(await times(page).nth(2).innerText(), /Current time/);
    const confirm = page.locator(".sp-summary .sp-primary");
    await times(page).nth(2).click();
    assert.equal(await confirm.isDisabled(), true);
    await times(page).nth(0).click();
    assert.equal(
      (await confirm.innerText()).trim(),
      "Move pickup to this time",
    );
    assert.match(
      await page.locator(".sp-summary").innerText(),
      /New pickup time/,
    );
    assert.equal(await confirm.isEnabled(), true);
  } finally {
    await context.close();
  }
});

domTest(
  "confirm shows a busy state, locks the controls, then saves and refreshes",
  async () => {
    const { page, context } = await open("public");
    try {
      await ready(page);
      await page.evaluate(() => (window.control.confirm = "hold"));
      await times(page).nth(1).click();
      const confirm = page.locator(".sp-summary .sp-primary");
      await confirm.click();
      assert.equal((await confirm.innerText()).trim(), "Saving…");
      assert.equal(await confirm.isDisabled(), true);
      assert.equal(
        await page.locator(".slot-picker").getAttribute("aria-busy"),
        "true",
      );
      assert.equal(
        await times(page).first().locator("input").isDisabled(),
        true,
      );
      assert.equal(
        await page
          .getByRole("button", { name: "Next week", exact: true })
          .isDisabled(),
        true,
      );
      assert.deepEqual(await page.evaluate(() => window.confirms), [
        { id: "nyc-2026-12-19-09:30", revision: 1 },
      ]);
      await page.evaluate(() => window.control.release?.());
      await page.waitForFunction(() => window.calls.length === 2);
      await ready(page);
      assert.equal(await page.locator(".sp-summary").isVisible(), false);
      assert.match(await times(page).nth(1).innerText(), /Current time/);
      assert.equal(
        await page.locator(".slot-picker").getAttribute("aria-busy"),
        "false",
      );
      // Focus lands on the stable week heading, and the saved announcement
      // is the one left in the live region (not "Loading available times").
      assert.equal(
        await page.evaluate(() => document.activeElement?.className),
        "sp-range",
      );
      await page.waitForFunction(
        () =>
          document.querySelector(".sp-sr")?.textContent ===
          "Pickup time saved.",
      );
    } finally {
      await context.close();
    }
  },
);

domTest(
  "a failed confirm shows the message inline, keeps the choice, and offers fresh times",
  async () => {
    const { page, context } = await open("public");
    try {
      await ready(page);
      await page.evaluate(() => (window.control.confirm = "error"));
      await times(page).nth(3).click();
      await page.locator(".sp-summary .sp-primary").click();
      const alert = page.getByRole("alert");
      await alert.waitFor();
      assert.match(await alert.innerText(), /just taken/);
      assert.equal(await page.locator(".sp-time input:checked").count(), 1);
      const confirm = page.locator(".sp-summary .sp-primary");
      assert.equal(await confirm.isEnabled(), true);
      assert.equal((await confirm.innerText()).trim(), "Confirm pickup time");
      await page.getByRole("button", { name: "Refresh times" }).click();
      await page.waitForFunction(() => window.calls.length === 2);
      await ready(page);
      assert.equal(await page.getByRole("alert").isVisible(), false);
      assert.equal(await page.locator(".sp-summary").isVisible(), false);
    } finally {
      await context.close();
    }
  },
);

domTest(
  "a disabled order explains itself instead of showing a picker",
  async () => {
    const { page, context } = await open("public", {
      disabledReason: "Pickup is closed for this order.",
    });
    try {
      assert.match(await page.locator("#host").innerText(), /Pickup is closed/);
      assert.equal(await page.locator(".sp-day").count(), 0);
      assert.equal(await page.locator("button").count(), 0);
      assert.deepEqual(await calls(page), []);
    } finally {
      await context.close();
    }
  },
);

domTest("the whole picker works from the keyboard", async () => {
  const { page, context } = await open("inventory", { mode: "operator" });
  try {
    await ready(page);
    const radio = (date: string) => page.locator(`[data-date="${date}"] input`);
    await radio(TODAY).focus();
    // Dec 20 has no openings, so the arrow skips straight to Dec 21.
    await page.keyboard.press("ArrowRight");
    assert.equal(await radio("2026-12-21").isChecked(), true);
    assert.equal(
      await radio("2026-12-21").evaluate((n) => n === document.activeElement),
      true,
    );
    assert.match(
      (await times(page).first().innerText()).trim(),
      /10:00–10:30 AM/,
    );
    await page.keyboard.press("ArrowLeft");
    assert.equal(await radio(TODAY).isChecked(), true);
    // Tab leaves the day group for the times, which is one group with arrow keys.
    await page.keyboard.press("Tab");
    assert.equal(
      await page.evaluate(
        () => document.activeElement?.closest(".sp-time") !== null,
      ),
      true,
    );
    await page.keyboard.press("ArrowDown");
    assert.match(
      await page.locator(".sp-summary").innerText(),
      /9:00–9:30 AM|9:30–10:00 AM/,
    );
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Space");
    assert.equal(await page.locator(".sp-time input:checked").count(), 1);
    await page.keyboard.press("Enter");
    assert.equal(
      await page.evaluate(() => document.activeElement?.className ?? ""),
      "sp-btn sp-primary",
    );
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.confirms.length === 1);
    await page.waitForFunction(() => window.calls.length === 2);
    await ready(page);
    // Every control shows a visible focus ring.
    await radio(TODAY).focus();
    await page.keyboard.press("Tab");
    const outline = await page.evaluate(() => {
      const label = document.activeElement?.closest(".sp-time");
      return label ? getComputedStyle(label).outlineStyle : "none";
    });
    assert.equal(outline, "solid");
  } finally {
    await context.close();
  }
});

for (const zone of ["America/New_York", "Asia/Tokyo", "America/Los_Angeles"]) {
  domTest(
    `times are shown in the viewer's own zone (${zone}) and never carry zone text`,
    async () => {
      const { page, context } = await open("public", {}, { timezoneId: zone });
      try {
        await ready(page);
        const read = async () =>
          (await times(page).allInnerTexts()).map((text) =>
            text.replace(/\s+/g, " ").trim(),
          );
        const labels = await read();
        if (zone === "America/New_York")
          assert.deepEqual(labels, [
            "9:00–9:30 AM",
            "9:30–10:00 AM",
            "1:00–1:30 PM",
            "6:00–6:30 PM",
          ]);
        if (zone === "Asia/Tokyo") {
          // Groups follow Tokyo's clock: 1 PM and 6 PM EST are 3 AM and 8 AM on
          // Sunday (Morning, with their own day), 9:00 and 9:30 AM EST are the
          // same Saturday night (Evening). The chip is still Saturday Dec 19.
          assert.deepEqual(
            await page.locator(".sp-group .sp-legend").allInnerTexts(),
            ["Morning", "Evening"],
          );
          assert.deepEqual(labels, [
            "Sun, Dec 20 3:00–3:30 AM 1:00–1:30 PM at the pickup point",
            "Sun, Dec 20 8:00–8:30 AM 6:00–6:30 PM at the pickup point",
            "11:00–11:30 PM 9:00–9:30 AM at the pickup point",
            "11:30 PM–12:00 AM 9:30–10:00 AM at the pickup point",
          ]);
          assert.match(
            await page.locator(".sp-day.sp-day").first().innerText(),
            /Today\s+19\s+Dec\s+4 times/,
          );
        }
        if (zone === "America/Los_Angeles")
          assert.deepEqual(labels, [
            "6:00–6:30 AM 9:00–9:30 AM at the pickup point",
            "6:30–7:00 AM 9:30–10:00 AM at the pickup point",
            "10:00–10:30 AM 1:00–1:30 PM at the pickup point",
            "3:00–3:30 PM 6:00–6:30 PM at the pickup point",
          ]);
        await times(page)
          .filter({ hasText: zone === "Asia/Tokyo" ? "11:00–11:30 PM" : "" })
          .first()
          .click();
        if (screenshots) {
          await mkdir(screenshots, { recursive: true });
          await page.waitForTimeout(400);
          await page.screenshot({
            path: `${screenshots}/slot-picker-zone-${zone.split("/")[1]}-${Date.now()}.png`,
            fullPage: true,
          });
        }
        const text = await page.locator("#host").innerText();
        assert.doesNotMatch(text, forbidden);
        assert.doesNotMatch(
          await page.locator("#host").evaluate((node) => node.innerHTML),
          /GMT|UTC\b|America\/|Asia\//,
        );
        if (zone === "Asia/Tokyo")
          assert.match(
            await page.locator(".sp-summary").innerText(),
            /Sat, Dec 19 · 11:00–11:30 PM\s+9:00–9:30 AM at the pickup point/,
          );
      } finally {
        await context.close();
      }
    },
  );
}

for (const harness of ["inventory", "public"] as const)
  for (const width of [320, 360, 390])
    for (const zone of ["America/New_York", "Asia/Tokyo"])
      domTest(
        `${harness} picker at ${width}px (${zone}) never scrolls sideways, overlaps, or shrinks a target below 44px`,
        async () => {
          const { page, context } = await open(
            harness,
            { sites: [NY, LA], help: true, mode: "operator" },
            { width, timezoneId: zone },
          );
          try {
            await ready(page);
            await times(page).nth(2).click();
            const idle = await audit(page);
            assert.ok(idle.count > 12, "controls were measured");
            assert.deepEqual(
              { ...idle, count: 0 },
              {
                pageOverflow: false,
                outside: [],
                small: [],
                clipped: [],
                overlaps: [],
                count: 0,
              },
              `${harness} ${width} ${zone}`,
            );
            await page.locator(".sp-select").selectOption("lax");
            await page.waitForFunction(() => window.calls.length === 2);
            await ready(page);
            await page.evaluate(() => (window.control.confirm = "error"));
            await times(page).first().click();
            await page.locator(".sp-summary .sp-primary").click();
            await page.getByRole("alert").waitFor();
            const failed = await audit(page);
            assert.deepEqual(
              { ...failed, count: 0 },
              {
                pageOverflow: false,
                outside: [],
                small: [],
                clipped: [],
                overlaps: [],
                count: 0,
              },
            );
            if (screenshots) {
              await mkdir(screenshots, { recursive: true });
              await page.waitForTimeout(400);
              await page.screenshot({
                path: `${screenshots}/slot-picker-${harness}-${width}-${zone.split("/")[1]}-${Date.now()}.png`,
                fullPage: true,
              });
            }
          } finally {
            await context.close();
          }
        },
      );
