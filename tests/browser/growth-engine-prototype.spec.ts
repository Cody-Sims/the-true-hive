import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const root =
  process.env["GROWTH_ENGINE_STUDIO_URL"] ??
  "http://127.0.0.1:4327/prototypes/growth-engine/";

const VIEWS = [
  "lines",
  "feedback",
  "rewards",
  "cart",
  "studio",
  "cards",
] as const;

test("integrated growth-engine prototype exercises Soap Lines, QR Feedback, Hive Rewards, Cart Quote, Studio Longevity, and 10-up QR Cards with zero writes or remote requests", async ({
  page,
}) => {
  const mutations: string[] = [];
  const remoteRequests: string[] = [];
  const errors: string[] = [];
  const allowedOrigin = new URL(root).origin;

  page.on("request", (request) => {
    if (!["GET", "HEAD"].includes(request.method()))
      mutations.push(request.url());
    const url = request.url();
    if (/^https?:\/\//i.test(url) && new URL(url).origin !== allowedOrigin) {
      remoteRequests.push(url);
    }
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${root}index.html`);
  await expect(page.locator("#growth-navigation button")).toHaveCount(6);

  const storageBefore = await page.evaluate(() =>
    JSON.stringify({ ...localStorage }),
  );

  // View 1: 6 Soap Lines -> same-line scent switcher -> format quick-add
  await expect(page.locator("#lines-strip .line-card")).toHaveCount(6);
  await page.locator('[data-select-line="the-true-soap"]').click();
  await expect(page.locator("#active-line-story")).toContainText(
    "The True Soap",
  );
  await page
    .locator('[data-switch-sibling="the-true-soap-peppermint"]')
    .click();
  await expect(page.locator("#detail-product-title")).toContainText(
    "Peppermint",
  );
  await page
    .locator('[data-select-format="the-true-soap-peppermint-4oz-wolf"]')
    .click();
  await page.locator("#btn-detail-add-cart").click();
  await expect(page.locator("#nav-cart-count")).toHaveText("3");

  // View 2: 60-second QR Tester Feedback grants +50 endowed progress even for a 2/10 rating
  await page.locator('[data-view-tab="feedback"]').click();
  await page
    .locator('label.rating-cell:has(input[name="overallScore"][value="2"])')
    .click();
  await page
    .locator('label.radio-pill:has(input[name="wouldBuy"][value="no"])')
    .click();
  await page.locator("#btn-submit-feedback").click();
  await expect(page.locator("#feedback-receipt")).toBeVisible();
  await expect(page.locator("#receipt-balance-pill")).toHaveText(
    "100 / 500 pts",
  );
  await expect(page.locator("#receipt-referral-url")).toContainText(
    "https://thetruehive.com/r/HIVE-7K4M",
  );

  // Duplicate sample code submission is rejected without extra points
  await page.locator("#btn-submit-feedback").click();
  await expect(page.locator("#feedback-error")).toContainText(
    "already received",
  );

  // View 3: Hybrid Hive Points 5-Cell Honeycomb presets & 500-pt redemption floor
  await page.locator('[data-view-tab="rewards"]').click();
  await page.locator('[data-loyalty-preset="0"]').click();
  await expect(page.locator("#btn-claim-free-bar")).toBeDisabled();
  await page.locator('[data-loyalty-preset="50"]').click();
  await expect(page.locator("#rewards-status-badge")).toContainText(
    "Endowed Progress",
  );
  await expect(page.locator("#btn-claim-free-bar")).toBeDisabled();
  await page.locator('[data-loyalty-preset="250"]').click();
  await expect(page.locator("#btn-claim-free-bar")).toBeDisabled();
  await page.locator('[data-loyalty-preset="500"]').click();
  await expect(page.locator("#btn-claim-free-bar")).toBeEnabled();
  await page.locator("#btn-claim-free-bar").click();
  await expect(page.locator("#vouchers-list")).toContainText("FREE-HIVE-01");
  await expect(page.locator("#rewards-balance-heading")).toHaveText(
    "0 / 500 Hive Points",
  );

  // View 4: Server-style Cart Quote — 3-for-$25 bundle, anti-stacking, and $0 Free Bar pickup
  await page.locator('[data-view-tab="cart"]').click();
  await expect(page.locator("#quote-subtotal")).toHaveText("$36.00");
  await expect(page.locator("#quote-discount")).toHaveText("-$11.00");
  await expect(page.locator("#quote-total")).toHaveText("$25.00");

  await page.locator('[data-quick-code="FIRST25"]').click();
  await expect(page.locator("#cart-stacking-notice")).toBeVisible();
  await expect(page.locator("#quote-total")).toHaveText("$25.00");

  await page.locator("#btn-standalone-free-bar").click();
  await expect(page.locator("#quote-total")).toHaveText("$0.00");
  await expect(page.locator("#btn-cart-checkout")).toContainText(
    "Confirm Free Reward Pickup ($0.00)",
  );
  await page.locator("#btn-cart-checkout").click();
  await expect(page.locator("#cart-pickup-receipt")).toContainText("$0.00");

  // View 5: Private Studio Growth & Longevity tab
  await page.locator('[data-view-tab="studio"]').click();
  await expect(page.locator("#studio-kpi-grid .kpi-card")).toHaveCount(6);
  expect(
    await page.locator("#studio-wash-tbody tr").count(),
  ).toBeGreaterThanOrEqual(3);
  expect(
    await page.locator("#studio-cure-tbody tr").count(),
  ).toBeGreaterThanOrEqual(2);
  await expect(page.locator("#studio-quotes-grid")).toContainText(
    "Gifted evaluation bar",
  );

  // View 6: Printable 10-up 3.5"x2.0" QR Business Cards (3 templates, inline local SVG QR)
  await page.locator('[data-view-tab="cards"]').click();
  await expect(page.locator("#card-sheet-10up .biz-card")).toHaveCount(10);
  await expect(page.locator("#card-sheet-10up svg")).toHaveCount(10);
  await expect(page.locator("#card-target-url")).toHaveText(
    "https://thetruehive.com/goods",
  );

  await page
    .locator('label.radio-pill:has(input[name="cardTemplate"][value="tester"])')
    .click();
  await expect(page.locator("#card-target-url")).toHaveText(
    "https://thetruehive.com/feedback?s=SMP-4K9R",
  );

  await page
    .locator(
      'label.radio-pill:has(input[name="cardTemplate"][value="ambassador"])',
    )
    .click();
  await expect(page.locator("#card-target-url")).toHaveText(
    "https://thetruehive.com/r/HIVE-7K4M",
  );
  await expect(page.locator("#card-closeup-pair")).toContainText("25% off");
  await expect(page.locator("#card-closeup-pair")).toContainText("free bar");

  expect(await page.evaluate(() => JSON.stringify({ ...localStorage }))).toBe(
    storageBefore,
  );
  expect(mutations).toEqual([]);
  expect(remoteRequests).toEqual([]);
  expect(errors).toEqual([]);
});

test("growth engine planning documents render cleanly inside the studio viewer", async ({
  page,
}) => {
  await page.goto(new URL("../plan.html?doc=growth-ux", root).href);
  await expect(
    page.getByRole("heading", {
      name: /UX & Design Specification: Storefront Soap Lines/,
    }),
  ).toBeVisible();
  await expect(page.locator("#plan-content")).toContainText("The True Soap");

  await page.goto(new URL("../plan.html?doc=growth-architecture", root).href);
  await expect(
    page.getByRole("heading", {
      name: /Architecture & Data Model: Growth Engine/,
    }),
  ).toBeVisible();
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1200, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`growth engine prototype reflows accessibly with zero overflow at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize(viewport);

    for (const view of VIEWS) {
      await page.goto(`${root}index.html?view=${view}`);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
        `${view} horizontal overflow at ${viewport.width}px`,
      ).toBe(true);
      expect(
        (await new AxeBuilder({ page }).analyze()).violations,
        `axe on ${view} at ${viewport.width}px`,
      ).toEqual([]);
    }
    expect(errors).toEqual([]);
  });
}
