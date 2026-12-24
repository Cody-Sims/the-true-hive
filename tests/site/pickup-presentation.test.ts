import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser, Page } from "@playwright/test";
import type { CustomerPickupContext } from "../../src/domain/pickup.ts";
import { checkoutReturnCopy } from "../../src/domain/storefront.ts";

const root = new URL("../../", import.meta.url);
const screenshots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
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
async function render(
  name: string,
  authorized = false,
  props: Record<string, unknown> = {},
) {
  const component = await import(
    await moduleUrl(new URL(`src/components/pickup/${name}.astro`, root))
  );
  const container = await AstroContainer.create();
  return container.renderToString(component.default, {
    props,
    locals: authorized
      ? {
          nonce: "pickup-component-test",
          admin: { uid: "synthetic-uid", actorId: "synthetic-actor" },
          csrfToken: "synthetic-admin-token",
        }
      : { nonce: "pickup-component-test" },
  });
}

test("native customer shell never infers payment or exposes a guessed schedule", async () => {
  const html = await render("CustomerPickup", false, {
    copy: checkoutReturnCopy("stripe-test"),
  });
  assert.match(html, /data-pickup-mode="customer"/);
  assert.match(html, /no real payment/i);
  assert.match(html, /same browser/i);
  assert.match(html, /Refresh status/);
  assert.match(html, /href="\/cart"/);
  assert.doesNotMatch(html, /session_id|localStorage|Open daily|09:00/);
});

test("operator shell requires verified SSR identity and has no invented operational defaults", async () => {
  const anonymous = await render("AdminPickup");
  assert.doesNotMatch(anonymous, /data-pickup-authorized="true"/);
  assert.doesNotMatch(anonymous, /data-pickup-refresh/);
  const verified = await render("AdminPickup", true);
  assert.match(verified, /data-pickup-authorized="true"/);
  assert.match(verified, /data-pickup-mode="admin"/);
  assert.match(verified, /physical pickup/i);
  assert.doesNotMatch(
    verified,
    /synthetic-actor|synthetic-uid|09:00|America\/New_York/,
  );
});

test("location management has a scoped workspace instead of a second appointment desk", async () => {
  const html = await render("AdminPickup", true, {
    view: "locations",
    locationKey: "synthetic-stock",
  });
  assert.match(html, /data-pickup-view="locations"/);
  assert.match(html, /data-pickup-location="synthetic-stock"/);
  assert.match(html, /aria-label="Customer pickup points"/);
});

test("the native pickup page rejects missing session bootstrap and renders the shared CSRF meta only for verified locals", async () => {
  const component = await import(
    await moduleUrl(new URL("src/pages/inventory/pickups.astro", root))
  );
  const container = await AstroContainer.create();
  const request = new Request(
    "https://inventory.example.invalid/inventory/pickups",
  );
  const anonymous = await container.renderToResponse(component.default, {
    request,
    locals: { nonce: "pickup-component-test" },
  });
  assert.equal(anonymous.status, 403);
  const verified = await container.renderToResponse(component.default, {
    request,
    locals: {
      nonce: "pickup-component-test",
      admin: { uid: "synthetic-uid", actorId: "synthetic-actor" },
      csrfToken: "synthetic-admin-token",
    },
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.headers.get("cache-control"), "no-store");
  const html = await verified.text();
  assert.match(html, /<meta name="csrf-token" content="synthetic-admin-token"/);
  assert.match(html, /data-pickup-authorized="true"/);
  assert.match(
    html,
    /<nav[^>]*aria-label="Order workspaces"[^>]*>[\s\S]*?<a[^>]*href="\/inventory\/pickups"[^>]*aria-current="page"[^>]*>\s*Pickups\s*<\/a>/,
  );
});

export { moduleUrl, render, root };

let browser: Browser;
const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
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

const publicSite = {
  key: "synthetic-point",
  label: "Synthetic pickup point",
  area: "Component fixture only",
  timezone: "America/New_York",
  revision: 3,
};
const paidOrder = {
  id: "33333333-3333-4333-8333-333333333333",
  state: "paid",
  revision: 4,
  createdAt: "2026-11-18T10:00:00Z",
  booking: null,
  helpRequested: false,
  sites: [publicSite],
  instructions: null,
  canSchedule: true,
};
const context = {
  enabled: true,
  settingsRevision: 2,
  csrfToken: "synthetic-customer-csrf",
  orders: [paidOrder],
};
const slot = {
  id: "synthetic-slot",
  siteKey: publicSite.key,
  siteRevision: 3,
  date: "2026-11-19",
  timezone: publicSite.timezone,
  startsAt: "2026-11-19T15:00:00Z",
  endsAt: "2026-11-19T15:30:00Z",
  label: "Synthetic returned slot",
};
const site = {
  ...publicSite,
  active: true,
  privateInstructions: "Synthetic instructions only",
  stockLocationKeys: ["synthetic-stock"],
  slotMinutes: 30,
  capacity: 1,
  noticeHours: 0,
  horizonDays: 28,
  rescheduleCutoffHours: 1,
  travelBufferMinutes: 0,
  weekly: {
    0: [],
    1: [],
    2: [],
    3: [{ start: "10:00", end: "12:00" }],
    4: [],
    5: [],
    6: [],
  },
  exceptions: {},
};
const inventoryLocations = [
  {
    key: "synthetic-stock",
    name: "Existing stock room",
    publicLabel: "Collection stock",
    active: true,
    pickupEnabled: true,
    revision: 3,
  },
  {
    key: "other-stock",
    name: "Other stock room",
    publicLabel: null,
    active: false,
    pickupEnabled: false,
    revision: 1,
  },
];

test("the Locations workspace keeps inventory records and linked pickup management together and fails closed on unknown records", async () => {
  const component = await import(
    await moduleUrl(
      new URL("src/components/admin/LocationWorkspace.astro", root),
    )
  );
  const container = await AstroContainer.create();
  const locals = {
    nonce: "workspace-test",
    admin: { uid: "synthetic-uid", actorId: "synthetic-actor" },
    csrfToken: "synthetic-admin-token",
  };
  const html = await container.renderToString(component.default, {
    props: { locations: inventoryLocations, selectedKey: "synthetic-stock" },
    locals,
  });
  assert.match(html, /data-location-key="synthetic-stock"/);
  assert.match(html, /Existing stock room/);
  assert.match(
    html,
    /data-location-scope="synthetic-stock"[^>]*aria-controls="pickup-points"/,
  );
  assert.match(html, /data-pickup-view="locations"/);
  assert.match(html, /data-pickup-location="synthetic-stock"/);
  const unavailable = await container.renderToString(component.default, {
    props: { locations: null },
    locals,
  });
  assert.doesNotMatch(
    unavailable,
    /inventory-stat-strip|data-pickup-mode|name="key"/,
  );
});
type Handler = (
  path: string,
  method: string,
  body: string | null,
  search: string,
) => Promise<{ status?: number; body?: unknown; abort?: boolean }>;
async function open(
  page: Page,
  mode: "customer" | "admin",
  handler: Handler,
  view: "locations" | "appointments" = "locations",
  workspace = false,
  source = "",
) {
  page.setDefaultTimeout(5000);
  await page.clock.setFixedTime(new Date("2026-11-18T12:00:00Z"));
  let html = await render(
    mode === "admin" ? "AdminPickup" : "CustomerPickup",
    mode === "admin",
    mode === "admin" ? { view } : { copy: checkoutReturnCopy("disabled") },
  );
  if (source)
    html = html.replace(
      'data-pickup-mode="customer"',
      `data-pickup-mode="customer" data-pickup-source="${source}"`,
    );
  // The operator desk must not rely on the public pickup stylesheet.
  let css =
    mode === "admin"
      ? ""
      : (await readFile(new URL("src/styles/pickup.css", root), "utf8")) +
        (await readFile(new URL("src/styles/slot-picker.css", root), "utf8"));
  if (mode === "admin")
    css =
      (await readFile(new URL("src/styles/admin.css", root), "utf8")) +
      (await readFile(
        new URL("src/styles/inventory-tokens.css", root),
        "utf8",
      )) +
      (await readFile(
        new URL("src/styles/inventory-theme.css", root),
        "utf8",
      )) +
      (await readFile(
        new URL("src/styles/inventory-controls.css", root),
        "utf8",
      )) +
      (await readFile(
        new URL("src/styles/inventory-primitives.css", root),
        "utf8",
      )) +
      (await readFile(new URL("src/styles/confirm-dialog.css", root), "utf8")) +
      css +
      (await readFile(
        new URL("src/styles/inventory-pickups.css", root),
        "utf8",
      ));
  if (workspace) {
    const container = await AstroContainer.create();
    const locals = {
      nonce: "workspace-test",
      admin: { uid: "synthetic-uid", actorId: "synthetic-actor" },
      csrfToken: "synthetic-admin-token",
    };
    const locationModule = await import(
      await moduleUrl(
        new URL("src/components/admin/LocationWorkspace.astro", root),
      )
    );
    const navModule = await import(
      await moduleUrl(
        new URL("src/components/admin/InventoryNavbar.astro", root),
      )
    );
    const headerModule = await import(
      await moduleUrl(
        new URL("src/components/admin/AdminPageHeader.astro", root),
      )
    );
    html =
      (await container.renderToString(navModule.default, {
        props: { path: "/inventory/locations", admin: locals.admin },
        locals,
      })) +
      `<main class="admin-wrap">${await container.renderToString(headerModule.default, { props: { title: "Locations" }, locals })}${await container.renderToString(locationModule.default, { props: { locations: inventoryLocations, selectedKey: "synthetic-stock" }, locals })}</main>`;
    css +=
      (await readFile(new URL("src/styles/locations.css", root), "utf8")) +
      [...scopedStyles.values()].join("\n");
  }
  await page.route("https://pickup.example.invalid/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/")) {
      if (request.method() !== "GET") {
        assert.equal(
          request.headers()[
            mode === "admin" ? "x-csrf-token" : "x-pickup-csrf"
          ],
          mode === "admin"
            ? "synthetic-admin-token"
            : "synthetic-customer-csrf",
        );
        assert.doesNotMatch(
          request.postData() ?? "",
          /synthetic-actor|synthetic-uid|csrfToken/,
        );
      }
      const response = await handler(
        path,
        request.method(),
        request.postData(),
        new URL(request.url()).search,
      );
      if (response.abort) return route.abort("connectionfailed");
      return route.fulfill({
        status: response.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(response.body),
      });
    }
    if (path.endsWith(".ts")) {
      const code = stripTypeScriptTypes(
        await readFile(new URL(path.slice(1), root), "utf8"),
        { mode: "transform" },
      );
      return route.fulfill({ contentType: "text/javascript", body: code });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="csrf-token" content="synthetic-admin-token"><title>Synthetic pickup component</title><style>body{margin:0;padding:${workspace ? "0" : "24px"};background:#f4f0e2;font-family:Arial,sans-serif}${css}</style></head><body class="${mode === "admin" ? "admin-app inventory-themed" : ""}">${mode === "admin" && !workspace ? `<div class="inventory-pages">${html}</div>` : html}<script type="module" src="/src/client/pickup.ts"></script>${workspace ? '<script type="module" src="/src/client/inventory-nav.ts"></script>' : ""}</body></html>`,
    });
  });
  await page.goto("https://pickup.example.invalid/fixture");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

async function deliverSiteResponse(
  page: Page,
  key: string,
  deliver: () => void,
) {
  const response = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/admin/pickup/sites/${key}`,
  );
  deliver();
  await (await response).finished();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
  );
}

domTest(
  "in-progress paid appointments retain server-authorized arrival directions",
  async () => {
    const page = await browser.newPage();
    await open(page, "customer", async () => ({
      body: {
        ...context,
        enabled: false,
        orders: [
          {
            ...paidOrder,
            canSchedule: false,
            instructions: "Synthetic in-progress arrival directions",
            booking: {
              id: "synthetic-in-progress",
              orderId: paidOrder.id,
              siteKey: site.key,
              siteLabel: site.label,
              timezone: site.timezone,
              startsAt: "2026-11-18T11:45:00Z",
              endsAt: "2026-11-18T12:15:00Z",
              revision: 2,
              status: "scheduled",
              rescheduleCutoffHours: 1,
            },
          },
        ],
      },
    }));
    await page.getByText("Current appointment", { exact: true }).waitFor();
    await page
      .getByText("Synthetic in-progress arrival directions", { exact: true })
      .waitFor();
    assert.equal(await page.locator(".sp-picker, .slot-picker").count(), 0);
    assert.equal(
      await page.getByText("Pickup complete", { exact: true }).count(),
      0,
    );
    await page.close();
  },
);

domTest(
  "out-of-order site edit GETs cannot replace the later editor's live text",
  async () => {
    const page = await browser.newPage();
    const otherSite = {
      ...site,
      key: "synthetic-point-b",
      label: "Synthetic pickup point B",
    };
    const first = deferred<{ body: { site: typeof site } }>();
    const second = deferred<{ body: { site: typeof site } }>();
    const firstStarted = deferred<void>();
    const secondStarted = deferred<void>();
    await open(page, "admin", async (path) => {
      if (path.endsWith(`/sites/${site.key}`)) {
        firstStarted.resolve();
        return first.promise;
      }
      if (path.endsWith(`/sites/${otherSite.key}`)) {
        secondStarted.resolve();
        return second.promise;
      }
      return {
        body: {
          settings: { enabled: false, revision: 2 },
          sites: [site, otherSite],
          stockLocations: [
            { key: "synthetic-stock", label: "Synthetic stock location" },
          ],
          orders: [],
          truncated: false,
        },
      };
    });
    await page
      .getByRole("button", { name: `Edit ${site.label}`, exact: true })
      .click();
    await firstStarted.promise;
    await page
      .getByRole("button", { name: `Edit ${otherSite.label}`, exact: true })
      .click();
    await secondStarted.promise;
    await deliverSiteResponse(page, otherSite.key, () =>
      second.resolve({ body: { site: otherSite } }),
    );
    await page
      .getByRole("heading", { name: `Edit ${otherSite.label}`, exact: true })
      .waitFor();
    await page
      .getByLabel("Public point name")
      .fill("Live draft for the later point");
    await deliverSiteResponse(page, site.key, () =>
      first.resolve({ body: { site } }),
    );
    assert.equal(
      await page.getByLabel("Immutable point key").inputValue(),
      otherSite.key,
    );
    assert.equal(
      await page.getByLabel("Public point name").inputValue(),
      "Live draft for the later point",
    );
    await page.close();
  },
);

for (const intent of ["add", "discard", "refresh"] as const) {
  domTest(
    `a later ${intent} intent invalidates a pending site edit GET`,
    async () => {
      const page = await browser.newPage();
      const pending = deferred<{ body: { site: typeof site } }>();
      const started = deferred<void>();
      let reads = 0;
      await open(page, "admin", async (path) => {
        if (path.endsWith(`/sites/${site.key}`)) {
          started.resolve();
          return pending.promise;
        }
        if (++reads > 1 && intent === "refresh")
          return {
            status: 503,
            body: {
              error: {
                code: "PICKUP_UNAVAILABLE",
                message: "Synthetic refresh unavailable.",
              },
            },
          };
        return {
          body: {
            settings: { enabled: false, revision: 2 },
            sites: [site],
            stockLocations: [
              { key: "synthetic-stock", label: "Synthetic stock location" },
            ],
            orders: [],
            truncated: false,
          },
        };
      });
      await page
        .getByRole("button", { name: `Edit ${site.label}`, exact: true })
        .click();
      await started.promise;
      if (intent === "add") {
        await page.getByRole("button", { name: "Add pickup point" }).click();
        await page
          .getByLabel("Public point name")
          .fill("Live draft for the new point");
      } else if (intent === "discard") {
        await page.getByRole("button", { name: "Add pickup point" }).click();
        await page
          .getByRole("dialog", { name: "Add pickup point" })
          .getByRole("button", { name: "Close", exact: true })
          .click();
        assert.equal(await page.getByLabel("Public point name").count(), 0);
      } else {
        await page.getByRole("button", { name: "Refresh" }).click();
        await page
          .getByText("Synthetic refresh unavailable.", { exact: false })
          .waitFor();
      }
      await deliverSiteResponse(page, site.key, () =>
        pending.resolve({ body: { site } }),
      );
      if (intent === "add") {
        assert.equal(
          await page.getByLabel("Immutable point key").inputValue(),
          "live-draft-for-the-new-point",
        );
        assert.equal(
          await page.getByLabel("Public point name").inputValue(),
          "Live draft for the new point",
        );
      } else {
        assert.equal(await page.getByLabel("Public point name").count(), 0);
      }
      await page.close();
    },
  );
}

domTest(
  "the public pickup page keeps its secondary-button class, which pickup.css styles without the inventory primitives",
  async () => {
    const page = await browser.newPage();
    await open(page, "customer", async () => ({ body: context }));
    const help = page.getByRole("button", {
      name: "Request pickup help",
      exact: true,
    });
    await help.waitFor();
    assert.equal(
      await help.evaluate((node) =>
        node.classList.contains("pickup-secondary"),
      ),
      true,
    );
    await help.click();
    const confirm = page.getByRole("button", { name: "Confirm help request" });
    assert.equal(
      await confirm.evaluate((node) =>
        node.classList.contains("pickup-secondary"),
      ),
      false,
    );
    await page.close();
  },
);

domTest(
  "customer pending orders stay unpaid; paid disabled orders keep help and exact unknown-write recovery",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    let current = {
      ...context,
      enabled: false,
      orders: [{ ...paidOrder, state: "open", sites: [], canSchedule: false }],
    };
    const writes: string[] = [];
    await open(page, "customer", async (path, method, body) => {
      if (method === "GET") return { body: current };
      assert.equal(path, "/api/pickup/help");
      writes.push(body!);
      if (writes.length === 1) return { abort: true };
      current = {
        ...current,
        orders: [{ ...current.orders[0]!, helpRequested: true }],
      };
      return {
        body: {
          operationId: JSON.parse(body!).operationId,
          resourceKey: paidOrder.id,
          revision: 4,
          replayed: true,
        },
      };
    });
    await page
      .getByText("Payment is not confirmed.", { exact: false })
      .waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Request pickup help", exact: true })
        .count(),
      0,
    );
    current = {
      ...current,
      orders: [{ ...current.orders[0]!, state: "paid" }],
    };
    await page.getByRole("button", { name: "Refresh status" }).click();
    await page
      .getByRole("button", { name: "Request pickup help", exact: true })
      .click();
    await page.getByRole("button", { name: "Confirm help request" }).click();
    await page.getByText("The outcome is unknown.", { exact: false }).waitFor();
    assert.equal(writes.length, 1);
    await page.getByRole("button", { name: "Retry exact request" }).click();
    await page.getByText("Pickup help requested", { exact: false }).waitFor();
    assert.deepEqual(writes, [writes[0], writes[0]]);
    assert.equal(
      await page.evaluate(() => localStorage.length + sessionStorage.length),
      0,
    );
    if (screenshots)
      await page.screenshot({
        path: `${screenshots}/native-pickup-customer-mobile.png`,
        fullPage: true,
      });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.close();
  },
);

const weekOf = (slots: unknown[], site: unknown = publicSite) => ({
  site,
  settingsRevision: 2,
  orderRevision: 4,
  bookingRevision: null,
  slots,
});

domTest(
  "stale customer booking never auto-rebooks and discards stale choices",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    let writes = 0;
    const reads: string[] = [];
    await open(page, "customer", async (path, method, _body, search) => {
      if (method !== "GET") {
        writes++;
        return {
          status: 409,
          body: {
            error: {
              code: "PICKUP_SLOT_FULL",
              message: "That time was just taken.",
            },
          },
        };
      }
      if (path.endsWith("/availability")) {
        reads.push(search);
        return { body: weekOf([slot]) };
      }
      return { body: context };
    });
    await page.locator(".sp-time").first().click();
    assert.match(reads[0]!, /days=7/);
    assert.match(reads[0]!, /from=2026-11-18/);
    assert.equal(
      await page.getByLabel("I confirm this pickup time").count(),
      0,
    );
    if (screenshots)
      await page.screenshot({
        path: `${screenshots}/native-pickup-customer-picker-${Date.now()}.png`,
        fullPage: true,
      });
    await page
      .getByRole("button", { name: "Confirm pickup time", exact: true })
      .click();
    await page
      .getByText("That time was just taken.", { exact: false })
      .waitFor();
    assert.equal(writes, 1);
    // The choice is discarded: the picker is rebuilt from fresh records with nothing selected.
    await page.locator(".sp-time").first().waitFor();
    assert.equal(await page.locator(".sp-time input:checked").count(), 0);
    assert.equal(await page.locator(".sp-summary:visible").count(), 0);
    await page.close();
  },
);

domTest(
  "a customer booking sends the availability revisions, one idempotent request, and the credential source",
  async () => {
    const page = await browser.newPage();
    const seen: {
      method: string;
      path: string;
      search: string;
      body: string;
    }[] = [];
    let booked = false;
    await open(
      page,
      "customer",
      async (path, method, body, search) => {
        seen.push({ method, path, search, body: body ?? "" });
        if (method === "POST") {
          booked = true;
          const sent = JSON.parse(body!);
          return {
            body: {
              operationId: sent.operationId,
              resourceKey: paidOrder.id,
              revision: 1,
              replayed: false,
              booking: {
                id: "synthetic-booking",
                orderId: paidOrder.id,
                siteKey: publicSite.key,
                status: "scheduled",
                revision: 1,
                startsAt: slot.startsAt,
                endsAt: slot.endsAt,
              },
            },
          };
        }
        if (path.endsWith("/availability")) return { body: weekOf([slot]) };
        return {
          body: {
            ...context,
            orders: [
              booked
                ? {
                    ...paidOrder,
                    booking: {
                      id: "synthetic-booking",
                      orderId: paidOrder.id,
                      siteKey: publicSite.key,
                      siteLabel: publicSite.label,
                      timezone: publicSite.timezone,
                      startsAt: slot.startsAt,
                      endsAt: slot.endsAt,
                      revision: 1,
                      status: "scheduled",
                      rescheduleCutoffHours: 1,
                    },
                  }
                : paidOrder,
            ],
          },
        };
      },
      "locations",
      false,
      "lookup",
    );
    await page.locator(".sp-time").first().click();
    await page
      .getByRole("button", { name: "Confirm pickup time", exact: true })
      .click();
    await page.getByText("Current appointment", { exact: true }).waitFor();
    const writes = seen.filter((call) => call.method === "POST");
    assert.equal(writes.length, 1);
    assert.equal(writes[0]!.path, "/api/pickup/booking");
    assert.equal(writes[0]!.search, "?source=lookup");
    assert.deepEqual(
      {
        ...JSON.parse(writes[0]!.body),
        operationId: "x",
      },
      {
        operationId: "x",
        orderId: paidOrder.id,
        siteKey: publicSite.key,
        date: slot.date,
        slotId: slot.id,
        expectedOrderRevision: 4,
        expectedSiteRevision: 3,
        expectedSettingsRevision: 2,
        expectedBookingRevision: null,
      },
    );
    for (const call of seen)
      assert.match(call.search, /source=lookup/, `${call.method} ${call.path}`);
    assert.equal((await page.locator(".sp-time input").count()) > 0, true);
    await page.close();
  },
);

domTest(
  "an unknown booking outcome pauses the picker and only the exact request is retried",
  async () => {
    const page = await browser.newPage();
    const writes: string[] = [];
    let booked = false;
    await open(page, "customer", async (path, method, body) => {
      if (method === "POST") {
        writes.push(body!);
        if (writes.length === 1) return { abort: true };
        booked = true;
        const sent = JSON.parse(body!);
        return {
          body: {
            operationId: sent.operationId,
            resourceKey: paidOrder.id,
            revision: 1,
            replayed: true,
            booking: {
              id: "synthetic-booking",
              orderId: paidOrder.id,
              siteKey: publicSite.key,
              status: "scheduled",
              revision: 1,
              startsAt: slot.startsAt,
              endsAt: slot.endsAt,
            },
          },
        };
      }
      if (path.endsWith("/availability")) return { body: weekOf([slot]) };
      return { body: context };
    });
    await page.locator(".sp-time").first().click();
    await page
      .getByRole("button", { name: "Confirm pickup time", exact: true })
      .click();
    await page.getByText("The outcome is unknown.", { exact: false }).waitFor();
    assert.equal(await page.locator(".sp-time").count(), 0);
    await page
      .getByText("Choosing a time is paused", { exact: false })
      .waitFor();
    await page.getByRole("button", { name: "Refresh status" }).click();
    await page.getByText("still unknown", { exact: false }).waitFor();
    assert.equal(await page.locator(".sp-time").count(), 0);
    await page.getByRole("button", { name: "Retry exact request" }).click();
    await page
      .getByText("Saved. Current server records reloaded.", { exact: false })
      .waitFor();
    assert.equal(writes.length, 2);
    assert.equal(writes[0], writes[1]);
    assert.equal(booked, true);
    await page.close();
  },
);

domTest(
  "without a credential source the customer requests carry no source field",
  async () => {
    const page = await browser.newPage();
    const searches: string[] = [];
    await open(page, "customer", async (path, _method, _body, search) => {
      searches.push(search);
      return {
        body: path.endsWith("/availability") ? weekOf([slot]) : context,
      };
    });
    await page.locator(".sp-time").first().waitFor();
    assert.equal(
      searches.some((search) => search.includes("source=")),
      false,
    );
    await page.close();
  },
);

domTest(
  "the customer card shows the short order number, never the raw order id",
  async () => {
    const page = await browser.newPage();
    await open(page, "customer", async (path) => ({
      body: path.endsWith("/availability")
        ? weekOf([])
        : {
            ...context,
            orders: [{ ...paidOrder, reference: "33333333" }],
          },
    }));
    await page.getByText("Order 33333333", { exact: true }).waitFor();
    assert.equal(
      await page.getByText(paidOrder.id, { exact: false }).count(),
      0,
    );
    await page.close();
  },
);

domTest(
  "withheld arrival directions are explained without revealing them",
  async () => {
    const page = await browser.newPage();
    await open(page, "customer", async () => ({
      body: {
        ...context,
        enabled: false,
        orders: [
          {
            ...paidOrder,
            canSchedule: false,
            instructions: null,
            instructionsWithheld: true,
            booking: {
              id: "synthetic-booking",
              orderId: paidOrder.id,
              siteKey: site.key,
              siteLabel: site.label,
              timezone: site.timezone,
              startsAt: slot.startsAt,
              endsAt: slot.endsAt,
              revision: 2,
              status: "scheduled",
              rescheduleCutoffHours: 1,
            },
          },
        ],
      },
    }));
    await page
      .getByText(
        "Arrival directions are shown when you sign in or use the browser you checked out with. Contact the shop if you need them.",
        { exact: true },
      )
      .waitFor();
    await page.close();
  },
);

domTest(
  "customer times are shown without any UTC, GMT, offset or zone id text",
  async () => {
    const page = await browser.newPage({ timezoneId: "Asia/Tokyo" });
    await open(page, "customer", async (path) => ({
      body: path.endsWith("/availability")
        ? weekOf([slot])
        : {
            ...context,
            orders: [
              {
                ...paidOrder,
                booking: {
                  id: "synthetic-booking",
                  orderId: paidOrder.id,
                  siteKey: site.key,
                  siteLabel: site.label,
                  timezone: site.timezone,
                  startsAt: slot.startsAt,
                  endsAt: slot.endsAt,
                  revision: 2,
                  status: "scheduled",
                  rescheduleCutoffHours: 1,
                },
              },
            ],
          },
    }));
    await page.locator(".sp-time").first().click();
    await page.locator(".sp-summary").waitFor();
    const text = await page.locator("body").innerText();
    assert.doesNotMatch(
      text,
      /UTC|GMT|\b[ECMP][SD]T\b|America\/|Asia\/|[+-]\d{2}:?\d{2}/,
    );
    assert.match(text, /at the pickup point/);
    await page.close();
  },
);

domTest(
  "a changed site timezone invalidates dated choices instead of presenting stale wall-clock times",
  async () => {
    const page = await browser.newPage();
    await open(page, "customer", async (path) => ({
      body: path.endsWith("/availability")
        ? weekOf([{ ...slot, timezone: "America/Chicago", siteRevision: 4 }], {
            ...publicSite,
            timezone: "America/Chicago",
            revision: 4,
          })
        : context,
    }));
    await page
      .locator(".sp-sr")
      .filter({ hasText: "The pickup point's timezone changed." })
      .waitFor({ state: "attached" });
    assert.equal(await page.locator(".sp-time").count(), 0);
    await page.close();
  },
);

domTest(
  "customer receipts retain disabled appointments but suppress arrival instructions during review",
  async () => {
    const page = await browser.newPage();
    const booking = {
      id: "synthetic-booking",
      orderId: paidOrder.id,
      siteKey: site.key,
      siteLabel: site.label,
      timezone: site.timezone,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      revision: 2,
      status: "needs_review" as const,
      rescheduleCutoffHours: 1,
    };
    let current: CustomerPickupContext & { csrfToken: string } = {
      ...context,
      enabled: false,
      orders: [
        {
          ...paidOrder,
          canSchedule: false,
          booking,
          instructions: "PRIVATE ARRIVAL FIXTURE",
        },
      ],
    };
    await open(page, "customer", async () => ({ body: current }));
    await page.getByText("Appointment needs operator review").waitFor();
    assert.equal(await page.getByText("PRIVATE ARRIVAL FIXTURE").count(), 0);
    assert.equal(await page.locator(".sp-picker, .slot-picker").count(), 0);
    assert.equal(
      await page
        .getByRole("button", { name: "Request pickup help", exact: true })
        .count(),
      1,
    );
    current = {
      ...current,
      orders: [
        { ...current.orders[0]!, booking: { ...booking, status: "scheduled" } },
      ],
    };
    await page.getByRole("button", { name: "Refresh status" }).click();
    await page.getByText("PRIVATE ARRIVAL FIXTURE").waitFor();
    assert.equal(
      await page.getByText("Pickup complete", { exact: true }).count(),
      0,
    );
    current = {
      ...current,
      orders: [
        {
          ...current.orders[0]!,
          state: "picked_up",
          booking: { ...booking, status: "completed" },
          instructions: null,
        },
      ],
    };
    await page.getByRole("button", { name: "Refresh status" }).click();
    await page.getByText("Pickup complete", { exact: true }).waitFor();
    assert.equal(
      await page
        .getByRole("button", { name: "Request pickup help", exact: true })
        .count(),
      0,
    );
    await page.close();
  },
);

domTest(
  "the appointment desk separates action-needed orders from scheduled and completed pickups on mobile",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const operatorOrder = {
      ...paidOrder,
      stockLocationKey: "synthetic-stock",
      buyerAccessRevoked: true,
    };
    const scheduledId = "44444444-4444-4444-8444-444444444444";
    const completedId = "55555555-5555-4555-8555-555555555555";
    const booking = {
      id: "synthetic-booking",
      siteKey: site.key,
      siteLabel: site.label,
      timezone: site.timezone,
      startsAt: "2026-11-20T15:00:00Z",
      endsAt: "2026-11-20T15:30:00Z",
      revision: 2,
      rescheduleCutoffHours: 1,
      travelBufferMinutes: 0,
    };
    try {
      await open(
        page,
        "admin",
        async () => ({
          body: {
            settings: { enabled: false, revision: 2 },
            sites: [site],
            stockLocations: [],
            truncated: false,
            orders: [
              { ...operatorOrder, helpRequested: true },
              {
                ...operatorOrder,
                id: scheduledId,
                booking: {
                  ...booking,
                  orderId: scheduledId,
                  status: "scheduled",
                },
              },
              {
                ...operatorOrder,
                id: completedId,
                state: "picked_up",
                booking: {
                  ...booking,
                  orderId: completedId,
                  status: "completed",
                },
              },
            ],
          },
        }),
        "appointments",
      );
      const needsAttention = page.getByRole("region", {
        name: "Needs attention",
      });
      await needsAttention
        .getByText("Help requested", { exact: true })
        .waitFor();
      const scheduled = page.getByRole("region", { name: "Scheduled" });
      assert.equal(await scheduled.locator("[data-pickup-order]").count(), 1);
      assert.match(
        await scheduled.locator("time").innerText(),
        /^\w{3}, Nov (?:19|20|21) · \d{1,2}:\d{2}(?: [AP]M)?–\d{1,2}:\d{2} [AP]M(?!.*(?:GMT|UTC|[ECMP][SD]T\b))/s,
      );
      const scheduledLink = scheduled.getByRole("link", {
        name: /Open order/,
      });
      assert.equal(
        await scheduledLink.getAttribute("href"),
        `/inventory/orders/${scheduledId}`,
      );
      assert.equal(
        await page.locator(`#order-${scheduledId}`).count(),
        1,
        "rows expose deep-link anchors",
      );
      const picked = page.getByRole("region", { name: "Picked up" });
      assert.equal(
        await picked.getByText("Picked up", { exact: true }).count(),
        2,
        "group heading plus the row badge",
      );
      assert.equal(
        await picked
          .getByRole("link", { name: /Open order/ })
          .getAttribute("href"),
        `/inventory/orders/${completedId}`,
      );
      for (const link of await page
        .locator(".pickup-row-link")
        .elementHandles()) {
        const box = await link.boundingBox();
        assert.ok(box && box.height >= 44, "whole row is a 44px target");
      }
      await page.getByRole("link", { name: "Scheduled (1)" }).click();
      assert.equal(new URL(page.url()).searchParams.get("status"), "scheduled");
      assert.equal(
        await page.locator("[data-pickup-order]:visible").count(),
        1,
      );
      await page.getByRole("link", { name: "All (3)" }).click();
      assert.equal(
        await page.locator("[data-pickup-order]:visible").count(),
        3,
      );
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      if (screenshots) {
        await page.screenshot({
          path: `${screenshots}/pickup-desk-mobile.png`,
          fullPage: true,
        });
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.screenshot({
          path: `${screenshots}/pickup-desk-desktop.png`,
          fullPage: true,
        });
      }
    } finally {
      await page.close();
    }
  },
);

domTest(
  "desk rows link schedulable orders to the order page and carry no inline scheduling or revoke UI",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const desk = {
      ...paidOrder,
      stockLocationKey: "synthetic-stock",
      buyerAccessRevoked: false,
      customerFirstName: null,
      lines: [],
    };
    const booked = {
      ...desk,
      id: "7b0f3f0e-0000-4000-8000-000000000002",
      booking: {
        id: "synthetic-booking",
        orderId: "7b0f3f0e-0000-4000-8000-000000000002",
        siteKey: site.key,
        siteLabel: site.label,
        timezone: site.timezone,
        startsAt: "2026-11-20T15:00:00Z",
        endsAt: "2026-11-20T15:30:00Z",
        revision: 2,
        status: "scheduled",
        rescheduleCutoffHours: 1,
        travelBufferMinutes: 0,
      },
    };
    const collected = {
      ...desk,
      id: "7b0f3f0e-0000-4000-8000-000000000003",
      state: "picked_up",
    };
    let writes = 0;
    await open(
      page,
      "admin",
      async (_path, method) => {
        if (method !== "GET") writes++;
        return {
          body: {
            settings: { enabled: true, revision: 2 },
            sites: [site],
            stockLocations: [],
            truncated: false,
            orders: [desk, booked, collected],
          },
        };
      },
      "appointments",
    );
    await page.locator("[data-pickup-order]").first().waitFor();
    const hrefs = await page
      .locator("a.pickup-row-set")
      .evaluateAll((links) =>
        links.map((link) => [link.textContent, link.getAttribute("href")]),
      );
    assert.deepEqual(hrefs.sort(), [
      ["Change time", `/inventory/orders/${booked.id}#pickup`],
      ["Set time", `/inventory/orders/${paidOrder.id}#pickup`],
    ]);
    assert.equal(
      await page.locator(`#order-${collected.id} a.pickup-row-set`).count(),
      0,
    );
    assert.equal(await page.locator("details, form").count(), 0);
    const text = await page.locator("[data-pickup-content]").innerText();
    assert.doesNotMatch(
      text,
      /Reschedule|Arrange a time|Buyer access|Find available times|GMT|UTC/,
    );
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    const small = await page
      .locator("a.pickup-row-set, a.pickup-row-link")
      .evaluateAll(
        (links) =>
          links.filter((link) => link.getBoundingClientRect().height < 43.5)
            .length,
      );
    assert.equal(small, 0, "row links keep 44px targets");
    assert.equal(writes, 0);
    await page.close();
  },
);

domTest(
  "the location workspace links pickup details to an existing stock location without guessing hours",
  async () => {
    const page = await browser.newPage();
    await open(page, "admin", async () => ({
      body: {
        settings: { enabled: false, revision: 2 },
        sites: [site],
        stockLocations: [
          { key: "synthetic-stock", label: "Existing stock room" },
          { key: "other-stock", label: "Other stock room" },
        ],
        orders: [],
        truncated: false,
      },
    }));
    try {
      await page
        .getByRole("heading", { name: "Customer pickup points" })
        .waitFor();
      assert.equal(
        await page
          .getByRole("button", { name: "Enable customer scheduling" })
          .count(),
        0,
      );
      assert.equal(
        await page
          .getByRole("heading", { name: "Paid orders, help & appointments" })
          .count(),
        0,
      );
      await page
        .getByLabel("Inventory location", { exact: true })
        .selectOption("other-stock");
      assert.equal(
        await page
          .getByRole("button", { name: `Edit ${site.label}`, exact: true })
          .count(),
        0,
      );
      await page.getByRole("button", { name: "Add pickup point" }).click();
      assert.equal(
        await page.getByLabel("Other stock room", { exact: true }).isChecked(),
        true,
      );
      assert.equal(
        await page
          .getByLabel("Existing stock room", { exact: true })
          .isChecked(),
        false,
      );
      assert.equal(await page.getByLabel("Time zone").inputValue(), "");
      assert.equal(
        await page.getByLabel("Minimum notice (hours)").inputValue(),
        "",
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "Locations exposes stock and pickup actions without opening hours and rules",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const sites = [
      site,
      {
        ...site,
        key: "second-point",
        label: "Second pickup point",
        active: false,
      },
    ];
    try {
      await open(
        page,
        "admin",
        async () => ({
          body: {
            settings: { enabled: false, revision: 2 },
            sites,
            stockLocations: inventoryLocations.map(({ key, name }) => ({
              key,
              label: name,
            })),
            orders: [],
            truncated: false,
          },
        }),
        "locations",
        true,
      );
      const stock = page.locator("article[data-location-key]").first();
      assert.equal(
        await stock.getByRole("link", { name: /Edit/ }).isVisible(),
        true,
      );
      assert.doesNotMatch(
        await stock.innerText(),
        /revision|No storefront label set/i,
      );
      const edit = page.getByRole("button", {
        name: `Edit ${site.label}`,
        exact: true,
      });
      await edit.waitFor();
      const pickup = page.getByRole("article").filter({ has: edit });
      assert.match(
        await page.locator("[data-pickup-scope-result]").innerText(),
        /Supplied by Existing stock room/,
      );
      assert.doesNotMatch(
        await pickup.innerText(),
        /Supplied by Existing stock room/,
      );
      assert.equal(
        await pickup.getByText("Dated exceptions", { exact: true }).isVisible(),
        false,
      );
      await pickup.getByText("Hours & rules", { exact: true }).click();
      assert.equal(
        await pickup.getByText("Dated exceptions", { exact: true }).isVisible(),
        true,
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "stock selection filters the connected pickup workspace and preselects new points",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    const second = {
      ...site,
      key: "second-point",
      label: "Second pickup point",
      stockLocationKeys: ["other-stock"],
    };
    const shared = {
      ...site,
      key: "shared-point",
      label: "Shared pickup point",
      stockLocationKeys: ["synthetic-stock", "other-stock"],
    };
    try {
      await open(
        page,
        "admin",
        async () => ({
          body: {
            settings: { enabled: false, revision: 2 },
            sites: [site, second, shared],
            stockLocations: inventoryLocations.map(({ key, name }) => ({
              key,
              label: name,
            })),
            orders: [],
            truncated: false,
          },
        }),
        "locations",
        true,
      );
      const stock = page.getByRole("region", { name: "Inventory storage" });
      const pickup = page.getByRole("region", {
        name: "Customer pickup points",
      });
      const firstScope = stock.getByRole("button", {
        name: /Existing stock room/,
      });
      const secondScope = stock.getByRole("button", {
        name: /Other stock room/,
      });
      await pickup.getByRole("heading", { name: site.label }).waitFor();
      assert.equal(await firstScope.getAttribute("aria-pressed"), "true");
      assert.equal(
        await pickup
          .getByText("Also supplied by Other stock room", { exact: false })
          .isVisible(),
        true,
      );
      const [rail, panel] = await Promise.all([
        stock.boundingBox(),
        pickup.locator("..").boundingBox(),
      ]);
      assert.ok(
        rail && panel && panel.x >= rail.x + rail.width && panel.y === rail.y,
      );
      assert.equal(
        await pickup.getByRole("heading", { name: second.label }).count(),
        0,
      );
      await secondScope.focus();
      await page.keyboard.press("Enter");
      await pickup.getByRole("heading", { name: second.label }).waitFor();
      assert.equal(await secondScope.getAttribute("aria-pressed"), "true");
      assert.equal(await firstScope.getAttribute("aria-pressed"), "false");
      assert.equal(
        new URL(page.url()).searchParams.get("location"),
        "other-stock",
      );
      assert.equal(
        await pickup.getByRole("heading", { name: site.label }).count(),
        0,
      );
      await pickup.getByRole("button", { name: "Add pickup point" }).click();
      const dialog = page.getByRole("dialog", { name: "Add pickup point" });
      assert.equal(
        await dialog.getByLabel(/Other stock room/).isChecked(),
        true,
      );
      await page.keyboard.press("Escape");
      await stock
        .getByRole("button", { name: "All locations", exact: true })
        .click();
      assert.equal(new URL(page.url()).searchParams.has("location"), false);
      assert.equal(
        await pickup.getByRole("heading", { name: site.label }).isVisible(),
        true,
      );
      assert.equal(
        await pickup.getByRole("heading", { name: second.label }).isVisible(),
        true,
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "unified location cards and pickup hours reflow with the shared mobile menu",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1000 },
    });
    await open(
      page,
      "admin",
      async () => ({
        body: {
          settings: { enabled: false, revision: 2 },
          sites: [site],
          stockLocations: inventoryLocations.map((location) => ({
            key: location.key,
            label: location.name,
          })),
          orders: [],
          truncated: false,
        },
      }),
      "locations",
      true,
    );
    try {
      await page.getByRole("heading", { name: site.label }).waitFor();
      assert.equal(await page.locator("article[data-location-key]").count(), 2);
      assert.equal(
        await page
          .getByRole("button", { name: /Existing stock room/ })
          .getAttribute("aria-pressed"),
        "true",
      );
      for (const [label, width] of [
        ["desktop", 1440],
        ["mobile", 390],
      ] as const) {
        await page.setViewportSize({ width, height: 1000 });
        if (width === 390) {
          await page
            .getByRole("button", { name: "Menu, open inventory navigation" })
            .click();
          await page
            .getByRole("navigation", { name: "Inventory navigation" })
            .waitFor();
        }
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
        );
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}/native-locations-${label}.png`,
            fullPage: true,
          });
      }
    } finally {
      await page.close();
    }
  },
);

domTest(
  "pickup setup validates each step and only writes on the final save",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const writes: string[] = [];
    try {
      await open(
        page,
        "admin",
        async (_path, method, body) => {
          if (method === "GET")
            return {
              body: {
                settings: { enabled: false, revision: 2 },
                sites: [site],
                stockLocations: [
                  {
                    key: "synthetic-stock",
                    label: inventoryLocations[0]!.name,
                  },
                ],
                orders: [],
                truncated: false,
              },
            };
          writes.push(body!);
          const request = JSON.parse(body!);
          return {
            body: {
              operationId: request.operationId,
              resourceKey: request.site.key,
              revision: 1,
              replayed: false,
            },
          };
        },
        "locations",
        true,
      );
      await page.getByRole("button", { name: "Add pickup point" }).click();
      const dialog = page.getByRole("dialog", { name: "Add pickup point" });
      const name = dialog.getByLabel("Public point name");
      const zone = dialog.getByLabel("Time zone");
      const next = dialog.getByRole("button", {
        name: "Continue",
        exact: true,
      });
      const back = dialog.getByRole("button", { name: "Back", exact: true });
      await dialog.getByText("Step 1 of 3", { exact: false }).waitFor();
      assert.equal(
        await dialog.getByLabel("Capacity per slot").isVisible(),
        false,
      );
      await next.click();
      assert.equal(
        await name.evaluate((node) => document.activeElement === node),
        true,
      );
      await name.fill("Synthetic Farm Stand");
      assert.equal(await zone.evaluate((node) => node.tagName), "SELECT");
      assert.equal(await zone.inputValue(), "");
      assert.equal(
        await zone.locator('option[value="America/New_York"]').count(),
        1,
      );
      assert.equal(
        await zone.locator('option[value="America/Chicago"]').count(),
        1,
      );
      assert.equal(
        await zone.locator('option[value="Europe/London"]').count(),
        1,
      );
      await next.click();
      assert.equal(
        await zone.evaluate((node) => document.activeElement === node),
        true,
      );
      await zone.selectOption("America/Chicago");
      await next.click();
      await dialog.getByText("Step 2 of 3", { exact: false }).waitFor();
      assert.equal(await name.isVisible(), false);
      await fillPickupBookingRules(dialog);
      await back.click();
      assert.equal(await name.inputValue(), "Synthetic Farm Stand");
      assert.equal(await zone.inputValue(), "America/Chicago");
      await next.click();
      assert.equal(
        await dialog.getByLabel("Capacity per slot").inputValue(),
        "2",
      );
      await next.click();
      await dialog.getByText("Step 3 of 3", { exact: false }).waitFor();
      assert.equal(
        await dialog
          .getByRole("button", { name: "Add monday window" })
          .isVisible(),
        false,
      );
      assert.equal(writes.length, 0);
      await dialog.getByLabel("Active pickup point").check();
      const save = dialog.getByRole("button", { name: "Save pickup point" });
      await save.click();
      await dialog.getByText(/An active pickup point needs/).waitFor();
      assert.equal(writes.length, 0);
      await dialog.getByText("Weekly hours", { exact: true }).click();
      await dialog.getByRole("button", { name: "Add monday window" }).click();
      await dialog.getByLabel("Monday window 1 start").fill("10:00");
      await dialog.getByLabel("Monday window 1 end").fill("12:00");
      await save.click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(writes.length, 1);
      const payload = JSON.parse(writes[0]!).site;
      assert.equal(payload.key, "synthetic-farm-stand");
      assert.equal(payload.timezone, "America/Chicago");
      assert.equal(payload.active, true);
      assert.deepEqual(payload.stockLocationKeys, ["synthetic-stock"]);
      assert.deepEqual(payload.weekly, {
        0: [],
        1: [{ start: "10:00", end: "12:00" }],
        2: [],
        3: [],
        4: [],
        5: [],
        6: [],
      });
    } finally {
      await page.close();
    }
  },
);

async function fillPickupBookingRules(
  dialog: import("@playwright/test").Locator,
) {
  await dialog.getByLabel("Slot length (minutes)").selectOption("30");
  await dialog.getByLabel("Capacity per slot").selectOption("2");
  await dialog.getByLabel("Booking horizon (days)").selectOption("7");
  for (const [label, value] of [
    ["Minimum notice (hours)", "2"],
    ["Customer reschedule cutoff (hours)", "2"],
    ["Cross-point travel buffer (minutes)", "0"],
  ] as const)
    await dialog.getByLabel(label, { exact: true }).fill(value);
}

for (const inspectRecords of [false, true])
  domTest(
    `pickup create dialog discards drafts and protects the exact unresolved write ${inspectRecords ? "across refresh" : "in the dialog"}`,
    { timeout: 30000 },
    async () => {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
      });
      const dashboard = {
        settings: { enabled: false, revision: 2 },
        sites: [site],
        stockLocations: [
          { key: "synthetic-stock", label: inventoryLocations[0]!.name },
        ],
        orders: [],
        truncated: false,
      };
      const writes: string[] = [];
      const started = deferred<void>();
      const deliver = deferred<void>();
      try {
        await open(
          page,
          "admin",
          async (_path, method, body) => {
            if (method === "GET") return { body: dashboard };
            writes.push(body!);
            if (writes.length === 1) {
              started.resolve();
              await deliver.promise;
              return { abort: true };
            }
            return {
              body: {
                operationId: JSON.parse(body!).operationId,
                resourceKey: "new-point",
                revision: 1,
                replayed: true,
              },
            };
          },
          "locations",
          true,
        );
        const add = page.getByRole("button", { name: "Add pickup point" });
        const dialog = page.getByRole("dialog", { name: "Add pickup point" });
        const key = dialog.getByLabel("Immutable point key");
        const name = dialog.getByLabel("Public point name");
        await add.focus();
        await page.keyboard.press("Enter");
        await dialog.waitFor();
        assert.equal(
          await name.evaluate((node) => node === document.activeElement),
          true,
        );
        await name.fill("Discarded draft");
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        assert.equal(
          await add.evaluate((node) => node === document.activeElement),
          true,
        );
        assert.equal(writes.length, 0);
        await add.click();
        assert.equal(await name.inputValue(), "");
        assert.equal(
          await dialog.getByLabel(/Existing stock room/).isChecked(),
          true,
        );
        assert.equal(
          await dialog.evaluate((node) => {
            const bounds = node.getBoundingClientRect();
            return (
              bounds.left >= 0 &&
              bounds.right <= innerWidth &&
              bounds.top >= 0 &&
              bounds.bottom <= innerHeight
            );
          }),
          true,
        );
        await name.fill("Synthetic new pickup point");
        await dialog.getByLabel("Time zone").selectOption("America/New_York");
        await dialog
          .getByText("Optional details & point ID", { exact: true })
          .click();
        await key.fill("new-point");
        const next = dialog.getByRole("button", {
          name: "Continue",
          exact: true,
        });
        await next.click();
        await fillPickupBookingRules(dialog);
        await next.click();
        const save = dialog.getByRole("button", { name: "Save pickup point" });
        await save.click();
        await started.promise;
        await page.keyboard.press("Escape");
        assert.equal(await dialog.isVisible(), true);
        deliver.resolve();
        const retry = dialog.getByRole("button", {
          name: "Retry exact request",
        });
        await retry.waitFor();
        await page.keyboard.press("Escape");
        assert.equal(await dialog.isVisible(), true);
        assert.equal(
          await dialog
            .getByRole("button", { name: "Close", exact: true })
            .isDisabled(),
          true,
        );
        assert.equal(await name.isDisabled(), true);
        if (inspectRecords) {
          await dialog
            .getByRole("button", { name: "Refresh records", exact: true })
            .click();
          await dialog.waitFor({ state: "hidden" });
          await page
            .getByText("Current server records reloaded.", { exact: false })
            .waitFor();
          assert.equal(await add.isDisabled(), true);
          assert.equal(
            await page
              .getByRole("button", { name: "All locations", exact: true })
              .isDisabled(),
            true,
          );
          await page.waitForFunction(() =>
            document.activeElement?.hasAttribute("data-pickup-retry"),
          );
          await page
            .getByRole("button", { name: "Retry exact request" })
            .click();
        } else {
          await retry.click();
        }
        await dialog.waitFor({ state: "hidden" });
        await page
          .getByText("Saved. Current server records reloaded.")
          .waitFor();
        assert.equal(writes.length, 2);
        assert.equal(writes[0], writes[1]);
        assert.equal(
          await page
            .getByRole("button", { name: "All locations", exact: true })
            .isEnabled(),
          true,
        );
        if (!inspectRecords)
          assert.equal(
            await add.evaluate((node) => node === document.activeElement),
            true,
          );
      } finally {
        deliver.resolve();
        await page.close();
      }
    },
  );

domTest(
  "operator point editor starts blank and explicitly reviews closure impact with a new operation",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1100 },
    });
    const dashboard = {
      settings: { enabled: false, revision: 2 },
      sites: [site],
      stockLocations: [
        { key: "synthetic-stock", label: "Synthetic stock location" },
      ],
      orders: [
        {
          ...paidOrder,
          stockLocationKey: "synthetic-stock",
          buyerAccessRevoked: false,
        },
      ],
      truncated: true,
    };
    const writes: Record<string, unknown>[] = [];
    await open(page, "admin", async (path, method, body) => {
      if (method === "GET")
        return {
          body: path.endsWith(`/${site.key}`)
            ? { site: { ...site, timezone: "US/Eastern" } }
            : dashboard,
        };
      const payload = JSON.parse(body!) as Record<string, unknown>;
      writes.push(payload);
      if (writes.length === 1) return { abort: true };
      if (writes.length === 2)
        return {
          status: 409,
          body: {
            error: {
              code: "PICKUP_IMPACT_REVIEW_REQUIRED",
              message: "Review affected appointments.",
              impact: {
                ack: "a".repeat(64),
                bookings: [
                  {
                    orderId: paidOrder.id,
                    bookingId: "synthetic-booking",
                    siteLabel: site.label,
                    startsAt: slot.startsAt,
                    reasons: ["outside_window"],
                  },
                ],
              },
            },
          },
        };
      return {
        body: {
          operationId: payload["operationId"],
          resourceKey: site.key,
          revision: 4,
          replayed: false,
        },
      };
    });
    await page.getByRole("button", { name: "Add pickup point" }).click();
    assert.equal(await page.getByLabel("Time zone").inputValue(), "");
    assert.equal(await page.getByLabel("Capacity per slot").inputValue(), "");
    assert.equal(
      await page.getByLabel("Active pickup point").isChecked(),
      false,
    );
    assert.equal(
      await page.getByLabel("Slot length (minutes)").inputValue(),
      "",
    );
    await page
      .getByRole("dialog", { name: "Add pickup point" })
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await page.getByRole("button", { name: `Edit ${site.label}` }).click();
    assert.equal(await page.getByLabel("Time zone").inputValue(), "US/Eastern");
    await page
      .getByRole("button", { name: "Wednesday remove window 1" })
      .click();
    await page.getByLabel("Active pickup point").uncheck();
    await page.getByRole("button", { name: "Save pickup point" }).click();
    await page.getByText("The outcome is unknown.", { exact: false }).waitFor();
    await page.getByRole("button", { name: "Retry exact request" }).click();
    await page.getByText("outside_window", { exact: false }).waitFor();
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[0], writes[1]);
    assert.equal(await page.getByLabel("Public point name").isDisabled(), true);
    if (screenshots)
      await page.screenshot({
        path: `${screenshots}/native-pickup-admin-desktop.png`,
        fullPage: true,
      });
    await page.getByLabel("I reviewed every affected appointment").check();
    await page
      .getByRole("button", { name: "Acknowledge impact and save" })
      .click();
    await page
      .getByText("Saved. Current server records reloaded.", { exact: false })
      .waitFor();
    assert.equal(writes.length, 3);
    assert.notEqual(writes[0]!["operationId"], writes[2]!["operationId"]);
    assert.deepEqual(writes[0]!["site"], writes[2]!["site"]);
    assert.equal(writes[2]!["impactAck"], "a".repeat(64));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Add pickup point" }).click();
    if (screenshots)
      await page.screenshot({
        path: `${screenshots}/native-pickup-admin-mobile.png`,
        fullPage: true,
      });
    assert.equal(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
    );
    await page.close();
  },
);
