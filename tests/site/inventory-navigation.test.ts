import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser } from "@playwright/test";

const root = new URL("../../", import.meta.url);
const source = await readFile(
  new URL("src/components/admin/InventoryNavbar.astro", root),
  "utf8",
);
const compiled = transform(source, {
  filename: new URL("src/components/admin/InventoryNavbar.astro", root)
    .pathname,
  internalURL: "astro/compiler-runtime",
  resolvePath: (specifier) => specifier,
});
let code = compiled.code;
for (const item of [...parse(code)[0]].reverse()) {
  if (!item.specifier) continue;
  const resolved = item.specifier.endsWith(".css")
    ? "data:text/javascript,export default {}"
    : item.specifier.startsWith(".")
      ? new URL(
          item.specifier,
          new URL("src/components/admin/InventoryNavbar.astro", root),
        ).href
      : import.meta.resolve(item.specifier);
  code = code.slice(0, item.start) + resolved + code.slice(item.end);
}
const component = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`
);
async function navigation(props: Record<string, unknown> = {}) {
  const container = await AstroContainer.create();
  return container.renderToString(component.default, {
    props: {
      path: "/inventory/locations",
      admin: { uid: "synthetic-nav-uid", actorId: "synthetic-nav-actor" },
      ...props,
    },
    locals: { nonce: "nav-test" },
  });
}

const primaryLinks = (html: string) => {
  const match = html.match(
    /<nav[^>]*id="inventory-navigation"[^>]*>([\s\S]*?)<\/nav>/,
  );
  assert.ok(match, "inventory navigation landmark must render");
  return match[1]!;
};

test("Locations lives under Store settings and the pickup appointment desk lives under Orders", async () => {
  for (const path of ["/inventory/locations", "/inventory/locations/stock"]) {
    const html = await navigation({ path });
    assert.match(html, /href="\/inventory\/store"[^>]*aria-current="page"/);
    assert.doesNotMatch(primaryLinks(html), /href="\/inventory\/locations"/);
    assert.doesNotMatch(primaryLinks(html), /href="\/inventory\/pickups"/);
    assert.match(html, /data-inventory-menu-toggle/);
  }
  const pickups = await navigation({ path: "/inventory/pickups" });
  assert.match(pickups, /href="\/inventory\/orders"[^>]*aria-current="page"/);
  assert.doesNotMatch(primaryLinks(pickups), /href="\/inventory\/pickups"/);
});

test("the open phone menu lists the active section's sub-pages outside the six primary links", async () => {
  const pickups = await navigation({ path: "/inventory/pickups" });
  const sections = pickups.match(
    /<nav[^>]*id="inventory-sections"[^>]*aria-label="Orders pages"[^>]*>([\s\S]*?)<\/nav>/,
  );
  assert.ok(sections, "Orders pages sub-navigation must render");
  assert.match(
    sections[1]!,
    /href="\/inventory\/pickups"[^>]*aria-current="page"/,
  );
  for (const href of [
    "/inventory/orders",
    "/inventory/sales",
    "/inventory/sales/samples",
    "/inventory/growth",
  ])
    assert.match(sections[1]!, new RegExp(`href="${href}"`));
  assert.equal((primaryLinks(pickups).match(/<a\b/g) ?? []).length, 6);
  const products = await navigation({ path: "/inventory/products" });
  assert.doesNotMatch(products, /inventory-sections/);
});

test("History is the active section for both ledgers and Supplies excludes the supply ledger", async () => {
  for (const path of ["/inventory/history", "/inventory/supplies/history"]) {
    const html = await navigation({ path });
    assert.match(
      primaryLinks(html),
      /href="\/inventory\/history"[^>]*aria-current="page"/,
    );
    assert.doesNotMatch(
      primaryLinks(html),
      /href="\/inventory\/supplies"[^>]*aria-current/,
    );
  }
  const supplies = await navigation({ path: "/inventory/supplies" });
  assert.match(
    primaryLinks(supplies),
    /href="\/inventory\/supplies"[^>]*aria-current="page"/,
  );
});

test("the menu breakpoint is one documented constant that the CSS and client agree with", async () => {
  const { INVENTORY_MENU_BREAKPOINT_PX } = await import(
    new URL("src/components/admin/workspace-links.ts", root).href
  );
  assert.equal(INVENTORY_MENU_BREAKPOINT_PX, 900);
  const css = compiled.css.join("\n").replace(/\s+/g, "");
  assert.match(
    css,
    new RegExp(
      `@media\\((?:max-width:|width<=)${INVENTORY_MENU_BREAKPOINT_PX}px\\)`,
    ),
  );
  assert.doesNotMatch(css, /(?:max-width:|width<=)1180px/);
  const html = await navigation();
  assert.match(
    html,
    new RegExp(`data-menu-breakpoint="${INVENTORY_MENU_BREAKPOINT_PX}"`),
  );
  const client = await readFile(
    new URL("src/client/inventory-nav.ts", root),
    "utf8",
  );
  assert.doesNotMatch(client, /\b(900|1180)px/);
});

test("the collapsed Menu button mirrors the order alert count and updates its accessible name", async () => {
  const none = await navigation({ orderAlertCount: 0 });
  assert.doesNotMatch(none, /data-inventory-menu-alert/);
  assert.match(none, /aria-label="Menu, open inventory navigation"/);
  const some = await navigation({ orderAlertCount: 3 });
  assert.match(
    some,
    /aria-label="Menu, open inventory navigation, 3 orders need attention"[^>]*data-alert-label="3 orders need attention"/,
  );
  assert.match(
    some,
    /data-inventory-menu-alert[^>]*aria-hidden="true"[^>]*>\s*3\s*</,
  );
});

test("inventory navigation renders an accessible order alert pill inside Orders while keeping exactly 6 links", async () => {
  const linkCount = (html: string) => {
    const navMatch = html.match(
      /<nav[^>]*id="inventory-navigation"[^>]*>([\s\S]*?)<\/nav>/,
    );
    assert.ok(navMatch, "inventory navigation landmark must render");
    return (navMatch[1]!.match(/<a\b/g) ?? []).length;
  };

  const zero = await navigation({ orderAlertCount: 0 });
  assert.equal(linkCount(zero), 6);
  assert.doesNotMatch(zero, /inventory-nav-alert/);

  const single = await navigation({ orderAlertCount: 1 });
  assert.equal(linkCount(single), 6);
  assert.match(
    single,
    /<a[^>]*href="\/inventory\/orders"[^>]*>[\s\S]*?Orders[\s\S]*?<span[^>]*class="inventory-nav-alert(?:\s+[^"]*)?"[^>]*aria-label="1 order needs attention"[^>]*>\s*1\s*<\/span>[\s\S]*?<\/a>/,
  );

  const multiple = await navigation({ orderAlertCount: 4 });
  assert.equal(linkCount(multiple), 6);
  assert.match(
    multiple,
    /<a[^>]*href="\/inventory\/orders"[^>]*>[\s\S]*?Orders[\s\S]*?<span[^>]*class="inventory-nav-alert(?:\s+[^"]*)?"[^>]*aria-label="4 orders need attention"[^>]*>\s*4\s*<\/span>[\s\S]*?<\/a>/,
  );

  const publicHtml = await navigation({
    publicShell: true,
    orderAlertCount: 5,
  });
  assert.doesNotMatch(publicHtml, /inventory-nav-alert/);
});

test("inventory navigation highlights Orders for /inventory/growth and Store settings for /inventory/growth/cards", async () => {
  const growthHtml = await navigation({ path: "/inventory/growth" });
  assert.match(
    growthHtml,
    /href="\/inventory\/orders"[^>]*aria-current="page"/,
  );
  assert.doesNotMatch(
    growthHtml,
    /href="\/inventory\/store"[^>]*aria-current="page"/,
  );

  const cardsHtml = await navigation({ path: "/inventory/growth/cards" });
  assert.match(cardsHtml, /href="\/inventory\/store"[^>]*aria-current="page"/);
  assert.doesNotMatch(
    cardsHtml,
    /href="\/inventory\/orders"[^>]*aria-current="page"/,
  );
});

const globalCss = async () =>
  (
    await Promise.all(
      ["inventory-tokens.css", "admin.css"].map((name) =>
        readFile(new URL(`src/styles/${name}`, root), "utf8"),
      ),
    )
  ).join("\n");

let browser: Browser;
const domTest =
  process.env["INVENTORY_UI_BROWSER_TESTS"] === "1" ? test : test.skip;
test.before(async () => {
  if (process.env["INVENTORY_UI_BROWSER_TESTS"] === "1")
    browser = await (await import("@playwright/test")).chromium.launch();
});
test.after(async () => {
  await browser?.close();
});

domTest(
  "the mobile hamburger opens usable links, closes with Escape/outside input and resets after resize",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    page.setDefaultTimeout(5000);
    try {
      const global = await globalCss();
      const css = compiled.css.join("\n");
      const html = await navigation();
      await page.setContent(
        `<!doctype html><html lang="en"><head><title>Inventory navigation fixture</title><style>${global}\n${css}</style></head><body class="admin-app">${html}<main><button type="button" id="outside">Outside navigation</button></main></body></html>`,
      );
      const nav = page.getByRole("navigation", {
        name: "Inventory navigation",
      });
      assert.equal(
        await nav.getByRole("link").count(),
        6,
        "the no-JavaScript fallback retains all destinations",
      );
      const script = stripTypeScriptTypes(
        await readFile(new URL("src/client/inventory-nav.ts", root), "utf8"),
        { mode: "transform" },
      );
      await page.addScriptTag({ content: script });
      const menu = page.getByRole("button", {
        name: "Menu, open inventory navigation",
      });
      await menu.waitFor();
      assert.equal(await nav.isVisible(), false);
      await menu.click();
      assert.equal(await nav.isVisible(), true);
      assert.equal(
        await nav.evaluate((node) => getComputedStyle(node).flexDirection),
        "column",
      );
      assert.equal(
        await page
          .getByRole("button", { name: "Close inventory navigation" })
          .getAttribute("aria-expanded"),
        "true",
      );
      assert.equal(
        await nav.evaluate((node) => node.scrollWidth <= node.clientWidth),
        true,
      );
      await page.keyboard.press("Escape");
      assert.equal(await nav.isVisible(), false);
      assert.equal(
        await menu.evaluate((node) => node === document.activeElement),
        true,
      );
      await menu.click();
      await page.locator("#outside").click();
      assert.equal(await nav.isVisible(), false);
      await page.setViewportSize({ width: 1440, height: 1000 });
      await nav.waitFor();
      assert.equal(await menu.isVisible(), false);
      await page.setViewportSize({ width: 390, height: 844 });
      await menu.waitFor();
      assert.equal(await nav.isVisible(), false);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
    } finally {
      await page.close();
    }
  },
);

async function mountNavigation(
  page: import("@playwright/test").Page,
  props: Record<string, unknown> = {},
) {
  const global = await globalCss();
  const html = await navigation(props);
  await page.setContent(
    `<!doctype html><html lang="en"><head><title>Inventory navigation fixture</title><style>${global}\n${compiled.css.join("\n")}</style></head><body class="admin-app inventory-themed">${html}<main><button type="button" id="outside">Outside navigation</button></main></body></html>`,
  );
  const script = stripTypeScriptTypes(
    await readFile(new URL("src/client/inventory-nav.ts", root), "utf8"),
    { mode: "transform" },
  );
  await page.addScriptTag({ content: script });
}

domTest(
  "the phone Menu/Close button keeps readable contrast on hover and touch, mirrors the alert count and exposes sub-pages in two taps",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    page.setDefaultTimeout(5000);
    try {
      await mountNavigation(page, {
        path: "/inventory/pickups",
        orderAlertCount: 3,
      });
      const toggle = page.locator("[data-inventory-menu-toggle]");
      await toggle.waitFor();
      const contrast = () =>
        toggle.evaluate((node) => {
          const parse = (value: string) =>
            (value.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
          const luminance = ([r, g, b]: number[]) => {
            const [lr, lg, lb] = [r!, g!, b!].map((channel) => {
              const unit = channel / 255;
              return unit <= 0.03928
                ? unit / 12.92
                : ((unit + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * lr! + 0.7152 * lg! + 0.0722 * lb!;
          };
          const style = getComputedStyle(node);
          const [a, b] = [
            luminance(parse(style.color)),
            luminance(parse(style.backgroundColor)),
          ];
          return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
        });
      assert.equal(
        await toggle.getAttribute("aria-label"),
        "Menu, open inventory navigation, 3 orders need attention",
      );
      assert.equal(
        await toggle.locator("[data-inventory-menu-alert]").isVisible(),
        true,
      );
      assert.ok((await contrast()) >= 4.5, "closed contrast");
      await toggle.hover();
      assert.ok((await contrast()) >= 4.5, "closed hover contrast");
      await toggle.tap();
      assert.equal(await toggle.getAttribute("aria-expanded"), "true");
      assert.match(
        (await toggle.getAttribute("aria-label")) ?? "",
        /^Close\b/,
        "the open name starts with the visible text",
      );
      assert.equal(
        await toggle.locator("[data-inventory-menu-label]").textContent(),
        "Close",
      );
      assert.ok((await contrast()) >= 4.5, "open (touch hover) contrast");
      await page.locator("#outside").hover();
      assert.ok((await contrast()) >= 4.5, "open contrast");
      const sections = page.getByRole("navigation", { name: "Orders pages" });
      assert.equal(await sections.isVisible(), true);
      assert.equal(await sections.getByRole("link").count(), 5);
      assert.equal(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
      );
      await sections.getByRole("link", { name: "Stand sales" }).waitFor();
    } finally {
      await page.close();
    }
  },
);

domTest(
  "the hamburger starts at 900px: tablets at 820 get the menu, 901/1024/1181 show every link on one row",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 820, height: 1000 },
    });
    page.setDefaultTimeout(5000);
    try {
      await mountNavigation(page, { path: "/inventory/orders" });
      const menu = page.locator("[data-inventory-menu-toggle]");
      const nav = page.getByRole("navigation", {
        name: "Inventory navigation",
      });
      await menu.waitFor();
      assert.equal(await nav.isVisible(), false, "820 collapses");
      for (const width of [900, 901, 1024, 1181]) {
        await page.setViewportSize({ width, height: 1000 });
        const expectMenu = width <= 900;
        await menu.waitFor({ state: expectMenu ? "visible" : "hidden" });
        assert.equal(await menu.isVisible(), expectMenu, `menu at ${width}`);
        if (expectMenu) continue;
        await nav.waitFor({ state: "visible" });
        assert.equal(await nav.isVisible(), true, `links at ${width}`);
        const tops = await nav
          .getByRole("link")
          .evaluateAll(
            (links) =>
              new Set(
                links.map((link) =>
                  Math.round(link.getBoundingClientRect().top),
                ),
              ).size,
          );
        assert.equal(tops, 1, `six links on one row at ${width}`);
        assert.equal(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
          true,
          `no horizontal overflow at ${width}`,
        );
      }
    } finally {
      await page.close();
    }
  },
);
