import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { toMilligrams } from "../../src/domain/mass.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";

interface Mock {
  fail?: boolean;
  page: { movements: unknown[]; total: number };
  workspace?: unknown;
  calls: Record<string, unknown>[];
}
const mock = (): Mock =>
  (globalThis as { __supplyHistoryMock?: Mock }).__supplyHistoryMock!;
const setMock = (value: Mock) => {
  (globalThis as { __supplyHistoryMock?: Mock }).__supplyHistoryMock = value;
};

const makerModule = `
const m = () => globalThis.__supplyHistoryMock;
export async function listSupplyHistory(_pool, query) {
  if (m().fail) throw new Error("database offline");
  m().calls.push(query);
  return m().page;
}
export async function listSupplyHistorySupplies() {
  return [
    { key: "coconut-oil", name: "Coconut Oil", archived: false },
    { key: "old-wax", name: "Old Wax", archived: true },
  ];
}
export async function getMakerWorkspace() { return m().workspace; }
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
    if (file.pathname.endsWith("/server/admin/pool.ts"))
      return inline("export const getAdminPool = () => ({});");
    if (file.pathname.endsWith("/server/inventory/maker.ts"))
      return inline(makerModule);
    const source = await readFile(file, "utf8");
    let code: string;
    if (file.pathname.endsWith(".astro")) {
      const compiled = transform(source, {
        filename: file.pathname,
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

const load = async (path: string) =>
  (await import(await moduleUrl(new URL(path, root)))).default;
const historyPage = await load("src/pages/inventory/supplies/history.astro");
const makerPage = await load("src/components/admin/MakerPage.astro");

async function render(
  component: unknown,
  urlPath: string,
  props: Record<string, unknown> = {},
  authorized = true,
) {
  const container = await AstroContainer.create();
  return container.renderToResponse(component as never, {
    props,
    request: new Request(new URL(urlPath, origin)),
    locals: authorized
      ? {
          nonce: "n",
          admin: { uid: "uid", actorId: "maker-actor" },
          csrfToken: "csrf",
        }
      : { nonce: "n" },
  });
}

const BATCH_LISTED = "11111111-1111-4111-8111-111111111111";
const BATCH_OLD = "55555555-5555-4555-8555-555555555555";
const movement = (over: Record<string, unknown>) => ({
  id: "33333333-3333-4333-8333-333333333333",
  operationId: "66666666-6666-4666-8666-666666666666",
  supplyKey: "coconut-oil",
  supplyName: "Coconut Oil",
  movementType: "initial_stock",
  deltaMg: toMilligrams(55, "oz"),
  beforeMg: 0,
  afterMg: toMilligrams(55, "oz"),
  reason: "Initial scale weigh-in",
  actorId: "fb-" + "a".repeat(64),
  createdAt: "2026-12-15T12:00:00.000Z",
  batchId: null,
  batchCode: null,
  batchListed: false,
  ...over,
});
const rows = [
  movement({}),
  movement({
    id: "33333333-3333-4333-8333-333333333334",
    movementType: "batch_consumption",
    deltaMg: -toMilligrams(6.16, "oz"),
    beforeMg: toMilligrams(55, "oz"),
    afterMg: toMilligrams(55, "oz") - toMilligrams(6.16, "oz"),
    reason: "Batch TTS-20261118-01",
    createdAt: "2026-12-16T15:30:00.000Z",
    batchId: BATCH_LISTED,
    batchCode: "TTS-20261118-01",
    batchListed: true,
  }),
  movement({
    id: "33333333-3333-4333-8333-333333333335",
    movementType: "batch_consumption",
    deltaMg: -1000,
    beforeMg: 5000,
    afterMg: 4000,
    createdAt: "2026-12-16T14:00:00.000Z",
    batchId: BATCH_OLD,
    batchCode: "TTS-20250101-01",
    batchListed: false,
  }),
].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

const batch = (id: string, code: string, curingStatus: string) => ({
  id,
  code,
  productKey: "the-true-soap",
  productTitle: "The True Soap",
  locationKey: "studio",
  loaves: 1,
  totalUnits: 10,
  curingStatus,
  cureTargetDate: null,
  revision: 1,
  outputs: [],
  consumptions: [],
});
const workspace = {
  supplies: [],
  variants: [],
  products: [],
  locations: [],
  recipes: [],
  sales: [],
  batches: [batch(BATCH_LISTED, "TTS-20261118-01", "released")],
};

test("supplies ledger renders the shared shell, a dated timeline and readable rows", async () => {
  setMock({ page: { movements: rows, total: rows.length }, calls: [] });
  assert.equal(
    (await render(historyPage, "/inventory/supplies/history", {}, false))
      .status,
    403,
  );
  const response = await render(historyPage, "/inventory/supplies/history");
  assert.equal(response.status, 200);
  const html = await response.text();

  assert.match(html, /Every raw-material weight change, newest first\./);
  assert.match(
    html,
    /<a[^>]*href="\/inventory\/history"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/inventory\/history"/,
    "History is the current primary navigation item",
  );
  assert.match(
    html,
    /aria-label="History ledgers"[\s\S]*?aria-current="page"[^>]*>\s*Supplies/,
  );
  assert.match(html, /Wed, Dec 16/);
  assert.match(html, /Tue, Dec 15/);
  assert.match(html, /Dec 15, 7:00 AM/);
  assert.match(html, /Initial stock/);
  assert.match(html, /Batch use/);
  assert.match(html, /Initial scale weigh-in/);
  assert.match(html, /\+55\.00 oz \(\+1559\.2 g\)/);
  assert.match(html, /\u22126\.16 oz \(\u2212174\.6 g\)/);
  assert.match(html, /0\.00 oz → 55\.00 oz/);
  assert.match(html, /by Administrator/);
  assert.match(html, /Apply filters/);
  assert.match(html, /<option value="old-wax">\s*Old Wax \(archived\)/);
  const visible = html.replace(/<(time|a)[^>]*>/g, "").replace(/<[^>]+>/g, " ");
  assert.doesNotMatch(
    visible.replace(/title="[^"]*"/g, ""),
    /\d{4}-\d{2}-\d{2}T\d{2}:/,
    "no raw ISO text is visible",
  );
  assert.doesNotMatch(html, /Production batch →/);
  assert.equal(mock().calls[0]?.["limit"], 20);
});

test("every supply ledger batch link targets an anchor on /inventory/batches", async () => {
  setMock({
    page: { movements: rows, total: rows.length },
    workspace,
    calls: [],
  });
  const history = await (
    await render(historyPage, "/inventory/supplies/history")
  ).text();
  const targets = [
    ...history.matchAll(/data-batch-link[^>]*>|<a[^>]*data-batch-link/g),
  ];
  const hrefs = [
    ...history.matchAll(/href="(\/inventory\/batches#[^"]+)"/g),
  ].map((m) => m[1]!);
  assert.equal(targets.length, 1, "only the listed batch is linked");
  assert.deepEqual(hrefs, [`/inventory/batches#batch-${BATCH_LISTED}`]);
  assert.match(history, /Batch TTS-20250101-01/);

  const batches = await (
    await render(makerPage, "/inventory/batches", { view: "batches" })
  ).text();
  for (const href of hrefs)
    assert.equal(
      batches.split(`id="${href.split("#")[1]}"`).length - 1,
      1,
      `${href} resolves to exactly one element`,
    );
});

test("supplies ledger keeps filters in chips and pagination and explains empty results", async () => {
  setMock({
    page: { movements: rows, total: 45 },
    calls: [],
  });
  const html = await (
    await render(
      historyPage,
      "/inventory/supplies/history?supplyKey=coconut-oil&movementType=restock",
    )
  ).text();
  assert.deepEqual(mock().calls[0], {
    limit: 20,
    offset: 0,
    supplyKey: "coconut-oil",
    movementType: "restock",
  });
  assert.match(html, /Page 1 of 3/);
  // Ledgers paginate at the bottom only; the filter bar carries the count.
  assert.doesNotMatch(html, /Result pages, top/);
  assert.match(
    html,
    /rel="next"[^>]*href="[^"]*offset=20[^"]*"|href="[^"]*offset=20[^"]*"[^>]*rel="next"/,
  );
  const next = /href="([^"]*offset=20[^"]*)"/.exec(html)![1]!;
  assert.match(next, /supplyKey=coconut-oil/);
  assert.match(next, /movementType=restock/);
  assert.match(
    html,
    /href="[^"]*movementType=waste[^"]*"/,
    "chips offer the other types",
  );
  assert.match(html, /<option value="coconut-oil"\s+selected/);

  setMock({ page: { movements: [], total: 0 }, calls: [] });
  const empty = await (
    await render(historyPage, "/inventory/supplies/history?movementType=waste")
  ).text();
  assert.match(empty, /No movements match these filters\./);
  assert.match(
    empty,
    /href="\/inventory\/supplies\/history"[^>]*>\s*Clear filters/,
  );
  const none = await (
    await render(historyPage, "/inventory/supplies/history")
  ).text();
  assert.match(none, /No supply history yet\./);
});

test("supplies ledger ignores bad filters and fails closed with 503", async () => {
  setMock({ page: { movements: rows, total: 3 }, calls: [] });
  await render(
    historyPage,
    "/inventory/supplies/history?supplyKey=BAD%20KEY&movementType=bogus&offset=zzz",
  );
  assert.deepEqual(mock().calls[0], { limit: 20, offset: 0 });

  setMock({ fail: true, page: { movements: [], total: 0 }, calls: [] });
  const response = await render(historyPage, "/inventory/supplies/history");
  assert.equal(response.status, 503);
  assert.match(await response.text(), /data-read-state="unavailable"/);
});

const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
domTest(
  "supplies ledger has no horizontal overflow or axe violations from 320px to desktop",
  async () => {
    const { chromium } = await import("@playwright/test");
    const AxeBuilder = (await import("@axe-core/playwright")).default;
    setMock({ page: { movements: rows, total: 45 }, calls: [] });
    const sheets = await Promise.all(
      [
        "admin",
        "hive-type",
        "inventory-tokens",
        "inventory-theme",
        "inventory-controls",
        "inventory-primitives",
        "inventory-shell",
        "inventory-pages",
        "inventory-supplies-history",
      ].map((name) =>
        readFile(new URL(`src/styles/${name}.css`, root), "utf8"),
      ),
    );
    let html = await (
      await render(
        historyPage,
        "/inventory/supplies/history?movementType=batch_consumption",
      )
    ).text();
    html = html
      .replace(
        "</head>",
        `<style>${sheets.join("\n")}${collectedCss.join("\n")}</style></head>`,
      )
      .replace(/<script type="module"[^>]*><\/script>/g, "");
    const browser = await chromium.launch();
    try {
      for (const [width, scale] of [
        [320, "100%"],
        [320, "200%"],
        [390, "100%"],
        [820, "100%"],
        [1280, "100%"],
      ] as const) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
        });
        const page = await context.newPage();
        await page.setContent(html, { waitUntil: "load" });
        await page.evaluate((size) => {
          document.documentElement.style.fontSize = size;
        }, scale);
        const inside = await page.evaluate(
          () =>
            [
              ...document.querySelectorAll<HTMLElement>(
                "[data-ledger-row] :is(.inventory-badge, .inventory-delta, h3)",
              ),
            ].filter((item) => {
              const row = item
                .closest("[data-ledger-row]")!
                .getBoundingClientRect();
              return item.getBoundingClientRect().right > row.right + 1;
            }).length,
        );
        assert.equal(inside, 0, `chips cut off at ${width}px ${scale}`);
        assert.equal(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          ),
          false,
          `no horizontal overflow at ${width}px`,
        );
        const axe = await new AxeBuilder({ page }).include("main").analyze();
        assert.deepEqual(
          axe.violations.map((x) => `${x.id}: ${x.help}`),
          [],
          `axe at ${width}px`,
        );
        await context.close();
      }
    } finally {
      await browser.close();
    }
  },
);
