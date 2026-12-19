import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser, Page } from "@playwright/test";
import type { AdminOrderDetail } from "../../src/domain/admin.ts";
import { safeReturnTo } from "../../src/server/admin/return-to.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";
const ID = "a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab";

interface Fixture {
  order?: AdminOrderDetail | null;
  unavailable?: boolean;
  movements?: number;
  history?: Record<string, unknown>[];
}

function makeOrder(patch: Partial<AdminOrderDetail> = {}): AdminOrderDetail {
  return {
    id: ID,
    state: "paid",
    locationKey: "fixture-stock",
    locationName: "Synthetic stock room",
    subtotalMinor: 3000,
    discountMinor: 0,
    taxMinor: 0,
    refundedMinor: 0,
    totalMinor: 3000,
    paymentChannel: "stripe",
    disputeState: null,
    currency: "USD",
    revision: 4,
    createdAt: "2026-12-18T14:23:00Z",
    paidAt: "2026-12-18T14:24:00Z",
    pickedUpAt: null,
    reconciliationReason: null,
    pickup: null,
    discountReason: null,
    events: [],
    lines: [
      {
        variantKey: "fixture-soap-4oz",
        title: "Synthetic Soap",
        label: "4 oz bar",
        quantity: 2,
        priceMinor: 1000,
      },
      {
        variantKey: "fixture-honey-8oz",
        title: "Synthetic Honey",
        label: "8 oz jar",
        quantity: 1,
        priceMinor: 1000,
      },
    ],
    ...patch,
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
    if (file.pathname.endsWith("/server/admin/pool.ts"))
      return inline("export const getAdminPool = () => ({});");
    if (file.pathname.endsWith("/server/commerce/orders.ts"))
      return inline(
        fixture.unavailable
          ? 'export async function getAdminOrder(){throw new Error("synthetic outage")}'
          : `export async function getAdminOrder(){return ${JSON.stringify(fixture.order === undefined ? makeOrder() : fixture.order)}}`,
      );
    if (file.pathname.endsWith("/server/admin/catalog.ts"))
      return inline(
        `export async function countOrderMovements(){return ${fixture.movements ?? 2}}
         export async function listAdminHistory(_pool, query){
           const all = ${JSON.stringify(fixture.history ?? [])};
           const movements = all.filter((item) => !query.orderId || item.orderId === query.orderId);
           return { movements, total: movements.length };
         }
         export async function listHistoryFilterOptions(){return { locations: [], variants: [] }}`,
      );
    if (file.pathname.endsWith("/server/commerce/config.ts"))
      return inline(
        'export const getCheckoutPresentation = () => ({ enabled: true, mode: "stripe-test", locationKey: "fixture-stock" });',
      );
    if (file.pathname.endsWith("/server/commerce/reconcile-scheduler.ts"))
      return inline("export async function countOrderAlerts(){return 0}");
    const source = await readFile(file, "utf8");
    let code: string;
    if (file.pathname.endsWith(".astro")) {
      code = transform(source, {
        filename: file.pathname,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
      }).code;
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
  props: Record<string, unknown>,
  fixture: Fixture = {},
  url = `/inventory/orders/${ID}`,
  headers: Record<string, string> = {},
  params: Record<string, string | undefined> = { id: ID },
) {
  const component = await import(
    await moduleUrl(new URL(`src/${path}.astro`, root), fixture)
  );
  const container = await AstroContainer.create();
  return container.renderToResponse(component.default, {
    props,
    params,
    request: new Request(new URL(url, origin), { headers }),
    locals: {
      nonce: "fixture-nonce",
      admin: { uid: "fixture-uid", actorId: "fixture-actor" },
      csrfToken: "fixture-csrf",
    },
  });
}

const view = async (order: AdminOrderDetail, props = {}) =>
  (
    await render("components/admin/OrderView", {
      order,
      csrfToken: "fixture-csrf",
      ...props,
    })
  ).text();
const page = async (
  fixture: Fixture,
  url?: string,
  headers?: Record<string, string>,
) => render("pages/inventory/orders/[id]", {}, fixture, url, headers);

const ALL_STATES = [
  "creating",
  "open",
  "paid",
  "expired",
  "picked_up",
  "partially_refunded",
  "refunded",
  "cancelled",
  "reconciliation_required",
] as const;

test("header shows the short id, a labelled state badge and a prominent total for every state", async () => {
  for (const state of ALL_STATES) {
    const response = await page({ order: makeOrder({ state }) });
    const html = await response.text();
    assert.match(
      html,
      /<title>Order #A1B2C3D4 \| True Hive inventory<\/title>/,
    );
    assert.match(html, /<h1[^>]*>\s*Order #A1B2C3D4\s*<\/h1>/);
    assert.match(html, new RegExp(`data-order-state="${state}"`));
    assert.doesNotMatch(
      html,
      new RegExp(`<[^>]*data-order-state[^>]*>\\s*${state}\\s*<`),
    );
    assert.match(html, /<span>Total<\/span>\s*<strong>\$30\.00<\/strong>/);
    assert.match(html, /Synthetic stock room/);
    assert.match(html, /Test checkout/);
  }
  const html = await view(makeOrder());
  assert.match(html, /<summary>Record details<\/summary>/);
  assert.match(html, new RegExp(`data-copy-id="${ID}"`));
  assert.doesNotMatch(html, /<h2[^>]*>Order [0-9a-f]{8}-/);
  assert.match(html, /<th[^>]*>\s*Line total\s*<\/th>/);
  assert.match(html, /\$20\.00/);
});

test("notices follow the order state and the payment gate only shows before payment", async () => {
  const gate = /only after the server confirms payment/;
  for (const state of ALL_STATES) {
    const html = await view(makeOrder({ state }));
    const unpaid = state === "creating" || state === "open";
    assert.equal(gate.test(html), unpaid, `${state} payment gate`);
    assert.equal(
      /data-admin-form="pickup"/.test(html),
      state === "paid" || state === "partially_refunded",
      `${state} pickup form`,
    );
  }
  assert.match(
    await view(makeOrder({ state: "expired" })),
    /expired[\s\S]*stock was released/i,
  );
  assert.match(
    await view(
      makeOrder({ state: "picked_up", pickedUpAt: "2026-12-18T16:00:00Z" }),
    ),
    /Collected Dec 18/,
  );
  const cancelled = await view(
    makeOrder({
      state: "cancelled",
      refundedMinor: 3000,
      events: [
        {
          at: "2026-12-19T15:00:00Z",
          kind: "release",
          label: "Stock written off",
          actor: "Staff",
        },
      ],
    }),
  );
  assert.match(cancelled, /Stock written off\. No further stock action/);
  assert.doesNotMatch(cancelled, /data-admin-form/);
  const lost = await view(
    makeOrder({
      state: "picked_up",
      pickedUpAt: "2026-12-18T16:00:00Z",
      disputeState: "lost",
    }),
  );
  assert.match(lost, /data-order-dispute="lost"/);
  assert.match(lost, /role="alert"/);
  assert.doesNotMatch(lost, gate);
  const dispute = await view(makeOrder({ disputeState: "needs_response" }));
  assert.match(dispute, /Respond to this payment dispute/);
  assert.match(dispute, /Stripe status: needs_response/);
  assert.match(dispute, /dashboard\.stripe\.com\/test\/disputes/);
  const review = await view(
    makeOrder({
      state: "reconciliation_required",
      reconciliationReason: "Payment was reported after release.",
    }),
  );
  assert.match(review, /Reconciliation required: Payment was reported/);
  assert.match(review, /data-admin-reconcile-order=/);
});

test("discount reasons and zero totals are explained, not left looking like data errors", async () => {
  const reward = await view(
    makeOrder({
      state: "picked_up",
      pickedUpAt: "2026-12-18T16:00:00Z",
      paymentChannel: "reward_voucher",
      subtotalMinor: 1200,
      discountMinor: 1200,
      totalMinor: 0,
    }),
  );
  assert.match(reward, /data-order-discount-reason[^>]*>\s*Loyalty reward/);
  assert.match(reward, /data-order-zero-note[^>]*>\s*No card payment/);
  const coded = await view(
    makeOrder({
      discountMinor: 600,
      totalMinor: 2400,
      discountReason: "Discount",
    }),
  );
  assert.match(coded, /<dt>Discount<\/dt>/);
  assert.doesNotMatch(coded, /data-order-discount-reason/);
  const explicit = await view(
    makeOrder({
      discountMinor: 500,
      totalMinor: 2500,
      discountReason: "3-for-$25 bundle",
    }),
  );
  assert.match(
    explicit,
    /data-order-discount-reason[^>]*>\s*3-for-\$25 bundle/,
  );
});

test("lines link to their product when the order carries a productKey", async () => {
  const linked = makeOrder();
  linked.lines[0]!.productKey = "synthetic-soap";
  const html = await view(linked);
  assert.match(
    html,
    /<a[^>]*href="\/inventory\/products\/synthetic-soap"[^>]*>\s*Synthetic Soap/,
  );
  assert.doesNotMatch(html, /products\/fixture-honey/);
  const plain = await view(makeOrder());
  assert.doesNotMatch(plain, /href="\/inventory\/products\//);
});

test("timeline lists events with human labels, formatted times and actors", async () => {
  const html = await view(
    makeOrder({
      state: "picked_up",
      pickedUpAt: "2026-12-18T16:00:00Z",
      events: [
        {
          at: "2026-12-18T14:23:00Z",
          kind: "created",
          label: "Order placed",
          actor: null,
        },
        {
          at: "2026-12-18T14:24:00Z",
          kind: "paid",
          label: "Payment received",
          actor: null,
        },
        {
          at: "2026-12-18T15:00:00Z",
          kind: "pickup_scheduled",
          label: "Pickup scheduled",
          actor: null,
          detail: "Main stock",
        },
        {
          at: "2026-12-18T16:00:00Z",
          kind: "picked_up",
          label: "Picked up",
          actor: "Staff",
        },
      ],
    }),
  );
  const timeline = html.match(
    /<ol class="inventory-timeline"[\s\S]*?<\/ol>/,
  )![0];
  assert.equal((timeline.match(/<li\b/g) ?? []).length, 4);
  assert.match(timeline, /Dec 18, 9:23 AM/);
  assert.match(timeline, /Main stock/);
  assert.match(timeline, /by Staff/);
  assert.doesNotMatch(timeline.replace(/<[^>]+>/g, ""), /2026-12-18T/);
  const derived = await view(makeOrder({ events: undefined } as never));
  assert.match(derived, /Order placed/);
  assert.match(derived, /Waiting for pickup/);
});

test("related records link the booking, movements and location; Back honours a validated returnTo", async () => {
  const booked = makeOrder({
    pickup: {
      siteKey: "madisonville",
      siteLabel: "Madisonville",
      startsAt: "2026-12-20T15:00:00Z",
      endsAt: "2026-12-20T15:30:00Z",
      timezone: "America/New_York",
      status: "scheduled",
    },
  });
  const html = await (
    await page(
      { order: booked, movements: 3 },
      `/inventory/orders/${ID}?returnTo=${encodeURIComponent("/inventory/orders?state=paid&offset=20")}`,
    )
  ).text();
  assert.match(html, /data-related-records/);
  assert.match(html, new RegExp(`href="/inventory/pickups#order-${ID}"`));
  assert.match(html, /Dec 20, 10:00 AM · Madisonville/);
  assert.match(html, new RegExp(`href="/inventory/history\\?orderId=${ID}"`));
  assert.match(html, /3 movements/);
  assert.match(html, /href="\/inventory\/locations\/fixture-stock"/);
  assert.match(
    html,
    /href="\/inventory\/orders\?state=paid&(?:amp|#38);offset=20"[^>]*>\s*Back to orders/,
  );
  for (const hostile of [
    "//evil.example/inventory/orders",
    "https://evil.example/",
    "/inventory/\\evil",
    "/inventory/../admin",
    "/orders",
  ]) {
    assert.equal(
      safeReturnTo(hostile, "/inventory/orders"),
      "/inventory/orders",
    );
    const rejected = await (
      await page(
        { order: booked },
        `/inventory/orders/${ID}?returnTo=${encodeURIComponent(hostile)}`,
      )
    ).text();
    assert.doesNotMatch(rejected, /evil/);
    assert.match(rejected, /href="\/inventory\/orders"[^>]*>\s*Back to orders/);
  }
  const foreignReferer = await (
    await page({ order: booked }, undefined, {
      referer: "https://evil.example/inventory/orders?state=paid",
    })
  ).text();
  assert.doesNotMatch(foreignReferer, /evil/);
  const listReferer = await (
    await page({ order: booked }, undefined, {
      referer: `${origin}/inventory/orders?state=refunded`,
    })
  ).text();
  assert.match(listReferer, /orders\?state=refunded/);
});

test("missing and unavailable orders use the agreed copy and status codes", async () => {
  const missing = await page({ order: null });
  assert.equal(missing.status, 404);
  const missingHtml = await missing.text();
  assert.match(missingHtml, /We couldn(?:'|&#39;)t find that order\./);
  assert.match(missingHtml, /Back to orders/);
  const outage = await page({ unavailable: true });
  assert.equal(outage.status, 503);
  assert.match(await outage.text(), /temporarily unavailable/);
  const badId = await render(
    "pages/inventory/orders/[id]",
    {},
    {},
    "/inventory/orders/not-a-uuid",
    {},
    { id: "not-a-uuid" },
  );
  assert.equal(badId.status, 404);
});

test("the phone action bar exists only where a pickup can be recorded", async () => {
  for (const state of ALL_STATES) {
    const html = await view(makeOrder({ state }));
    const eligible = state === "paid" || state === "partially_refunded";
    assert.equal(/data-order-sticky-bar/.test(html), eligible, state);
    assert.equal(/data-sticky-bar/.test(html), eligible, state);
  }
  const picked = await view(
    makeOrder({
      state: "partially_refunded",
      pickedUpAt: "2026-12-18T16:00:00Z",
    }),
  );
  assert.doesNotMatch(picked, /data-order-sticky-bar/);
});

test("refunded orders put the stock disposition first, with a guarded write-off", async () => {
  const html = await view(
    makeOrder({ state: "refunded", refundedMinor: 3000 }),
  );
  assert.ok(
    html.indexOf('data-order-action="release"') <
      html.indexOf('id="order-items-heading"'),
  );
  assert.match(html, /data-writeoff-confirm hidden/);
  assert.match(html, /name="confirmWriteOff"/);
  assert.doesNotMatch(html, /\bbars\b/);
  assert.match(html, /2<\/strong>\s*[×x]|2×/);
});

const runDom = process.env["INVENTORY_UI_BROWSER_TESTS"] === "1";
const domTest = runDom ? test : test.skip;
let browser: Browser;
const originalTmpDir = process.env["TMPDIR"];
test.before(async () => {
  if (!runDom) return;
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

async function open(page: Page, html: string, handler?: Handler, hash = "") {
  page.setDefaultTimeout(5000);
  const css = (
    await Promise.all(
      [
        "admin.css",
        "hive-type.css",
        "inventory-tokens.css",
        "inventory-theme.css",
        "inventory-controls.css",
        "inventory-primitives.css",
        "disclosure.css",
        "inventory-pages.css",
        "inventory-order-detail.css",
      ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
    )
  ).join("\n");
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith(".ts"))
      return route.fulfill({
        contentType: "text/javascript",
        body: stripTypeScriptTypes(
          await readFile(new URL(path.slice(1), root), "utf8"),
          { mode: "transform" },
        ),
      });
    if (path.startsWith("/api/")) {
      assert.ok(handler, `Unexpected request: ${path}`);
      const response = handler(path, request.method(), request.postData());
      return route.fulfill({
        status: response.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(response.body),
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="csrf-token" content="fixture-csrf"><style>${css}</style></head><body class="inventory-themed"><main class="admin-wrap"><div class="inventory-pages">${html}</div></main><footer id="fixture-footer"><p>Private operational records stay in this workspace.</p></footer><script type="module">import "/src/client/admin.ts";import "/src/client/copy-id.ts";window.fixtureReady=true;</script></body></html>`,
    });
  });
  await page.goto(`${origin}/fixture${hash}`);
  await page.waitForFunction(
    () => (window as Window & { fixtureReady?: boolean }).fixtureReady,
  );
}

domTest(
  "write-off needs an explicit confirmation, the label follows the choice and the payload is unchanged",
  async () => {
    const refunded = makeOrder({
      state: "refunded",
      refundedMinor: 3000,
      revision: 6,
    });
    const released = { ...refunded, state: "cancelled", revision: 7 };
    const posts: string[] = [];
    const tab = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    try {
      await open(tab, await view(refunded), (_path, method, body) => {
        if (method === "POST") {
          posts.push(body ?? "");
          return {
            body: { order: released, resolution: "release_to_sellable" },
          };
        }
        return { body: { order: released } };
      });
      const submit = tab.locator("[data-release-submit]");
      assert.equal(await submit.innerText(), "Record stock disposition");
      await tab.getByRole("radio", { name: "Write off stock" }).check();
      assert.equal(await submit.innerText(), "Write off stock");
      assert.equal(await submit.isDisabled(), true);
      assert.equal(await submit.getAttribute("data-variant"), "danger");
      assert.equal(
        await tab.locator("[data-writeoff-confirm]").isVisible(),
        true,
      );
      await tab.getByLabel("Operator reason").fill("Damaged in storage");
      await tab.getByRole("checkbox", { name: /understand/ }).check();
      assert.equal(await submit.isDisabled(), false);
      await tab.getByRole("checkbox", { name: /understand/ }).uncheck();
      assert.equal(await submit.isDisabled(), true);
      await tab
        .getByRole("radio", { name: "Release to sellable stock" })
        .check();
      assert.equal(await submit.innerText(), "Release to sellable stock");
      assert.equal(await submit.isDisabled(), false);
      assert.equal(
        await tab.locator("[data-writeoff-confirm]").isVisible(),
        false,
      );
      await submit.click();
      await tab.getByRole("button", { name: "Show updated order" }).waitFor();
      assert.equal(posts.length, 1);
      assert.deepEqual(
        { ...JSON.parse(posts[0]!), operationId: "uuid" },
        {
          expectedRevision: 6,
          operationId: "uuid",
          resolution: "release_to_sellable",
          reason: "Damaged in storage",
        },
      );
      const badge = tab.locator("[data-order-state]");
      assert.equal(await badge.getAttribute("data-order-state"), "cancelled");
      assert.equal(await badge.getAttribute("data-tone"), "neutral");
      assert.match(await badge.innerText(), /Cancelled/);
      assert.equal(
        await tab.locator("[data-order-revision]").textContent(),
        "7",
      );
      assert.equal(
        await tab.locator("[data-order-action-body]").isVisible(),
        false,
      );
      assert.equal(
        await tab.locator("[data-order-refund-status]").isVisible(),
        true,
      );
    } finally {
      await tab.close();
    }
  },
);

domTest(
  "a recorded pickup replaces stale actions and notices and keeps storage empty",
  async () => {
    const paid = makeOrder({ disputeState: "under_review" });
    const pickedUp = {
      ...paid,
      state: "picked_up",
      revision: 5,
      pickedUpAt: "2026-12-18T16:00:00Z",
    };
    const tab = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    try {
      await open(tab, await view(paid), (_path, method) => ({
        body: method === "POST" ? { order: pickedUp } : { order: pickedUp },
      }));
      await tab.getByRole("checkbox").check();
      await tab
        .getByRole("button", { name: "Record pickup", exact: true })
        .click();
      await tab.getByRole("button", { name: "Show updated order" }).waitFor();
      assert.equal(
        await tab.locator("[data-order-state]").getAttribute("data-tone"),
        "ok",
      );
      assert.match(
        await tab.locator("[data-order-state]").innerText(),
        /Picked up/,
      );
      assert.equal(await tab.locator("[data-sticky-bar]").count(), 0);
      assert.equal(
        await tab.getByRole("button", { name: "Record pickup" }).count(),
        0,
      );
      assert.equal(await tab.evaluate(() => localStorage.length), 0);
    } finally {
      await tab.close();
    }
  },
);

test("one banner for a review order, a warn notice for a booking that needs review, one not-found heading", async () => {
  const review = await view(
    makeOrder({
      state: "reconciliation_required",
      reconciliationReason: "Payment was reported after release.",
    }),
  );
  assert.equal((review.match(/inventory-notice-title/g) ?? []).length, 1);
  assert.match(review, /Pickup stays locked until payment is confirmed/);
  assert.match(review, /Reconciliation required: Payment was reported/);
  const booking = (status: "scheduled" | "needs_review") =>
    makeOrder({
      pickup: {
        siteKey: "madisonville",
        siteLabel: "Madisonville",
        startsAt: "2026-12-20T15:00:00Z",
        endsAt: "2026-12-20T15:30:00Z",
        timezone: "America/New_York",
        status,
      },
    });
  const flagged = await view(booking("needs_review"));
  assert.match(
    flagged,
    /data-tone="warn"[^>]*data-order-booking-review|data-order-booking-review[^>]*data-tone="warn"/,
  );
  assert.match(flagged, /Appointment needs review/);
  assert.match(flagged, /collection\.\s*<a[^>]*>\s*Open this order in Pickups/);
  assert.doesNotMatch(
    await view(booking("scheduled")),
    /Appointment needs review/,
  );
  assert.match(await view(makeOrder()), /class="[^"]*inventory-disclosure/);
  const missing = await (await page({ order: null })).text();
  assert.match(
    missing,
    /<title>Order not found \| True Hive inventory<\/title>/,
  );
  assert.match(missing, /<h1[^>]*>\s*Order not found\s*<\/h1>/);
  assert.equal((missing.match(/Back to orders/g) ?? []).length, 1);
});

test("the booking and stock-movement links land on records that exist", async () => {
  const booked = makeOrder({
    pickup: {
      siteKey: "madisonville",
      siteLabel: "Madisonville",
      startsAt: "2026-12-20T15:00:00Z",
      endsAt: "2026-12-20T15:30:00Z",
      timezone: "America/New_York",
      status: "scheduled",
    },
  });
  const html = await view(booked, { movementCount: 2 });
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((match) =>
    (match[1] ?? "").replaceAll("&amp;", "&").replaceAll("&#38;", "&"),
  );
  const pickups = hrefs.find((href) => href.startsWith("/inventory/pickups#"))!;
  const history = hrefs.find((href) => href.startsWith("/inventory/history?"))!;
  assert.equal(pickups, `/inventory/pickups#order-${ID}`);
  assert.equal(history, `/inventory/history?orderId=${ID}`);
  const movement = (operationId: string, orderId: string | null) => ({
    operationId,
    variantKey: "fixture-soap-4oz",
    locationKey: "fixture-stock",
    delta: -1,
    actorId: "fixture-actor",
    reason: "Order pickup",
    movementType: "order_pickup",
    beforeOnHand: 10,
    onHand: 9,
    createdAt: "2026-12-18T16:00:00Z",
    orderId,
    batchId: null,
    saleId: null,
    sampleId: null,
    voucherId: null,
    variantLabel: "4 oz bar",
    productTitle: "Synthetic Soap",
    locationName: "Synthetic stock room",
    actorLabel: "Administrator",
  });
  const target = await (
    await render(
      "pages/inventory/history/index",
      {},
      {
        history: [
          movement("op-1", ID),
          movement("op-2", ID),
          movement("op-3", "00000000-0000-4000-8000-000000000000"),
        ],
      },
      history,
    )
  ).text();
  assert.equal((target.match(/data-ledger-row/g) ?? []).length, 2);
  assert.match(target, /Order #A1B2C3D4/);

  const pickupComponent = await import(
    await moduleUrl(
      new URL("src/components/pickup/AdminPickup.astro", root),
      {},
    )
  );
  const container = await AstroContainer.create();
  const desk = await container.renderToString(pickupComponent.default, {
    props: {
      view: "appointments",
      initial: {
        settings: { enabled: true, revision: 1 },
        sites: [],
        stockLocations: [],
        truncated: false,
        orders: [
          {
            id: ID,
            state: "paid",
            revision: 4,
            createdAt: "2026-12-18T14:23:00Z",
            stockLocationKey: "fixture-stock",
            booking: null,
            helpRequested: false,
            buyerAccessRevoked: false,
            customerFirstName: null,
            lines: [{ title: "Synthetic Soap", quantity: 2 }],
            sites: [],
          },
        ],
      },
    },
    request: new Request(`${origin}/inventory/pickups`),
    locals: {
      nonce: "fixture-nonce",
      admin: { uid: "fixture-uid", actorId: "fixture-actor" },
      csrfToken: "fixture-csrf",
    },
  });
  assert.match(desk, new RegExp(`id="order-${ID}"`));
});

domTest(
  "the pickups link scrolls to the order row and the footer stays reachable above the phone action bar",
  { timeout: 30000 },
  async () => {
    const pickupComponent = await import(
      await moduleUrl(
        new URL("src/components/pickup/AdminPickup.astro", root),
        {},
      )
    );
    const container = await AstroContainer.create();
    const filler = Array.from({ length: 12 }, (_, index) => ({
      id: `00000000-0000-4000-8000-0000000000${String(index).padStart(2, "0")}`,
      state: "paid",
      revision: 1,
      createdAt: "2026-12-18T14:23:00Z",
      stockLocationKey: "fixture-stock",
      booking: null,
      helpRequested: false,
      buyerAccessRevoked: false,
      customerFirstName: null,
      lines: [{ title: "Filler", quantity: 1 }],
      sites: [],
    }));
    const desk = await container.renderToString(pickupComponent.default, {
      props: {
        view: "appointments",
        initial: {
          settings: { enabled: true, revision: 1 },
          sites: [],
          stockLocations: [],
          truncated: false,
          orders: [
            ...filler,
            { ...filler[0], id: ID, lines: [{ title: "Soap", quantity: 2 }] },
          ],
        },
      },
      request: new Request(`${origin}/inventory/pickups`),
      locals: {
        nonce: "fixture-nonce",
        admin: { uid: "fixture-uid", actorId: "fixture-actor" },
        csrfToken: "fixture-csrf",
      },
    });
    const tab = await browser.newPage({
      viewport: { width: 390, height: 700 },
    });
    try {
      await open(tab, desk, undefined, `#order-${ID}`);
      const landed = await tab.evaluate(() => {
        const target = document.querySelector(":target");
        const rect = target?.getBoundingClientRect();
        return {
          id: target?.id,
          inView: Boolean(
            rect && rect.top < window.innerHeight && rect.bottom > 0,
          ),
        };
      });
      assert.equal(landed.id, `order-${ID}`);
      assert.equal(landed.inView, true);

      await tab.unrouteAll();
      await open(tab, await view(makeOrder()));
      await tab.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight),
      );
      const clear = await tab.evaluate(() => ({
        footerBottom: document
          .getElementById("fixture-footer")!
          .getBoundingClientRect().bottom,
        barTop: document
          .querySelector("[data-order-sticky-bar]")!
          .getBoundingClientRect().top,
      }));
      assert.ok(
        clear.footerBottom <= clear.barTop + 1,
        `footer ends at ${clear.footerBottom}, bar starts at ${clear.barTop}`,
      );
    } finally {
      await tab.close();
    }
  },
);

const luminance = (rgb: string) => {
  const [r, g, b] = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map((value) => {
    const channel = Number(value) / 255;
    return channel <= 0.03928
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [
    number,
    number,
  ];
  return (hi + 0.05) / (lo + 0.05);
};

domTest(
  "the Copy button stays readable in every state, the disclosure shows a chevron and a blocked sticky submit explains itself",
  { timeout: 30000 },
  async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 900 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    const tab = await context.newPage();
    const posts: string[] = [];
    try {
      await open(tab, await view(makeOrder()), (_path, method, body) => {
        if (method === "POST") posts.push(body ?? "");
        return { body: {} };
      });
      await tab.locator("[data-order-record-details] summary").click();
      const copy = tab.locator(".inventory-copy-button");
      await copy.hover();
      for (const phase of ["hover", "copied"]) {
        if (phase === "copied") await copy.click();
        await tab.waitForTimeout(300);
        const colors = await copy.evaluate((element) => {
          const style = getComputedStyle(element);
          return {
            text: element.textContent,
            color: style.color,
            background: style.backgroundColor,
          };
        });
        assert.ok(
          contrast(colors.color, colors.background) >= 4.5,
          `${phase} (${colors.text}): ${colors.color} on ${colors.background}`,
        );
      }
      await tab.mouse.move(0, 0);
      await copy.blur();
      await tab.waitForTimeout(300);
      const resting = await copy.evaluate((element) => {
        const style = getComputedStyle(element);
        return [style.color, style.backgroundColor];
      });
      assert.ok(contrast(resting[0]!, resting[1]!) >= 4.5);

      const chevron = await tab
        .locator("[data-order-record-details] summary")
        .evaluate((element) => {
          const style = getComputedStyle(element, "::after");
          return { content: style.content, width: style.width };
        });
      assert.notEqual(chevron.content, "none");
      assert.notEqual(chevron.width, "0px");

      await tab
        .getByRole("button", { name: "Record pickup", exact: true })
        .click();
      assert.equal(posts.length, 0);
      assert.equal(
        await tab.evaluate(
          () => (document.activeElement as HTMLInputElement).name,
        ),
        "confirmedPickup",
      );
    } finally {
      await context.close();
    }
  },
);

domTest(
  "detail pages never overflow, keep 44px targets and use a compact phone action bar",
  { timeout: 30000 },
  async () => {
    const tab = await browser.newPage();
    try {
      for (const state of ["paid", "refunded", "picked_up", "open"] as const) {
        const order = makeOrder({
          state,
          refundedMinor: state === "refunded" ? 3000 : 0,
          pickedUpAt: state === "picked_up" ? "2026-12-18T16:00:00Z" : null,
          discountMinor: 500,
          totalMinor: 2500,
          events: [
            {
              at: "2026-12-18T14:23:00Z",
              kind: "created",
              label: "Order placed",
              actor: null,
            },
          ],
        });
        await tab.unrouteAll();
        await open(tab, await view(order));
        for (const width of [320, 360, 390, 820, 1280]) {
          await tab.setViewportSize({ width, height: 900 });
          const layout = await tab.evaluate(() => ({
            scroll: document.documentElement.scrollWidth,
            viewport: window.innerWidth,
          }));
          assert.ok(
            layout.scroll <= layout.viewport + 1,
            `${state} overflows at ${width}`,
          );
          const small = await tab
            .locator(
              'main button, main textarea, main summary, main input[type="text"]',
            )
            .evaluateAll((controls) =>
              controls
                .filter(
                  (control) =>
                    control.getClientRects().length &&
                    control.getBoundingClientRect().height < 43.5,
                )
                .map((control) => control.outerHTML.slice(0, 80)),
            );
          assert.deepEqual(small, [], `${state} small targets at ${width}`);
          if (state === "paid") {
            const bar = await tab
              .locator("[data-order-sticky-bar]")
              .evaluate((element) => ({
                position: getComputedStyle(element).position,
                bottom: element.getBoundingClientRect().bottom,
                viewport: window.innerHeight,
              }));
            if (width <= 640) {
              assert.equal(bar.position, "fixed");
              assert.ok(Math.abs(bar.bottom - bar.viewport) <= 1);
            } else assert.notEqual(bar.position, "fixed");
          }
        }
        if (state === "paid") {
          await tab.setViewportSize({ width: 390, height: 900 });
          const heights = await tab
            .locator(".order-lines tbody tr")
            .evaluateAll((rows) =>
              rows.map((row) => row.getBoundingClientRect().height),
            );
          assert.equal(heights.length, 2);
          for (const height of heights)
            assert.ok(height <= 100, `line card is ${height}px tall`);
        }
      }
    } finally {
      await tab.close();
    }
  },
);
