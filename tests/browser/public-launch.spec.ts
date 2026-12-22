import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

test.use({ javaScriptEnabled: false });

test("global navigation keeps cart access while pickup links stay in the store", async ({
  page,
}) => {
  for (const path of [
    "/",
    "/services",
    "/about",
    "/contact",
    "/goods",
    "/goods/everyday-soap",
    "/cart",
    "/checkout/return",
  ]) {
    await page.goto(path);
    const header = page.getByRole("navigation", { name: "Main navigation" });
    await expect(header.getByRole("link")).toHaveText([
      "Shop",
      "Rewards",
      "Services",
      "Our Story",
      "Contact",
    ]);
    expect(
      await header
        .getByRole("link")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href"))),
    ).toEqual(["/goods", "/rewards", "/services", "/about", "/contact"]);
    const footer = page.getByRole("navigation", { name: "Footer navigation" });
    await expect(footer.getByRole("link")).toHaveText([
      "Local pickup",
      "Refunds",
      "Privacy",
      "Accessibility",
    ]);
    await expect(
      page.locator(
        'footer a[href="/goods"], footer a[href="/rewards"], footer a[href="/services"], footer a[href="/about"], footer a[href="/contact"], footer a[href="/orders"]',
      ),
    ).toHaveCount(0);
    const store = page.getByRole("navigation", { name: "Store navigation" });
    await expect(store).toHaveCount(0);
    await expect(page.locator(".header-cart")).toHaveAttribute("href", "/cart");
    if (
      path === "/goods" ||
      path.startsWith("/goods/") ||
      path === "/cart" ||
      path.startsWith("/checkout/")
    ) {
      await expect(
        header.getByRole("link", { name: "Shop", exact: true }),
      ).toHaveAttribute("aria-current", "page");
      const contact = page.getByRole("main").locator('a[href="/contact"]');
      if (path === "/checkout/return")
        await expect(contact).toHaveText("Contact the shop");
      else await expect(contact).toHaveCount(0);
    } else {
      await expect(store).toHaveCount(0);
      await expect(page.locator(".header-cart")).toHaveAttribute(
        "href",
        "/cart",
      );
    }
  }
});

test("contact navigation opens its own page with a no-JavaScript email fallback", async ({
  page,
}) => {
  await page.goto("/");
  await expect(
    page.locator("#connect, #pickup, [data-inquiry-form]"),
  ).toHaveCount(0);
  const mainNavigation = page.getByRole("navigation", {
    name: "Main navigation",
  });
  await expect(
    mainNavigation.getByRole("link", { name: "Contact", exact: true }),
  ).toHaveAttribute("href", "/contact");
  await mainNavigation
    .getByRole("link", { name: "Contact", exact: true })
    .click();
  await expect(page).toHaveURL(/\/contact$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(
    mainNavigation.getByRole("link", { name: "Contact", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
    "href",
    "http://127.0.0.1:4325/contact",
  );
  const contact = page.locator("#connect");
  await expect(
    contact.getByRole("link", { name: /Call.*368-2262/ }),
  ).toHaveAttribute("href", "tel:+14233682262");
  await expect(contact).not.toContainText(
    /not published|will appear|not open|future beekeeping/i,
  );
  await expect(
    contact.locator('a[href*="facebook.com"],a[href*="instagram.com"]'),
  ).toHaveCount(0);
  await expect(page.locator("[data-inquiry-form]")).toBeHidden();
  await expect(
    contact.getByRole("link", { name: "Email loganstakely18@gmail.com" }),
  ).toHaveAttribute("href", "mailto:loganstakely18@gmail.com");
  for (const path of ["/about", "/services", "/privacy", "/accessibility"]) {
    await page.goto(path);
    await expect(page.locator("[data-inquiry-form]")).toHaveCount(0);
    await expect(
      page.locator(
        'a[href="/#connect"], a[href="/#inquiry"], a[href="/#pickup"]',
      ),
    ).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(
      /planned paths|future directions|when it's ready|may still be pending|reviewed before public launch|public showcase/i,
    );
  }
});

test("the store shows pickup-only fulfillment and the guide keeps private arrival details off public pages", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("main")).not.toContainText("7031 New Highway 68");
  await expect(
    page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("link", { name: "Local pickup", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("link", { name: "Shop", exact: true })
    .click();
  const pickupLink = page
    .getByRole("navigation", { name: "Footer navigation" })
    .getByRole("link", { name: "Local pickup", exact: true });
  for (const width of [320, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(
      page
        .locator(".collection-intro")
        .getByText("Local Pickup Only", { exact: true }),
    ).toBeInViewport();
    await expect(
      page.getByRole("complementary", { name: "Pickup locations" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Local pickup information" }),
    ).toHaveCount(0);
  }
  await expect(pickupLink).toHaveAttribute("href", "/pickup");
  await pickupLink.click();
  await expect(page).toHaveURL(/\/pickup$/);
  const pickup = page.getByRole("complementary", { name: "Pickup locations" });
  for (const address of ["2031 US-411", "4529 US-411", "4629 US-411 Ste 12"])
    await expect(pickup).toContainText(address);
  await expect(page.getByRole("main")).toContainText("Wait for confirmation");
  await expect(page.getByRole("main")).not.toContainText("Nissan Altima");
  await page.goto("/cart#pickup");
  await expect(page.locator("#pickup").getByRole("link")).toHaveAttribute(
    "href",
    "/pickup",
  );
  await expect(page.getByRole("main")).not.toContainText("Nissan Altima");
});

test.describe("automated accessibility", () => {
  test.use({ javaScriptEnabled: true });

  test("the full non-shopping public experience passes automated accessibility checks", async ({
    page,
  }) => {
    for (const path of [
      "/",
      "/about",
      "/services",
      "/contact",
      "/privacy",
      "/refunds",
      "/pickup",
      "/accessibility",
    ]) {
      await page.goto(path);
      expect(
        (await new AxeBuilder({ page }).analyze()).violations,
        path,
      ).toEqual([]);
    }
  });
});
