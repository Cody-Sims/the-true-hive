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

test("Locations lives under Store settings and the pickup appointment desk lives under Orders", async () => {
  for (const path of ["/inventory/locations", "/inventory/locations/stock"]) {
    const html = await navigation({ path });
    assert.match(html, /href="\/inventory\/store"[^>]*aria-current="page"/);
    assert.doesNotMatch(html, /href="\/inventory\/locations"/);
    assert.doesNotMatch(html, /href="\/inventory\/pickups"/);
    assert.match(html, /data-inventory-menu-toggle/);
  }
  const pickups = await navigation({ path: "/inventory/pickups" });
  assert.match(pickups, /href="\/inventory\/orders"[^>]*aria-current="page"/);
  assert.doesNotMatch(pickups, /href="\/inventory\/pickups"/);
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
      const global = await readFile(
        new URL("src/styles/admin.css", root),
        "utf8",
      );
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
      const menu = page.getByRole("button", { name: "Open inventory menu" });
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
          .getByRole("button", { name: "Close inventory menu" })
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
