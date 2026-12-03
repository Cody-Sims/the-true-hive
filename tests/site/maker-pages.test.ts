import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser } from "@playwright/test";
import { toMilligrams } from "../../src/domain/mass.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";

const fixtureState = {
  supplies: [
    {
      key: "avocado-oil",
      name: "Avocado Oil",
      category: "oil",
      preferredUnit: "oz",
      onHandMg: toMilligrams(160, "oz"),
      reorderThresholdMg: toMilligrams(40, "oz"),
      notes: "",
      active: true,
      archived: false,
      revision: 2,
    },
    {
      key: "palm-oil",
      name: "Palm Oil",
      category: "oil",
      preferredUnit: "oz",
      onHandMg: toMilligrams(96, "oz"),
      reorderThresholdMg: toMilligrams(30, "oz"),
      notes: "",
      active: true,
      archived: false,
      revision: 2,
    },
    {
      key: "coconut-oil",
      name: "Coconut Oil",
      category: "oil",
      preferredUnit: "oz",
      onHandMg: toMilligrams(55, "oz"),
      reorderThresholdMg: toMilligrams(60, "oz"),
      notes: "",
      active: true,
      archived: false,
      revision: 3,
    },
    {
      key: "castor-oil",
      name: "Castor Oil",
      category: "oil",
      preferredUnit: "oz",
      onHandMg: toMilligrams(32, "oz"),
      reorderThresholdMg: toMilligrams(10, "oz"),
      notes: "",
      active: true,
      archived: false,
      revision: 1,
    },
    {
      key: "beeswax",
      name: "Beeswax",
      category: "wax",
      preferredUnit: "oz",
      onHandMg: toMilligrams(16, "oz"),
      reorderThresholdMg: toMilligrams(6, "oz"),
      notes: "",
      active: true,
      archived: false,
      revision: 1,
    },
  ],
  variants: [
    {
      key: "the-true-soap-4oz-bar",
      productKey: "the-true-soap",
      title: "The True Soap",
      label: "4 oz Bar",
      sku: "TH-THE-TRUE-SOAP-4OZ-BAR",
      recipeBarEquivalent: 1,
    },
    {
      key: "the-true-soap-4oz-wolf",
      productKey: "the-true-soap",
      title: "The True Soap",
      label: "4 oz Wolf",
      sku: "TH-THE-TRUE-SOAP-4OZ-WOLF",
      recipeBarEquivalent: 1,
    },
    {
      key: "coconut-milk-delight-4oz-bar",
      productKey: "coconut-milk-delight",
      title: "Coconut Milk Delight",
      label: "4 oz Bar",
      sku: "TH-COCONUT-MILK-4OZ-BAR",
      recipeBarEquivalent: 1,
    },
  ],
  products: [
    { key: "the-true-soap", title: "The True Soap" },
    { key: "coconut-milk-delight", title: "Coconut Milk Delight" },
  ],
  locations: [{ key: "madisonville-studio", name: "Madisonville Studio" }],
  recipes: [
    {
      productKey: "the-true-soap",
      yieldBarsPerLoaf: 10,
      standardBarOz: 4,
      revision: 1,
      notes: "Baseline cold-process loaf formula",
      ingredients: [
        {
          supplyKey: "avocado-oil",
          quantityMg: toMilligrams(12.6, "oz"),
          enteredQuantity: "12.6",
          enteredUnit: "oz",
        },
        {
          supplyKey: "palm-oil",
          quantityMg: toMilligrams(6.72, "oz"),
          enteredQuantity: "6.72",
          enteredUnit: "oz",
        },
        {
          supplyKey: "coconut-oil",
          quantityMg: toMilligrams(6.16, "oz"),
          enteredQuantity: "6.16",
          enteredUnit: "oz",
        },
        {
          supplyKey: "castor-oil",
          quantityMg: toMilligrams(1.7, "oz"),
          enteredQuantity: "1.7",
          enteredUnit: "oz",
        },
        {
          supplyKey: "beeswax",
          quantityMg: toMilligrams(0.84, "oz"),
          enteredQuantity: "0.84",
          enteredUnit: "oz",
        },
      ],
      capacity: { maxLoaves: 8, maxBars: 80, limitingSupplyKey: "coconut-oil" },
    },
  ],
  batches: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      code: "TTS-20261118-01",
      productKey: "the-true-soap",
      productTitle: "The True Soap",
      locationKey: "madisonville-studio",
      loaves: 5,
      totalUnits: 50,
      curingStatus: "curing",
      cureTargetDate: "2026-12-30",
      revision: 1,
      outputs: [
        {
          variantKey: "the-true-soap-4oz-bar",
          label: "4 oz Bar",
          quantity: 35,
          remaining: 35,
        },
        {
          variantKey: "the-true-soap-4oz-wolf",
          label: "4 oz Wolf",
          quantity: 15,
          remaining: 15,
        },
      ],
    },
  ],
  sales: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      channel: "farmers_market",
      soldAt: "2026-11-29T16:00:00.000Z",
      source: "manual",
      totalUnits: 14,
      lines: [
        { title: "The True Soap", label: "4 oz Bar", quantity: 10 },
        { title: "Coconut Milk Delight", label: "4 oz Bar", quantity: 4 },
      ],
    },
  ],
  movements: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      supplyName: "Coconut Oil",
      deltaMg: toMilligrams(55, "oz"),
      afterMg: toMilligrams(55, "oz"),
      reason: "Initial scale weigh-in",
      createdAt: "2026-11-29T09:15:00.000Z",
      batchId: null,
    },
  ],
};

const collectedCss = new Map<string, string[]>();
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
      return inline(
        `export async function getMakerWorkspace(){return ${JSON.stringify(fixtureState)}}`,
      );
    const source = await readFile(file, "utf8");
    let code: string;
    if (file.pathname.endsWith(".astro")) {
      const compiled = transform(source, {
        filename: file.pathname,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
      });
      collectedCss.set(file.href, compiled.css);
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

const makerPage = (
  await import(
    await moduleUrl(new URL("src/components/admin/MakerPage.astro", root))
  )
).default;

async function renderPage(
  view: "supplies" | "batches" | "sales" | "assistant" | "history",
  urlPath: string,
  authorized = true,
) {
  const container = await AstroContainer.create();
  return container.renderToResponse(makerPage, {
    props: { view },
    request: new Request(new URL(urlPath, origin)),
    locals: authorized
      ? {
          nonce: "maker-nonce",
          admin: { uid: "maker-uid", actorId: "maker-actor" },
          csrfToken: "maker-csrf",
        }
      : { nonce: "maker-nonce" },
  });
}

test("maker workspaces require admin auth and render Supplies, Batches, Stand Sales, AI Entry, and Supply History", async () => {
  const denied = await renderPage("supplies", "/inventory/supplies", false);
  assert.equal(denied.status, 403);

  const suppliesHtml = await (
    await renderPage("supplies", "/inventory/supplies?supply=coconut-oil")
  ).text();
  assert.match(suppliesHtml, /Coconut Oil/);
  assert.match(suppliesHtml, /Initial Setup &amp; Restock Discipline/);
  assert.match(
    suppliesHtml,
    /href="\/inventory\/supplies"[^>]*aria-current="page"/,
  );

  const batchesHtml = await (
    await renderPage("batches", "/inventory/batches")
  ).text();
  assert.match(batchesHtml, /Log New Soap Batch/);
  assert.match(batchesHtml, /Active Curing Queue/);
  assert.match(batchesHtml, /TTS-20261118-01/);

  const salesHtml = await (
    await renderPage("sales", "/inventory/sales")
  ).text();
  assert.match(salesHtml, /Confirm &amp; Deduct Stand Sale/);
  assert.match(salesHtml, /Recent Stand Sales/);

  const assistantHtml = await (
    await renderPage("assistant", "/inventory/assistant")
  ).text();
  assert.match(assistantHtml, /Draft &amp; Preview/);
  assert.match(assistantHtml, /Human approval/);

  const historyHtml = await (
    await renderPage("history", "/inventory/supplies/history")
  ).text();
  assert.match(historyHtml, /Initial scale weigh-in/);
});

let browser: Browser;
const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;

test.before(async () => {
  if (process.env["INVENTORY_UI_BROWSER_TESTS"] === "1") {
    browser = await (await import("@playwright/test")).chromium.launch();
  }
});
test.after(async () => {
  await browser?.close();
});

domTest(
  "maker pages pass zero-overflow and axe accessibility at desktop and mobile viewports (with optional prototype screenshot parity)",
  async () => {
    const AxeBuilder = (await import("@axe-core/playwright")).default;
    const adminCss = await readFile(
      new URL("src/styles/admin.css", root),
      "utf8",
    );
    const protoCss = await readFile(
      new URL("prototypes/two-tier-inventory/styles.css", root),
      "utf8",
    );
    const makerCss = (
      await readFile(new URL("src/styles/maker.css", root), "utf8")
    ).replace(/^@import.*$/m, protoCss);
    const componentCss = [...collectedCss.values()].flat().join("\n");
    const fullCss = `${adminCss}\n${makerCss}\n${componentCss}`;
    const navScript = stripTypeScriptTypes(
      await readFile(new URL("src/client/inventory-nav.ts", root), "utf8"),
      { mode: "transform" },
    );

    const captureDir = process.env["CAPTURE_PARITY_DIR"];
    let protoServer: http.Server | null = null;
    let protoPort = 0;
    if (captureDir) {
      await mkdir(captureDir, { recursive: true });
      const protoRoot = path.join(root.pathname, "prototypes");
      const mime: Record<string, string> = {
        ".html": "text/html",
        ".css": "text/css",
        ".mjs": "application/javascript",
        ".js": "application/javascript",
        ".svg": "image/svg+xml",
      };
      protoServer = http.createServer(async (req, res) => {
        const urlPath = (req.url || "/").split("?")[0]!;
        const filePath = path.join(
          protoRoot,
          urlPath === "/" ? "two-tier-inventory/index.html" : urlPath,
        );
        try {
          const data = await readFile(filePath);
          res.writeHead(200, {
            "content-type":
              mime[path.extname(filePath)] || "application/octet-stream",
          });
          res.end(data);
        } catch {
          res.writeHead(404);
          res.end("Not found");
        }
      });
      await new Promise<void>((resolve) =>
        protoServer!.listen(0, "127.0.0.1", () => resolve()),
      );
      protoPort = (protoServer.address() as { port: number }).port;
    }

    const views = [
      {
        name: "supplies" as const,
        prodPath: "/inventory/supplies?supply=coconut-oil",
      },
      { name: "batches" as const, prodPath: "/inventory/batches" },
      { name: "sales" as const, prodPath: "/inventory/sales" },
      { name: "assistant" as const, prodPath: "/inventory/assistant" },
    ];
    const viewports = [
      { label: "desktop", width: 1440, height: 900 },
      { label: "mobile", width: 390, height: 844 },
    ];

    try {
      for (const v of views) {
        let html = await (await renderPage(v.name, v.prodPath)).text();
        html = html.replace("</head>", `<style>${fullCss}</style></head>`);
        html = html.replace(/<script type="module"[^>]*><\/script>/g, "");
        for (const vp of viewports) {
          const context = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
          });
          const page = await context.newPage();
          await page.setContent(html, { waitUntil: "load" });
          await page.addScriptTag({ content: navScript });
          const overflow = await page.evaluate(
            () =>
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          );
          assert.equal(
            overflow,
            false,
            `${v.name} (${vp.label}) should have zero horizontal overflow`,
          );
          if (captureDir) {
            await page.screenshot({
              path: path.join(captureDir, `prod-${v.name}-${vp.label}.png`),
              fullPage: false,
            });
          }
          const axe = await new AxeBuilder({ page }).include("main").analyze();
          assert.deepEqual(
            axe.violations.map(
              (x) =>
                `${x.id}: ${x.help} -> ${x.nodes.map((n) => n.html).join(" | ")}`,
            ),
            [],
            `${v.name} (${vp.label}) should have zero axe violations`,
          );
          await context.close();

          if (captureDir && protoPort) {
            const pContext = await browser.newContext({
              viewport: { width: vp.width, height: vp.height },
            });
            const pPage = await pContext.newPage();
            await pPage.goto(
              `http://127.0.0.1:${protoPort}/two-tier-inventory/index.html?view=${v.name}`,
              {
                waitUntil: "networkidle",
              },
            );
            await pPage.screenshot({
              path: path.join(captureDir, `proto-${v.name}-${vp.label}.png`),
              fullPage: false,
            });
            await pContext.close();
          }
        }
      }
    } finally {
      protoServer?.close();
    }
  },
);
