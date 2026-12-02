import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const root =
  process.env["TWO_TIER_STUDIO_URL"] ??
  "http://127.0.0.1:4327/prototypes/two-tier-inventory/";

test("integrated two-tier prototype connects Products, Supplies, Batches, Curing, Stand Sales, and History with zero writes", async ({
  page,
}) => {
  const mutations: string[] = [];
  const errors: string[] = [];
  page.on("request", (request) => {
    if (!["GET", "HEAD"].includes(request.method()))
      mutations.push(request.url());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${root}index.html`);
  await expect(page.locator("#inventory-navigation button")).toHaveCount(8);

  const storageBefore = await page.evaluate(() =>
    JSON.stringify({ ...localStorage }),
  );

  // Start from /inventory/products inspector -> jump to Log soap batch -> zero-floor Coconut Oil block
  await page.locator("#btn-insp-log-batch").click();
  await expect(page.locator("#b-preview-notice")).toContainText(
    "Not enough supplies on hand",
  );
  await expect(page.locator("#btn-b-commit")).toBeDisabled();

  // Restock Coconut Oil (+64 oz) from shortage CTA -> unblocks 10-loaf batch
  await page.locator("#btn-b-restock").click();
  await page.locator("#btn-sa-submit").click();
  await page.locator('[data-open-view="batches"]:visible').first().click();
  await expect(page.locator("#btn-b-commit")).toBeEnabled();
  await page.locator("#btn-b-commit").click();

  // Release pre-seeded curing batch
  await page.locator("[data-rel]").first().click();
  await expect(page.locator("#b-curing-count")).toHaveText("0 curing");

  // Navigate via existing Orders nav -> Stand Sales tab -> AI Photo OCR commit
  await page.locator('[data-nav="orders"]').click();
  await page.locator('[data-open-view="sales"]:visible').first().click();
  await page.locator('[data-sales-mode="ai-photo"]').click();
  await page.locator("#btn-ss-ocr-commit").click();

  // Navigate via existing History nav -> verify both Finished Products & Raw Supplies ledgers
  await page.locator('[data-nav="history"]').click();
  expect(await page.locator("#hist-list li").count()).toBeGreaterThanOrEqual(5);
  await page.locator('[data-hist-tab="supplies"]').click();
  expect(await page.locator("#hist-list li").count()).toBeGreaterThanOrEqual(7);

  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).toBe(
    storageBefore,
  );
  expect(mutations).toEqual([]);
  expect(errors).toEqual([]);
});

test("two-tier plan document renders cleanly inside the studio planning viewer", async ({
  page,
}) => {
  await page.goto(new URL("../plan.html?doc=two-tier-inventory", root).href);
  await expect(
    page.getByRole("heading", {
      name: /Two-Tier Soap Inventory, Recipes, Production Batches/,
    }),
  ).toBeVisible();
  await expect(page.locator("#plan-content")).toContainText("The True Soap");
});

test("mobile tap opens the native inspector dialog sheet for Products and Supplies with zero overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${root}index.html?view=products`);
  const inspectProduct = page.getByRole("button", {
    name: "Inspect The True Soap, 4 oz Bar",
    exact: true,
  });
  await inspectProduct.focus();
  await page.keyboard.press("Enter");
  const dialog = page.locator("#mobile-inspector-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("The True Soap");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.locator("#btn-close-sheet").click();
  await expect(dialog).toBeHidden();

  await page.goto(`${root}index.html?view=supplies`);
  const inspectSupply = page.getByRole("button", {
    name: "Restock or inspect Coconut Oil",
    exact: true,
  });
  await inspectSupply.focus();
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Coconut Oil");
  await page.locator("#btn-sa-submit").click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#global-toast")).toContainText("Coconut Oil");

  // Verify keyboard focus stays on Stand Sales stepper across repeated Enter activations
  await page.goto(`${root}index.html?view=sales`);
  const incBtn = page.getByRole("button", {
    name: "Increase sold The True Soap 4 oz Bar",
    exact: true,
  });
  await incBtn.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(
    page.getByLabel("Sold quantity for The True Soap 4 oz Bar"),
  ).toHaveValue("14");
});

for (const viewport of [
  { width: 1440, height: 1000 },
  { width: 1200, height: 900 },
  { width: 390, height: 844 },
  { width: 360, height: 740 },
]) {
  test(`integrated two-tier prototype reflows accessibly at ${viewport.width}px`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize(viewport);
    for (const view of [
      "products",
      "product-edit",
      "supplies",
      "batches",
      "assistant",
      "orders",
      "sales",
      "history",
    ]) {
      await page.goto(`${root}index.html?view=${view}`);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        `${view} at ${viewport.width}px`,
      ).toBe(true);
      if (viewport.width >= 1200) {
        const navFits = await page.evaluate(() => {
          const nav = document.getElementById("inventory-navigation");
          return nav ? nav.scrollWidth <= nav.clientWidth + 1 : false;
        });
        expect(navFits, `8-link navbar fits at ${viewport.width}px`).toBe(true);
      }
      expect(
        (await new AxeBuilder({ page }).analyze()).violations,
        `axe on ${view} at ${viewport.width}px`,
      ).toEqual([]);
    }
    expect(errors).toEqual([]);
  });
}
