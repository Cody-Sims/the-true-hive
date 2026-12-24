import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { OperatorPickupOrder } from "../../src/domain/pickup.ts";
import {
  appointmentWindow,
  classifyOrder,
  deskFilterHref,
  parseDeskFilter,
} from "../../src/client/pickup-desk.ts";
import {
  selectedLocationKey,
  writeSelectedLocation,
} from "../../src/components/pickup/location-query.ts";

const root = new URL("../../", import.meta.url);
const scopedStyles = new Map<string, string>();

async function moduleUrl(file: URL): Promise<string> {
  const source = await readFile(file, "utf8");
  const compiled = file.pathname.endsWith(".astro")
    ? transform(source, {
        filename: file.pathname,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
      })
    : null;
  if (compiled) scopedStyles.set(file.href, compiled.css.join("\n"));
  let code =
    compiled?.code ?? stripTypeScriptTypes(source, { mode: "transform" });
  const [imports] = parse(code);
  for (const item of [...imports].reverse()) {
    if (!item.specifier) continue;
    const path = item.specifier;
    const resolved = path.endsWith(".css")
      ? "data:text/javascript,export default {}"
      : path.startsWith(".")
        ? await moduleUrl(new URL(path, file))
        : import.meta.resolve(path);
    code = code.slice(0, item.start) + resolved + code.slice(item.end);
  }
  return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
}

const locals = {
  nonce: "pickups-ui-test",
  admin: { uid: "synthetic-uid", actorId: "synthetic-actor" },
  csrfToken: "synthetic-admin-token",
};

function operatorOrder(
  patch: Partial<OperatorPickupOrder> = {},
): OperatorPickupOrder {
  return {
    id: "a1b2c3d4-0000-4000-8000-000000000000",
    state: "paid",
    revision: 1,
    createdAt: "2026-12-01T10:00:00Z",
    stockLocationKey: "synthetic-stock",
    booking: null,
    helpRequested: false,
    buyerAccessRevoked: false,
    customerFirstName: null,
    lines: [],
    sites: [],
    ...patch,
  };
}
const booking = {
  id: "synthetic-booking",
  orderId: "a1b2c3d4-0000-4000-8000-000000000000",
  siteKey: "synthetic-point",
  siteLabel: "Synthetic pickup point",
  timezone: "America/New_York",
  startsAt: "2026-12-18T15:00:00Z",
  endsAt: "2026-12-18T15:30:00Z",
  travelBufferMinutes: 0,
  status: "scheduled" as const,
  rescheduleCutoffHours: 1,
  revision: 2,
};

test("desk status groups follow help, review, appointment and completion state", () => {
  assert.deepEqual(
    [
      operatorOrder({ helpRequested: true, booking }),
      operatorOrder({ booking: { ...booking, status: "needs_review" } }),
      operatorOrder(),
      operatorOrder({ booking }),
      operatorOrder({ state: "picked_up", booking }),
      operatorOrder({ state: "refunded", booking }),
    ].map((order) => classifyOrder(order).group),
    [
      "attention",
      "attention",
      "needs-appointment",
      "scheduled",
      "picked-up",
      "other",
    ],
  );
  assert.equal(
    classifyOrder(
      operatorOrder({
        state: "picked_up",
        booking: { ...booking, status: "needs_review" },
      }),
    ).group,
    "picked-up",
  );
});

test("appointment times are concise, in the viewer's zone, and never show a zone or offset", () => {
  const same = appointmentWindow(booking, "America/New_York");
  assert.equal(same, "Fri, Dec 18 · 10:00–10:30 AM");
  const elsewhere = appointmentWindow(booking, "America/Chicago");
  assert.equal(
    elsewhere,
    "Fri, Dec 18 · 9:00–9:30 AM (10:00–10:30 AM at the pickup point)",
  );
  assert.equal(
    appointmentWindow(booking, "Asia/Tokyo"),
    "Sat, Dec 19 · 12:00–12:30 AM (Fri, Dec 18 · 10:00–10:30 AM at the pickup point)",
  );
  // Without a DOM (server render) the pickup point's own clock is the fallback.
  assert.equal(appointmentWindow(booking), same);
  for (const text of [same, elsewhere])
    assert.doesNotMatch(text, /GMT|UTC|[ECMP][SD]T\b|[+−-]\d\d:\d\d|America\//);
});

test("the desk filter is read from a validated ?status= value", () => {
  const keys = ["attention", "scheduled"];
  assert.equal(parseDeskFilter("?status=scheduled", keys), "scheduled");
  assert.equal(parseDeskFilter("?status=<script>", keys), "all");
  assert.equal(parseDeskFilter("", keys), "all");
  assert.equal(deskFilterHref("all"), "?");
  assert.equal(deskFilterHref("attention"), "?status=attention");
});

test("/inventory/locations accepts ?location= and the legacy ?stock=, and never emits empty params", () => {
  assert.equal(
    selectedLocationKey(new URLSearchParams("location=main-room")),
    "main-room",
  );
  assert.equal(
    selectedLocationKey(new URLSearchParams("stock=legacy-room")),
    "legacy-room",
  );
  assert.equal(
    selectedLocationKey(new URLSearchParams("location=new&stock=old")),
    "new",
  );
  assert.equal(selectedLocationKey(new URLSearchParams("location=")), "");
  const url = new URL(
    "https://inventory.example.invalid/inventory/locations?stock=legacy-room#pickup-points",
  );
  writeSelectedLocation(url, "main room");
  assert.equal(selectedLocationKey(url.searchParams), "main room");
  assert.equal(url.searchParams.has("stock"), false);
  writeSelectedLocation(url, "");
  assert.equal(url.search, "");
  assert.equal(url.hash, "#pickup-points");
});

test("Pickups uses one name and one heading, on the shared page template", async () => {
  const component = await import(
    await moduleUrl(new URL("src/pages/inventory/pickups.astro", root))
  );
  const container = await AstroContainer.create();
  const response = await container.renderToResponse(component.default, {
    request: new Request("https://inventory.example.invalid/inventory/pickups"),
    locals,
  });
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.equal(html.match(/<h1\b/g)?.length, 1);
  assert.match(html, /<h1[^>]*>Pickups<\/h1>/);
  assert.match(html, /class="inventory-pages inventory-pickups"/);
  assert.match(html, /aria-label="Breadcrumb"[\s\S]*Orders[\s\S]*Pickups/);
  assert.doesNotMatch(
    html,
    /Appointment desk|Pickup appointments|Orders \/ Fulfillment|Orders &amp; physical pickup/,
  );
  assert.doesNotMatch(
    html,
    /<h2[^>]*>\s*(Pickups|Appointment desk)/,
    "no second heading repeats the h1",
  );
  const tabs = html.indexOf("workspace-tabs");
  assert.ok(
    tabs > html.indexOf('class="inventory-pages') &&
      tabs < html.indexOf("admin-page-intro"),
    "tabs are the first child of the page wrapper",
  );
});

test("the operator desk does not load the public pickup stylesheet or legacy badge/notice classes", async () => {
  const source = await readFile(
    new URL("src/components/pickup/AdminPickup.astro", root),
    "utf8",
  );
  assert.doesNotMatch(source, /styles\/pickup\.css/);
  const client = await readFile(new URL("src/client/pickup.ts", root), "utf8");
  assert.doesNotMatch(client, /inventory-state|admin-notice/);
});

test("pickup client copy and styles keep one name and no serif under the inventory theme", async () => {
  for (const file of [
    "src/client/pickup.ts",
    "src/client/pickup-desk.ts",
    "src/components/pickup/AdminPickup.astro",
    "src/components/admin/LocationWorkspace.astro",
    "src/pages/inventory/store.astro",
  ]) {
    const source = await readFile(new URL(file, root), "utf8");
    assert.doesNotMatch(
      source,
      /Appointment desk|Pickup appointments|Orders \/ Fulfillment|View pickup appointments/,
      file,
    );
  }
  for (const file of [
    "src/styles/locations.css",
    "src/styles/inventory-pickups.css",
  ]) {
    assert.doesNotMatch(
      await readFile(new URL(file, root), "utf8"),
      /Georgia|(?<!sans-)serif/,
      file,
    );
  }
});

const deskOrders = [
  operatorOrder({
    id: "a1b2c3d4-0000-4000-8000-000000000001",
    customerFirstName: "Alex",
    lines: [
      { title: "The True Soap", quantity: 2 },
      { title: "Honey", quantity: 1 },
      { title: "Balm", quantity: 1 },
    ],
    booking,
  }),
  operatorOrder({
    id: "a1b2c3d4-0000-4000-8000-000000000002",
    helpRequested: true,
    lines: [{ title: "Honey", quantity: 1 }],
  }),
  operatorOrder({
    id: "a1b2c3d4-0000-4000-8000-000000000003",
    state: "picked_up",
    booking: { ...booking, status: "completed" as const },
  }),
];
const pickupSite = {
  key: "synthetic-point",
  label: "Synthetic pickup point",
  area: "Fixture only",
  timezone: "America/New_York",
  revision: 3,
  active: true,
  privateInstructions: "",
  stockLocationKeys: ["synthetic-stock"],
  slotMinutes: 30,
  capacity: 1,
  noticeHours: 0,
  horizonDays: 28,
  rescheduleCutoffHours: 1,
  travelBufferMinutes: 0,
  weekly: { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [], 6: [] },
  exceptions: {},
};
const dashboard = {
  settings: { enabled: true, revision: 2 },
  sites: [pickupSite],
  stockLocations: [{ key: "synthetic-stock", label: "Synthetic stock room" }],
  orders: deskOrders,
  truncated: false,
};

test("the desk is readable without script: server-rendered rows put the time first, then who and what, with order anchors", async () => {
  const component = await import(
    await moduleUrl(new URL("src/components/pickup/AdminPickup.astro", root))
  );
  const container = await AstroContainer.create();
  const render = (search = "") =>
    container.renderToString(component.default, {
      props: { view: "appointments", initial: dashboard },
      request: new Request(
        `https://inventory.example.invalid/inventory/pickups${search}`,
      ),
      locals,
    });
  const html = await render();
  assert.match(html, /data-pickup-ssr/);
  assert.match(html, /id="order-a1b2c3d4-0000-4000-8000-000000000001"/);
  const row = html.match(
    /<article[^>]*id="order-a1b2c3d4-0000-4000-8000-000000000001"[\s\S]*?<\/article>/,
  )![0];
  assert.ok(row.indexOf("Fri, Dec 18") < row.indexOf("Alex"));
  assert.match(row, /2x The True Soap, 1x Honey \+1 more/);
  assert.match(row, /#A1B2C3D4/);
  assert.match(row, /href="\/inventory\/orders\/a1b2c3d4-0000/);
  assert.doesNotMatch(html, /@|[0-9a-f]{64}/, "no email or hash on the desk");
  assert.match(html, /<a href="\?status=scheduled"[^>]*>\s*Scheduled \(1\)/);
  assert.match(
    await render("?status=scheduled"),
    /aria-current="true"[^>]*>\s*Scheduled/,
  );
  const filtered = await render("?status=scheduled");
  assert.doesNotMatch(filtered, /000000000002/);
  assert.match(
    await container.renderToString(component.default, {
      props: { view: "appointments", unavailable: true },
      locals,
    }),
    /data-read-state="unavailable"/,
  );
});

const browserTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;

browserTest(
  "the desk on a phone shows the first record in the first screen, keeps every target at 44px and never scrolls sideways",
  async () => {
    const { chromium } = await import("@playwright/test");
    const component = await import(
      await moduleUrl(new URL("src/pages/inventory/pickups.astro", root))
    );
    const container = await AstroContainer.create();
    const html = await (
      await container.renderToResponse(component.default, {
        request: new Request(
          "https://pickup.example.invalid/inventory/pickups",
        ),
        locals,
      })
    ).text();
    let css = "";
    for (const file of [
      "admin",
      "hive-type",
      "inventory-tokens",
      "inventory-theme",
      "inventory-controls",
      "inventory-primitives",
      "inventory-shell",
      "confirm-dialog",
      "inventory-pages",
      "inventory-pickups",
    ])
      css += await readFile(new URL(`src/styles/${file}.css`, root), "utf8");
    css += [...scopedStyles.values()].join("\n");
    const orders = Array.from({ length: 12 }, (_, index) => {
      const id = `a1b2c3d4-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`;
      return operatorOrder({
        id,
        helpRequested: index < 2,
        customerFirstName: index % 2 ? "Sam" : null,
        lines: [{ title: "The True Soap", quantity: 1 + index }],
        booking:
          index % 3
            ? {
                ...booking,
                orderId: id,
                startsAt: `2026-12-${10 + index}T15:00:00Z`,
                endsAt: `2026-12-${10 + index}T15:30:00Z`,
              }
            : null,
      });
    });
    const browser = await chromium.launch({
      env: { ...process.env, TMPDIR: root.pathname },
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      await page.route("https://pickup.example.invalid/**", async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname === "/api/admin/pickup")
          return route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({ ...dashboard, orders }),
          });
        if (url.searchParams.has("astro"))
          return route.fulfill({ contentType: "text/javascript", body: "" });
        if (url.pathname.endsWith(".ts"))
          return route.fulfill({
            contentType: "text/javascript",
            body: stripTypeScriptTypes(
              await readFile(new URL(url.pathname.slice(1), root), "utf8"),
              { mode: "transform" },
            ),
          });
        return route.fulfill({
          contentType: "text/html",
          body: html
            .replace("</head>", `<style>${css}</style></head>`)
            .replace(
              "</body>",
              '<script type="module" src="/src/client/pickup.ts"></script><script type="module" src="/src/client/inventory-nav.ts"></script></body>',
            ),
        });
      });
      await page.goto("https://pickup.example.invalid/inventory/pickups");
      await page
        .locator("[data-pickup-order]")
        .first()
        .waitFor({ timeout: 4000 })
        .catch(async (error) => {
          throw new Error(
            `${error.message}\n${await page.locator("[data-pickup-status]").innerText()}`,
          );
        });
      if (process.env["INVENTORY_UI_SCREENSHOT_DIR"])
        await page.screenshot({
          path: `${process.env["INVENTORY_UI_SCREENSHOT_DIR"]}/pickups-phone-v7.png`,
        });
      const first = await page
        .locator(".pickup-row-link")
        .first()
        .boundingBox();
      assert.ok(
        first && first.y + first.height <= 844,
        `first record at ${first?.y}`,
      );
      const overflowing = await page.evaluate(() => {
        const clipped = (node: Element) => {
          for (
            let up = node.parentElement;
            up && up !== document.body;
            up = up.parentElement
          )
            if (/auto|scroll|hidden/.test(getComputedStyle(up).overflowX))
              return true;
          return false;
        };
        return document.documentElement.scrollWidth <= innerWidth
          ? []
          : [...document.querySelectorAll("body *")]
              .filter(
                (node) =>
                  node.getBoundingClientRect().right > innerWidth + 1 &&
                  !clipped(node),
              )
              .slice(0, 5)
              .map(
                (node) =>
                  `${node.tagName}.${node.className} ${node.textContent?.slice(0, 20)}`,
              );
      });
      assert.deepEqual(overflowing, [], "no horizontal overflow at 390px");
      const small = await page.evaluate(() =>
        [...document.querySelectorAll("a, button, summary, input, select")]
          .filter((node) => !node.closest(".admin-crumbs, [hidden]"))
          .filter((node) => {
            const box = node.getBoundingClientRect();
            return box.width > 1 && box.height > 1 && box.height < 43.5;
          })
          .map((node) => node.textContent?.trim().slice(0, 30)),
      );
      assert.deepEqual(small, [], "every visible target is at least 44px tall");

      for (const width of [390, 820]) {
        await page.setViewportSize({ width, height: 844 });
        const chevron = await page
          .locator(".pickup-row-chevron")
          .first()
          .boundingBox();
        assert.ok(
          chevron && chevron.width > 4 && chevron.height > 4,
          `open-order cue is visible at ${width}px`,
        );
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const chip = page.getByRole("link", { name: /^Scheduled/ });
      const prevented = await chip.evaluate((node) => {
        const result: boolean[] = [];
        const listener = (event: Event) => {
          result.push(event.defaultPrevented);
          event.preventDefault();
        };
        document.addEventListener("click", listener);
        node.dispatchEvent(
          new MouseEvent("click", {
            bubbles: true,
            cancelable: true,
            ctrlKey: true,
          }),
        );
        document.removeEventListener("click", listener);
        return result[0];
      });
      assert.equal(
        prevented,
        false,
        "modified clicks keep the browser default",
      );
      await chip.click();
      assert.equal(new URL(page.url()).searchParams.get("status"), "scheduled");
      await page.goBack();
      assert.equal(new URL(page.url()).search, "");
      assert.ok(
        (await page.locator("[data-pickup-order]:visible").count()) > 8,
        "back restores the unfiltered desk",
      );
      await page.goto(
        "https://pickup.example.invalid/inventory/pickups?status=attention",
      );
      await page.locator("[data-pickup-order]").first().waitFor();
      assert.equal(
        await page.locator("[data-pickup-order]:visible").count(),
        2,
      );
      await page.getByRole("searchbox").fill("sam");
      assert.equal(
        await page.locator("[data-pickup-order]:visible").count(),
        1,
        "search narrows within the chosen status by first name",
      );
      await page.getByRole("searchbox").fill("no such order");
      await page.getByText("No pickup records match.").waitFor();
      await page.getByRole("searchbox").fill("");

      const writes: string[] = [];
      page.on("request", (request) => {
        if (request.method() !== "GET") writes.push(request.url());
      });
      await page.getByRole("button", { name: "Disable scheduling" }).click();
      const dialog = page.locator("dialog[open]");
      await dialog.waitFor();
      assert.equal(
        await page.evaluate(() => document.activeElement?.textContent?.trim()),
        "Cancel",
        "the safe choice holds initial focus",
      );
      assert.doesNotMatch(await dialog.innerText(), /before enabling/);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(
        writes,
        [],
        "cancelling the confirmation writes nothing",
      );
    } finally {
      await browser.close();
    }
  },
);
