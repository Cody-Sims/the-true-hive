import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser, Page } from "@playwright/test";
import type { AdminMovement, AdminOrder } from "../../src/domain/admin.ts";
import type { TeamTask } from "../../src/domain/team-board.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";
const styles = new Map<string, string[]>();
const order: AdminOrder = {
  id: "33333333-3333-4333-8333-333333333333",
  state: "paid",
  locationKey: "fixture-stock",
  totalMinor: 1250,
  currency: "USD",
  revision: 4,
  createdAt: "2026-11-18T10:00:00Z",
  paidAt: "2026-11-18T10:05:00Z",
  pickedUpAt: null,
  reconciliationReason: null,
  lines: [
    {
      variantKey: "fixture-variant",
      title: "Synthetic merchandise",
      label: "Fixture size",
      quantity: 2,
      priceMinor: 625,
    },
  ],
};
const movement: AdminMovement = {
  operationId: "fixture-operation",
  variantKey: "fixture-variant",
  locationKey: "fixture-stock",
  delta: -2,
  actorId: `fixture-${"a".repeat(160)}`,
  reason: '<img src="invalid" onerror="alert(1)"> Count correction',
  beforeOnHand: 12,
  onHand: 10,
  createdAt: "2026-11-18T10:00:00Z",
  orderId: null,
  batchId: null,
  saleId: null,
  sampleId: null,
  voucherId: null,
  variantLabel: null,
  productTitle: null,
  locationName: null,
  actorLabel: "Administrator",
};
const task: TeamTask = {
  id: "FIXTURE-1",
  title: "Synthetic shared task",
  assignee: null,
  status: "ready",
  priority: "P1",
  epic: "Fixture epic",
  rank: 1,
  revision: 3,
  detail: {
    scope: "Synthetic task details, not imported planning data.",
    acceptance: "Review the saved record.",
  },
};

interface Fixture {
  unavailable?: boolean;
  orders?: AdminOrder[];
  movements?: AdminMovement[];
  total?: number;
  tasks?: TeamTask[];
  orderAlertCount?: number;
  checkoutPresentation?: {
    enabled: boolean;
    mode?: "disabled" | "stripe-test" | "stripe-live";
    locationKey?: string | null;
  };
}
async function moduleUrl(
  file: URL,
  fixture: Fixture,
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    const inline = (code: string) =>
      `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
    const result = (value: unknown) =>
      fixture.unavailable
        ? 'throw new Error("Synthetic unavailable response")'
        : `return ${JSON.stringify(value)}`;
    if (file.pathname.endsWith("/server/admin/pool.ts"))
      return inline("export const getAdminPool = () => ({});");
    if (file.pathname.endsWith("/server/commerce/orders.ts"))
      return inline(
        `export async function listAdminOrders(){${result({ orders: fixture.orders ?? [order], total: fixture.total ?? fixture.orders?.length ?? 1 })}}
         export async function countOrdersByState(){${result({ total: fixture.total ?? fixture.orders?.length ?? 1, attention: 0, byState: {} })}}
         export async function getAdminOrder(){${result(fixture.orders?.[0] ?? order)}}`,
      );
    if (file.pathname.endsWith("/server/admin/catalog.ts"))
      return inline(
        `export async function listAdminHistory(){${result({ movements: fixture.movements ?? [movement], total: fixture.total ?? fixture.movements?.length ?? 1 })}}
         export async function countOrderMovements(){${result(2)}}
         export async function listHistoryFilterOptions(){${result({
           locations: [{ key: "fixture-stock", name: "Synthetic stock room" }],
           variants: [
             {
               key: "fixture-variant",
               label: "Fixture size",
               productTitle: "Synthetic merchandise",
             },
           ],
         })}}
         export async function listAdminLocations(){${result([
           {
             key: "fixture-stock",
             name: "Synthetic stock room",
             publicLabel: null,
             active: true,
             pickupEnabled: false,
             revision: 1,
           },
         ])}}`,
      );
    if (file.pathname.endsWith("/server/admin/store.ts"))
      return inline(
        `export async function getAdminStoreSettings(){${result({ purchasesEnabled: false, revision: 7 })}}`,
      );
    if (file.pathname.endsWith("/server/commerce/config.ts"))
      return inline(
        `export const getCheckoutPresentation = () => (${JSON.stringify(
          fixture.checkoutPresentation ?? { enabled: false },
        )});`,
      );
    if (file.pathname.endsWith("/server/commerce/reconcile-scheduler.ts"))
      return inline(
        `export async function countOrderAlerts(){${result(fixture.orderAlertCount ?? 0)}}`,
      );
    if (file.pathname.endsWith("/server/admin/team-board.ts"))
      return inline(
        `export async function getTeamTasks(){${result(fixture.tasks ?? [task])}}`,
      );
    const source = await readFile(file, "utf8");
    let code: string;
    if (file.pathname.endsWith(".astro")) {
      const compiled = transform(source, {
        filename: file.pathname,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
      });
      styles.set(file.href, compiled.css);
      code = compiled.code;
    } else {
      code = stripTypeScriptTypes(source, { mode: "transform" });
    }
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier) continue;
      const resolved = item.specifier.endsWith(".css")
        ? "data:text/javascript,export default {}"
        : item.specifier.startsWith(".")
          ? await moduleUrl(new URL(item.specifier, file), fixture, cache)
          : import.meta.resolve(item.specifier);
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return inline(code);
  })();
  cache.set(file.href, pending);
  return pending;
}

async function render(
  path: string,
  props: Record<string, unknown> = {},
  fixture: Fixture = {},
  url = path.startsWith("pages/")
    ? `/${path.slice(6).replace(/\/index$/, "")}`
    : "/inventory/orders",
  authorized = true,
  params: Record<string, string | undefined> = {},
) {
  const component = await import(
    await moduleUrl(new URL(`src/${path}.astro`, root), fixture)
  );
  const container = await AstroContainer.create();
  return container.renderToResponse(component.default, {
    props,
    params,
    request: new Request(new URL(url, origin)),
    locals: authorized
      ? {
          nonce: "fixture-nonce",
          admin: { uid: "fixture-uid", actorId: "fixture-actor" },
          csrfToken: "fixture-csrf",
        }
      : { nonce: "fixture-nonce" },
  });
}

test("order workspaces separate the ready-for-pickup action from state-specific notices", async () => {
  const paid = await (
    await render("components/admin/OrderView", { order })
  ).text();
  assert.match(paid, /data-order-action="pickup"/);
  assert.match(paid, /Items on this order/);
  assert.match(paid, /name="confirmedPickup"[^>]*required/);
  assert.doesNotMatch(paid, /name="confirmedPickup"[^>]*checked/);
  assert.match(
    paid,
    /data-endpoint="\/api\/admin\/orders\/33333333-3333-4333-8333-333333333333\/pickup"/,
  );
  assert.match(paid, /name="expectedRevision"[^>]*value="4"/);
  assert.match(paid, /data-admin-retry/);
  assert.match(paid, /id="pickup"/);
  assert.match(paid, /data-order-pickup/);
  assert.match(paid, /href="\/inventory\/pickups"[^>]*>\s*See all pickups/);
  assert.doesNotMatch(paid, /\/inventory\/pickups#order-/);
  assert.doesNotMatch(paid, /only after the server confirms payment/);
  for (const state of ["open", "reconciliation_required"] as const) {
    const html = await (
      await render("components/admin/OrderView", {
        order: { ...order, state },
      })
    ).text();
    assert.doesNotMatch(html, /data-admin-form="pickup"/);
    assert.match(html, /data-order-notice/);
  }
  const open = await (
    await render("components/admin/OrderView", {
      order: { ...order, state: "open" },
    })
  ).text();
  assert.match(open, /only after the server confirms payment/);
  const pickedUp = await (
    await render("components/admin/OrderView", {
      order: { ...order, state: "picked_up" },
    })
  ).text();
  assert.doesNotMatch(pickedUp, /data-admin-form="pickup"/);
  assert.doesNotMatch(pickedUp, /only after the server confirms payment/);
});

test("orders and history show page-bounded records, retain filters and distinguish unavailable from empty", async () => {
  const orders = await (
    await render("pages/inventory/orders/index", {}, { total: 41 })
  ).text();
  assert.match(orders, /<h2[^>]*>\s*Orders · 41\s*<\/h2>/);
  assert.doesNotMatch(orders, /order on this page/);
  assert.match(orders, /1–20 of 41/);
  assert.match(orders, /href="\/inventory\/orders\/33333333/);
  const history = await (
    await render(
      "pages/inventory/history/index",
      {},
      {
        movements: Array.from({ length: 20 }, () => movement),
        total: 63,
      },
      "/inventory/history?variantKey=fixture-variant&locationKey=fixture-stock&offset=20",
    )
  ).text();
  assert.match(history, /Showing\s+21–40\s+of\s+63/);
  assert.equal(
    history.match(/href="[^"]*offset=40[^"]*"/)?.[0],
    'href="/inventory/history?offset=40&amp;variantKey=fixture-variant&amp;locationKey=fixture-stock"',
  );
  assert.match(history, /&lt;img/);
  assert.doesNotMatch(history, /<img|data-admin-form=/);
  for (const path of [
    "pages/inventory/orders/index",
    "pages/inventory/history/index",
    "pages/inventory/store",
    "pages/team-sprint",
  ]) {
    const denied = await render(path, {}, {}, "/inventory/orders", false);
    assert.equal(denied.status, 403);
    const unavailable = await render(path, {}, { unavailable: true });
    assert.equal(unavailable.status, 503);
    const html = await unavailable.text();
    assert.match(html, /temporarily unavailable/);
    assert.doesNotMatch(html, /0 (?:orders|movements) on this page/);
  }
  const empty = await (
    await render("pages/inventory/orders/index", {}, { orders: [], total: 0 })
  ).text();
  assert.match(empty, /No orders yet/);
  assert.doesNotMatch(empty, /temporarily unavailable/);
  const emptyHistory = await (
    await render(
      "pages/inventory/history/index",
      {},
      { movements: [], total: 0 },
    )
  ).text();
  assert.match(emptyHistory, /No stock changes recorded yet/);
  const filteredEmpty = await (
    await render(
      "pages/inventory/history/index",
      {},
      { movements: [], total: 0 },
      "/inventory/history?movementType=stand_sale",
    )
  ).text();
  assert.match(filteredEmpty, /No movements for these filters/);
  assert.match(
    filteredEmpty,
    /href="\/inventory\/history"[^>]*>\s*Clear filters/,
  );
});

test("store and order admin pages reflect stripe-live, stripe-test, and disabled checkout modes", async () => {
  const liveFixture: Fixture = {
    checkoutPresentation: {
      enabled: true,
      mode: "stripe-live",
      locationKey: "madisonville",
    },
  };
  const testFixture: Fixture = {
    checkoutPresentation: {
      enabled: true,
      mode: "stripe-test",
      locationKey: "test-sandbox",
    },
  };
  const disabledFixture: Fixture = {
    checkoutPresentation: {
      enabled: false,
      mode: "disabled",
      locationKey: null,
    },
  };

  const liveStore = await (
    await render("pages/inventory/store", {}, liveFixture, "/inventory/store")
  ).text();
  assert.match(liveStore, /Live payments configured/);
  assert.match(liveStore, /Live Stripe checkout is configured/);
  assert.doesNotMatch(liveStore, /Test checkout only|TEST MODE/);

  const testStore = await (
    await render("pages/inventory/store", {}, testFixture, "/inventory/store")
  ).text();
  assert.match(testStore, /Test checkout only/);
  assert.match(testStore, /Stripe TEST MODE only/);

  const disabledStore = await (
    await render(
      "pages/inventory/store",
      {},
      disabledFixture,
      "/inventory/store",
    )
  ).text();
  assert.match(disabledStore, /Checkout disabled/);
  assert.match(disabledStore, /cannot enable payments by itself/);
  assert.doesNotMatch(
    disabledStore,
    /Test checkout only|Live payments configured/,
  );

  const liveOrders = await (
    await render(
      "pages/inventory/orders/index",
      {},
      { ...liveFixture, orders: [], total: 0 },
      "/inventory/orders",
    )
  ).text();
  assert.match(
    liveOrders,
    /<title>Online orders \| True Hive inventory<\/title>/,
  );
  assert.match(liveOrders, /data-store-mode[\s\S]*?Live checkout/);
  assert.doesNotMatch(liveOrders, /Order ledger/);
  assert.match(
    liveOrders,
    /No orders yet\. They appear here when a customer checks out\./,
  );
  assert.doesNotMatch(
    liveOrders,
    /Test orders|Test checkout ledger|No test orders yet/,
  );

  const testOrders = await (
    await render(
      "pages/inventory/orders/index",
      {},
      { ...testFixture, orders: [], total: 0 },
      "/inventory/orders",
    )
  ).text();
  assert.match(
    testOrders,
    /<title>Online orders \| True Hive inventory<\/title>/,
  );
  assert.match(testOrders, /data-store-mode[\s\S]*?Test checkout/);
  assert.doesNotMatch(testOrders, /Order ledger/);
  assert.match(
    testOrders,
    /No orders yet\. They appear here when a customer checks out\./,
  );

  const liveDetail = await (
    await render(
      "pages/inventory/orders/[id]",
      {},
      liveFixture,
      `/inventory/orders/${order.id}`,
      true,
      { id: order.id },
    )
  ).text();
  assert.match(
    liveDetail,
    /<title>Order #33333333 \| True Hive inventory<\/title>/,
  );
  assert.match(liveDetail, /Live checkout/);
  assert.doesNotMatch(liveDetail, /Test order detail|Test checkout/);

  const testDetail = await (
    await render(
      "pages/inventory/orders/[id]",
      {},
      testFixture,
      `/inventory/orders/${order.id}`,
      true,
      { id: order.id },
    )
  ).text();
  assert.match(
    testDetail,
    /<title>Order #33333333 \| True Hive inventory<\/title>/,
  );
  assert.match(testDetail, /Test checkout/);
});

test("orders pages expose accessible reconcile controls and navbar alert badge without crashing when DB is unavailable", async () => {
  const ordersHtml = await (
    await render(
      "pages/inventory/orders/index",
      {},
      { orderAlertCount: 2 },
      "/inventory/orders",
    )
  ).text();
  assert.match(
    ordersHtml,
    /<button[^>]*data-admin-reconcile[^>]*>[\s\S]*?Check pending payments[\s\S]*?<\/button>/,
  );
  assert.match(
    ordersHtml,
    /data-admin-reconcile-status[^>]*role="status"|role="status"[^>]*data-admin-reconcile-status/,
  );
  assert.match(
    ordersHtml,
    /<span[^>]*class="inventory-nav-alert(?:\s+[^"]*)?"[^>]*aria-label="2 orders need attention"[^>]*>\s*2\s*<\/span>/,
  );
  const navMatch = ordersHtml.match(
    /<nav[^>]*id="inventory-navigation"[^>]*>([\s\S]*?)<\/nav>/,
  );
  assert.ok(navMatch);
  assert.equal((navMatch[1]!.match(/<a\b/g) ?? []).length, 6);
  assert.match(
    ordersHtml,
    /<nav[^>]*aria-label="Order workspaces"[^>]*>[\s\S]*?<a href="\/inventory\/pickups">\s*Pickups\s*<\/a>/,
  );

  const unavailableOrders = await render(
    "pages/inventory/orders/index",
    {},
    { unavailable: true },
    "/inventory/orders",
  );
  assert.equal(unavailableOrders.status, 503);
  assert.doesNotMatch(await unavailableOrders.text(), /inventory-nav-alert/);

  for (const state of [
    "creating",
    "open",
    "reconciliation_required",
  ] as const) {
    const html = await (
      await render(
        "pages/inventory/orders/[id]",
        {},
        { orders: [{ ...order, state }] },
        `/inventory/orders/${order.id}`,
        true,
        { id: order.id },
      )
    ).text();
    assert.match(
      html,
      new RegExp(
        `<button[^>]*data-admin-reconcile-order="${order.id}"[^>]*>[\\s\\S]*?Refresh from Stripe[\\s\\S]*?<\\/button>`,
      ),
    );
    assert.match(
      html,
      /data-admin-reconcile-status[^>]*role="status"|role="status"[^>]*data-admin-reconcile-status/,
    );
  }

  for (const state of ["paid", "expired", "picked_up"] as const) {
    const html = await (
      await render(
        "pages/inventory/orders/[id]",
        {},
        { orders: [{ ...order, state }] },
        `/inventory/orders/${order.id}`,
        true,
        { id: order.id },
      )
    ).text();
    assert.doesNotMatch(html, /data-admin-reconcile-order/);
  }
});

test("store controls expose saved state separately and route hours setup to Locations", async () => {
  const html = await (
    await render("pages/inventory/store", {}, {}, "/inventory/store")
  ).text();
  assert.match(html, /aria-label="Saved checkout setting"/);
  assert.match(html, /data-store-status[^>]*>[\s\S]*?New checkouts paused/);
  assert.match(html, /name="purchasesEnabled"/);
  assert.match(html, /name="expectedRevision"[^>]*value="7"/);
  assert.match(html, /cannot enable payments by itself/);
  assert.match(
    html,
    /Existing orders,\s+stock\s+holds\s+and\s+payments\s+aren't canceled/,
  );
  const main = html.slice(html.indexOf('<main id="main"'));
  assert.equal(
    main.match(/href="\/inventory\/locations"/g)?.length,
    1,
    "Locations is linked once, by the tab",
  );
  assert.equal(main.match(/href="\/inventory\/growth\/cards"/g)?.length, 1);
  assert.doesNotMatch(main, /href="\/inventory\/pickups"/);
  assert.match(main, /href="\/inventory\/growth#growth-settings-heading"/);
  assert.doesNotMatch(html, /data-admin-form="pickup"/);
});

test("Store workspaces expose one shared set of tabs and preserve location detail links", async () => {
  const views = [
    ["store", "/inventory/store", "Checkout"],
    ["locations/index", "/inventory/locations", "Locations &amp; pickup"],
    [
      "locations/[key]",
      "/inventory/locations/fixture-stock",
      "Locations &amp; pickup",
    ],
    ["growth/cards", "/inventory/growth/cards", "QR cards"],
  ] as const;
  for (const [page, url, current] of views) {
    const response = await render(
      `pages/inventory/${page}`,
      {},
      {},
      url,
      true,
      { key: "fixture-stock" },
    );
    assert.equal(response.status, 200, url);
    const html = await response.text();
    const nav = html.match(
      /<nav[^>]*aria-label="Store workspaces"[^>]*>([\s\S]*?)<\/nav>/,
    )?.[0];
    assert.ok(nav, url);
    assert.match(nav, /href="\/inventory\/store"/);
    assert.match(nav, /href="\/inventory\/locations"/);
    assert.match(nav, /href="\/inventory\/growth\/cards"/);
    assert.deepEqual(
      Array.from(
        nav.matchAll(/aria-current="page"[^>]*>\s*([^<]+?)\s*<\/a>/g),
        (match) => match[1],
      ),
      [current],
      url,
    );
    if (page === "locations/index") {
      assert.match(html, /href="\/inventory\/locations\/fixture-stock"/);
      assert.match(html, /Inventory storage/);
      assert.match(html, /Customer pickup points/);
    }
    if (page === "growth/cards") assert.match(nav, /data-card-page-controls/);
  }
});

test("the shared board groups its filters and keeps saved task details and empty state", async () => {
  const html = await (await render("pages/team-sprint")).text();
  assert.match(html, /aria-label="Task filters"/);
  assert.match(html, /data-team-search/);
  assert.match(html, /data-team-owner/);
  assert.match(html, /data-team-status/);
  assert.match(html, /data-team-epic/);
  assert.match(html, /data-team-sort/);
  assert.match(html, /data-team-pulse/);
  assert.match(html, /data-team-layout="board"/);
  assert.match(html, /data-team-mobile-tabs/);
  assert.match(html, /class="team-select"/);
  assert.match(html, /draggable="true"/);
  assert.match(html, /data-team-card="FIXTURE-1"/);
  assert.match(html, /Synthetic task details/);
  const empty = await (
    await render("pages/team-sprint", {}, { tasks: [] })
  ).text();
  assert.match(empty, /No tasks yet\. Create your first task\./);
  assert.doesNotMatch(empty, /data-team-card=/);
});

let browser: Browser;
const originalTmpDir = process.env["TMPDIR"];
const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
test.before(async () => {
  if (process.env["INVENTORY_UI_BROWSER_TESTS"] !== "1") return;
  process.env["TMPDIR"] = root.pathname;
  const { chromium } = await import("@playwright/test");
  browser = await chromium.launch({
    env: { ...process.env, TMPDIR: root.pathname },
    timeout: 10000,
  });
});
test.after(async () => {
  await browser?.close();
  if (originalTmpDir === undefined) delete process.env["TMPDIR"];
  else process.env["TMPDIR"] = originalTmpDir;
});

type Handler = (
  path: string,
  method: string,
  body: string | null,
) => { status?: number; body: unknown };
async function open(page: Page, html: string, handler?: Handler) {
  page.setDefaultTimeout(5000);
  const css = (
    await Promise.all(
      [
        "admin.css",
        "inventory-pages.css",
        "inventory-orders.css",
        "hive-type.css",
        "inventory-tokens.css",
        "inventory-theme.css",
        "inventory-controls.css",
        "inventory-primitives.css",
        "inventory-order-detail.css",
        "inventory-shell.css",
        "inventory-history.css",
      ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
    )
  ).join("\n");
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/fonts/atkinson-hyperlegible-next-latin.woff2") {
      return route.fulfill({
        contentType: "font/woff2",
        body: await readFile(new URL(`public${path}`, root)),
      });
    }
    if (path.endsWith(".ts")) {
      return route.fulfill({
        contentType: "text/javascript",
        body: stripTypeScriptTypes(
          await readFile(new URL(path.slice(1), root), "utf8"),
          { mode: "transform" },
        ),
      });
    }
    if (path.startsWith("/api/")) {
      assert.ok(handler, `Unexpected request: ${path}`);
      if (request.method() !== "GET")
        assert.equal(request.headers()["x-csrf-token"], "fixture-csrf");
      const response = handler(path, request.method(), request.postData());
      return route.fulfill({
        status: response.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(response.body),
      });
    }
    const shell = /<html\b/i.test(html);
    const content = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    const head = `<style>${css}\n${[...styles.values()].flat().join("\n")}</style>`;
    const scripts = `<script type="module">import "/src/client/admin.ts";import "/src/client/inventory-nav.ts";import {mountTeamBoard} from "/src/client/team-board.ts";const board=document.querySelector("[data-team-board]");if(board)mountTeamBoard(board,"fixture-csrf");window.fixtureReady=true;</script>`;
    return route.fulfill({
      contentType: "text/html",
      body: shell
        ? `<!doctype html>${content
            .replace("</head>", `${head}</head>`)
            .replace("</body>", `${scripts}</body>`)}`
        : `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="csrf-token" content="fixture-csrf">${head}</head><body><main class="admin-wrap">${content}</main>${scripts}</body></html>`,
    });
  });
  await page.goto(`${origin}/fixture`);
  await page.waitForFunction(
    () => (window as Window & { fixtureReady?: boolean }).fixtureReady,
  );
}

domTest(
  "Inventory destinations share one readable page heading and aligned gutters",
  { timeout: 20000 },
  async () => {
    const page = await browser.newPage();
    try {
      for (const [width, scale] of [
        [320, "100%"],
        [1440, "100%"],
        [320, "200%"],
      ] as const) {
        await page.setViewportSize({ width, height: 900 });
        let gutter: number | undefined;
        for (const [slug, title] of [
          ["products", "Products"],
          ["supplies", "Supplies"],
          ["orders", "Orders"],
          ["pickups", "Pickups"],
          ["locations", "Locations"],
          ["history", "History"],
          ["store", "Store settings"],
        ] as const) {
          const route = `/inventory/${slug}`;
          const html = await (
            await render(
              "layouts/AdminLayout",
              { title, compact: slug === "products" || slug === "supplies" },
              {},
              route,
            )
          ).text();
          await page.unrouteAll();
          await open(page, html);
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = size;
          }, scale);
          const heading = page.getByRole("heading", {
            level: 1,
            name: title,
            exact: true,
          });
          const layout = await heading.evaluate((element) => ({
            left: element.getBoundingClientRect().left,
            font: getComputedStyle(element).fontFamily,
            body: getComputedStyle(document.body).fontFamily,
            overflow:
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          }));
          gutter ??= layout.left;
          assert.equal(layout.left, gutter, `${route} has a different gutter`);
          assert.match(layout.font, /^"Atkinson Hyperlegible Next",/);
          assert.equal(layout.font, layout.body, `${route} uses two typefaces`);
          assert.equal(
            layout.overflow,
            false,
            `${route} overflows at ${width} with ${scale} text`,
          );
        }
      }
      const loaded = await page.evaluate(async () =>
        (
          await document.fonts.load('700 18px "Atkinson Hyperlegible Next"')
        ).some((font) => font.status === "loaded"),
      );
      assert.equal(loaded, true, "the self-hosted face did not load");
    } finally {
      await page.close();
    }
  },
);

domTest(
  "native records reflow without horizontal or nested form scrolling at mobile and desktop widths",
  { timeout: 20000 },
  async () => {
    const page = await browser.newPage();
    try {
      for (const [name, path, props] of [
        ["orders", "pages/inventory/orders/index", {}],
        ["order", "components/admin/OrderView", { order }],
        ["history", "pages/inventory/history/index", {}],
        ["store", "pages/inventory/store", {}],
        ["team", "pages/team-sprint", {}],
      ] as const) {
        const html = await (await render(path, props)).text();
        await page.unrouteAll();
        await open(page, html);
        if (name === "store") {
          const toggle = page.getByRole("checkbox", {
            name: "Allow new checkouts",
          });
          await toggle.check();
          assert.equal(
            (await page.locator("[data-store-status]").innerText()).trim(),
            "New checkouts paused",
          );
          await toggle.uncheck();
        }
        for (const width of [320, 360, 390, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          const layout = await page.evaluate(() => ({
            viewport: window.innerWidth,
            width: document.documentElement.scrollWidth,
            nested: [
              ...document.querySelectorAll("main form, main fieldset"),
            ].filter(
              (element) =>
                element.scrollHeight > element.clientHeight + 1 &&
                /auto|scroll/.test(getComputedStyle(element).overflowY),
            ).length,
          }));
          assert.ok(
            layout.width <= layout.viewport + 1,
            `${name} overflows at ${width}: ${JSON.stringify(layout)}`,
          );
          assert.equal(layout.nested, 0, `${name} has a nested form scrollbar`);
          const smallControls = await page
            .locator(
              'main button, main select, main input:not([type="hidden"]):not([type="checkbox"])',
            )
            .evaluateAll((controls) =>
              controls
                .filter(
                  (control) =>
                    control.getClientRects().length &&
                    control.getBoundingClientRect().height < 44,
                )
                .map((control) => control.outerHTML),
            );
          assert.deepEqual(smallControls, [], `${name} has small controls`);
          const target = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
          if (target && (width === 390 || width === 1280)) {
            await mkdir(target, { recursive: true });
            await page.screenshot({
              path: `${target}/native-inventory-${name}-${width}.png`,
              fullPage: true,
            });
          }
        }
      }
    } finally {
      await page.close();
    }
  },
);

domTest(
  "physical collection stays deliberate and team keyboard, drag and touch controls retain saved records",
  { timeout: 15000 },
  async () => {
    const page = await browser.newPage({ hasTouch: true });
    try {
      let pickups = 0;
      const html = await (
        await render("components/admin/OrderView", { order })
      ).text();
      await open(page, html, (path, method, body) => {
        assert.ok(path.startsWith(`/api/admin/orders/${order.id}`));
        if (method === "POST") {
          pickups += 1;
          const payload = JSON.parse(body ?? "{}");
          assert.equal(payload.expectedRevision, 4);
          assert.equal(typeof payload.operationId, "string");
          assert.deepEqual(Object.keys(payload).sort(), [
            "expectedRevision",
            "operationId",
          ]);
        }
        return {
          body: { order: { ...order, state: "picked_up", revision: 5 } },
        };
      });
      await page
        .getByRole("button", { name: "Record pickup", exact: true })
        .click();
      assert.equal(pickups, 0);
      await page.getByRole("checkbox").check();
      await page
        .getByRole("button", { name: "Record pickup", exact: true })
        .click();
      await page.locator("[data-admin-receipt]:not([hidden])").waitFor();
      assert.equal(pickups, 1);
      assert.match(
        await page.locator("[data-admin-receipt]").innerText(),
        /picked_up/,
      );
      assert.equal(
        await page
          .locator("[data-order-state]")
          .getAttribute("data-order-state"),
        "picked_up",
      );
      assert.match(
        await page.locator("[data-order-state]").innerText(),
        /Picked up/,
      );
      assert.equal(
        await page.getByRole("button", { name: "Record pickup" }).count(),
        0,
      );
      await page.getByRole("button", { name: "Show updated order" }).waitFor();
      await page.unrouteAll();
      let updates = 0;
      const team = await (await render("pages/team-sprint")).text();
      await open(page, team, (path, method, body) => {
        assert.equal(path, "/api/admin/team-tasks/FIXTURE-1");
        assert.equal(method, "PUT");
        const status = updates === 0 ? "doing" : "review";
        assert.deepEqual(JSON.parse(body ?? "{}"), {
          expectedRevision: 3 + updates,
          assignee: null,
          status,
        });
        updates += 1;
        return { body: { task: { ...task, status, revision: 3 + updates } } };
      });
      const trigger = page.getByRole("button", {
        name: /Synthetic shared task/,
      });
      await trigger.focus();
      await page.keyboard.press("Enter");
      await page.getByRole("dialog").waitFor();
      assert.match(
        await page.getByLabel("Description", { exact: true }).inputValue(),
        /Synthetic task details/,
      );
      await page
        .locator('[data-team-edit] [name="status"]')
        .selectOption("doing");
      await page
        .getByRole("button", { name: "Save changes", exact: true })
        .click();
      await page.locator("dialog").waitFor({ state: "hidden" });
      assert.equal(updates, 1);
      assert.equal(
        await page.locator('[data-team-lane="doing"] [data-team-card]').count(),
        1,
      );
      assert.equal(
        await page.locator("[data-team-card]").getAttribute("data-revision"),
        "4",
      );
      await page
        .locator("[data-team-card]")
        .dragTo(page.locator('[data-team-lane="review"]'));
      await page
        .locator('[data-team-card][data-status="review"][data-revision="5"]')
        .waitFor();
      assert.equal(updates, 2);
      await page.setViewportSize({ width: 390, height: 900 });
      await trigger.tap();
      await page.getByRole("dialog").waitFor();
      await page.getByRole("button", { name: "Close", exact: true }).tap();
      await page.locator("[data-team-owner]").selectOption("unassigned");
      await page.locator("[data-team-status]").selectOption("review");
      assert.equal(await page.locator("[data-team-card]:visible").count(), 1);
      await page
        .getByRole("searchbox", { name: "Find a task" })
        .fill("no matching task");
      assert.equal(await page.locator("[data-team-card]:visible").count(), 0);
      assert.match(
        await page.locator("[data-team-feedback]").innerText(),
        /0 of 1/,
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "workspace tabs, filter chips and page actions stay one touch-sized row at phone width",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage();
    try {
      for (const [route, url] of [
        ["pages/inventory/orders/index", "/inventory/orders"],
        ["pages/inventory/history/index", "/inventory/history"],
      ] as const) {
        const html = await (await render(route, {}, {}, url)).text();
        for (const scale of ["100%", "200%"]) {
          await page.setViewportSize({ width: 320, height: 900 });
          await page.unrouteAll();
          await open(page, html);
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = size;
          }, scale);
          if (url === "/inventory/orders")
            await page.getByText("Quick dates", { exact: true }).click();
          const layout = await page.evaluate(() => {
            const measure = (selector: string) => {
              const rects = [
                ...document.querySelectorAll<HTMLElement>(selector),
              ].map((item) => item.getBoundingClientRect());
              return {
                count: rects.length,
                rows: new Set(rects.map((rect) => Math.round(rect.top))).size,
                shortest: Math.min(...rects.map((rect) => rect.height)),
              };
            };
            return {
              tabs: measure(".segmented-nav > a"),
              chips: measure(".inventory-chips > a"),
              actions: measure(".admin-page-actions > a"),
              overflow:
                document.documentElement.scrollWidth >
                document.documentElement.clientWidth,
              overflowingOrderControls: [
                ...document.querySelectorAll<HTMLElement>(
                  ".inventory-orders-tools :is(form, input, button, summary, aside)",
                ),
              ]
                .filter((node) => {
                  const bounds = node.getBoundingClientRect();
                  return (
                    bounds.width &&
                    (bounds.left < 0 || bounds.right > innerWidth)
                  );
                })
                .map(
                  (node) => node.textContent?.trim() || node.id || node.tagName,
                ),
            };
          });
          const label = `${url} at ${scale} text`;
          assert.ok(layout.tabs.count > 1, `${label} has no tabs`);
          assert.equal(layout.tabs.rows, 1, `${label} wraps its tabs`);
          assert.ok(layout.tabs.shortest >= 44, `${label} tabs are too short`);
          if (layout.chips.count) {
            assert.equal(layout.chips.rows, 1, `${label} wraps its chips`);
            assert.ok(layout.chips.shortest >= 44, `${label} chips are small`);
          }
          if (layout.actions.count)
            assert.ok(layout.actions.shortest >= 44, `${label} actions small`);
          assert.equal(
            layout.overflow,
            false,
            `${label} overflows the page (${layout.overflowingOrderControls.join(", ")})`,
          );
          assert.deepEqual(layout.overflowingOrderControls, []);
        }
      }
    } finally {
      await page.close();
    }
  },
);

domTest(
  "product editor section tabs follow the scroll position and phone-only details collapse",
  { timeout: 20000 },
  async () => {
    const page = await browser.newPage();
    try {
      const ids = ["essentials", "photo", "variants"];
      const html = `<nav class="segmented-nav" data-section-tabs aria-label="Editor sections">${ids
        .map((id) => `<a href="#${id}">${id}</a>`)
        .join("")}</nav>${ids
        .map(
          (id) =>
            `<section id="${id}" style="min-height:1200px">${id}</section>`,
        )
        .join(
          "",
        )}<details open data-collapse-on-phone><summary>Setup</summary><p>Steps</p></details>`;
      for (const [width, expectOpen] of [
        [390, false],
        [1024, true],
      ] as const) {
        await page.setViewportSize({ width, height: 800 });
        await page.unrouteAll();
        await open(page, html);
        assert.equal(
          await page
            .locator("details")
            .evaluate((item) => (item as HTMLDetailsElement).open),
          expectOpen,
          `details open state at ${width}px`,
        );
      }
      const tab = (id: string) => page.locator(`a[href="#${id}"]`);
      assert.equal(
        await tab("essentials").getAttribute("aria-current"),
        "location",
      );
      await page.evaluate(() =>
        document.getElementById("variants")!.scrollIntoView(),
      );
      await page.waitForFunction(
        () =>
          document
            .querySelector('a[href="#variants"]')
            ?.getAttribute("aria-current") === "location",
      );
      assert.equal(await tab("essentials").getAttribute("aria-current"), null);
    } finally {
      await page.close();
    }
  },
);
