import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { transform } from "@astrojs/compiler-rs";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { parse } from "es-module-lexer";
import type { Browser, Page } from "@playwright/test";
import type { AdminProduct } from "../../src/domain/admin.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";

const distribution = {
  sampleId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
  sampleCode: "SMP-4K9R",
  variantKey: "true-bar",
  productKey: "the-true-soap",
  productTitle: "The True Soap",
  variantLabel: "4 oz Bar",
  locationKey: "studio",
  locationName: "Madisonville Studio",
  batchId: null,
  batchCode: "TTS-20261101-01",
  quantity: 1,
  unitCogsMinor: 450,
  recipientAlias: "Neighbor Sarah",
  ambassadorCustomerId: null,
  actorId: "operator:maker",
  operationId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
  createdAt: "2026-12-10T12:00:00.000Z",
  feedbackSubmitted: false,
  cardPrintUrl: "/inventory/growth/cards?template=tester&code=SMP-4K9R",
};
const bucket = {
  groupKey: "direct_skin",
  count: 3,
  medianDaysLasted: 30,
  meanDaysLasted: 31,
  medianWashesLasted: 42,
  meanWashesLasted: 43,
  meanOverallScore: 9,
  meanComfortScore: 9,
  meanLatherScore: 8,
  meanScentScore: 7,
};
const feedback = {
  feedbackId: "12345678-1234-4123-8123-123456789abc",
  sampleCode: "SMP-4K9R",
  productKey: "the-true-soap",
  productTitle: "The True Soap",
  variantLabel: "4 oz Bar",
  washMethod: "direct_skin",
  storageMethod: "draining_dish",
  daysLasted: 30,
  washesLasted: 42,
  comfortScore: 9,
  latherScore: 9,
  scentScore: 8,
  overallScore: 9,
  wouldBuy: "yes",
  notes: "Lasted a full month",
  receivedFreeSample: true,
  publicQuoteConsent: true,
  cureAgeWeeks: 6,
  createdAt: "2026-12-15T10:00:00.000Z",
};

function samplesWorkspace(populated: boolean) {
  return {
    distributions: populated ? [distribution] : [],
    recentFeedback: populated ? [feedback] : [],
    longevity: {
      byWashMethod: populated ? [bucket] : [],
      byProduct: populated ? [{ ...bucket, groupKey: "The True Soap" }] : [],
      byCureAge: populated ? [{ ...bucket, groupKey: "6-7w" }] : [],
      totalFeedback: populated ? 3 : 0,
      totalSamplesDistributed: populated ? 1 : 0,
      totalBarsDistributed: populated ? 1 : 0,
      sampleResponseRate: populated ? 100 : 0,
      respondedSamples: populated ? 1 : 0,
    },
    variants: [
      {
        variantKey: "true-bar",
        productKey: "the-true-soap",
        productTitle: "The True Soap",
        variantLabel: "4 oz Bar",
        sku: "TH-1",
        levels: [
          {
            locationKey: "studio",
            onHand: 20,
            sellable: 15,
            held: 2,
            committed: 1,
            unavailable: 2,
          },
        ],
      },
    ],
    locations: [{ key: "studio", name: "Madisonville Studio" }],
    batches: [],
  };
}

const makerWorkspace = {
  supplies: [],
  variants: [
    {
      key: "wolf-bar",
      productKey: "the-true-soap",
      title: "The True Soap",
      label: "4 oz Wolf mold",
      sku: "TH-2",
      recipeBarEquivalent: 1,
    },
    {
      key: "true-bar",
      productKey: "the-true-soap",
      title: "The True Soap",
      label: "4 oz Bar",
      sku: "TH-1",
      recipeBarEquivalent: 1,
    },
  ],
  products: [{ key: "the-true-soap", title: "The True Soap" }],
  locations: [
    { key: "studio", name: "Madisonville Studio" },
    { key: "cooler", name: "Farmers Market Cooler" },
  ],
  recipes: [],
  batches: [],
  curingBatches: [],
  // Recorded-time order: the newest entry is for the oldest sale date.
  sales: [
    {
      id: "22222222-2222-4222-8222-222222222221",
      channel: "in_person",
      soldAt: "2026-12-12T00:00:00.000Z",
      source: "manual",
      totalUnits: 1,
      lines: [{ title: "The True Soap", label: "4 oz Bar", quantity: 1 }],
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      channel: "farmers_market",
      soldAt: "2026-12-18T00:00:00.000Z",
      source: "ai_photo",
      totalUnits: 3,
      lines: [{ title: "The True Soap", label: "4 oz Bar", quantity: 3 }],
    },
    {
      id: "22222222-2222-4222-8222-222222222223",
      channel: "farm_stand",
      soldAt: "2026-12-15T00:00:00.000Z",
      source: "manual",
      totalUnits: 2,
      lines: [{ title: "The True Soap", label: "4 oz Bar", quantity: 2 }],
    },
  ],
  movements: [],
};

const standSaleStock = {
  "true-bar": {
    priceMinor: 1200,
    levels: {
      studio: { onHand: 11, sellable: 11 },
      cooler: { onHand: 0, sellable: 0 },
    },
  },
  "wolf-bar": {
    priceMinor: 1200,
    levels: { cooler: { onHand: 4, sellable: 4 } },
  },
};

const product: AdminProduct = {
  key: "fixture-product",
  slug: "fixture-product",
  title: "Coconut Milk Delight",
  summary: "Synthetic fixture product.",
  details: [],
  ingredients: [],
  category: "soap",
  imageKey: "soap",
  kind: "active",
  status: "published",
  revision: 1,
  variants: [
    {
      key: "fixture-variant",
      sku: "TH-FIXTURE",
      label: "Single 4 oz Bar",
      priceMinor: 1200,
      currency: "USD",
      active: true,
      levels: [
        {
          variantKey: "fixture-variant",
          locationKey: "studio",
          onHand: 11,
          held: 0,
          committed: 0,
          unavailable: 0,
          sellable: 11,
          revision: 1,
        },
      ],
    },
  ],
};

const stubs: Record<string, string> = {
  "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
  "/server/commerce/reconcile-scheduler.ts":
    "export async function countOrderAlerts() { return 0; }",
  "/server/inventory/stand-sale-stock.ts": `export async function getStandSaleStock() { return ${JSON.stringify(standSaleStock)}; }`,
  "/server/inventory/maker.ts": `export async function getMakerWorkspace() {
    if (globalThis.__makerDown) throw new Error("down");
    return ${JSON.stringify(makerWorkspace)};
  }`,
  "/server/admin/catalog.ts": `export async function listAdminProducts() { return ${JSON.stringify(
    {
      products: [product],
      total: 1,
      locations: [
        {
          key: "studio",
          name: "Madisonville Studio",
          publicLabel: null,
          active: true,
          pickupEnabled: false,
          revision: 1,
        },
      ],
      locationKey: "studio",
    },
  )}; }`,
};

async function readCss(file: URL): Promise<string> {
  const source = await readFile(file, "utf8");
  const imports = [...source.matchAll(/@import\s+"([^"]+)";\n?/g)];
  let css = source;
  for (const match of imports)
    css = css.replace(match[0], await readCss(new URL(match[1]!, file)));
  return css;
}

const modules = new Map<string, Promise<string>>();
const cssFiles = new Map<string, string>();
const componentStyles = new Map<string, string>();
let samplesData = samplesWorkspace(true);

const inline = (code: string) =>
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;

async function compile(file: URL): Promise<string> {
  let pending = modules.get(file.href);
  if (pending) return pending;
  pending = (async () => {
    const stub = Object.entries(stubs).find(([suffix]) =>
      file.pathname.endsWith(suffix),
    );
    if (stub) return inline(stub[1]);
    if (file.pathname.endsWith("/server/growth/sampling.ts"))
      return inline(
        `export async function getSamplesWorkspace() { return globalThis.__samplesFixture; }`,
      );
    const source = await readFile(file, "utf8");
    let code: string;
    if (file.pathname.endsWith(".astro")) {
      const compiled = transform(source, {
        filename: file.pathname,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
        scopedStyleStrategy: "attribute",
      });
      componentStyles.set(file.href, compiled.css.join("\n"));
      code = compiled.code;
    } else {
      code = stripTypeScriptTypes(source, { mode: "transform" });
    }
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier) continue;
      let resolved: string;
      if (item.specifier.endsWith(".css")) {
        if (!item.specifier.includes(".astro")) {
          const css = new URL(item.specifier, file);
          cssFiles.set(css.href, await readCss(css));
        }
        resolved = inline("export default {}");
      } else if (item.specifier.endsWith("?url")) {
        const asset = new URL(item.specifier.slice(0, -4), file);
        resolved = inline(`export default ${JSON.stringify(asset.pathname)};`);
      } else if (item.specifier.startsWith(".")) {
        resolved = await compile(new URL(item.specifier, file));
      } else {
        resolved = import.meta.resolve(item.specifier);
      }
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return inline(code);
  })();
  modules.set(file.href, pending);
  return pending;
}

async function renderPage(path: string, url: string, status = 200) {
  (globalThis as Record<string, unknown>)["__samplesFixture"] = samplesData;
  const component = await import(await compile(new URL(path, root)));
  const container = await AstroContainer.create();
  const response = await container.renderToResponse(component.default, {
    request: new Request(new URL(url, origin)),
    locals: {
      nonce: "fixture-nonce",
      admin: { uid: "fixture-uid", actorId: "fixture-actor" },
      csrfToken: "fixture-csrf",
    },
  });
  assert.equal(response.status, status);
  return response.text();
}

let browser: Browser;
const runDom = process.env["INVENTORY_UI_BROWSER_TESTS"] === "1";
const domTest = runDom ? test : test.skip;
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

type ApiHandler = (
  path: string,
  method: string,
  body: unknown,
) => { status?: number; body: unknown };

interface OpenOptions {
  height?: number;
  api?: ApiHandler;
  /** Real client modules to load, relative to src/client/. */
  clients?: string[];
}

async function openPage(
  page: Page,
  html: string,
  width: number,
  options: OpenOptions = {},
) {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width, height: options.height ?? 900 });
  const styles = [...cssFiles.values(), ...componentStyles.values()].join("\n");
  const scripts = (options.clients ?? [])
    .map((file) => `<script type="module" src="/src/client/${file}"></script>`)
    .join("");
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith(".svg"))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: await readFile(path),
      });
    if (path.startsWith("/fonts/"))
      return route.fulfill({
        contentType: "font/woff2",
        body: await readFile(new URL(`public${path}`, root)),
      });
    if (path.startsWith("/src/") && path.endsWith(".ts"))
      return route.fulfill({
        contentType: "text/javascript",
        body: stripTypeScriptTypes(
          await readFile(new URL(path.slice(1), root), "utf8"),
          { mode: "transform" },
        ),
      });
    if (path.startsWith("/api/")) {
      assert.ok(options.api, `Unexpected request: ${path}`);
      const raw = request.postData();
      const response = options.api(
        path,
        request.method(),
        raw ? JSON.parse(raw) : null,
      );
      return route.fulfill({
        status: response.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(response.body),
      });
    }
    if (request.isNavigationRequest())
      return route.fulfill({
        contentType: "text/html",
        body: html
          .replace("</head>", () => `<style>${styles}</style></head>`)
          .replace("</body>", () => `${scripts}</body>`),
      });
    return route.abort();
  });
  await page.goto(`${origin}/fixture`);
}

const seriousFont = /^"?(Atkinson Hyperlegible Next|system-ui)/;
const SALES = "src/pages/inventory/sales/index.astro";
const SAMPLES = "src/pages/inventory/sales/samples.astro";

const decode = (text: string) =>
  text
    .replace(/<[^>]+>/g, "")
    .replaceAll("&amp;", "&")
    .replace(/\s+/g, " ")
    .trim();

test("Stand sales and Samples use sentence-case copy, human labels and one intro each", async () => {
  samplesData = samplesWorkspace(true);
  const sales = await renderPage(SALES, "/inventory/sales");
  const samples = await renderPage(SAMPLES, "/inventory/sales/samples");
  assert.doesNotMatch(sales, /aria-label="Sales channels"/);
  assert.doesNotMatch(
    sales,
    /Stand Sales|Recent Stand Sales|Deduct Stand Sale/,
  );
  assert.match(sales, /<h1[^>]*>\s*Stand sales\s*<\/h1>/);
  assert.match(sales, /class="admin-page-intro"/);
  assert.match(sales, /aria-label="Breadcrumb"/);
  assert.match(sales, /Recent stand sales/);
  assert.match(sales, /Confirm &amp; deduct stand sale/);
  assert.match(sales, /href="\/inventory\/history\?movementType=stand_sale"/);
  assert.match(samples, /class="admin-page-intro"/);
  assert.match(
    samples,
    /href="\/inventory\/history\?movementType=gifted_sample"/,
  );
  assert.doesNotMatch(
    samples,
    /gifted_sample stock|sample_distributions|sample_feedback|Print QR Tester/,
  );
  for (const html of [sales, samples]) {
    const actions =
      html.match(
        /<div class="admin-page-actions[^"]*">([\s\S]*?)<\/div>/,
      )?.[1] ?? "";
    assert.ok(
      (actions.match(/<a\b/g) ?? []).length <= 2,
      "at most two header actions",
    );
    assert.doesNotMatch(html, /&amp;locationKey=|locationKey=(?:&|")/);
  }
});

test("an unavailable server offers a retry on both pages (PGB-36)", async () => {
  const globals = globalThis as Record<string, unknown>;
  globals["__makerDown"] = true;
  try {
    const sales = await renderPage(SALES, "/inventory/sales", 503);
    assert.match(
      sales,
      /<a[^>]*href="\/inventory\/sales"[^>]*>[\s\S]*?Try again/,
    );
  } finally {
    globals["__makerDown"] = false;
  }
  assert.equal(await renderPage(SALES, "/inventory/sales").then(Boolean), true);
});

test("Stand sales defaults to the store-zone date and uses one set of channel labels (PGB-19, PGB-20, PGB-23)", async (t) => {
  // 23:17 on Dec 18 in New York is already Dec 19 in UTC.
  t.mock.timers.enable({
    apis: ["Date"],
    now: new Date("2026-12-19T04:17:00Z"),
  });
  const html = await renderPage(SALES, "/inventory/sales");
  t.mock.timers.reset();
  assert.match(html, /name="saleDate"[^>]*value="2026-12-18"/);
  assert.match(html, /Today is Dec 18, 2026\./);
  for (const label of ["Farm stand", "Farmers market", "In person", "Other"])
    assert.match(html, new RegExp(`<option value="[a-z_]+">${label}</option>`));
  assert.doesNotMatch(
    html,
    /<option[^>]*>(Farm Stand|Farmers Market|In-Person)</,
  );
  const recent = html.slice(html.indexOf('aria-label="Recent stand sales"'));
  const dates = [...recent.matchAll(/<time datetime="([^"]+)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(dates, ["2026-12-18", "2026-12-15", "2026-12-12"]);
  assert.match(recent, /Dec 18, 2026\s*<\/time>\s*· Farmers market/);
  assert.match(recent, /· In person/);
  assert.match(recent, /Photo OCR/);
});

test("Stand sales lists in-stock variants first with stock and price, and explains the locked Confirm (PGB-21, PGB-22, PGB-23)", async () => {
  const html = await renderPage(SALES, "/inventory/sales");
  const inStock = html.indexOf('data-sale-variant="true-bar"');
  const out = html.indexOf("data-sale-out");
  const wolf = html.indexOf('data-sale-variant="wolf-bar"');
  assert.ok(inStock > 0 && inStock < out && out < wolf, "stock-aware order");
  assert.match(html, /<span data-sale-stock-label>11 here<\/span>/);
  assert.match(html, /<span data-sale-price>\$12\.00<\/span>/);
  assert.match(html, /<span data-sale-stock-label>None here<\/span>/);
  assert.match(html, /<details[^>]*data-sale-out[^>]*>/);
  assert.doesNotMatch(html, /<details[^>]*data-sale-out[^>]*\sopen/);
  assert.match(html, /name="true-bar"[^>]*max="11"/);
  assert.match(html, /name="wolf-bar"[^>]*max="0"/);
  assert.match(html, /<textarea[^>]*name="notes"/);
  const form = html.slice(html.indexOf("<form"), html.indexOf("</form>"));
  assert.match(form, /name="customerEmail"/);
  assert.match(form, /data-confirm-sale[^>]*disabled/);
  assert.match(form, /aria-describedby="sale-confirm-hint"/);
  assert.match(form, /id="sale-confirm-hint"[^>]*>\s*Add bars, then preview/);
  assert.match(
    form,
    /data-variant="primary"[^>]*data-sale-preview-button|data-sale-preview-button[^>]*data-variant="primary"/,
  );
  assert.doesNotMatch(html, /data-stand-sale-loyalty-box/);
});

test("Samples puts the log form before collapsed insights and shows the response denominator (PGB-25, PGB-26)", async () => {
  samplesData = samplesWorkspace(true);
  const html = await renderPage(SAMPLES, "/inventory/sales/samples");
  const form = html.indexOf("data-sample-form");
  const insights = html.indexOf("data-samples-insights");
  const kpi = html.indexOf("samples-kpi-grid");
  assert.ok(form > 0 && form < insights && insights < kpi);
  assert.doesNotMatch(html, /<details[^>]*data-samples-insights[^>]*\sopen/);
  assert.match(html, /data-kpi-rate-detail>\s*1 of\s*1 samples/);
  assert.match(html, /name="unitCogsMinor"/);
  assert.doesNotMatch(html, /unitCogsUsd/);
  assert.match(
    html,
    /<option value="true-bar">\s*The True Soap · 4 oz Bar\s*<\/option>/,
  );
});

test("Samples cells carry the label of their column header (PGB-24)", async () => {
  samplesData = samplesWorkspace(true);
  const html = await renderPage(SAMPLES, "/inventory/sales/samples");
  const tables = html.match(
    /<table[^>]*samples-data-table[^>]*>[\s\S]*?<\/table>/g,
  );
  assert.equal(tables?.length, 5);
  for (const table of tables ?? []) {
    const thead = table.match(/<thead>([\s\S]*?)<\/thead>/)?.[1] ?? "";
    const headers = [...thead.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/g)].map(
      (match) => decode(match[1] ?? ""),
    );
    const row = table.match(/<tbody[^>]*>\s*<tr>([\s\S]*?)<\/tr>/)?.[1] ?? "";
    const labels = [...row.matchAll(/<t[dh]\b[^>]*data-label="([^"]*)"/g)].map(
      (match) => decode(match[1] ?? ""),
    );
    assert.deepEqual(labels, headers);
  }
});

domTest(
  "Samples tables become readable cards at 390px and 820px and keep the table on desktop",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage();
    try {
      for (const populated of [true, false]) {
        samplesData = samplesWorkspace(populated);
        const html = await renderPage(SAMPLES, "/inventory/sales/samples");
        for (const width of [390, 820]) {
          await openPage(page, html, width);
          assert.equal(
            await page
              .locator("[data-samples-insights] .samples-data-table:visible")
              .count(),
            0,
            "insights are collapsed by default",
          );
          await page.evaluate(() => {
            document
              .querySelector<HTMLDetailsElement>("[data-samples-insights]")!
              .setAttribute("open", "");
          });
          const phone = await page.evaluate(() => {
            const shown = (element: Element) =>
              element.getClientRects().length > 0 &&
              getComputedStyle(element).visibility !== "hidden";
            const cells = [
              ...document.querySelectorAll(
                ".samples-data-table td, .samples-data-table th",
              ),
            ].filter(
              (cell) =>
                shown(cell) &&
                (cell.closest("thead")?.getBoundingClientRect().width ?? 2) > 1,
            );
            const links = [
              ...document.querySelectorAll<HTMLElement>(".samples-print-link"),
            ].filter(shown);
            const badge = document.querySelector(
              ".samples-data-table .inventory-badge",
            );
            return {
              badgeWrap: badge && getComputedStyle(badge).whiteSpace,
              overflow:
                document.documentElement.scrollWidth >
                document.documentElement.clientWidth,
              cells: cells.length,
              narrow: cells
                .map((cell) => ({
                  text: cell.textContent?.trim().slice(0, 30),
                  width: cell.getBoundingClientRect().width,
                }))
                .filter((cell) => cell.width < 64),
              links: links.map((link) => {
                const rect = link.getBoundingClientRect();
                return {
                  height: rect.height,
                  right: rect.right,
                  clipped: link.scrollWidth > link.clientWidth + 1,
                };
              }),
              wraps: [
                ...document.querySelectorAll<HTMLElement>(
                  "[data-table-scroll]",
                ),
              ]
                .filter(shown)
                .map((wrap) => wrap.getBoundingClientRect().height),
              labels: [
                ...document.querySelectorAll<HTMLElement>(
                  "[data-sample-distributions-body] td[data-label]",
                ),
              ]
                .filter(shown)
                .map((cell) => getComputedStyle(cell, "::before").content),
              viewport: window.innerWidth,
            };
          });
          const label = `${populated ? "populated" : "empty"} @${width}`;
          assert.equal(phone.overflow, false, `${label}: horizontal overflow`);
          assert.ok(phone.cells > 0, `${label}: nothing was measured`);
          assert.deepEqual(phone.narrow, [], `${label}: cells under 64px wide`);
          if (populated) {
            assert.equal(phone.badgeWrap, "nowrap");
            // Cards (and their ::before labels) only exist below the kit breakpoint.
            if (width <= 640)
              assert.ok(
                phone.labels.some((content) => /Soap & format/.test(content)),
                `${label}: cards show their data-label text`,
              );
            else
              assert.ok(
                phone.labels.every((content) => content === "none"),
                `${label}: real table, no card labels`,
              );
          }
          for (const link of phone.links) {
            assert.ok(link.height >= 44, `${label}: link under 44px tall`);
            assert.ok(link.right <= phone.viewport, `${label}: off-screen`);
            assert.equal(link.clipped, false, `${label}: clipped link text`);
          }
          if (!populated)
            for (const height of phone.wraps)
              assert.ok(height <= 96, `empty table takes ${height}px`);
        }
      }

      samplesData = samplesWorkspace(true);
      const html = await renderPage(SAMPLES, "/inventory/sales/samples");
      await openPage(page, html, 1280);
      await page.evaluate(() => {
        document
          .querySelector<HTMLDetailsElement>("[data-samples-insights]")!
          .setAttribute("open", "");
      });
      const desktop = await page.evaluate(() => {
        const table = document.querySelector(".samples-data-table")!;
        const kpi = document.querySelector(".samples-kpi-card dd")!;
        return {
          display: getComputedStyle(table).display,
          qtyWidth: table.querySelector("th.num")!.getBoundingClientRect()
            .width,
          chevron: getComputedStyle(
            document.querySelector("[data-samples-insights] > summary")!,
            "::after",
          ).content,
          headVisible: (
            table.querySelector("thead th") as HTMLElement
          ).getBoundingClientRect().height,
          kpiFont: getComputedStyle(kpi).fontFamily,
          overflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
        };
      });
      assert.equal(desktop.display, "table");
      assert.ok(desktop.qtyWidth >= 64, `QTY column ${desktop.qtyWidth}px`);
      assert.notEqual(desktop.chevron, "none", "insights has a chevron");
      assert.ok(desktop.headVisible > 10);
      assert.match(desktop.kpiFont, seriousFont);
      assert.equal(desktop.overflow, false);
    } finally {
      await page.close();
    }
  },
);

domTest(
  "Samples rows rendered by the client keep their column labels and the active tab is fully visible at 390px",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage();
    try {
      const problems: string[] = [];
      page.on("pageerror", (error) => problems.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") problems.push(message.text());
      });
      samplesData = samplesWorkspace(false);
      const html = await renderPage(SAMPLES, "/inventory/sales/samples");
      const fresh = samplesWorkspace(true);
      fresh.distributions = [
        distribution,
        { ...distribution, sampleCode: "SMP-2222", feedbackSubmitted: true },
      ];
      await openPage(page, html, 390, {
        clients: ["samples-admin.ts", "inventory-nav.ts"],
        api: (path, method) => {
          assert.equal(path, "/api/admin/samples");
          return method === "POST"
            ? {
                body: {
                  sample: {
                    sampleCode: "SMP-2222",
                    quantity: 1,
                    cardPrintUrl: "/inventory/growth/cards?template=tester",
                  },
                  level: { onHand: 19, sellable: 14 },
                },
              }
            : { body: fresh };
        },
      });
      await page.evaluate(() => {
        document
          .querySelector<HTMLDetailsElement>("[data-samples-insights]")!
          .setAttribute("open", "");
      });
      await page.locator("[data-sample-submit]").click();
      await page
        .locator("[data-sample-distributions-body] tr")
        .nth(1)
        .waitFor();
      const parity = await page.evaluate(() =>
        [...document.querySelectorAll("table.samples-data-table")].map(
          (table) => {
            const headers = [...table.querySelectorAll("thead th")].map((th) =>
              th.textContent?.trim(),
            );
            const row = table.querySelector("tbody tr");
            const cells = [...(row?.querySelectorAll("td") ?? [])];
            return {
              headers,
              labels: cells
                .filter((cell) => cell.colSpan === 1)
                .map((cell) => cell.dataset["label"]),
            };
          },
        ),
      );
      const distributions = parity[0]!;
      assert.deepEqual(distributions.labels, distributions.headers);
      const soapRow = page.locator("[data-longevity-product-body] tr").first();
      assert.equal(
        await soapRow.locator("th[scope=row]").textContent(),
        "The True Soap",
      );
      assert.equal(
        await soapRow.locator('[data-label="Scent strength"]').textContent(),
        "7.0/10",
      );
      assert.equal(
        await page.locator("[data-kpi-rate-detail]").textContent(),
        "1 of 1 samples",
      );
      assert.match(
        (await page.locator(".samples-print-link").first().textContent()) ?? "",
        /Print QR tester insert/,
      );

      await page.evaluate(() => window.scrollTo(0, 0));
      const tab = await page.evaluate(() => {
        const current = document.querySelector<HTMLElement>(
          ".workspace-tabs [aria-current='page']",
        )!;
        const rect = current.getBoundingClientRect();
        return { left: rect.left, right: rect.right, width: innerWidth };
      });
      assert.ok(tab.left >= 0 && tab.right <= tab.width, JSON.stringify(tab));
    } finally {
      await page.close();
    }
  },
);

domTest(
  "Stand sales reorders by stock, totals the tally and unlocks Confirm only after a current preview (PGB-21, PGB-22)",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage();
    try {
      const html = await renderPage(SALES, "/inventory/sales");
      await openPage(page, html, 390, {
        clients: ["maker.ts"],
        api: (path) => {
          assert.equal(path, "/api/admin/sales/stand/preview");
          return {
            body: {
              canCommit: true,
              lines: [
                {
                  variantKey: "true-bar",
                  title: "The True Soap",
                  label: "4 oz Bar",
                  quantity: 3,
                  beforeSellable: 11,
                  afterSellable: 8,
                  held: 0,
                  committed: 0,
                  unavailable: 0,
                  shortage: 0,
                  levelRevision: 2,
                },
              ],
            },
          };
        },
      });
      const text = (selector: string) =>
        page.locator(selector).first().innerText();
      const visibleKeys = (selector: string) =>
        page
          .locator(`${selector} > [data-sale-variant]`)
          .evaluateAll((rows) =>
            rows.map((row) => (row as HTMLElement).dataset["saleVariant"]),
          );
      assert.deepEqual(await visibleKeys("[data-sale-list]"), ["true-bar"]);
      assert.deepEqual(await visibleKeys("[data-sale-out-list]"), ["wolf-bar"]);

      await page.selectOption('select[name="locationKey"]', "cooler");
      assert.deepEqual(await visibleKeys("[data-sale-list]"), ["wolf-bar"]);
      assert.deepEqual(await visibleKeys("[data-sale-out-list]"), ["true-bar"]);
      assert.equal(await text("[data-sale-out-count]"), "1");
      await page.selectOption('select[name="locationKey"]', "studio");
      assert.deepEqual(await visibleKeys("[data-sale-list]"), ["true-bar"]);

      const plus = page.locator(
        '[data-sale-variant="true-bar"] [data-step="1"]',
      );
      for (let count = 0; count < 3; count++) await plus.click();
      assert.equal(await text("[data-sale-total-units]"), "3 bars");
      assert.match(await text("[data-sale-total-value]"), /\$36\.00/);
      const confirm = page.locator("[data-confirm-sale]");
      const hint = page.locator("[data-sale-confirm-hint]");
      assert.equal(await confirm.isDisabled(), true);
      assert.match(await hint.innerText(), /Preview the stock impact first/);

      await page.locator("[data-sale-preview-button]").click();
      await page.waitForFunction(
        () =>
          !document.querySelector<HTMLButtonElement>("[data-confirm-sale]")!
            .disabled,
      );
      assert.equal(await confirm.getAttribute("data-variant"), "primary");
      assert.equal(
        await page
          .locator("[data-sale-preview-button]")
          .getAttribute("data-variant"),
        "secondary",
      );
      assert.match(await hint.innerText(), /Ready\. Confirming deducts 3 bars/);

      await plus.click();
      assert.equal(await confirm.isDisabled(), true);
      assert.match(await hint.innerText(), /changed/i);

      await page.locator('input[name="true-bar"]').fill("99999");
      await page.locator('input[name="true-bar"]').dispatchEvent("input");
      assert.equal(
        await page
          .locator('input[name="true-bar"]')
          .getAttribute("aria-invalid"),
        "true",
      );
      assert.match(await text("[data-sale-row-error]"), /Only 11 here\./);
      assert.equal(await text("[data-sale-total-units]"), "0 bars");
      assert.equal(
        await page.locator("[data-sale-preview-button]").isDisabled(),
        true,
      );
      assert.equal(await confirm.isDisabled(), true);
      assert.match(await hint.innerText(), /Fix the quantities/);
      await page.locator('input[name="true-bar"]').fill("11");
      await page.locator('input[name="true-bar"]').dispatchEvent("input");
      assert.equal(await plus.isDisabled(), true, "no more than sellable");

      // With the form's first rows in view the bar must still be on screen.
      await page.evaluate(() => {
        const form = document.querySelector<HTMLElement>("[data-maker-form]")!;
        window.scrollTo(0, form.getBoundingClientRect().top + scrollY);
      });
      const bar = await page.evaluate(() => {
        const element = document.querySelector<HTMLElement>(
          "[data-sale-actions]",
        )!;
        return {
          position: getComputedStyle(element).position,
          bottom: element.getBoundingClientRect().bottom,
          viewport: innerHeight,
        };
      });
      assert.equal(bar.position, "sticky");
      assert.ok(bar.bottom <= bar.viewport + 1, JSON.stringify(bar));
    } finally {
      await page.close();
    }
  },
);

domTest(
  "an invalid quantity on an out-of-stock variant opens its collapsed section and shows the error",
  { timeout: 20000 },
  async () => {
    const page = await browser.newPage();
    try {
      const html = await renderPage(SALES, "/inventory/sales");
      await openPage(page, html, 390, { clients: ["maker.ts"] });
      const details = page.locator("[data-sale-out]");
      assert.equal(
        await details.evaluate((el) => (el as HTMLDetailsElement).open),
        false,
      );
      // The input is hidden inside the closed section, so set it as a script would.
      await page.locator('input[name="wolf-bar"]').evaluate((input) => {
        (input as HTMLInputElement).value = "2";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      assert.equal(
        await details.evaluate((el) => (el as HTMLDetailsElement).open),
        true,
      );
      const error = page.locator(
        '[data-sale-variant="wolf-bar"] [data-sale-row-error]',
      );
      assert.equal(await error.isVisible(), true);
      assert.match(await error.innerText(), /None here/);
    } finally {
      await page.close();
    }
  },
);

domTest(
  "Stand sales cards start on the same line",
  { timeout: 20000 },
  async () => {
    const page = await browser.newPage();
    try {
      const html = await renderPage(SALES, "/inventory/sales");
      await openPage(page, html, 1280);
      const tops = await page.evaluate(() =>
        [
          ...document.querySelectorAll(
            ".sales-maker-host .stand-sale-layout > *",
          ),
        ].map((card) => card.getBoundingClientRect().top),
      );
      assert.equal(tops.length, 2);
      const chevron = await page.evaluate(
        () =>
          getComputedStyle(
            document.querySelector("[data-sale-out] > summary")!,
            "::after",
          ).content,
      );
      assert.notEqual(chevron, "none", "out-of-stock disclosure has a chevron");
      assert.ok(
        Math.abs(tops[0]! - tops[1]!) < 1,
        `cards start at ${tops.join(" vs ")}`,
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "the selected variant image stays inside its frame on desktop and phone",
  { timeout: 20000 },
  async () => {
    const page = await browser.newPage();
    try {
      const html = await renderPage(
        "src/pages/inventory/products/index.astro",
        "/inventory/products",
      );
      for (const width of [1440, 820, 390]) {
        await openPage(page, html, width, { height: 1000 });
        if (width === 390)
          await page.evaluate(() => {
            const dialog = document.querySelector<HTMLDialogElement>(
              "[data-stock-dialog]",
            )!;
            dialog.append(document.querySelector(".inventory-inspector")!);
            dialog.showModal();
          });
        await page.locator(".inventory-inspector-art img").waitFor();
        await page.waitForFunction(() =>
          [...document.images].every((image) => image.complete),
        );
        const box = await page.evaluate(() => {
          const art = document.querySelector(".inventory-inspector-art")!;
          const image = art.querySelector("img")!;
          const text = art.nextElementSibling!.getBoundingClientRect();
          const frame = art.getBoundingClientRect();
          const rect = image.getBoundingClientRect();
          return {
            inside:
              rect.top >= frame.top - 0.5 &&
              rect.bottom <= frame.bottom + 0.5 &&
              rect.left >= frame.left - 0.5 &&
              rect.right <= frame.right + 0.5,
            clearOfText:
              frame.right <= text.left + 0.5 || frame.bottom <= text.top + 0.5,
            visible: rect.width > 20 && rect.height > 20,
            rect: JSON.stringify(rect),
            frame: JSON.stringify(frame),
          };
        });
        assert.ok(box.visible, `${width}: image not rendered ${box.rect}`);
        assert.ok(box.inside, `${width}: ${box.rect} escapes ${box.frame}`);
        assert.ok(
          box.clearOfText,
          `${width}: image frame overlaps product text`,
        );
      }
    } finally {
      await page.close();
    }
  },
);
