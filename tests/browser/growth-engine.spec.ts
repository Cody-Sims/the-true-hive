import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const PUBLIC_GROWTH_ROUTES = [
  { path: "/goods", heading: /goods|soap/i },
  { path: "/feedback", heading: /feedback|how did your soap/i },
  { path: "/rewards", heading: /hive rewards|rewards/i },
  { path: "/cart", heading: /cart/i },
  { path: "/privacy#order-policies", heading: /privacy/i },
] as const;

const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
] as const;

for (const viewport of VIEWPORTS) {
  test(`public growth & checkout routes render accessibly with zero overflow and zero third-party requests at ${viewport.width}x${viewport.height}`, async ({
    page,
    baseURL,
  }) => {
    const allowedOrigin = new URL(baseURL ?? "http://127.0.0.1:4325").origin;
    const remoteRequests: string[] = [];
    const errors: string[] = [];
    page.on("request", (request) => {
      const url = request.url();
      if (/^https?:\/\//i.test(url) && new URL(url).origin !== allowedOrigin) {
        remoteRequests.push(url);
      }
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize(viewport);

    for (const route of PUBLIC_GROWTH_ROUTES) {
      const response = await page.goto(route.path, {
        waitUntil: "networkidle",
      });
      expect(response?.status(), `${route.path} HTTP status`).toBe(200);
      await expect(page.getByRole("heading", { level: 1 })).toContainText(
        route.heading,
      );
      const fitsViewport = await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth + 1,
      );
      expect(
        fitsViewport,
        `${route.path} horizontal overflow at ${viewport.width}px`,
      ).toBe(true);
      const axe = await new AxeBuilder({ page }).analyze();
      const seriousOrCritical = axe.violations.filter(
        (v) => v.impact === "critical" || v.impact === "serious",
      );
      expect(
        seriousOrCritical,
        `axe critical/serious on ${route.path} at ${viewport.width}px`,
      ).toEqual([]);
    }

    expect(remoteRequests).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("unknown referral code /r/UNKNOWN-9999 fails closed cleanly to /goods with zero enumeration or 500 error", async ({
  page,
}) => {
  const response = await page.goto("/r/UNKNOWN-9999", {
    waitUntil: "networkidle",
  });
  expect(response?.status()).toBe(200);
  expect(new URL(page.url()).pathname).toBe("/goods");
  await expect(page.locator("[data-referral-welcome]")).toHaveCount(0);
});

test("privacy page exposes customer order policies and terms, and /feedback tucks zero review-gating into collapsed Terms & Conditions with unchecked FTC quote consent", async ({
  page,
}) => {
  await page.goto("/privacy#order-policies", { waitUntil: "networkidle" });
  await expect(page.locator("#order-policies")).toBeVisible();
  await expect(
    page.locator("#order-policies").getByRole("link", { name: /pickup/i }),
  ).toHaveAttribute("href", "/pickup");
  await expect(
    page.locator("#order-policies").getByRole("link", { name: /refund/i }),
  ).toHaveAttribute("href", "/refunds");
  await expect(page.locator("#terms")).toBeVisible();
  await expect(page.locator("#terms")).toContainText(/same reward/i);

  await page.goto("/feedback", { waitUntil: "networkidle" });
  await expect(page.locator('input[name="email"]')).toHaveCount(0);
  const consent = page.locator('input[name="publicQuoteConsent"]');
  await expect(consent).toHaveCount(1);
  await expect(consent).not.toBeChecked();
  const terms = page.locator("[data-feedback-terms]");
  await expect(terms).toBeVisible();
  await expect(terms).not.toHaveAttribute("open", "");
  await expect(terms.locator(".feedback-terms-body")).toBeHidden();
  await terms.locator("summary").click();
  await expect(terms.locator(".feedback-terms-body")).toBeVisible();
  await expect(terms.locator(".feedback-terms-body")).toContainText(
    /zero review-gating/i,
  );
});

test("/rewards portal is non-indexable, exposes 5-cell honeycomb guidance, and never leaks customer PII to guests", async ({
  page,
}) => {
  const response = await page.goto("/rewards", { waitUntil: "networkidle" });
  expect(response?.status()).toBe(200);
  expect(response?.headers()["cache-control"]).toMatch(/no-store/i);
  expect(response?.headers()["x-robots-tag"]).toMatch(/noindex/i);
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { name: "How Hive Points Work" }),
  ).toBeVisible();
  await expect(main).toContainText(/500 points/i);
  await expect(main).toContainText(/100 pts per 4 oz bar/i);
  await expect(main).not.toContainText(/guest checkout|personal personal/i);
  await expect(page.locator(".rewards-hero")).not.toContainText(/500|25%/);
});
