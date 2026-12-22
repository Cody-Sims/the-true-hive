import { test, expect } from "@playwright/test";

test.use({ javaScriptEnabled: false });

test("skip navigation transfers actual keyboard focus into the main content", async ({
  page,
}) => {
  await page.goto("/goods");
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("link", { name: "Skip to content" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
});

test("accessibility guidance is reachable without a new contact collection workflow", async ({
  page,
}) => {
  const response = await page.goto("/accessibility");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    /accessibility/i,
  );
  await expect(page.getByText(/WCAG 2\.2 AA/)).toBeVisible();
  await expect(page.getByText(/not.*certification/i)).toBeVisible();
  await expect(
    page.getByRole("main").getByRole("link", { name: /contact channels/i }),
  ).toHaveAttribute("href", "/contact");
  expect(await page.locator("form").count()).toBe(0);
  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Footer navigation" })
    .getByRole("link", { name: "Accessibility", exact: true })
    .click();
  await expect(page).toHaveURL(/\/accessibility$/);
});

test("privacy guidance explains the actual URL-based collection search", async ({
  page,
}) => {
  await page.goto("/privacy");
  await expect(
    page.getByRole("heading", { name: "Browsing and contact" }),
  ).toBeVisible();
  await expect(
    page.getByText(/search terms.*included in the URL/i),
  ).toBeVisible();
  await expect(page.getByText(/browser history/i)).toBeVisible();
  await expect(
    page.getByText(/do not enter sensitive information/i),
  ).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText(
    /workbench|test checkout/i,
  );
  expect(await page.locator('input[type="email"],form').count()).toBe(0);
});

test("search and error responses are not presented as canonical indexable pages", async ({
  page,
}) => {
  for (const [url, status] of [
    ["/goods?q=soap", 200],
    ["/goods?category=unrecognized", 400],
    ["http://127.0.0.1:4326/goods", 503],
  ] as const) {
    const response = await page.goto(url);
    expect(response?.status()).toBe(status);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      "noindex, follow",
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  }
});

test("the launched site indexes service pages but not customer workflow URLs", async ({
  page,
  request,
}) => {
  const productionFixture = "http://127.0.0.1:4326";
  const robots = await request.get(`${productionFixture}/robots.txt`);
  expect(await robots.text()).toContain(
    `Sitemap: ${productionFixture}/sitemap.xml`,
  );
  for (const [path, indexable] of [
    ["/services", true],
    ["/about", true],
    ["/refunds", true],
    ["/pickup", true],
    ["/feedback", false],
    ["/checkout/cancel", false],
    ["/rewards", false],
  ] as const) {
    const response = await page.goto(`${productionFixture}${path}`);
    expect(response?.status()).toBe(200);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
      "content",
      indexable ? /^index, follow$/ : /^noindex, /,
    );
    if (indexable) {
      await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
        "href",
        `${productionFixture}${path}`,
      );
    } else {
      await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    }
  }
});

test("the public homepage gives ordering guidance without private handoff details", async ({
  page,
}) => {
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const response = await page.goto("/");
    expect(response?.status()).toBe(200);
    const shopping = page.getByRole("complementary", {
      name: "Shopping information",
    });
    await expect(
      shopping.getByText("Online checkout is not available yet."),
    ).toBeVisible();
    await expect(
      shopping.getByRole("link", {
        name: "Contact us about ordering and pickup",
      }),
    ).toHaveAttribute("href", "/contact");
    expect(await response?.text()).not.toMatch(
      /Stripe test checkout|rehearsal|Look for a \d{4} .* at your confirmed meetup point/i,
    );
    await expect(
      page.getByRole("navigation", { name: "Administrator navigation" }),
    ).toHaveCount(0);
  }
});

test("a genuinely missing page offers stable recovery routes without a redirect", async ({
  page,
}) => {
  const response = await page.goto("/not-a-published-page");
  expect(response?.status()).toBe(404);
  await expect(page).toHaveURL(/\/not-a-published-page$/);
  const main = page.getByRole("main");
  await expect(
    main.getByRole("link", { name: "Back home", exact: true }),
  ).toHaveAttribute("href", "/");
  await expect(
    main.getByRole("link", { name: "Explore the goods", exact: true }),
  ).toHaveAttribute("href", "/goods");
  await expect(
    main.getByRole("link", { name: "Beekeeping", exact: true }),
  ).toHaveAttribute("href", "/services");
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
});
