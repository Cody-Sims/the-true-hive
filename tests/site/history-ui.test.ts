import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser, Page } from "@playwright/test";
import type { AdminMovement } from "../../src/domain/admin.ts";
import {
  MOVEMENT_FILTER_OPTIONS,
  MOVEMENT_TYPES,
} from "../../src/domain/movement-types.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";
const styles = new Map<string, string[]>();
const ORDER_ID = "a1b2c3d4-0000-4000-8000-000000000000";
const BATCH_ID = "b2c3d4e5-0000-4000-8000-000000000000";

interface State {
  unavailable: boolean;
  movements: AdminMovement[];
  total: number;
  queries: Record<string, unknown>[];
  options?: typeof options | undefined;
}
const state = (globalThis as unknown as { __historyState: State })
  .__historyState ?? {
  unavailable: false,
  movements: [],
  total: 0,
  queries: [],
};
(globalThis as unknown as { __historyState: State }).__historyState = state;

const options = {
  locations: [{ key: "studio-main", name: "Studio Main" }],
  variants: [
    {
      key: "soap-4oz",
      label: "4 oz bar",
      productTitle: "The True Soap",
    },
  ],
};

function movement(patch: Partial<AdminMovement> = {}): AdminMovement {
  return {
    operationId: "11111111-1111-4111-8111-111111111111",
    variantKey: "soap-4oz",
    locationKey: "studio-main",
    delta: -2,
    actorId: "fb-synthetic-actor",
    reason: "Counted at the stand",
    movementType: "adjustment",
    beforeOnHand: 18,
    onHand: 16,
    createdAt: "2026-12-18T16:00:00Z",
    orderId: null,
    batchId: null,
    saleId: null,
    sampleId: null,
    voucherId: null,
    variantLabel: "4 oz bar",
    productTitle: "The True Soap",
    locationName: "Studio Main",
    actorLabel: "Maker",
    ...patch,
  };
}

function many(count: number) {
  return Array.from({ length: count }, (_, index) =>
    movement({
      operationId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      createdAt: new Date(
        Date.UTC(2026, 11, 18, 16) - index * 3_600_000,
      ).toISOString(),
      movementType: MOVEMENT_TYPES[index % MOVEMENT_TYPES.length]!.key,
      delta: index % 2 ? 5 : -3,
      reason: index % 3 ? "" : "Counted at the stand",
    }),
  );
}

async function moduleUrl(
  file: URL,
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    const inline = (code: string) =>
      `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
    const hook = "globalThis.__historyState";
    if (file.pathname.endsWith("/server/admin/pool.ts"))
      return inline("export const getAdminPool = () => ({});");
    if (file.pathname.endsWith("/server/commerce/reconcile-scheduler.ts"))
      return inline("export async function countOrderAlerts(){return 0}");
    if (file.pathname.endsWith("/server/admin/catalog.ts"))
      return inline(
        `export async function listAdminHistory(_pool, query){
           ${hook}.queries.push(query);
           if (${hook}.unavailable) throw new Error("unavailable");
           return { movements: ${hook}.movements, total: ${hook}.total };
         }
         export async function listHistoryFilterOptions(){
           if (${hook}.unavailable) throw new Error("unavailable");
           return ${hook}.options ?? ${JSON.stringify(options)};
         }`,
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
          ? await moduleUrl(new URL(item.specifier, file), cache)
          : import.meta.resolve(item.specifier);
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return inline(code);
  })();
  cache.set(file.href, pending);
  return pending;
}

async function render(
  url = "/inventory/history",
  patch: Partial<State> = {},
  authorized = true,
) {
  Object.assign(state, {
    unavailable: false,
    movements: [movement()],
    total: 1,
    queries: [],
    options: undefined,
    ...patch,
  });
  const component = await import(
    await moduleUrl(new URL("src/pages/inventory/history/index.astro", root))
  );
  const container = await AstroContainer.create();
  return container.renderToResponse(component.default, {
    request: new Request(new URL(url, origin)),
    locals: authorized
      ? {
          nonce: "history-ui-nonce",
          admin: { uid: "synthetic-uid", actorId: "synthetic-actor" },
          csrfToken: "synthetic-csrf",
        }
      : { nonce: "history-ui-nonce" },
  });
}

const textOf = (html: string) =>
  html
    .replace(/<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

test("rows are grouped under store-time day headings and never show ISO timestamps", async () => {
  const html = await (
    await render("/inventory/history", {
      movements: [
        // 11:30 PM and 12:30 AM Eastern are different days although both are Dec 19 in UTC
        movement({ createdAt: "2026-12-19T04:30:00Z" }),
        movement({ createdAt: "2026-12-19T05:30:00Z" }),
        movement({ createdAt: "2026-12-18T15:00:00Z" }),
      ],
      total: 3,
    })
  ).text();
  assert.deepEqual(
    [...html.matchAll(/data-history-day="([^"]+)"/g)].map((m) => m[1]),
    ["2026-12-18", "2026-12-19", "2026-12-18"],
  );
  assert.equal(html.match(/<h2[^>]*history-day-heading/g)?.length, 3);
  assert.match(html, /aria-label="Recorded stock movements"/);
  assert.match(html, /Showing\s+1–3\s+of\s+3/);
  assert.match(html, /Every counted stock change, newest first\./);
  assert.doesNotMatch(textOf(html), /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
  assert.doesNotMatch(html, /Audit text is displayed|append-only/i);
});

test("labels fall back to keys, deltas carry sign text and a source links only to existing pages", async () => {
  const html = await (
    await render("/inventory/history", {
      movements: [
        movement({
          movementType: "order_pickup",
          orderId: ORDER_ID,
          delta: -2,
        }),
        movement({
          movementType: "batch_output",
          batchId: BATCH_ID,
          delta: 24,
          variantKey: "honey-3oz",
          locationKey: "back-room",
          variantLabel: null,
          productTitle: null,
          locationName: null,
        }),
      ],
      total: 2,
    })
  ).text();
  assert.match(html, /The True Soap — 4 oz bar/);
  assert.match(html, /Studio Main/);
  assert.match(html, /honey-3oz/);
  assert.match(html, /back-room/);
  assert.match(html, /aria-label="decrease of 2 units"/);
  assert.match(html, /aria-label="increase of 24 units"/);
  assert.match(html, /data-sign="out"/);
  assert.match(html, /data-sign="in"/);
  assert.match(textOf(html), /−2 units/);
  assert.match(textOf(html), /\+24 units/);
  assert.match(
    html,
    new RegExp(
      `href="/inventory/orders/${ORDER_ID}"[^>]*>\\s*Order #A1B2C3D4\\s*<`,
    ),
  );
  assert.match(textOf(html), /Batch #B2C3D4E5/);
  const timeline = html.match(/data-history-timeline[\s\S]*$/)![0];
  assert.doesNotMatch(timeline, new RegExp(`href="[^"]*${BATCH_ID}`));
  assert.doesNotMatch(timeline, /href="[^"]*batch/i);
  // full ids live only inside the details disclosure
  const outside = html.replace(/<details[\s\S]*?<\/details>/g, "");
  assert.doesNotMatch(textOf(outside), new RegExp(ORDER_ID));
  assert.match(html, /<details[\s\S]*?11111111-1111-4111-8111-111111111111/);
});

test("filter params become one validated query and invalid values are dropped", async () => {
  const filtered = `/inventory/history?variantKey=soap-4oz&locationKey=studio-main&movementType=stand_sale&orderId=${ORDER_ID.toUpperCase()}&from=2026-12-01&to=2026-12-18&q=%20count%20&offset=20`;
  await render(filtered, { total: 63 });
  const state2 = state.queries[0];
  assert.deepEqual(state2, {
    limit: 20,
    offset: 20,
    variantKey: "soap-4oz",
    locationKey: "studio-main",
    movementType: "stand_sale",
    orderId: ORDER_ID,
    from: "2026-12-01",
    to: "2026-12-18",
    q: "count",
  });
  await render(
    "/inventory/history?variantKey=Bad%20Key&movementType=bogus&orderId=nope&from=2026-13-40&q=",
  );
  assert.deepEqual(state.queries[0], { limit: 20, offset: 0 });
  const html = await (
    await render("/inventory/history?from=2026-12-18&to=2026-12-01")
  ).text();
  assert.deepEqual(state.queries[0], { limit: 20, offset: 0 });
  assert.match(html, /end date was before the start date/);
});

test("a year-zero date is ignored without losing a valid date bound", async () => {
  const response = await render(
    "/inventory/history?from=0000-01-01&to=2028-02-29",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(state.queries[0], {
    limit: 20,
    offset: 0,
    to: "2028-02-29",
  });
  const html = await response.text();
  assert.match(html, /invalid date was ignored/i);
  assert.doesNotMatch(html, /value="0000-01-01"/);
});

test("active filters are removable chips, unknown keys survive and selects reflect the current filter", async () => {
  const html = await (
    await render(
      `/inventory/history?locationKey=studio-main&variantKey=gone-variant&orderId=${ORDER_ID}&movementType=stand_sale&q=count`,
      { total: 5 },
    )
  ).text();
  const chips = [
    ...html.matchAll(/<a href="([^"]*)" aria-label="Remove filter ([^"]*)">/g),
  ].map((m) => ({ href: m[1]!.replaceAll("&amp;", "&"), label: m[2]! }));
  assert.deepEqual(
    chips.map((chip) => chip.label),
    [
      "Location: Studio Main",
      "Product: gone-variant",
      "Order #A1B2C3D4",
      "Reason: “count”",
    ],
  );
  assert.ok(!chips[0]!.href.includes("locationKey"));
  assert.ok(chips[0]!.href.includes("variantKey=gone-variant"));
  assert.ok(!chips[2]!.href.includes("orderId"));
  assert.ok(chips[2]!.href.includes("movementType=stand_sale"));
  assert.match(html, /href="\/inventory\/history"[^>]*>\s*Clear filters/);
  assert.match(html, /<option value="studio-main" selected/);
  assert.match(html, /<option value="gone-variant" selected/);
  assert.match(html, /data-filter-active="true"/);
  assert.match(textOf(html), /Filters \(4\)/);
  const closed = await (await render()).text();
  assert.doesNotMatch(closed, /data-filter-active="true"/);
  assert.doesNotMatch(closed, /inventory-filterbar-active/);
});

test("type chips and row badges share one label source", async () => {
  const html = await (await render()).text();
  const chips = [
    ...html.matchAll(/aria-label="Filter by movement type"[\s\S]*?<\/nav>/g),
  ][0]![0];
  const labels = [...chips.matchAll(/<a[^>]*>\s*([^<]+?)\s*<\/a>/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(
    labels,
    MOVEMENT_FILTER_OPTIONS.map(([, label]) => label),
  );
  assert.match(chips, /aria-current="page"[^>]*>\s*All types/);
  const typed = await (
    await render("/inventory/history?movementType=curing_discard", {
      movements: [movement({ movementType: "curing_discard" })],
    })
  ).text();
  assert.match(typed, /aria-current="page"[^>]*>\s*Curing discards/);
  assert.match(
    typed,
    /data-movement-type="curing_discard"[^>]*>\s*Curing discard\s*</,
  );
});

test("pagination keeps every filter, shows the range and has no dead Next on the last page", async () => {
  const middle = await (
    await render(
      "/inventory/history?locationKey=studio-main&q=count&offset=20",
      { movements: many(20), total: 63 },
    )
  ).text();
  assert.match(textOf(middle), /Showing 21–40 of 63/);
  const next = middle.match(/<a href="([^"]+)"[^>]*rel="next"/)?.[1] ?? "";
  assert.match(next, /offset=40/);
  assert.match(next, /locationKey=studio-main/);
  assert.match(next, /q=count/);
  assert.match(middle, /rel="prev"/);
  const last = await (
    await render("/inventory/history?offset=40", {
      movements: many(20),
      total: 60,
    })
  ).text();
  assert.doesNotMatch(last, /rel="next"/);
  assert.match(last, /rel="prev"/);
  const past = await (
    await render("/inventory/history?offset=200", { movements: [], total: 63 })
  ).text();
  assert.match(past, /No movements on this page/);
  assert.match(past, /Go to the first page/);
});

test("empty and unavailable states are specific, and an outage hides the filter form", async () => {
  const none = await (
    await render("/inventory/history", { movements: [], total: 0 })
  ).text();
  assert.match(none, /No stock changes recorded yet\./);
  assert.doesNotMatch(none, /Clear filters/);
  const filtered = await (
    await render("/inventory/history?locationKey=studio-main", {
      movements: [],
      total: 0,
    })
  ).text();
  assert.match(filtered, /No movements for these filters/);
  assert.match(filtered, /href="\/inventory\/history"[^>]*>\s*Clear filters/);
  const down = await render("/inventory/history?q=x", { unavailable: true });
  assert.equal(down.status, 503);
  const html = await down.text();
  assert.match(html, /temporarily unavailable/);
  assert.doesNotMatch(
    html,
    /<form[^>]*inventory-filterbar-form|aria-label="Filter by movement type"/,
  );
  assert.equal((await render("/inventory/history", {}, false)).status, 403);
});

let browser: Browser;

test("rows across three store days get one heading each, in order, with their own rows", async () => {
  const html = await (
    await render("/inventory/history", {
      movements: [
        movement({ createdAt: "2026-12-18T20:00:00Z", delta: -1 }),
        movement({ createdAt: "2026-12-18T14:00:00Z", delta: -2 }),
        movement({ createdAt: "2026-12-17T20:00:00Z", delta: -3 }),
        movement({ createdAt: "2026-12-15T02:00:00Z", delta: -4 }),
      ],
      total: 4,
    })
  ).text();
  const days = [
    ...html.matchAll(
      /data-history-day="([^"]+)"[\s\S]*?<ol[^>]*>([\s\S]*?)<\/ol>/g,
    ),
  ].map((m) => [m[1], (m[2]!.match(/data-ledger-row/g) ?? []).length]);
  // 02:00Z on Dec 15 is still Dec 14 in New York
  assert.deepEqual(days, [
    ["2026-12-18", 2],
    ["2026-12-17", 1],
    ["2026-12-14", 1],
  ]);
  assert.equal(html.match(/<h2[^>]*history-day-heading/g)?.length, 3);
});

test("the reason reads as text, ids stay in the details, the full reason is reachable and look-alike variants are told apart", async () => {
  const orderId = "832f4245-f3f9-4058-b186-5ac3206d2eae";
  const operation = "2f195b62-e5bd-4d79-90eb-0010b35f597c";
  const variants = ["", "-pep", "-cin"].map((suffix) => ({
    key: `soap${suffix}`,
    label: "Single 4 oz Bar",
    productTitle: "The True Soap",
  }));
  const html = await (
    await render("/inventory/history", {
      options: { locations: [], variants },
      movements: [
        movement({
          orderId,
          variantKey: "soap",
          variantLabel: "Single 4 oz Bar",
          movementType: "order_pickup",
          reason: `Order pickup ${orderId}; operation ${operation}`,
        }),
        movement({
          variantKey: "soap-pep",
          variantLabel: "Single 4 oz Bar",
          reason:
            "Opening shelf count after studio inventory was completed and signed off by the maker",
        }),
        movement({
          variantKey: "other",
          variantLabel: "Mold",
          reason: `Order write-off ${orderId}: Buyer cancelled`,
          orderId,
        }),
      ],
      total: 3,
    })
  ).text();
  const rows = [...html.matchAll(/<li[^>]*data-ledger-row[\s\S]*?<\/li>/g)].map(
    (m) => m[0],
  );
  const shown = (row: string) =>
    textOf(row.replace(/<details[\s\S]*?<\/details>/, ""));
  assert.doesNotMatch(shown(rows[0]!), /[0-9a-f]{8}-[0-9a-f]{4}/);
  assert.match(shown(rows[0]!), /Order pickup/);
  assert.match(shown(rows[2]!), /Order write-off: Buyer cancelled/);
  assert.match(rows[0]!, new RegExp(`Full reason[\\s\\S]*${operation}`));
  assert.match(
    rows[1]!,
    /<details[\s\S]*Full reason[\s\S]*Opening shelf count after studio inventory was completed and signed off by the maker/,
  );
  assert.match(shown(rows[1]!), /Single 4 oz Bar · soap-pep/);
  assert.match(shown(rows[0]!), /Single 4 oz Bar · soap-?(?!pep)/);
  assert.match(textOf(html), /Single 4 oz Bar · soap-cin/);
  assert.doesNotMatch(shown(rows[2]!), /Mold ·/);
});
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

async function open(page: Page, html: string) {
  page.setDefaultTimeout(5000);
  const css = (
    await Promise.all(
      [
        "admin.css",
        "inventory-pages.css",
        "hive-type.css",
        "inventory-tokens.css",
        "inventory-theme.css",
        "inventory-controls.css",
        "inventory-primitives.css",
        "inventory-shell.css",
        "inventory-history.css",
      ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
    )
  ).join("\n");
  await page.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/fonts/atkinson-hyperlegible-next-latin.woff2")
      return route.fulfill({
        contentType: "font/woff2",
        body: await readFile(new URL(`public${path}`, root)),
      });
    if (path.endsWith(".ts"))
      return route.fulfill({
        contentType: "text/javascript",
        body: stripTypeScriptTypes(
          await readFile(new URL(path.slice(1), root), "utf8"),
          { mode: "transform" },
        ),
      });
    const content = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
    const head = `<style>${css}\n${[...styles.values()].flat().join("\n")}</style>`;
    const scripts = `<script type="module">import "/src/client/admin.ts";import "/src/client/inventory-nav.ts";import "/src/client/filter-bar.ts";window.fixtureReady=true;</script>`;
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html>${content
        .replace("</head>", `${head}</head>`)
        .replace("</body>", `${scripts}</body>`)}`,
    });
  });
  await page.goto(`${origin}/fixture`);
  await page.waitForFunction(
    () => (window as Window & { fixtureReady?: boolean }).fixtureReady,
  );
}

domTest(
  "phone: the first movement is on the first screen, rows are compact and targets are touch sized",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage();
    try {
      await page.setViewportSize({ width: 390, height: 844 });
      await open(
        page,
        await (
          await render("/inventory/history", {
            movements: many(20),
            total: 63,
          })
        ).text(),
      );
      const geometry = await page.evaluate(() => {
        const row = document.querySelector<HTMLElement>("[data-ledger-row]")!;
        const noReason = [
          ...document.querySelectorAll<HTMLElement>("[data-ledger-row]"),
        ].find((item) => !item.querySelector(".inventory-ledger-reason"))!;
        const rect = row.getBoundingClientRect();
        return {
          firstBottom: rect.bottom,
          compactHeight: noReason.getBoundingClientRect().height,
          filtersOpen: document.querySelector<HTMLDetailsElement>(
            ".inventory-filterbar-panel",
          )!.open,
        };
      });
      assert.equal(geometry.filtersOpen, false);
      assert.ok(
        geometry.firstBottom <= 844,
        `first movement ends at ${geometry.firstBottom}px`,
      );
      assert.ok(
        geometry.compactHeight <= 135,
        `a plain row is ${geometry.compactHeight}px tall`,
      );
      const small = await page.evaluate(() =>
        [
          ...document.querySelectorAll<HTMLElement>(
            "main a.admin-pagination-link, .inventory-chips > a, .inventory-filterbar-summary, .inventory-ledger-details > summary, .inventory-ledger-foot a, .segmented-nav > a",
          ),
        ]
          .filter((item) => item.getBoundingClientRect().width > 0)
          .filter((item) => item.getBoundingClientRect().height < 43.5)
          .map((item) => item.textContent?.trim()),
      );
      assert.deepEqual(small, []);
    } finally {
      await page.close();
    }
  },
);

domTest(
  "no horizontal overflow from 320 to 1280 and filter controls are touch sized when open",
  { timeout: 40000 },
  async () => {
    const page = await browser.newPage();
    try {
      const html = await (
        await render(
          `/inventory/history?locationKey=studio-main&variantKey=soap-4oz&orderId=${ORDER_ID}&q=${"long ".repeat(15)}`,
          {
            movements: many(20).map((item, index) =>
              index === 1
                ? movement({
                    ...item,
                    productTitle: "An exceptionally long product title ".repeat(
                      3,
                    ),
                    reason: "A very long reason ".repeat(12),
                    orderId: ORDER_ID,
                  })
                : item,
            ),
            total: 63,
          },
        )
      ).text();
      await open(page, html);
      for (const width of [320, 360, 390, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const layout = await page.evaluate(() => ({
          overflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
          small: [
            ...document.querySelectorAll<HTMLElement>(
              ".inventory-filterbar select, .inventory-filterbar input:not([type=hidden]), .inventory-filterbar button, .inventory-filterbar-active a",
            ),
          ]
            .filter((item) => item.getBoundingClientRect().width > 0)
            .filter((item) => item.getBoundingClientRect().height < 43.5)
            .map((item) => item.outerHTML.slice(0, 60)),
        }));
        assert.equal(layout.overflow, false, `overflow at ${width}`);
        assert.deepEqual(layout.small, [], `small targets at ${width}`);
      }
      await page.setViewportSize({ width: 1280, height: 900 });
      assert.equal(
        await page.locator(".inventory-filterbar-form").isVisible(),
        true,
        "filters are visible on desktop without a toggle",
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "at 320px with 200% text nothing scrolls sideways and chips stay inside their row",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage();
    try {
      const html = await (
        await render("/inventory/history", {
          movements: many(8).map((item, index) =>
            index % 2 ? item : { ...item, delta: 1234, onHand: 9999 },
          ),
          total: 8,
        })
      ).text();
      await page.setViewportSize({ width: 320, height: 900 });
      await open(page, html);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      const layout = await page.evaluate(() => ({
        overflow:
          document.documentElement.scrollWidth >
          document.documentElement.clientWidth,
        outside: [
          ...document.querySelectorAll<HTMLElement>(
            "[data-ledger-row] :is(.inventory-badge, .inventory-delta, h3, .inventory-ledger-balance)",
          ),
        ]
          .filter((item) => {
            const row = item
              .closest("[data-ledger-row]")!
              .getBoundingClientRect();
            const box = item.getBoundingClientRect();
            return box.right > row.right + 1 || box.left < row.left - 1;
          })
          .map((item) => item.className || item.tagName),
      }));
      assert.equal(layout.overflow, false, "page scrolls sideways");
      assert.deepEqual(layout.outside, []);
    } finally {
      await page.close();
    }
  },
);
