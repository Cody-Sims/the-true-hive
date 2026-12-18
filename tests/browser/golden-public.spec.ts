import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function contrast(
  page: Page,
  selector: string,
  property = "color",
  pseudo: string | null = null,
) {
  return page.locator(selector).evaluate(
    (element, options) => {
      const luminance = (color: string) => {
        const channels = color
          .match(/[\d.]+/g)
          ?.slice(0, 3)
          .map(Number);
        if (!channels || channels.length !== 3)
          throw new Error(`Expected RGB color: ${color}`);
        const values = channels.map((channel) => {
          const value = channel / 255;
          return value <= 0.04045
            ? value / 12.92
            : ((value + 0.055) / 1.055) ** 2.4;
        });
        return values[0]! * 0.2126 + values[1]! * 0.7152 + values[2]! * 0.0722;
      };
      const foreground = luminance(
        getComputedStyle(element, options.pseudo).getPropertyValue(
          options.property,
        ),
      );
      const background = luminance(
        getComputedStyle(document.body).backgroundColor,
      );
      return (
        (Math.max(foreground, background) + 0.05) /
        (Math.min(foreground, background) + 0.05)
      );
    },
    { property, pseudo },
  );
}

test("homepage actions and tags share rows when they fit and reflow with larger text", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const actions = page.locator(".home-actions a");
  const tags = page.locator(".home-promises > span");
  await expect(actions).toHaveCount(2);
  await expect(tags).toHaveCount(3);

  const rowCount = (items: typeof actions) =>
    items.evaluateAll(
      (elements) =>
        new Set(elements.map((element) => element.getBoundingClientRect().top))
          .size,
    );
  expect(await rowCount(actions)).toBe(1);
  expect(await rowCount(tags)).toBe(1);
  for (const action of await actions.all()) {
    expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }

  await page.setViewportSize({ width: 320, height: 844 });
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);

  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });
  expect(await rowCount(actions)).toBe(2);
  expect(await rowCount(tags)).toBeGreaterThan(1);
  for (const items of [actions, tags]) {
    expect(
      await items.evaluateAll((elements) =>
        elements.every((element) => {
          const item = element.getBoundingClientRect();
          const row = element.parentElement!.getBoundingClientRect();
          return (
            item.left >= row.left &&
            item.right <= row.right &&
            element.scrollWidth <= element.clientWidth
          );
        }),
      ),
    ).toBe(true);
  }
});

test("service card buttons share a row on Home and Services and reflow at large text sizes", async ({
  page,
}) => {
  for (const path of ["/", "/services"]) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(path);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const groups = await page.locator(".service-actions").all();
    expect(groups).toHaveLength(2);
    for (const group of groups) {
      const links = group.getByRole("link");
      await expect(links).toHaveCount(2);
      const first = (await links.first().boundingBox())!;
      const second = (await links.last().boundingBox())!;
      expect(second.x, `${path} stacks service buttons`).toBeGreaterThanOrEqual(
        first.x + first.width,
      );
      expect(Math.abs(first.y - second.y)).toBeLessThan(
        Math.min(first.height, second.height),
      );
      expect(Math.min(first.height, second.height)).toBeGreaterThanOrEqual(44);
      expect(Math.max(first.height, second.height)).toBeLessThanOrEqual(48);
    }

    await page.setViewportSize({ width: 320, height: 844 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
      `${path} has horizontal overflow at 200%`,
    ).toBe(0);
  }
});

test("storefront pages share the self-hosted typeface and compact action controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/", "/goods", "/services", "/about", "/cart"]) {
    await page.goto(path);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toBeVisible();
    const typography = await heading.evaluate(async (element) => {
      const family = getComputedStyle(element).fontFamily;
      const faces = await document.fonts.load(
        '700 18px "Atkinson Hyperlegible Next"',
      );
      return {
        family,
        body: getComputedStyle(document.body).fontFamily,
        loaded: faces.some((face) => face.status === "loaded"),
      };
    });
    expect(typography.family).toMatch(/^"Atkinson Hyperlegible Next",/);
    expect(typography.body).toBe(typography.family);
    expect(typography.loaded).toBe(true);
  }

  for (const [path, selector] of [
    ["/about", ".about-actions .button"],
    ["/cart", ".cart-actions .button"],
  ] as const) {
    await page.goto(path);
    const buttons = page.locator(selector);
    await expect(buttons).toHaveCount(2);
    const first = (await buttons.first().boundingBox())!;
    const second = (await buttons.last().boundingBox())!;
    expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);
    expect(Math.abs(first.y - second.y)).toBeLessThan(
      Math.min(first.height, second.height),
    );
    expect(Math.min(first.height, second.height)).toBeGreaterThanOrEqual(44);
  }
});

test("dark search placeholders and inquiry validation remain readable", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/goods");
  await page.getByRole("button", { name: /^Switch to dark mode$/ }).click();
  await expect(page.locator("html")).toHaveAttribute("data-color-mode", "dark");
  expect(
    await contrast(page, "#collection-query", "color", "::placeholder"),
  ).toBeGreaterThanOrEqual(4.5);
  await page.goto("/contact");
  await page
    .getByRole("button", { name: "Open email draft", exact: true })
    .click();
  await expect(page.locator("#inquiry-name-error")).toBeVisible();
  expect(await contrast(page, "#inquiry-name-error")).toBeGreaterThanOrEqual(
    4.5,
  );
  expect(
    await contrast(page, "#inquiry-name", "border-top-color"),
  ).toBeGreaterThanOrEqual(3);
});

test("fragment destinations clear the rendered sticky header at mobile, desktop and enlarged text", async ({
  page,
}) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const path of ["/contact#inquiry", "/services#farm-pollination"]) {
      await page.goto(path);
      const target = page.locator(path.slice(path.indexOf("#")));
      const header = page.locator(".site-header-frame");
      await expect
        .poll(
          async () =>
            (await target.boundingBox())!.y -
            ((await header.boundingBox())!.y +
              (await header.boundingBox())!.height),
        )
        .toBeGreaterThanOrEqual(0);
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await page.waitForFunction(
        () =>
          parseFloat(
            getComputedStyle(document.documentElement).scrollPaddingTop,
          ) >=
          document.querySelector(".site-header-frame")!.getBoundingClientRect()
            .height,
      );
      await target.evaluate((element) =>
        element.scrollIntoView({ block: "start" }),
      );
      expect((await target.boundingBox())!.y).toBeGreaterThanOrEqual(
        (await header.boundingBox())!.y + (await header.boundingBox())!.height,
      );
    }
  }
});

test("fragment destinations remain visible without JavaScript enhancement", async ({
  browser,
}) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 1000 },
  });
  try {
    const page = await context.newPage();
    await page.goto("http://127.0.0.1:4325/contact#inquiry");
    const target = (await page.locator("#inquiry").boundingBox())!;
    const header = (await page.locator(".site-header-frame").boundingBox())!;
    expect(target.y).toBeGreaterThanOrEqual(
      Math.max(0, header.y + header.height),
    );
  } finally {
    await context.close();
  }
});

test("the production theme follows the OS and preserves explicit appearance across public pages", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute(
    "data-site-design",
    "golden-apothecary",
  );
  await expect(page.locator("html")).toHaveAttribute(
    "data-color-mode",
    "system",
  );
  expect(
    await page
      .locator("body")
      .evaluate((element) => getComputedStyle(element).backgroundColor),
  ).toBe("rgb(17, 18, 16)");
  const appearance = page.locator("[data-site-appearance]");
  await expect(appearance).toHaveAttribute(
    "aria-label",
    "Switch to light mode",
  );
  await appearance.focus();
  await appearance.press("Enter");
  await expect(page.locator("html")).toHaveAttribute(
    "data-color-mode",
    "light",
  );
  await expect(appearance).toBeFocused();
  await expect(appearance).toHaveAttribute("aria-label", "Switch to dark mode");
  await appearance.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-color-mode", "dark");
  for (const path of [
    "/goods",
    "/goods/everyday-soap",
    "/services",
    "/about",
    "/contact",
    "/cart",
  ]) {
    await page.goto(path);
    await expect(page.locator("html")).toHaveAttribute(
      "data-color-mode",
      "dark",
    );
    expect(
      await page
        .locator("body")
        .evaluate((element) => getComputedStyle(element).backgroundColor),
    ).toBe("rgb(17, 18, 16)");
    await expect(page.locator(".header-cart")).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations, path).toEqual(
      [],
    );
  }
});

test("production mobile navigation keeps cart access and keyboard focus without overlapping enlarged text", async ({
  page,
}) => {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const menu = page.getByRole("button", { name: "Menu", exact: true });
    const panel = page.locator("#site-header-panel");
    await expect(menu).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();
    await expect(page.locator(".header-cart")).toBeVisible();
    await menu.focus();
    await menu.press("Enter");
    await menu.press("Tab");
    await expect(
      panel.getByRole("link", { name: "Shop", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(menu).toBeFocused();
    await expect(panel).toBeHidden();
    await menu.click();
    await panel.getByRole("link", { name: "Shop", exact: true }).click();
    await expect(page).toHaveURL(/\/goods$/);
    await expect(panel).toBeHidden();
    await menu.click();
    await page.getByRole("heading", { level: 1 }).click();
    await expect(panel).toBeHidden();
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    expect(
      await page
        .locator(".site-header-frame")
        .evaluate((element) => element.scrollWidth),
    ).toBeLessThanOrEqual(width);
    const brand = (await page.locator(".brand-name").boundingBox())!;
    const button = (await menu.boundingBox())!;
    expect(
      brand.y + brand.height <= button.y || brand.x + brand.width <= button.x,
    ).toBe(true);
    await menu.click();
    const appearance = panel.locator("[data-site-appearance]");
    await appearance.focus();
    await appearance.press("Enter");
    await expect(appearance).toBeFocused();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    expect(
      (await new AxeBuilder({ page }).include(".site-header-frame").analyze())
        .violations,
    ).toEqual([]);
  }
});

test("the production homepage puts product imagery first and services and FAQs below shopping", async ({
  page,
}) => {
  await page.goto("/");
  const hero = page.locator(".home-hero");
  await expect(hero.locator("img").first()).toHaveAttribute("alt", /soap/i);
  await expect(hero.getByRole("img", { name: /Honeybees/ })).toHaveCount(0);
  await expect(hero).not.toContainText(/In stock|From \$10/i);
  const services = page.locator(".home-services");
  await expect(services.getByRole("img", { name: /Honeybees/ })).toHaveCount(1);
  await expect(services).toContainText("Colony Rescue");
  await expect(services).toContainText("Farm Pollination");
  const order = await page
    .locator("main section")
    .evaluateAll((sections) =>
      sections.map((section) => section.id || section.className),
    );
  expect(
    order.findIndex((value) => value.includes("home-services")),
  ).toBeGreaterThan(order.indexOf("goods"));
  const faq = page.getByRole("region", { name: "Commonly asked questions" });
  await expect(faq.locator("details")).toHaveCount(5);
  const disclosure = faq
    .locator("details")
    .filter({ hasText: /AI styling reference/ });
  await disclosure.locator("summary").focus();
  await disclosure.locator("summary").press("Enter");
  await expect(disclosure.locator("p")).toBeVisible();
  expect(await page.locator('script[src*="/prototypes/"]').count()).toBe(0);
});

test("public navigation and appearance remain usable without browser storage", async ({
  page,
}) => {
  await page.addInitScript(() => {
    for (const name of ["getItem", "setItem"]) {
      Object.defineProperty(Storage.prototype, name, {
        value() {
          throw new DOMException("Storage blocked", "SecurityError");
        },
      });
    }
  });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const appearance = page.locator("[data-site-appearance]");
  await appearance.click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-color-mode",
    "light",
  );
  await expect(appearance).toBeVisible();
});

test("the public shell degrades safely without JavaScript or a verified catalog", async ({
  browser,
  page,
}) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    viewport: { width: 390, height: 844 },
    colorScheme: "dark",
  });
  try {
    const noJs = await context.newPage();
    await noJs.goto("http://127.0.0.1:4325/");
    await expect(
      noJs.getByRole("navigation", { name: "Main navigation" }),
    ).toBeVisible();
    await expect(noJs.locator(".header-cart")).toBeVisible();
    await expect(
      noJs.getByRole("button", { name: "Menu", exact: true }),
    ).toHaveCount(0);
  } finally {
    await context.close();
  }
  const response = await page.goto("http://127.0.0.1:4326/");
  expect(response?.status()).toBe(503);
  await expect(page.getByRole("main")).toContainText(
    "The collection is temporarily unavailable.",
  );
  await expect(page.locator(".home-hero")).not.toContainText(/In stock|\$\d/);
  await expect(page.locator(".home-hero a[href*='variant=']")).toHaveCount(0);
});
