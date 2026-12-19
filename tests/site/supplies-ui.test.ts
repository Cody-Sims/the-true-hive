import test from "node:test";
import assert from "node:assert/strict";
import type { Browser, Page } from "@playwright/test";
import { toMilligrams } from "../../src/domain/mass.ts";
import {
  costPerUnit,
  slugifySupplyKey,
  sortSupplies,
  SUPPLY_ACTIONS,
  SUPPLY_CATEGORIES,
  supplyCategoryLabel,
} from "../../src/domain/supply-catalog.ts";
import {
  createAstroLoader,
  origin,
  readStyles,
  root,
} from "./helpers/astro-pages.ts";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const oz = (n: number) => toMilligrams(n, "oz");
const supply = (
  key: string,
  name: string,
  category: string,
  onHand: number,
  threshold: number,
  archived = false,
) => ({
  key,
  name,
  category,
  preferredUnit: "oz",
  onHandMg: oz(onHand),
  reorderThresholdMg: oz(threshold),
  notes: "",
  active: true,
  archived,
  revision: 3,
});
const workspace = {
  supplies: [
    supply("avocado-oil", "Avocado Oil", "oil", 160, 40),
    supply("sodium-hydroxide", "Sodium Hydroxide", "lye", 40, 10),
    supply("castor-oil", "Castor Oil", "oil", 0, 10),
    supply("cocoa-butter", "Cocoa Butter", "butter", 12, 0),
    supply("coconut-oil", "Coconut Oil", "oil", 5, 10),
    supply("old-wax", "Old Wax", "wax", 3, 1, true),
  ],
  variants: [],
  products: [{ key: "the-true-soap", title: "The True Soap" }],
  locations: [{ key: "studio", name: "Studio" }],
  recipes: [
    {
      productKey: "the-true-soap",
      yieldBarsPerLoaf: 10,
      standardBarOz: 4,
      revision: 1,
      notes: "Private formula",
      ingredients: [
        {
          supplyKey: "avocado-oil",
          quantityMg: 987654321,
          enteredQuantity: "12.6",
          enteredUnit: "oz",
        },
      ],
      capacity: { maxLoaves: 8, maxBars: 80, limitingSupplyKey: "coconut-oil" },
    },
  ],
  batches: [],
  sales: [],
};

const fakes = {
  "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
  "/server/inventory/maker.ts": `export async function getMakerWorkspace(_pool, scope) {
    globalThis.__makerScope = scope;
    return globalThis.__makerWorkspace;
  }`,
};
const loader = createAstroLoader(fakes);
const setWorkspace = (value: unknown) => {
  (globalThis as { __makerWorkspace?: unknown }).__makerWorkspace = value;
};
const makerPage = await loader.load("src/components/admin/MakerPage.astro");
const page = (view: string, path: string, authorized = true) =>
  loader.render(makerPage, path, { view }, authorized);
const html = async (view: string, path: string) => {
  setWorkspace(workspace);
  return (await page(view, path)).text();
};

test("supplies sort out, then low, then by name; archived last", () => {
  assert.deepEqual(
    sortSupplies(workspace.supplies).map((s) => s.name),
    [
      "Castor Oil",
      "Coconut Oil",
      "Avocado Oil",
      "Cocoa Butter",
      "Sodium Hydroxide",
      "Old Wax",
    ],
  );
});

test("every category slug has one label and a short ID is suggested from the name", () => {
  for (const category of SUPPLY_CATEGORIES)
    assert.ok(supplyCategoryLabel(category.key).length > 0);
  assert.equal(supplyCategoryLabel("lye"), "Lye");
  assert.equal(supplyCategoryLabel("new_type"), "New type");
  assert.equal(
    slugifySupplyKey("  Olive Oil (extra virgin) "),
    "olive-oil-extra-virgin",
  );
  assert.equal(
    slugifySupplyKey("Crème brûlée & Oats"),
    "creme-brulee-and-oats",
  );
  assert.equal(slugifySupplyKey("???"), "");
  assert.equal(costPerUnit(48, 64), 0.75);
  assert.equal(costPerUnit(10, 0), null);
});

test("supplies list leads with the table: sorted rows, one control per row, readable status", async () => {
  const body = await html("supplies", "/inventory/supplies");
  const order = [...body.matchAll(/data-supply-row="([^"]+)"/g)].map(
    (m) => m[1],
  );
  assert.deepEqual(order, [
    "castor-oil",
    "coconut-oil",
    "avocado-oil",
    "cocoa-butter",
    "sodium-hydroxide",
    "old-wax",
  ]);
  assert.equal(
    (globalThis as { __makerScope?: string }).__makerScope,
    "supplies",
  );
  assert.match(
    body,
    /<strong id="supplies-shelf-title">Raw supplies<\/strong>/,
  );
  assert.doesNotMatch(body, /Base Oils/);
  assert.match(body, /Sodium Hydroxide/);
  // Category labels, not slugs; no revision or key tokens in rows.
  assert.match(body, /<span class="sub-line">\s*Oils\s*<\/span>/);
  assert.match(body, /<span class="sub-line">\s*Butters\s*<\/span>/);
  assert.doesNotMatch(body, /oil · Rev|Rev \d/);
  // One affordance per row, with the status in the accessible name.
  assert.doesNotMatch(body, /row-action-btn|is-interactive|cell-chevron/);
  assert.match(
    body,
    /aria-label="Castor Oil, Out of stock, 0\.00 oz on hand\. Open restock panel"/,
  );
  assert.match(body, /data-stock-badge="low"[\s\S]*?Low stock/);
  assert.match(body, /50% of reorder level/);
  assert.match(body, /Not set/);
  assert.match(body, /data-restock-summary/);
  assert.match(body, /2 supplies need restocking/);
  assert.match(body, /Needs restocking \(2\)/);
  assert.match(body, /5\s+of\s+5\s+supplies\s+shown/);
  assert.match(body, /data-supply-placeholder/);
  assert.match(body, /Select a supply to restock/);
});

test("the Status filter is pre-selected from ?status= and each row has a labelled stock bar", async () => {
  for (const status of ["low", "out", "archived", "restock"]) {
    const body = await html("supplies", `/inventory/supplies?status=${status}`);
    assert.match(
      body,
      new RegExp(`<option value="${status}"\\s+selected`),
      `status=${status}`,
    );
  }
  const plain = await html("supplies", "/inventory/supplies?status=bogus");
  assert.match(plain, /<option value="all"\s+selected/);
  assert.doesNotMatch(plain, /<option value="(low|out)"\s+selected/);
  // The bar is decorative; the percentage text beside it carries the meaning.
  assert.match(plain, /50% of reorder level/);
  assert.match(plain, /class="maker-stock-bar"[^>]*--fill: 50%/);
  assert.match(plain, /class="maker-stock-bar"[^>]*--fill: 100%/);
});

test("the Batches tab shows the curing count on the supplies page too", async () => {
  setWorkspace({ ...workspace, curingBatchCount: 2 });
  const body = await (await page("supplies", "/inventory/supplies")).text();
  assert.match(body, /Batches\s*<span class="seg-count">\s*2\s*<\/span>/);
  setWorkspace(workspace);
  const none = await (await page("supplies", "/inventory/supplies")).text();
  assert.doesNotMatch(none, /seg-count/);
});

test("restock form has no risky defaults and plain action labels", async () => {
  const body = await html("supplies", "/inventory/supplies?supply=castor-oil");
  const quantity = /<input[^>]*name="quantity"[^>]*>/.exec(body)![0];
  assert.doesNotMatch(quantity, /value=/);
  assert.match(quantity, /placeholder="e\.g\. 64"/);
  assert.match(quantity, /required/);
  assert.doesNotMatch(body, /value="64"/);
  assert.match(
    body,
    /<button[^>]*type="submit"[^>]*disabled[^>]*>[\s\S]*?Save stock update/,
  );
  for (const label of [
    "Add stock (delivery)",
    "Count correction: found more",
    "Count correction: found less",
    "Remove: waste or spoilage",
  ])
    assert.match(
      body,
      new RegExp(`>\\s*${label.replace(/[()]/g, "\\$&")}\\s*<`),
    );
  assert.equal(SUPPLY_ACTIONS.length, 4);
  assert.doesNotMatch(body, /Recount \(\+\)|Waste \(−\)/);
  assert.match(body, /Total paid for this restock \(\$\)/);
  assert.match(body, /not a price per unit/);
  assert.doesNotMatch(body, /per ounce/);
  assert.match(
    body,
    /id="supply-save-reason"[^>]*>\s*Enter a quantity to save\./,
  );
  assert.match(body, /aria-describedby="supply-save-reason"/);
  for (const unit of ["oz", "g", "lb", "kg"])
    assert.match(body, new RegExp(`<option value="${unit}">${unit}</option>`));
  // The key and revision live under "Edit supply details", not in the header.
  assert.match(body, /Short ID castor-oil · Revision 3/);
  assert.doesNotMatch(body, /Raw supply · Rev/);
});

test("supplies page does not copy recipes or other views' data into the HTML", async () => {
  const body = await html("supplies", "/inventory/supplies");
  const state = JSON.parse(
    /data-maker-state="([^"]*)"/.exec(body)![1]!.replaceAll("&quot;", '"'),
  ) as Record<string, unknown>;
  assert.deepEqual(Object.keys(state), ["supplies"]);
  assert.doesNotMatch(body, /987654321|Private formula|yieldBarsPerLoaf/);
});

test("setup checklist is collapsed, free of issue numbers and gone once the core steps are done", async () => {
  const body = await html("supplies", "/inventory/supplies");
  const card = /<details[^>]*data-supplies-onboarding[^>]*>/.exec(body)?.[0];
  assert.ok(card, "checklist is rendered while setup is incomplete");
  assert.doesNotMatch(card, /\bopen\b/);
  assert.doesNotMatch(body, /#\d{2,}/);
  assert.ok(
    body.indexOf("data-supply-table") <
      body.indexOf("data-supplies-onboarding"),
    "the table comes first",
  );
  setWorkspace({
    ...workspace,
    supplies: workspace.supplies.map((s) =>
      s.reorderThresholdMg ? s : { ...s, reorderThresholdMg: oz(5) },
    ),
    recipeProductKeys: ["the-true-soap"],
    recipes: [],
  });
  const done = await (await page("supplies", "/inventory/supplies")).text();
  assert.doesNotMatch(done, /data-supplies-onboarding/);
});

test("header offers one action set and the new-supply page is a focused form", async () => {
  const list = await html("supplies", "/inventory/supplies");
  const actions =
    /<div class="admin-page-actions[^"]*">([\s\S]*?)<\/div>/.exec(list)?.[1] ??
    "";
  assert.deepEqual(
    [...actions.matchAll(/<a\b[^>]*href="([^"]+)"/g)].map((m) => m[1]),
    ["/inventory/supplies/new", "/inventory/supplies/history"],
  );
  assert.doesNotMatch(list, /Log soap batch|>\s*\+ New supply/);

  setWorkspace(undefined);
  const created = await (
    await page("supplies", "/inventory/supplies/new")
  ).text();
  assert.match(created, /<h1[^>]*>\s*New supply\s*<\/h1>/);
  assert.match(created, /Short ID/);
  assert.doesNotMatch(created, /Stable key/);
  assert.doesNotMatch(
    created,
    /data-supply-table|data-supplies-onboarding|supplies-shelf-title/,
  );
  assert.match(created, /href="\/inventory\/supplies"[^>]*>\s*Cancel/);
  const opening = /<input[^>]*name="opening"[^>]*>/.exec(created)![0];
  const threshold = /<input[^>]*name="threshold"[^>]*>/.exec(created)![0];
  assert.doesNotMatch(opening + threshold, /value=/);
  assert.match(created, /Weigh the whole container/);
  for (const unit of ["oz", "g", "lb", "kg"])
    assert.match(created, new RegExp(`<option value="${unit}">`));
  // One label source: the create form and the list filter share the same options.
  const filterOptions = (await html("supplies", "/inventory/supplies"))
    .match(
      /<option value="(oil|butter|wax|additive|lye|liquid|other)">\s*([^<]+?)\s*<\/option>/g,
    )
    ?.map((o) => o.replace(/<[^>]+>/g, "").trim());
  const createOptions = created
    .match(
      /<option value="(oil|butter|wax|additive|lye|liquid|other)">\s*([^<]+?)\s*<\/option>/g,
    )
    ?.map((o) => o.replace(/<[^>]+>/g, "").trim());
  assert.deepEqual(filterOptions, createOptions);
  assert.equal(
    (await page("supplies", "/inventory/supplies/new", false)).status,
    403,
  );
});

test("a saved flag shows a confirmation, and only known flags do", async () => {
  const saved = await html(
    "supplies",
    "/inventory/supplies?supply=castor-oil&saved=adjusted",
  );
  assert.match(saved, /data-supply-saved="adjusted"[\s\S]*?Stock updated\./);
  const archived = await html(
    "supplies",
    "/inventory/supplies?supply=old-wax&saved=archived",
  );
  assert.match(archived, /Supply archived\./);
  assert.match(archived, /data-maker-undo-archive="old-wax"/);
  const bogus = await html("supplies", "/inventory/supplies?saved=%3Cb%3E");
  assert.doesNotMatch(bogus, /data-supply-saved/);
});

// ---- Browser behaviour --------------------------------------------------

const runDom = process.env["INVENTORY_UI_BROWSER_TESTS"] === "1";
const domTest = runDom ? test : test.skip;
let browser: Browser;
test.before(async () => {
  if (!runDom) return;
  const { chromium } = await import("@playwright/test");
  browser = await chromium.launch();
});
test.after(async () => {
  await browser?.close();
});

const clientCache = new Map<string, string>();
async function clientModule(path: string) {
  const cached = clientCache.get(path);
  if (cached) return cached;
  const code = stripTypeScriptTypes(
    await readFile(new URL(`src/${path}`, root), "utf8"),
    { mode: "transform" },
  );
  clientCache.set(path, code);
  return code;
}

interface Harness {
  page: Page;
  requests: { method: string; url: string; body: unknown }[];
  navigations: string[];
  failNext: { message: string } | null;
}
async function open(
  path: string,
  width: number,
  view: string,
  height = 900,
): Promise<Harness> {
  setWorkspace(path.endsWith("/new") ? undefined : workspace);
  let markup = await (await page(view, path)).text();
  const styles = await readStyles([
    "admin",
    "hive-type",
    "inventory-tokens",
    "inventory-theme",
    "inventory-controls",
    "inventory-primitives",
    "inventory-shell",
    "inventory-pages",
    "maker",
    "confirm-dialog",
  ]);
  markup = markup
    .replace(/<script type="module"[^>]*><\/script>/g, "")
    .replace(
      "</head>",
      () => `<style>${styles}\n${loader.css.join("\n")}</style></head>`,
    )
    .replace(
      "</body>",
      '<script type="module" src="/src/client/maker.ts"></script></body>',
    );
  const context = await browser.newContext({ viewport: { width, height } });
  const tab = await context.newPage();
  tab.setDefaultTimeout(5000);
  const harness: Harness = {
    page: tab,
    requests: [],
    navigations: [],
    failNext: null,
  };
  const startUrl = new URL(path, origin).href;
  await tab.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith("/src/"))
      return route.fulfill({
        contentType: "text/javascript",
        body: await clientModule(url.pathname.slice(5)),
      });
    if (url.pathname.startsWith("/api/")) {
      harness.requests.push({
        method: request.method(),
        url: url.pathname,
        body: request.postDataJSON(),
      });
      if (harness.failNext) {
        const message = harness.failNext.message;
        harness.failNext = null;
        return route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: { message } }),
        });
      }
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({}),
      });
    }
    if (request.isNavigationRequest()) {
      if (request.url() === startUrl) {
        return route.fulfill({ contentType: "text/html", body: markup });
      }
      harness.navigations.push(url.pathname + url.search);
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>next</title><p>next page</p>",
      });
    }
    return route.abort();
  });
  await tab.addInitScript(() => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.removeItem("inventory.massUnit");
  });
  await tab.goto(startUrl);
  const capture = process.env["SUPPLIES_UI_CAPTURE_DIR"];
  if (capture) {
    await tab.waitForTimeout(400);
    await tab.screenshot({
      path: `${capture}/${path.replace(/\W+/g, "-")}-${width}.png`,
      fullPage: true,
    });
  }
  return harness;
}

domTest(
  "needs-restock chip, filters, empty state and Clear filters work together",
  { timeout: 60000 },
  async () => {
    const { page: tab } = await open("/inventory/supplies", 1280, "supplies");
    try {
      const rows = tab.locator("[data-supply-row]:visible");
      assert.equal(await rows.count(), 5);
      await tab.locator("[data-show-restock]").click();
      assert.deepEqual(
        await rows.evaluateAll((r) =>
          r.map((x) => (x as HTMLElement).dataset["supplyRow"]),
        ),
        ["castor-oil", "coconut-oil"],
      );
      assert.match(
        (await tab.locator("[data-supply-count]").textContent()) ?? "",
        /2 of 5 supplies shown/,
      );
      await tab.locator('[name="search"]').fill("zzz");
      assert.equal(await tab.locator("[data-supply-empty]").isVisible(), true);
      assert.match(
        (await tab.locator("[data-supply-empty]").textContent()) ?? "",
        /No supplies match these filters/,
      );
      await tab.locator("[data-clear-supply-filters]").click();
      assert.equal(await rows.count(), 5);
      assert.equal(await tab.locator("[data-supply-empty]").isVisible(), false);
      await tab.locator('[name="status"]').selectOption("archived");
      assert.equal(await rows.count(), 1);
    } finally {
      await tab.context().close();
    }
  },
);

domTest(
  "?status=low loads with the low rows only and the filter showing it",
  { timeout: 60000 },
  async () => {
    const { page: tab } = await open(
      "/inventory/supplies?status=low",
      1280,
      "supplies",
    );
    try {
      assert.equal(await tab.locator('[name="status"]').inputValue(), "low");
      assert.deepEqual(
        await tab
          .locator("[data-supply-row]:visible")
          .evaluateAll((rows) =>
            rows.map((r) => (r as HTMLElement).dataset["supplyRow"]),
          ),
        ["coconut-oil"],
      );
      assert.match(
        (await tab.locator("[data-supply-count]").textContent()) ?? "",
        /1\s+of\s+5/,
      );
    } finally {
      await tab.context().close();
    }
  },
);

domTest(
  "a click anywhere on the row opens the inspector, the balance follows the unit toggle and Save says why it is disabled",
  { timeout: 60000 },
  async () => {
    const { page: tab } = await open("/inventory/supplies", 1280, "supplies");
    try {
      await tab
        .locator('[data-supply-row="castor-oil"] [data-label="Reorder at"]')
        .click();
      assert.match(
        (await tab.locator("[data-supply-name]").textContent()) ?? "",
        /Castor Oil/,
      );
      assert.match(
        (await tab.locator("[data-supply-balance]").textContent()) ?? "",
        /0\.00 oz/,
      );
      await tab.locator('[data-maker-unit="g"]').click();
      assert.match(
        (await tab.locator("[data-supply-balance]").textContent()) ?? "",
        /0\.0 g\s+on hand\s+\(0\.00 oz\)/,
      );
      assert.match(
        (await tab.locator("[data-save-reason]").textContent()) ?? "",
        /Enter a quantity/,
      );
      await tab.locator('[name="quantity"]').fill("5");
      assert.equal(await tab.locator("[data-save-reason]").isVisible(), false);
    } finally {
      await tab.context().close();
    }
  },
);

domTest(
  "keyboard opens the inspector with focus, quantity starts empty and Save stays disabled until valid",
  { timeout: 60000 },
  async () => {
    const {
      page: tab,
      requests,
      navigations,
    } = await open("/inventory/supplies", 1280, "supplies");
    try {
      await tab.locator('[data-inspect-supply="castor-oil"]').focus();
      await tab.keyboard.press("Enter");
      assert.equal(
        await tab.evaluate(() =>
          document.activeElement?.hasAttribute("data-supply-inspector-host"),
        ),
        true,
        "focus moves to the inspector",
      );
      assert.match(
        (await tab.locator("[data-supply-name]").textContent()) ?? "",
        /Castor Oil/,
      );
      const save = tab.getByRole("button", { name: "Save stock update" });
      assert.equal(await save.isDisabled(), true);
      assert.equal(await tab.locator('[name="quantity"]').inputValue(), "");
      assert.equal(
        await tab.locator("[data-supply-adjust-preview]").textContent(),
        "",
      );
      await tab.locator('[name="quantity"]').fill("64");
      assert.equal(await save.isDisabled(), false);
      assert.match(
        (await tab.locator("[data-supply-adjust-preview]").textContent()) ?? "",
        /Preview: 0\.00 oz .* → 64\.00 oz/,
      );
      // A different action changes the hint and the default reason.
      await tab.locator('[name="action"]').selectOption("correction-sub");
      assert.match(
        (await tab.locator("[data-action-hint]").textContent()) ?? "",
        /less than recorded/,
      );
      assert.match(
        await tab.locator('[name="reason"]').inputValue(),
        /found less/,
      );
      assert.match(
        (await tab.locator("[data-supply-adjust-preview]").textContent()) ?? "",
        /Blocked/,
      );
      assert.equal(await save.isDisabled(), true);
      assert.equal(await tab.locator("[data-cost-field]").isVisible(), false);
      await tab.locator('[name="action"]').selectOption("restock");
      await tab.locator('[name="cost"]').fill("48");
      assert.match(
        (await tab.locator("[data-supply-adjust-preview]").textContent()) ?? "",
        /about \$0\.75 per oz/,
      );
      await save.click();
      await tab.waitForURL(/saved=adjusted/).catch(() => undefined);
      assert.equal(requests.length, 1);
      assert.equal(
        requests[0]!.url,
        "/api/admin/supplies/castor-oil/adjustments",
      );
      assert.deepEqual(
        { ...(requests[0]!.body as object), operationId: "x" },
        {
          operationId: "x",
          expectedRevision: 3,
          movementType: "restock",
          direction: "add",
          quantity: 64,
          unit: "oz",
          reason: "Supplier restock delivery",
          unitCostMinor: 4800,
        },
      );
      await tab.waitForTimeout(100);
      assert.ok(
        navigations.some((n) => /supply=castor-oil&saved=adjusted/.test(n)),
        `redirects with a saved flag (${navigations.join(", ")})`,
      );
    } finally {
      await tab.context().close();
    }
  },
);

domTest(
  "the unit toggle persists and drives the inspector and threshold units",
  { timeout: 60000 },
  async () => {
    const { page: tab } = await open(
      "/inventory/supplies?supply=coconut-oil",
      1280,
      "supplies",
    );
    try {
      await tab.locator('[data-maker-unit="g"]').click();
      assert.equal(
        await tab
          .locator('form[data-maker-form="adjust-supply"] [name="unit"]')
          .inputValue(),
        "g",
      );
      assert.equal(
        await tab.locator('[name="thresholdUnit"]').inputValue(),
        "g",
      );
      assert.equal(
        await tab.locator('[name="threshold"]').inputValue(),
        "283.5",
      );
      assert.equal(
        await tab.evaluate(() => localStorage.getItem("inventory.massUnit")),
        "g",
      );
      await tab.reload();
      assert.equal(
        await tab.locator('[data-maker-unit="g"]').getAttribute("aria-pressed"),
        "true",
      );
    } finally {
      await tab.context().close();
    }
  },
);

domTest(
  "phone: the inspector is a labelled dialog that returns focus on Escape, and errors stay visible",
  { timeout: 60000 },
  async () => {
    const harness = await open("/inventory/supplies", 390, "supplies", 844);
    const { page: tab } = harness;
    try {
      const opener = tab.locator('[data-inspect-supply="coconut-oil"]');
      await opener.scrollIntoViewIfNeeded();
      await opener.click();
      const sheet = tab.locator("dialog[data-maker-sheet]");
      assert.equal(
        await sheet.evaluate((d: HTMLDialogElement) => d.open),
        true,
      );
      const labelId = await sheet.getAttribute("aria-labelledby");
      assert.equal(
        (await tab.locator(`#${labelId}`).textContent())?.trim(),
        "Coconut Oil",
      );
      assert.equal(
        await tab.locator("dialog [data-supply-name]").isVisible(),
        false,
        "the supply name appears once",
      );
      harness.failNext = {
        message: "This record changed. Reload and try again.",
      };
      await tab.locator("dialog [name=quantity]").fill("5");
      await tab
        .locator("dialog")
        .getByRole("button", { name: "Save stock update" })
        .click();
      const alert = tab.locator("dialog [data-maker-sheet-alert]");
      await tab.waitForFunction(
        () =>
          document.querySelector("dialog [data-maker-sheet-alert]")
            ?.textContent,
      );
      assert.match((await alert.textContent()) ?? "", /changed/);
      assert.equal(
        await alert.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return box.top >= 0 && box.bottom <= window.innerHeight;
        }),
        true,
        "the error is inside the viewport",
      );
      assert.equal(
        await alert.evaluate((el) => document.activeElement === el),
        true,
      );
      await tab.keyboard.press("Escape");
      await tab.waitForFunction(
        () =>
          !(
            document.querySelector(
              "dialog[data-maker-sheet]",
            ) as HTMLDialogElement
          ).open,
      );
      assert.equal(
        await opener.evaluate((el) => document.activeElement === el),
        true,
        "focus returns to the row control",
      );
      assert.equal(
        await tab.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth,
        ),
        true,
        "no horizontal overflow",
      );
    } finally {
      await tab.context().close();
    }
  },
);

domTest("archive asks for confirmation first", { timeout: 60000 }, async () => {
  const {
    page: tab,
    requests,
    navigations,
  } = await open("/inventory/supplies?supply=cocoa-butter", 1280, "supplies");
  try {
    await tab.locator("[data-maker-archive]").click();
    const dialog = tab.locator("dialog[data-confirm-dialog]");
    await dialog.waitFor({ state: "visible" });
    await dialog.getByRole("button", { name: /Keep|Cancel/ }).click();
    assert.equal(requests.length, 0, "cancel sends nothing");
    await tab.locator("[data-maker-archive]").click();
    await dialog.getByRole("button", { name: "Archive supply" }).click();
    await tab.waitForTimeout(150);
    assert.equal(requests.length, 1);
    assert.equal((requests[0]!.body as { action: string }).action, "archive");
    assert.ok(navigations.some((n) => /saved=archived/.test(n)));
  } finally {
    await tab.context().close();
  }
});

domTest(
  "create form: the short ID follows the name, bad IDs get a friendly message and the saved supply redirects",
  { timeout: 60000 },
  async () => {
    const {
      page: tab,
      requests,
      navigations,
    } = await open("/inventory/supplies/new", 390, "supplies", 844);
    try {
      await tab.locator('[name="name"]').fill("Olive Oil");
      assert.equal(await tab.locator('[name="key"]').inputValue(), "olive-oil");
      await tab.locator("[data-key-details] summary").click();
      await tab.locator('[name="key"]').fill("Bad Key!");
      assert.match(
        (await tab.locator("[data-key-error]").textContent()) ?? "",
        /lower-case letters and numbers/,
      );
      await tab.locator('[name="key"]').fill("olive-oil");
      await tab.locator('[name="opening"]').fill("32");
      await tab.locator('[name="threshold"]').fill("8");
      await tab.locator('[name="unit"]').selectOption("lb");
      await tab.getByRole("button", { name: "Save supply" }).click();
      await tab.waitForTimeout(150);
      assert.equal(requests.length, 1);
      const body = requests[0]!.body as {
        supply: {
          key: string;
          preferredUnit: string;
          reorderThreshold: object;
        };
        initialStock: { quantity: number; unit: string; reason: string };
      };
      assert.equal(body.supply.key, "olive-oil");
      assert.equal(body.supply.preferredUnit, "oz");
      assert.deepEqual(body.supply.reorderThreshold, {
        quantity: 8,
        unit: "lb",
      });
      assert.deepEqual(body.initialStock, {
        quantity: 32,
        unit: "lb",
        reason: "Initial scale weigh-in",
      });
      assert.ok(
        navigations.some((n) => /supply=olive-oil&saved=created/.test(n)),
      );
    } finally {
      await tab.context().close();
    }
  },
);

domTest(
  "supplies pages have no overflow or axe violations from 320px to desktop",
  { timeout: 120000 },
  async () => {
    const AxeBuilder = (await import("@axe-core/playwright")).default;
    for (const [path, view] of [
      ["/inventory/supplies?supply=coconut-oil", "supplies"],
      ["/inventory/supplies/new", "supplies"],
    ] as const) {
      for (const width of [320, 390, 820, 1280]) {
        const { page: tab } = await open(path, width, view);
        try {
          assert.equal(
            await tab.evaluate(
              () =>
                document.documentElement.scrollWidth <=
                document.documentElement.clientWidth,
            ),
            true,
            `${path} overflows at ${width}px`,
          );
          // One control spec: visible single-line inputs and selects are 16px text and at least 44px tall.
          const controls = await tab.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                "main input:not([type=checkbox]):not([type=radio]):not([type=hidden]), main select",
              ),
            ]
              .filter((el) => el.offsetParent !== null)
              .map((el) => ({
                name: (el as HTMLInputElement).name,
                size: getComputedStyle(el).fontSize,
                height: el.getBoundingClientRect().height,
              })),
          );
          assert.ok(controls.length > 0);
          for (const control of controls) {
            assert.equal(
              control.size,
              "16px",
              `${control.name} font at ${width}px`,
            );
            assert.ok(
              control.height >= 43.5,
              `${control.name} height ${control.height} at ${width}px`,
            );
          }
          const axe = await new AxeBuilder({ page: tab })
            .include("main")
            .analyze();
          assert.deepEqual(
            axe.violations.map(
              (v) =>
                `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(" | ")}`,
            ),
            [],
            `${path} axe at ${width}px`,
          );
        } finally {
          await tab.context().close();
        }
      }
    }
  },
);
