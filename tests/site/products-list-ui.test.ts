import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { parse } from "es-module-lexer";
import type { Browser, Page } from "@playwright/test";
import type { AdminProduct } from "../../src/domain/admin.ts";
import { productStatusView } from "../../src/domain/product-state.ts";
import { render, root, styles } from "./barcode-test-helper.ts";

const origin = "https://inventory.example.invalid";
const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;

const variant = (key: string, label: string, priceMinor: number | null) => ({
  key,
  sku: `SKU-${key.toUpperCase()}`,
  label,
  priceMinor,
  currency: "USD" as const,
  active: true,
  levels: [
    {
      variantKey: key,
      locationKey: "main",
      onHand: 10,
      held: 0,
      committed: 0,
      unavailable: 0,
      sellable: 10,
      revision: 1,
    },
  ],
});
const product = (
  key: string,
  title: string,
  category: AdminProduct["category"],
  status: "draft" | "published" | "archived",
  variants: ReturnType<typeof variant>[],
): AdminProduct => ({
  key,
  slug: key,
  title,
  summary: "Synthetic fixture.",
  details: [],
  ingredients: [],
  category,
  imageKey: category === "honey" ? "honey" : "soap",
  kind: "active",
  status,
  revision: 3,
  variants,
});
const products = [
  product("true-soap", "The True Soap", "soap", "published", [
    variant("soap-lav", "Lavender 4 oz", 1200),
    variant("soap-oat", "Oatmeal 4 oz", 1200),
    variant("soap-mint", "Peppermint 4 oz", 1350),
  ]),
  product("coconut", "Coconut Milk Delight", "soap", "published", [
    variant("coco-1", "Single bar", 900),
    variant("coco-2", "Two bars", 1700),
  ]),
  product("wild-honey", "Wild Honey", "honey", "draft", [
    variant("honey-8", "8 oz jar", null),
  ]),
] satisfies AdminProduct[];

const props = (search = "") => ({
  products,
  total: products.length,
  locationKey: "main",
  locations: [
    {
      key: "main",
      name: "Main room",
      publicLabel: null,
      active: true,
      pickupEnabled: false,
      revision: 1,
    },
  ],
  query: {
    limit: 20,
    offset: 0,
    search,
    category: "all",
    stock: "all",
    locationKey: "main",
  },
  selectedKey: "soap-lav",
});

test("product status labels are human readable and tone-coded", () => {
  assert.deepEqual(
    ["draft", "published", "archived", "on_hold"].map(
      (status) => productStatusView(status).label,
    ),
    ["Draft", "Published", "Archived", "On hold"],
  );
  assert.equal(productStatusView("published").tone, "ok");
});

test("list groups variants under one product subheading and shows price and status", async () => {
  const html = await render(
    "src/components/admin/InventoryWorkspace.astro",
    props(),
  );
  const groups = html.split("<tbody").slice(1);
  assert.equal(groups.length, 3);
  assert.ok(groups.every((group) => group.includes("iw-product-group")));
  assert.equal((html.match(/The True Soap/g) ?? []).length >= 1, true);
  const soap = groups.find((group) => group.includes("The True Soap"))!;
  assert.equal(
    (soap.match(/data-stock-row=/g) ?? []).length,
    3,
    "all three variants live in the soap group",
  );
  assert.equal(
    (soap.match(/<strong>The True Soap<\/strong>/g) ?? []).length,
    0,
    "the title is not repeated on each variant row",
  );
  assert.match(soap, /\$12\.00/);
  assert.match(
    html,
    /data-product-status[^>]*>[\s\S]*?inventory-badge-text[^>]*>Published</,
  );
  assert.doesNotMatch(html, /published\s*\/\s*\$/i);
  assert.match(html, /Price\s*<strong[^>]*>\$12\.00<\/strong>/);
  assert.match(html, /inventory-badge-text[^>]*>Draft</);
  assert.match(html, /data-filter-bar/);
  assert.match(html, /Search and filters/);
  assert.match(html, /data-stock-photo/);
});

test("active filters are listed with a remove link and a clear link", async () => {
  const html = await render("src/components/admin/InventoryWorkspace.astro", {
    ...props("lavender"),
    query: { ...props("lavender").query, category: "soap" },
  });
  const active = html.match(
    /inventory-filterbar-active[^>]*>([\s\S]*?)<\/ul>/,
  )![1]!;
  assert.match(active, /Remove filter Search/);
  assert.match(active, /lavender/);
  assert.match(active, /Remove filter Category Soap/);
  assert.match(active, /Clear filters/);
  assert.match(html, /Showing 1\u20133 of 3 products/);
});

let browser: Browser | undefined;
const originalTmpDir = process.env["TMPDIR"];
test.before(async () => {
  if (process.env["INVENTORY_UI_BROWSER_TESTS"] !== "1") return;
  process.env["TMPDIR"] = root.pathname;
  const { chromium } = await import("@playwright/test");
  browser = await chromium.launch({ env: process.env, timeout: 10000 });
});
test.after(async () => {
  await browser?.close();
  if (originalTmpDir === undefined) delete process.env["TMPDIR"];
  else process.env["TMPDIR"] = originalTmpDir;
});

async function clientBundle() {
  const modules = new Map<string, string>();
  const paths = new Map<string, string>();
  async function load(file: URL): Promise<string> {
    const known = paths.get(file.href);
    if (known) return known;
    const path = `/__client/${paths.size}.js`;
    paths.set(file.href, path);
    let code = stripTypeScriptTypes(await readFile(file, "utf8"), {
      mode: "transform",
    });
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier?.startsWith(".")) continue;
      const resolved = await load(new URL(item.specifier, file));
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    modules.set(path, code);
    return path;
  }
  const entry = await load(new URL("src/client/admin.ts", root));
  // Serve FilterBar's compiler-generated script URL from the same bundle.
  const filterBar = await load(new URL("src/client/filter-bar.ts", root));
  return { modules, entry, filterBar };
}

// The real page header and crumbs sit above the workspace; budget for them.
const HEADER_BUDGET = 150;

async function openWorkspace(
  width: number,
  height: number,
  issues?: string[],
  suffix = "",
): Promise<Page> {
  const url = new URL(`${origin}/inventory/products${suffix}`);
  const fixture = props();
  const html = await render("src/components/admin/InventoryWorkspace.astro", {
    ...fixture,
    selectedKey: url.searchParams.get("variant") ?? fixture.selectedKey,
  });
  const { modules, entry, filterBar } = await clientBundle();
  const css = await Promise.all(
    [
      "inventory-tokens.css",
      "inventory-theme.css",
      "admin.css",
      "inventory-controls.css",
      "inventory-primitives.css",
      "inventory-products.css",
    ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
  );
  const scoped = [...styles.values()].flat().join("\n");
  const context = await browser!.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.setDefaultTimeout(3000);
  page.on("pageerror", (error) => issues?.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") issues?.push(message.text());
  });
  page.on("requestfailed", (request) => issues?.push(request.url()));
  page.on("response", (response) => {
    if (response.status() >= 400)
      issues?.push(`${response.status()} ${response.url()}`);
  });
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const module = modules.get(
      url.pathname.endsWith("/src/components/admin/FilterBar.astro") &&
        url.searchParams.get("type") === "script"
        ? filterBar
        : url.pathname,
    );
    if (url.origin === origin && module !== undefined)
      return route.fulfill({ contentType: "text/javascript", body: module });
    if (route.request().isNavigationRequest())
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Products fixture</title><meta name="csrf-token" content="fixture-only"></head><body class="admin-app admin-inventory inventory-themed"><div style="height:${HEADER_BUDGET}px"><h1>Products</h1></div><main class="inventory-pages">${html}</main><script type="module" src="${entry}"></script></body></html>`,
      });
    const illustration =
      /\/prototypes\/assets\/(soap|honey-jar|candle)\.svg$/.exec(url.pathname);
    if (url.origin === origin && illustration)
      return route.fulfill({
        contentType: "image/svg+xml",
        body: await readFile(
          new URL(`prototypes/assets/${illustration[1]}.svg`, root),
        ),
      });
    return route.abort();
  });
  await page.goto(url.href);
  await page.addStyleTag({ content: css.join("\n") });
  if (scoped) await page.addStyleTag({ content: scoped });
  return page;
}

domTest(
  "a stock details link opens the selected variant on navigation",
  async () => {
    const page = await openWorkspace(
      1440,
      900,
      undefined,
      "?variant=soap-oat#stock-inspector",
    );
    try {
      const dialog = page.getByRole("dialog", { name: "The True Soap" });
      await dialog.waitFor();
      assert.equal(
        await dialog.locator('[name="variantKey"]').inputValue(),
        "soap-oat",
      );
      await page.keyboard.press("Escape");
      assert.equal(await dialog.isVisible(), false);
    } finally {
      await page.context().close();
    }
  },
);

domTest(
  "Families shows one product at a time and receives only the chosen variant",
  async () => {
    const page = await openWorkspace(1440, 900);
    try {
      const families = page.getByRole("navigation", {
        name: "Product families",
      });
      const variant = (key: string) =>
        page.locator(`[data-stock-row="${key}"]`);
      await families
        .getByRole("link", { name: /Coconut Milk Delight/ })
        .click();
      assert.ok(await variant("coco-1").isVisible());
      assert.equal(await variant("soap-lav").isVisible(), false);
      await variant("coco-2")
        .getByRole("link", { name: /Receive stock for/ })
        .click();
      const drawer = page.getByRole("dialog");
      const amount = drawer.getByRole("spinbutton", { name: "Units" });
      assert.equal(
        await drawer.getByRole("link", { name: "Product photo" }).isVisible(),
        false,
        "receiving keeps secondary record actions out of the way",
      );
      await amount.fill("6");
      assert.match(
        await drawer.locator("[data-stock-preview]").innerText(),
        /on hand 10 → 16/,
      );
      assert.equal(
        await drawer.locator('[name="variantKey"]').inputValue(),
        "coco-2",
      );
      page.once("dialog", (prompt) => prompt.dismiss());
      await page.keyboard.press("Escape");
      assert.ok(
        await drawer.isVisible(),
        "declining discard keeps the draft open",
      );
      assert.equal(await amount.inputValue(), "6");
      page.once("dialog", (prompt) => prompt.accept());
      await page.keyboard.press("Escape");
      assert.equal(await drawer.isVisible(), false);
      assert.equal(
        await variant("coco-2").locator("[data-stock-on-hand]").innerText(),
        "10",
      );
      await page.setViewportSize({ width: 390, height: 844 });
      const picker = page.getByLabel("Product family", { exact: true });
      await picker.focus();
      await picker.selectOption("true-soap");
      assert.ok(await variant("soap-lav").isVisible());
      assert.equal(await variant("coco-2").isVisible(), false);
      assert.ok(
        await picker.evaluate((node) => node === document.activeElement),
      );
    } finally {
      await page.context().close();
    }
  },
);

domTest(
  "phone: filters start collapsed and the first product row is in the first screen",
  async () => {
    const page = await openWorkspace(390, 844);
    try {
      const card = page.locator(".inventory-filterbar-panel");
      assert.equal(
        await card.evaluate((node: HTMLDetailsElement) => node.open),
        false,
      );
      assert.match(
        await page.locator(".inventory-filterbar-summary").innerText(),
        /Search and filters/,
      );
      assert.match(
        await page.locator("[data-filter-count]").innerText(),
        /Showing 1\u20133 of 3 products/,
      );
      const rowTop = await page
        .locator("[data-stock-row]")
        .first()
        .evaluate((node) => node.getBoundingClientRect().top);
      // Measured with the real theme loaded: the workspace body is 16px (SYS-24), not the 14px admin.css used to apply in this theme-less fixture.
      assert.ok(rowTop < 520, `first row top ${rowTop} should be < 520`);
      assert.ok(rowTop + 60 < 844, "the first row is fully inside the screen");
      await page.locator(".inventory-filterbar-summary").click();
      assert.equal(
        await card.evaluate((node: HTMLDetailsElement) => node.open),
        true,
      );
      await page.setViewportSize({ width: 1280, height: 900 });
      assert.equal(
        await card.evaluate((node: HTMLDetailsElement) => node.open),
        true,
      );
      assert.equal(
        await page.locator(".inventory-filterbar-summary").isVisible(),
        false,
        "desktop shows the filters directly",
      );
    } finally {
      await page.context().close();
    }
  },
);

domTest(
  "desktop filters share one row and the selected family's stock action fits without scrolling",
  async () => {
    const issues: string[] = [];
    const page = await openWorkspace(1280, 810, issues);
    try {
      for (const [width, height] of [
        [1280, 810],
        [1440, 900],
      ] as const) {
        await page.setViewportSize({ width, height });
        const screenshots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
        if (screenshots)
          await page.screenshot({
            path: `${screenshots}/products-${width}.png`,
            animations: "disabled",
          });
        const controls = await page
          .locator(
            ".inventory-filterbar-form :is(input:not([type=hidden]), select, button)",
          )
          .evaluateAll((nodes) =>
            nodes.map((node) => node.getBoundingClientRect().bottom),
          );
        assert.equal(controls.length, 4);
        assert.ok(
          Math.max(...controls) - Math.min(...controls) <= 2,
          `filter controls share a baseline at ${width}px: ${controls}`,
        );
        for (const selector of [
          "[data-stock-family-title]",
          '[data-stock-row="soap-lav"] [data-stock-receive]',
        ]) {
          const box = await page.locator(selector).boundingBox();
          assert.ok(
            box && box.y >= 0 && box.y + box.height <= height,
            `${selector} is visible without scrolling at ${width}x${height}: ${JSON.stringify(box)}`,
          );
        }
        const row = page.locator('[data-stock-row="soap-lav"]');
        const [label, metadata] = await Promise.all([
          row.locator("button > strong").boundingBox(),
          row.locator(".iw-variant-meta").boundingBox(),
        ]);
        assert.ok(label && metadata && metadata.x >= label.x + label.width);
        assert.ok(
          Math.abs(label.y - metadata.y) < 5,
          "variant metadata shares the label's line when it fits",
        );
      }
      const receive = page.locator(
        '[data-stock-row="soap-lav"] [data-stock-receive]',
      );
      await receive.focus();
      await page.keyboard.press("Enter");
      assert.equal(
        await page.locator("[data-stock-editor]").getAttribute("open"),
        "",
      );
      assert.equal(
        await page.getByLabel("Units", { exact: true }).isVisible(),
        true,
      );
      assert.deepEqual(issues, []);
    } finally {
      await page.context().close();
    }
  },
);

domTest(
  "grouped rows, targets and the inspector hold at 320 to 1280",
  async () => {
    const page = await openWorkspace(1280, 900);
    try {
      for (const width of [320, 360, 390, 820, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        const overflow = await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        );
        assert.ok(
          overflow <= 0,
          `no horizontal overflow at ${width}px (${overflow})`,
        );
        const small = await page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              "button.inventory-product-select, .inventory-row-action a, .inventory-filterbar-summary, .inventory-filterbar-form button, .inventory-filterbar-form input, .inventory-filterbar-form select, .inventory-chips > a, .inventory-inspector-links a",
            ),
          ]
            .filter((node) => node.offsetParent !== null)
            .map((node) => ({
              label:
                node.getAttribute("aria-label") ?? node.textContent?.trim(),
              height: node.getBoundingClientRect().height,
            }))
            .filter((entry) => entry.height < 43.5),
        );
        assert.deepEqual(small, [], `all targets are >= 44px at ${width}px`);
      }
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page
        .locator('[data-stock-row="soap-lav"] button[data-stock-select]')
        .click();
      const meta = page.locator("[data-stock-record-meta]");
      assert.equal(
        (await meta.innerText()).replace(/\s+/g, " "),
        "Published Price $12.00",
      );
      const art = await page.locator("[data-stock-art]").boundingBox();
      const title = await page.locator("[data-stock-title]").boundingBox();
      assert.ok(
        art &&
          title &&
          title.x >= art.x + art.width &&
          title.y < art.y + art.height,
        "the product image and title share the inspector header",
      );
      await page.keyboard.press("Escape");
      await page
        .getByRole("navigation", { name: "Product families" })
        .getByRole("link", { name: /Wild Honey/ })
        .click();
      await page
        .locator('[data-stock-row="honey-8"] button[data-stock-select]')
        .click();
      assert.equal(
        (await meta.innerText()).replace(/\s+/g, " "),
        "Draft Price No price",
      );
      assert.match(
        (await page.locator("[data-stock-history]").getAttribute("href"))!,
        /^\/inventory\/history\?variantKey=honey-8&locationKey=main$/,
      );
      assert.match(
        (await page.locator("[data-stock-photo]").getAttribute("href"))!,
        /\/inventory\/products\/wild-honey#workbench-story$/,
      );
    } finally {
      await page.context().close();
    }
  },
);

domTest(
  "the stock inspector opens as a dialog at tablet and phone sizes",
  async () => {
    const page = await openWorkspace(700, 900);
    try {
      const select = () =>
        page
          .locator('[data-stock-row="soap-oat"] button[data-stock-select]')
          .click();
      for (const width of [700, 641]) {
        await page.setViewportSize({ width, height: 900 });
        await select();
        assert.equal(
          await page.locator("dialog[open]").count(),
          1,
          `dialog opens at ${width}px`,
        );
        assert.equal(
          await page.locator("[data-stock-inspector]").isVisible(),
          true,
          `inspector shows at ${width}px`,
        );
        assert.equal(
          await page.locator("[data-stock-title]").innerText(),
          "The True Soap",
        );
        await page.keyboard.press("Escape");
      }
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(
        await page
          .locator(".inventory-grid > [data-stock-inspector]")
          .isVisible(),
        false,
        "the inline inspector is hidden on phones",
      );
      await page
        .locator('[data-stock-row="soap-mint"] button[data-stock-select]')
        .click();
      await page.locator("dialog[open] [data-stock-inspector]").waitFor();
      const screenshots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
      if (screenshots)
        await page.screenshot({
          path: `${screenshots}/products-phone.png`,
          animations: "disabled",
        });
    } finally {
      await page.context().close();
    }
  },
);

domTest(
  "single-line filter and stock inputs follow the shared control spec (16px, >= 44px) at 390 and 1280",
  async () => {
    const page = await openWorkspace(1280, 900);
    try {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        const panel = page.locator(".inventory-filterbar-panel");
        if (!(await panel.evaluate((node: HTMLDetailsElement) => node.open)))
          await page.locator(".inventory-filterbar-summary").click();
        await page
          .locator('[data-stock-row="soap-oat"] [data-stock-receive]')
          .click();
        const controls = await page.evaluate(() =>
          [
            ...document.querySelectorAll<HTMLElement>(
              "input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select",
            ),
          ]
            .filter((node) => node.offsetParent !== null)
            .map((node) => {
              const box = node.getBoundingClientRect();
              return {
                name: node.getAttribute("name") ?? node.id,
                size: getComputedStyle(node).fontSize,
                height: Math.round(box.height),
              };
            }),
        );
        assert.ok(controls.some((control) => control.name === "amount"));
        assert.deepEqual(
          controls.filter(
            (control) => control.size !== "16px" || control.height < 44,
          ),
          [],
          `every visible control is 16px and >= 44px at ${width}px`,
        );
        await page.keyboard.press("Escape");
      }
    } finally {
      await page.context().close();
    }
  },
);

domTest(
  "inspector record actions stay reachable at 1024x768 and 820x600",
  async () => {
    const page = await openWorkspace(1440, 900);
    try {
      for (const [width, height] of [
        [1024, 768],
        [820, 600],
      ] as const) {
        await page.setViewportSize({ width, height });
        await page
          .locator('[data-stock-row="soap-oat"] button[data-stock-select]')
          .click();
        const inspector = page.locator("[data-stock-inspector]");
        for (const link of [
          "[data-stock-edit]",
          "[data-stock-photo]",
          "[data-stock-history]",
          "[data-stock-labels]",
        ]) {
          const fits = await inspector.evaluate((panel, selector) => {
            const box = panel.querySelector(selector)!.getBoundingClientRect();
            const frame = panel.getBoundingClientRect();
            return (
              box.top >= frame.top &&
              box.bottom <= frame.bottom &&
              box.bottom <= innerHeight
            );
          }, link);
          assert.equal(
            fits,
            true,
            `${link} is visible without scrolling at ${width}x${height}`,
          );
        }
        await page.keyboard.press("Escape");
      }
    } finally {
      await page.context().close();
    }
  },
);
