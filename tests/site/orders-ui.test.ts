import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { ADMIN_ORDER_STATES } from "../../src/domain/admin.ts";
import { relativeTime } from "../../src/components/admin/presentation.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";
const LIST = "/inventory/orders";

interface Mock {
  fail?: boolean;
  countsFail?: boolean;
  orders: Record<string, unknown>[];
  total: number;
  counts: Record<string, unknown>;
  mode: "disabled" | "stripe-test" | "stripe-live";
  listCalls: Record<string, unknown>[];
  countCalls: Record<string, unknown>[];
}
type Scope = { __ordersUiMock?: Mock };
const mock = () => (globalThis as Scope).__ordersUiMock!;

const ordersModule = `
const m = () => globalThis.__ordersUiMock;
export async function listAdminOrders(_pool, query) {
  if (m().fail) throw new Error("database offline");
  m().listCalls.push(query);
  return { orders: m().orders, total: m().total };
}
export async function countOrdersByState(_pool, query) {
  if (m().countsFail) throw new Error("counts offline");
  m().countCalls.push(query);
  return m().counts;
}
`;

const collectedCss: string[] = [];
async function moduleUrl(
  file: URL,
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    const inline = (code: string) =>
      `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
    const name = file.pathname;
    if (name.endsWith("/server/admin/pool.ts"))
      return inline("export const getAdminPool = () => ({});");
    if (name.endsWith("/server/commerce/orders.ts"))
      return inline(ordersModule);
    if (name.endsWith("/server/commerce/config.ts"))
      return inline(
        `export const getCheckoutPresentation = () => ({ enabled: globalThis.__ordersUiMock.mode !== "disabled", mode: globalThis.__ordersUiMock.mode });`,
      );
    if (name.endsWith("/server/commerce/reconcile-scheduler.ts"))
      return inline("export async function countOrderAlerts(){return 0}");
    const source = await readFile(file, "utf8");
    let code: string;
    if (name.endsWith(".astro")) {
      const compiled = transform(source, {
        filename: name,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
      });
      collectedCss.push(...compiled.css);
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
          ? await moduleUrl(new URL(item.specifier, file), cache)
          : import.meta.resolve(item.specifier);
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return inline(code);
  })();
  cache.set(file.href, pending);
  return pending;
}

const ordersPage = (
  await import(
    await moduleUrl(new URL("src/pages/inventory/orders/index.astro", root))
  )
).default;

async function render(path = LIST, authorized = true) {
  const container = await AstroContainer.create();
  return container.renderToResponse(ordersPage, {
    request: new Request(new URL(path, origin)),
    locals: authorized
      ? {
          nonce: "n",
          admin: { uid: "uid", actorId: "orders-actor" },
          csrfToken: "csrf",
        }
      : { nonce: "n" },
  });
}

const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();
const uuid = (n: number) =>
  `a1b2c3d${n}-0000-4000-8000-00000000000${n}`.slice(0, 36);
const line = (title: string, quantity: number) => ({
  variantKey: `${title}-v`,
  title,
  label: "Bar",
  quantity,
  priceMinor: 1000,
});
const order = (over: Record<string, unknown> = {}) => ({
  id: uuid(1),
  state: "paid",
  locationKey: "main",
  locationName: "Main stock",
  subtotalMinor: 2500,
  discountMinor: 0,
  discountReason: null,
  refundedMinor: 0,
  totalMinor: 2500,
  paymentChannel: "stripe",
  disputeState: null,
  currency: "USD",
  revision: 2,
  createdAt: hoursAgo(2),
  paidAt: hoursAgo(2),
  pickedUpAt: null,
  reconciliationReason: null,
  lines: [line("The True Soap", 2), line("Honey", 1), line("Candle", 1)],
  pickup: null,
  ...over,
});
const emptyCounts = () => ({
  total: 48,
  attention: 5,
  byState: {
    creating: 0,
    open: 3,
    paid: 18,
    expired: 1,
    picked_up: 15,
    partially_refunded: 2,
    refunded: 3,
    cancelled: 1,
    reconciliation_required: 5,
  },
});
const setMock = (over: Partial<Mock> = {}) => {
  const orders = over.orders ?? [order()];
  (globalThis as Scope).__ordersUiMock = {
    orders,
    total: over.total ?? orders.length,
    counts: emptyCounts(),
    mode: "stripe-test",
    listCalls: [],
    countCalls: [],
    ...over,
  };
};
const visibleText = (html: string) =>
  html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

test("order rows show short ids, formatted times, items, pickup and state badges", async () => {
  const everyState = ADMIN_ORDER_STATES.map((state, index) =>
    order({
      id: uuid(index + 1),
      state,
      createdAt: hoursAgo(index + 1),
    }),
  );
  setMock({
    orders: [
      ...everyState,
      order({
        id: "b0b0b0b0-1111-4111-8111-111111111111",
        disputeState: "needs_response",
        reconciliationReason: "mismatch",
        paymentChannel: "reward_voucher",
        totalMinor: 0,
        lines: [line("Reward soap", 1)],
        pickup: {
          siteKey: "s",
          siteLabel: "Site",
          startsAt: "2026-12-20T15:00:00Z",
          endsAt: "2026-12-20T16:00:00Z",
          timezone: "America/New_York",
          status: "needs_review",
        },
      }),
    ],
    total: 10,
  });
  const html = await (await render()).text();
  const text = visibleText(html);
  assert.match(text, /#A1B2C3D1/);
  assert.match(
    html,
    /aria-label="Order A1B2C3D1, \$25\.00, Starting checkout"/,
  );
  assert.match(
    html,
    /href="\/inventory\/orders\/a1b2c3d1-0000-4000-8000-000000000001\?returnTo=/,
  );
  assert.match(html, /data-copy-id="a1b2c3d1-0000-4000-8000-000000000001"/);
  assert.doesNotMatch(text, /a1b2c3d1-0000/);
  assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}T\d{2}/, "no raw ISO text");
  assert.match(text, /\b[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M\b/);
  for (const row of [everyState[0]!, everyState[4]!])
    assert.ok(
      text.includes(relativeTime(row["createdAt"])),
      "relative time is computed from the row, whatever the hour",
    );
  for (const label of [
    "Starting checkout",
    "Awaiting payment",
    "Paid · ready for pickup",
    "Picked up",
    "Partly refunded",
    "Refunded",
    "Cancelled",
    "Expired",
    "Needs review",
  ])
    assert.ok(text.includes(label), `badge ${label}`);
  assert.match(html, /data-order-list-dispute="needs_response"/);
  assert.match(html, /data-order-list-reconciliation/);
  assert.match(text, /Dispute · respond/);
  assert.match(text, /2x The True Soap, 1x Honey \+1 more/);
  assert.match(text, /Reward voucher/);
  assert.match(text, /needs review/);
  assert.match(text, /Not scheduled/);
  assert.doesNotMatch(text, /Main stock/, "one location is not repeated");
  assert.doesNotMatch(html, /role="table"/);
  assert.match(html, /<caption class="inventory-sr-only">Online orders/);
  const flags = html.indexOf('data-order-list-dispute="needs_response"');
  const state = html.indexOf('data-order-state="paid"', flags);
  assert.ok(flags > 0 && state > flags, "flags come before the state badge");
});

test("location appears only when the page spans several locations", async () => {
  setMock({
    orders: [
      order(),
      order({
        id: uuid(2),
        locationKey: "pop-up",
        locationName: "Pop-up shelf",
      }),
    ],
  });
  const text = visibleText(await (await render()).text());
  assert.match(text, /Main stock/);
  assert.match(text, /Pop-up shelf/);
});

test("state chips carry counts, mark the active filter and offer a clear link", async () => {
  setMock();
  const plain = await (await render()).text();
  const chipRows = (html: string) => {
    const nav = /<nav class="inventory-chips[^>]*>([\s\S]*?)<\/nav>/.exec(html);
    return [
      ...(nav?.[1] ?? "").matchAll(/<a href="([^"]*)"([^>]*)>([\s\S]*?)<\/a>/g),
    ].map((m) => ({
      key:
        new URL(m[1]!.replaceAll("&amp;", "&"), origin).searchParams.get(
          "state",
        ) || "all",
      current: m[2]!.includes('aria-current="page"'),
      text: visibleText(m[3]!).trim(),
    }));
  };
  assert.match(plain, /<nav class="inventory-chips is-scrollable"/);
  assert.doesNotMatch(plain, /inventory-filterbar-clear/);
  const rows = chipRows(plain);
  assert.deepEqual(
    rows.filter((row) => row.current).map((row) => row.key),
    ["all"],
  );
  const list = rows.map((row) => `${row.key}:${row.text}`).join("|");
  for (const expected of [
    "all:All 48",
    "attention:Needs attention 5",
    "open:Awaiting payment 3",
    "paid:Ready for pickup 18",
    "picked_up:Picked up 15",
    "refunded:Refunded 3",
  ])
    assert.ok(list.includes(expected), `${expected} in ${list}`);

  setMock();
  const filtered = await (await render(`${LIST}?state=attention`)).text();
  assert.deepEqual(
    chipRows(filtered)
      .filter((row) => row.current)
      .map((row) => row.key),
    ["attention"],
  );
  assert.doesNotMatch(
    filtered,
    /inventory-filterbar-clear|Remove filter/,
    "a state shown by its own chip is not repeated as an active-filter chip",
  );

  setMock();
  const direct = await (
    await render(`${LIST}?state=reconciliation_required`)
  ).text();
  assert.match(direct, /aria-label="Remove filter Needs review"/);
  assert.match(direct, /class="inventory-filterbar-clear"/);

  setMock();
  const unknown = await (await render(`${LIST}?state=bogus`)).text();
  assert.deepEqual(
    chipRows(unknown)
      .filter((row) => row.current)
      .map((row) => row.key),
    ["all"],
  );
  assert.equal(mock().listCalls[0]?.["state"], undefined);
});

test("ID, date and state parameters are validated and reach the query", async () => {
  setMock({ total: 45 });
  const html = await (
    await render(
      `${LIST}?state=paid&q=%23A1B2C3D4&from=2026-12-01&to=2026-12-18&offset=20`,
    )
  ).text();
  assert.deepEqual(mock().listCalls[0], {
    limit: 20,
    offset: 20,
    state: "paid",
    q: "#A1B2C3D4",
    from: "2026-12-01",
    to: "2026-12-18",
  });
  assert.deepEqual(mock().countCalls[0], {
    q: "#A1B2C3D4",
    from: "2026-12-01",
    to: "2026-12-18",
  });
  assert.match(html, /name="q"[^>]*value="#A1B2C3D4"/);
  assert.match(html, /name="from"[^>]*value="2026-12-01"/);
  assert.match(html, /<input type="hidden" name="state" value="paid"/);
  const next = html.match(/<a[^>]*rel="next"[^>]*>/)?.[0] ?? "";
  assert.match(next, /offset=40/);
  for (const part of [
    "state=paid",
    "q=%23A1B2C3D4",
    "from=2026-12-01",
    "to=2026-12-18",
  ])
    assert.ok(next.includes(part), `next link keeps ${part}: ${next}`);
  const prev = html.match(/<a[^>]*rel="prev"[^>]*>/)?.[0] ?? "";
  assert.match(prev, /offset=0[^"]*state=paid/);

  setMock();
  const rejected = await (
    await render(`${LIST}?q=zz&from=2026-13-40&state=open`)
  ).text();
  assert.deepEqual(mock().listCalls[0], {
    limit: 20,
    offset: 0,
    state: "open",
  });
  assert.match(rejected, /role="alert"[^>]*>[\s\S]*?real YYYY-MM-DD date/);
  assert.match(rejected, /name="q"[^>]*value="zz"/);
  setMock();
  const shortId = await (await render(`${LIST}?q=zz`)).text();
  assert.match(shortId, /role="alert"[^>]*>[\s\S]*?Enter 4 or more characters/);
  assert.deepEqual(mock().listCalls[0], { limit: 20, offset: 0 });
});

test("order links carry the encoded current list query and rows show the discount reason", async () => {
  setMock({
    orders: [
      order({
        discountMinor: 500,
        discountReason: "3-for-$25 bundle",
        totalMinor: 2000,
      }),
      order({ id: uuid(2) }),
    ],
    total: 45,
  });
  const current = "/inventory/orders?state=paid&q=a1b2&offset=20";
  const html = await (await render(`${current}&returnTo=%2Fevil`)).text();
  const expected = `?returnTo=${encodeURIComponent(current)}`;
  const links = [
    ...html.matchAll(
      /<a[^>]*class="(?:inventory-record-link|inventory-order-card-link)"[^>]*>/g,
    ),
  ].map((match) => match[0]);
  assert.equal(links.length, 4, "table and card links for two orders");
  for (const link of links) {
    const href = /href="([^"]+)"/.exec(link)![1]!.replaceAll("&amp;", "&");
    assert.match(href, /^\/inventory\/orders\/a1b2c3d[12]-/);
    assert.ok(href.includes(expected), `${href} carries ${expected}`);
    assert.doesNotMatch(href, /evil/, "an incoming returnTo does not nest");
  }
  const plain = await (await render()).text();
  assert.match(plain, /href="[^"]*\?returnTo=%2Finventory%2Forders"/);
  const reasons = html.match(/data-discount-reason[^>]*>\s*3-for-\$25 bundle/g);
  assert.equal(reasons?.length, 2, "table and card show the reason");
  assert.equal(html.match(/data-discount-reason/g)?.length, 2);
});

test("empty states distinguish filtered from unfiltered and keep a way back", async () => {
  setMock({ orders: [], total: 0 });
  const none = await (await render()).text();
  assert.match(
    none,
    /No orders yet\. They appear here when a customer checks out\./,
  );
  assert.doesNotMatch(none, /Clear filters<\/a>\s*<\/p>/);

  setMock({ orders: [], total: 0 });
  const filtered = await (await render(`${LIST}?state=refunded`)).text();
  assert.match(filtered, /No orders match this filter\./);
  assert.match(
    filtered,
    /data-read-state-action="empty"[^>]*href="\/inventory\/orders">\s*Clear filters/,
  );

  setMock({ orders: [], total: 0 });
  const searched = await (await render(`${LIST}?q=a1b2`)).text();
  assert.equal(searched.match(/Clear filters/g)?.length, 1, "one clear link");
  assert.equal(searched.match(/No orders match this filter/g)?.length, 1);
  assert.doesNotMatch(searched, /No results|0 orders match/);

  setMock({ orders: [], total: 41 });
  const past = await (await render(`${LIST}?offset=100`)).text();
  assert.equal(past.match(/No results on this page/g)?.length, 1);
  assert.equal(past.match(/First page/g)?.length, 1);
  assert.doesNotMatch(past, /No orders on this page/);
});

test("filter notes use correct grammar, one message and only real dates", async () => {
  setMock({ orders: [order()], total: 1 });
  const one = await (await render(`${LIST}?q=a1b2`)).text();
  assert.match(one, /1 order matches these filters\./);
  setMock({ total: 2 });
  assert.match(
    await (await render(`${LIST}?q=a1b2`)).text(),
    /2 orders match these filters\./,
  );
  setMock();
  const bogus = await (await render(`${LIST}?state=bogus`)).text();
  assert.match(bogus, /order state is not recognised/);
  setMock();
  const dates = await (
    await render(`${LIST}?from=2026-13-45&to=2026-12-31`)
  ).text();
  assert.doesNotMatch(dates, /value="2026-13-45"/);
  assert.match(dates, /name="to"[^>]*value="2026-12-31"/);
  assert.match(dates, /real YYYY-MM-DD date/);
});

test("malformed URL filters cannot become valid by truncation", async () => {
  for (const [query, message] of [
    ["from=2026-12-01T00%3A00Z", /real YYYY-MM-DD date/],
    [`q=${"a".repeat(4)}${"-".repeat(36)}x`, /4 or more characters/],
    ["to=0000-12-01", /real YYYY-MM-DD date/],
  ] as const) {
    setMock();
    const html = await (await render(`${LIST}?state=open&${query}`)).text();
    assert.deepEqual(mock().listCalls[0], {
      limit: 20,
      offset: 0,
      state: "open",
    });
    assert.match(html, message);
    assert.doesNotMatch(
      html,
      /name="(?:from|to)"[^>]*value="(?:2026-12-01|0000-12-01)"/,
    );
  }
});

test("native date shortcuts apply Eastern dates to the submitted lookup and reset pagination", async (t) => {
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-03-09T03:59:59Z"),
  });
  setMock();
  const html = await (
    await render(`${LIST}?state=open&q=%23A1B2&offset=20`)
  ).text();
  assert.match(html, /both dates are inclusive/i);
  assert.match(html, /name="from"[^>]*type="date"/);
  assert.match(html, /name="to"[^>]*type="date"/);
  assert.match(html, /name="dateRange"[^>]*value="week"/);
  const shortcut = await render(
    `${LIST}?state=open&q=%23A1B2&offset=20&dateRange=week&from=2026-03-20`,
  );
  assert.equal(shortcut.status, 303);
  assert.deepEqual(
    Object.fromEntries(
      new URL(shortcut.headers.get("location")!, origin).searchParams,
    ),
    { state: "open", q: "#A1B2", from: "2026-03-02", to: "2026-03-08" },
  );
  const cleared = await render(
    `${LIST}?state=open&q=%23A1B2&dateRange=clear&from=2026-03-20&to=2026-03-24`,
  );
  assert.equal(cleared.status, 303);
  assert.deepEqual(
    Object.fromEntries(
      new URL(cleared.headers.get("location")!, origin).searchParams,
    ),
    { state: "open", q: "#A1B2" },
  );
});

test("unavailable data answers 503 and never shows a zero list", async () => {
  setMock({ fail: true });
  const response = await render();
  assert.equal(response.status, 503);
  const html = await response.text();
  assert.match(html, /data-read-state="unavailable"/);
  assert.match(
    html,
    /data-read-state-action="unavailable"[^>]*href="\/inventory\/orders"/,
  );
  assert.doesNotMatch(html, /inventory-chips/);
  assert.equal((await render(LIST, false)).status, 403);
});

test("check pending payments is disabled with a reason when checkout is off", async () => {
  setMock({ mode: "disabled" });
  const off = await (await render()).text();
  assert.match(off, /<button[^>]*data-admin-reconcile(?!-)[^>]*disabled/);
  assert.match(off, /Checkout is off/);
  assert.match(off, /data-checkout-mode="disabled"/);
  assert.match(off, /data-admin-reconcile-reload[^>]*hidden/);
  setMock({ mode: "stripe-live" });
  const on = await (await render()).text();
  assert.doesNotMatch(on, /<button[^>]*data-admin-reconcile(?!-)[^>]*disabled/);
  assert.match(on, /Asks Stripe about orders awaiting payment/);
  assert.match(on, /data-admin-reconcile-status[^>]*role="status"/);
});

const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
domTest(
  "orders list has whole-card phone links, 44px targets, no overflow and no serious axe findings",
  { timeout: 90000 },
  async () => {
    const { chromium } = await import("@playwright/test");
    const AxeBuilder = (await import("@axe-core/playwright")).default;
    const sheets = (
      await Promise.all(
        [
          "admin",
          "hive-type",
          "inventory-tokens",
          "inventory-theme",
          "inventory-controls",
          "inventory-primitives",
          "inventory-shell",
          "inventory-pages",
          "inventory-orders",
        ].map((name) =>
          readFile(new URL(`src/styles/${name}.css`, root), "utf8"),
        ),
      )
    ).join("\n");
    const scripts = `<script type="module">import "/src/client/admin.ts";import "/src/client/inventory-nav.ts";import "/src/client/filter-bar.ts";import "/src/client/copy-id.ts";window.fixtureReady=true;</script>`;
    setMock({
      orders: [
        order(),
        order({
          id: uuid(2),
          state: "open",
          createdAt: hoursAgo(30),
          totalMinor: 1000,
          lines: [line("Coconut Milk Delight", 1)],
        }),
        order({
          id: uuid(3),
          disputeState: "needs_response",
          paymentChannel: "reward_voucher",
          totalMinor: 0,
          locationKey: "pop-up",
          locationName: "Pop-up shelf",
        }),
        order({ id: uuid(4), state: "reconciliation_required" }),
        order({ id: uuid(5), state: "picked_up", pickedUpAt: hoursAgo(1) }),
      ],
      total: 45,
    });
    const browser = await chromium.launch();
    try {
      for (const width of [320, 360, 390, 641, 820, 1024, 1280]) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
          hasTouch: width < 600,
        });
        const page = await context.newPage();
        const failures: string[] = [];
        let reconciliations = 0;
        page.on("pageerror", (error) => failures.push(error.message));
        page.on("console", (message) => {
          if (message.type() === "error") failures.push(message.text());
        });
        page.on("requestfailed", (request) => {
          failures.push(`${request.url()}: ${request.failure()?.errorText}`);
        });
        page.on("response", (response) => {
          if (response.status() >= 400)
            failures.push(`${response.status()} ${response.url()}`);
        });
        await page.route(`${origin}/**`, async (route) => {
          const url = new URL(route.request().url());
          if (url.pathname === "/api/admin/orders/reconcile") {
            assert.equal(route.request().method(), "POST");
            assert.equal(route.request().headers()["x-csrf-token"], "csrf");
            assert.deepEqual(route.request().postDataJSON(), {});
            reconciliations++;
            return route.fulfill({
              json: {
                summary: {
                  checked: 2,
                  settled: 1,
                  pending: 1,
                  quarantined: 0,
                  failed: 0,
                },
              },
            });
          }
          if (url.pathname === "/fonts/atkinson-hyperlegible-next-latin.woff2")
            return route.fulfill({
              contentType: "font/woff2",
              body: await readFile(new URL(`public${url.pathname}`, root)),
            });
          if (url.pathname.startsWith("/src/") && url.pathname.endsWith(".ts"))
            return route.fulfill({
              contentType: "text/javascript",
              body: stripTypeScriptTypes(
                await readFile(new URL(url.pathname.slice(1), root), "utf8"),
                { mode: "transform" },
              ),
            });
          if (url.pathname !== LIST) return route.fulfill({ status: 404 });
          const response = await render(`${LIST}${url.search}`);
          if (response.status === 303) {
            // Playwright routing only intercepts the first URL in an HTTP redirect chain.
            const target = response.headers
              .get("location")!
              .replaceAll("&", "&amp;")
              .replaceAll('"', "&quot;");
            return route.fulfill({
              contentType: "text/html",
              body: `<meta http-equiv="refresh" content="0;url=${target}">`,
            });
          }
          const html = (await response.text())
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
            .replace(
              "</head>",
              `<style>${sheets}\n${collectedCss.join("\n")}</style></head>`,
            )
            .replace("</body>", `${scripts}</body>`);
          return route.fulfill({
            contentType: "text/html",
            body: `<!doctype html>${html}`,
          });
        });
        const open = async () => {
          await page.goto(`${origin}${LIST}?q=a1b2&from=2026-12-01`);
          await page.waitForFunction("window.fixtureReady");
        };
        await open();
        const shots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
        if (shots && [320, 1280].includes(width))
          await page.locator(".inventory-orders").screenshot({
            path: `${shots}/orders-list-${width}.png`,
          });
        assert.equal(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          ),
          false,
          `no horizontal overflow at ${width}px`,
        );
        const phone = width < 1024;
        const narrow = width <= 640;
        assert.equal(
          await page.locator("[data-order-table]").isVisible(),
          !phone,
          `table visibility at ${width}`,
        );
        assert.equal(
          await page.locator("[data-order-cards]").isVisible(),
          phone,
          `cards visibility at ${width}`,
        );
        assert.equal(
          await page.locator(".inventory-filterbar-form").isVisible(),
          true,
          `filter form visibility at ${width}`,
        );
        const search = page.getByRole("form", { name: "Find an order" });
        const id = search.getByRole("searchbox", { name: "Order ID" });
        await id.focus();
        await page.keyboard.press("Tab");
        const from = search.getByLabel("From (ET)", { exact: true });
        assert.equal(
          await from.evaluate((field) => field === document.activeElement),
          true,
        );
        assert.equal(await from.inputValue(), "2026-12-01");
        const to = search.getByLabel("To (ET)", { exact: true });
        for (const field of [from, to]) {
          const box = await field.boundingBox();
          assert.ok(
            box && box.width >= 125 && box.x >= 0 && box.x + box.width <= width,
          );
        }
        if (width >= 1024) {
          const controls = [
            id,
            from,
            to,
            search.getByRole("button", { name: "Search orders" }),
            search.getByText("Quick dates", { exact: true }),
          ];
          const bottoms = await Promise.all(
            controls.map(async (control) => {
              const box = await control.boundingBox();
              assert.ok(box);
              return box.y + box.height;
            }),
          );
          assert.ok(
            Math.max(...bottoms) - Math.min(...bottoms) <= 2,
            `one filter row at ${width}px: ${bottoms}`,
          );
        }
        const targets = await page
          .locator(
            "main a:visible, main button:visible, main input:visible, main summary:visible",
          )
          .evaluateAll((items) =>
            items
              .filter((item) => !item.closest(".workspace-tabs, .admin-crumbs"))
              .map((item) => {
                const box = item.getBoundingClientRect();
                return { html: item.outerHTML.slice(0, 90), h: box.height };
              })
              .filter((item) => item.h < 43.5),
          );
        assert.deepEqual(targets, [], `44px targets at ${width}`);
        if (phone) {
          const cards = page.locator("[data-order-card]");
          assert.equal(await cards.count(), 5);
          const first = await cards.first().boundingBox();
          assert.ok(
            first && first.height < (width >= 390 ? 150 : 190),
            `card height ${first?.height}`,
          );
          const hit = await cards.first().evaluate((card) => {
            card.scrollIntoView({ block: "center" });
            const box = card.getBoundingClientRect();
            const probe = (x: number, y: number) =>
              document
                .elementFromPoint(x, y)
                ?.closest("a")
                ?.getAttribute("href");
            return [
              probe(box.left + 6, box.top + box.height - 6),
              probe(box.left + box.width / 2, box.top + box.height / 2),
              probe(box.right - 6, box.bottom - 6),
            ];
          });
          for (const href of hit)
            assert.match(href ?? "", /^\/inventory\/orders\/a1b2c3d1-/);
          assert.equal(
            await page.locator("a.inventory-record-link:visible").count(),
            0,
          );
          assert.equal(
            await page.locator(".inventory-filterbar-summary").isVisible(),
            false,
          );
          assert.equal(
            await page
              .locator('.admin-pagination[data-placement="top"]')
              .isVisible(),
            !narrow,
            "no top pager on phones",
          );
          const heights = await page
            .locator(".inventory-order-card-link")
            .evaluateAll((links) =>
              links.map((link) => link.getBoundingClientRect().height),
            );
          assert.ok(
            heights.every((height) => height < 50),
            `order ids stay on one line: ${heights}`,
          );
        } else {
          assert.equal(
            await page.locator(".inventory-filterbar-summary").isVisible(),
            false,
          );
          assert.equal(
            await page.locator("a.inventory-record-link:visible").count(),
            5,
          );
          assert.equal(
            await page.locator(".inventory-copy-button:visible").count(),
            5,
          );
          const rowHeights = await page
            .locator("[data-order-row]")
            .evaluateAll((rows) =>
              rows.map((row) => row.getBoundingClientRect().height),
            );
          assert.ok(
            rowHeights.every((height) => height < 150),
            `table rows stay compact: ${rowHeights}`,
          );
          const right = await page
            .locator("td.inventory-order-total")
            .first()
            .evaluate((cell) => getComputedStyle(cell).textAlign);
          assert.equal(right, "right");
        }
        const axe = await new AxeBuilder({ page }).include("main").analyze();
        assert.deepEqual(
          axe.violations
            .filter((v) => v.impact === "serious" || v.impact === "critical")
            .map((v) => `${v.id}: ${v.help}`),
          [],
          `axe at ${width}px`,
        );
        if (width === 390) {
          const payment = page.getByRole("button", {
            name: "Check pending payments",
          });
          await payment.click();
          const status = page.locator("[data-admin-reconcile-status]");
          await status
            .getByText("Checked 2: 1 settled, 1 pending", { exact: false })
            .waitFor();
          assert.equal(reconciliations, 1);
          assert.equal(
            await status.evaluate((node) => document.activeElement === node),
            true,
          );
          assert.equal(
            await page.getByRole("button", { name: "Reload list" }).isVisible(),
            true,
          );

          await to.fill("2026-12-18");
          await id.fill("#A1B2");
          await id.press("Enter");
          await page.waitForURL(/to=2026-12-18/);
          assert.equal(await to.inputValue(), "2026-12-18");
          assert.equal(mock().listCalls.at(-1)?.["q"], "#A1B2");
          assert.equal(mock().listCalls.at(-1)?.["from"], "2026-12-01");
          await id.fill("#A1B3");
          await search.getByText("Quick dates", { exact: true }).click();
          await search
            .getByRole("button", { name: "Today", exact: true })
            .click();
          await page.waitForURL(
            (url) =>
              url.searchParams.get("q") === "#A1B3" &&
              !url.searchParams.has("dateRange"),
          );
          await page.waitForFunction("window.fixtureReady");
          const selected = new URL(page.url()).searchParams;
          assert.equal(selected.get("q"), "#A1B3");
          assert.equal(selected.get("from"), selected.get("to"));
          assert.equal(mock().listCalls.at(-1)?.["to"], selected.get("to"));

          await page.goto(`${origin}${LIST}`);
          await page.waitForFunction("window.fixtureReady");
          assert.equal(
            await search.isVisible(),
            true,
            "unfiltered phone lookup stays open",
          );
        }
        assert.deepEqual(
          failures,
          [],
          `console, page and network errors at ${width}px`,
        );
        await context.close();
      }
    } finally {
      await browser.close();
    }
  },
);
