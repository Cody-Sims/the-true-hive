import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser, Page } from "@playwright/test";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";
const styles = new Map<string, string[]>();

const promotion = (patch: Record<string, unknown> = {}) => ({
  promoKey: "first-25",
  title: "First Bar 25% Off",
  code: "FIRST25",
  kind: "percent_off",
  percentBps: 2500,
  amountMinor: null,
  bundleQty: null,
  bundlePriceMinor: null,
  maxDiscountMinor: null,
  maxRedemptions: null,
  redemptionCount: 3,
  eligibleCategory: "soap",
  firstOrderOnly: true,
  active: true,
  revision: 18,
  ...patch,
});

interface Fixture {
  unavailable?: boolean;
  locations?: Record<string, unknown>[];
  promotions?: Record<string, unknown>[] | null;
}

const LOCATIONS = [
  {
    key: "fixture-stock",
    name: "Synthetic stock room",
    publicLabel: null,
    active: true,
    pickupEnabled: false,
    revision: 1,
  },
  {
    key: "stripe-sandbox-pickup",
    name: "Stripe Sandbox",
    publicLabel: null,
    active: true,
    pickupEnabled: true,
    revision: 2,
  },
];

async function moduleUrl(
  file: URL,
  fixture: Fixture,
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    const inline = (code: string) =>
      `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
    const outage = 'throw new Error("Synthetic unavailable response")';
    const result = (value: unknown) =>
      fixture.unavailable ? outage : `return ${JSON.stringify(value)}`;
    const path = file.pathname;
    if (path.endsWith("/server/admin/pool.ts"))
      return inline("export const getAdminPool = () => ({});");
    if (path.endsWith("/server/admin/catalog.ts"))
      return inline(
        `export async function listAdminLocations(){${result(fixture.locations ?? LOCATIONS)}}`,
      );
    if (path.endsWith("/server/admin/store.ts"))
      return inline(
        `export async function getAdminStoreSettings(){${result({ purchasesEnabled: true, revision: 7 })}}`,
      );
    if (path.endsWith("/server/commerce/promotions.ts"))
      return inline(
        `export async function listAdminPromotions(){${
          fixture.promotions === null
            ? outage
            : `return ${JSON.stringify(fixture.promotions ?? [promotion()])}`
        }}`,
      );
    if (path.endsWith("/server/commerce/config.ts"))
      return inline(
        'export const getCheckoutPresentation = () => ({ enabled: true, mode: "stripe-test", locationKey: "fixture-stock" });',
      );
    if (path.endsWith("/server/commerce/reconcile-scheduler.ts"))
      return inline("export async function countOrderAlerts(){return 0}");
    const source = await readFile(file, "utf8");
    let code: string;
    if (path.endsWith(".astro")) {
      const compiled = transform(source, {
        filename: path,
        internalURL: "astro/compiler-runtime",
        resolvePath: (specifier) => specifier,
      });
      styles.set(file.href, compiled.css);
      code = compiled.code;
    } else {
      code = stripTypeScriptTypes(source, { mode: "transform" });
    }
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier) continue;
      const resolved = item.specifier.endsWith(".css")
        ? "data:text/javascript,export default {}"
        : item.specifier.startsWith(".")
          ? await moduleUrl(new URL(item.specifier, file), fixture, cache)
          : import.meta.resolve(item.specifier);
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return inline(code);
  })();
  cache.set(file.href, pending);
  return pending;
}

async function render(
  path: string,
  props: Record<string, unknown> = {},
  fixture: Fixture = {},
  url = "/inventory/store",
  params: Record<string, string | undefined> = {},
) {
  const component = await import(
    await moduleUrl(new URL(`src/${path}.astro`, root), fixture)
  );
  const container = await AstroContainer.create();
  return container.renderToResponse(component.default, {
    props,
    params,
    request: new Request(new URL(url, origin)),
    locals: {
      nonce: "fixture-nonce",
      admin: { uid: "fixture-uid", actorId: "fixture-actor" },
      csrfToken: "fixture-csrf",
    },
  });
}
const html = async (...args: Parameters<typeof render>) =>
  (await render(...args)).text();

test("checkout setup keeps the saved preference distinct from runtime and links to the settings that manage pickup", async () => {
  const page = await html("pages/inventory/store");
  assert.match(page, /Saved preference/);
  assert.match(page, /Test checkout only/);
  assert.match(
    page,
    /aria-labelledby="store-tools-heading"[\s\S]*href="\/inventory\/locations#pickup-points"/,
  );
  assert.match(
    page,
    /aria-labelledby="store-tools-heading"[\s\S]*href="\/inventory\/growth#growth-settings-heading"/,
  );
});

test("store page: checkout switch first, related settings nearby, promotion form collapsed", async () => {
  const page = await html("pages/inventory/store");
  const main = page.slice(page.indexOf('<main id="main"'));
  const order = [
    "Checkout availability",
    "What customers see at pickup",
    "Promotions &amp; bundles",
  ].map((text) => main.indexOf(text));
  assert.ok(
    order.every((index) => index > 0),
    JSON.stringify(order),
  );
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
  );
  assert.match(main, /<dialog[^>]*id="new-promotion"(?![^>]*\sopen)[^>]*>/);
  assert.match(main, /<details[^>]*data-pickup-reference(?![^>]*\sopen)[^>]*>/);
  assert.doesNotMatch(
    main,
    /basis points|\(cents|fixed_off\)|percent_off\)|bundle_fixed_price\)/,
  );
  assert.match(main, /<label[^>]*for="money-percentBps"/);
  assert.match(main, /name="percentBps"[^>]*value="2500"/);
  assert.match(
    main,
    /data-money-display[^>]*value="25"|value="25"[^>]*data-money-display/,
  );
  assert.match(main, /name="amountMinor"/);
  assert.match(main, /name="bundlePriceMinor"/);
  assert.match(main, /name="maxDiscountMinor"/);
  const live = main.match(/<input[^>]*name="active"[^>]*>/)?.[0];
  assert.ok(live);
  assert.doesNotMatch(live, /checked/);
  assert.match(main, /Make it live now/);
  assert.doesNotMatch(main, /Active immediately/);
  const row =
    main.match(/<li[^>]*data-promotion-item[\s\S]*?<\/li>/)?.[0] ?? "";
  assert.match(
    row,
    /<details[^>]*inventory-promotion-tech[\s\S]*Key:[\s\S]*Revision/,
  );
  assert.doesNotMatch(
    row.replace(/<details[\s\S]*?<\/details>/, ""),
    /Revision|Key:/,
  );
  assert.match(row, /data-confirm="[^"]*stop getting this discount/);
  assert.match(row, /data-confirm-title="Pause “First Bar 25% Off”\?"/);
  const store =
    main.match(/<form[^>]*data-admin-form="store"[^>]*>/)?.[0] ?? "";
  assert.match(store, /data-confirm-when-unchecked="purchasesEnabled"/);
  assert.match(store, /data-confirm-tone="danger"/);
  assert.match(store, /data-confirm-title="Turn off all new checkouts\?"/);
  assert.match(main, /Setting revision[\s\S]*data-store-revision[^>]*>7</);
  assert.doesNotMatch(main, /Purchase availability · revision/);
});

test("store page read failures say what failed and offer a retry", async () => {
  const outage = await render(
    "pages/inventory/store",
    {},
    { unavailable: true },
  );
  assert.equal(outage.status, 503);
  const text = await outage.text();
  assert.match(text, /Store settings are temporarily unavailable/);
  assert.match(text, /Nothing was changed/);
  assert.match(
    text,
    /data-read-state-action="unavailable"[^>]*href="\/inventory\/store"/,
  );
  const promos = await html("pages/inventory/store", {}, { promotions: null });
  assert.match(promos, /Promotions are temporarily unavailable/);
  assert.match(promos, /data-read-state="unavailable"/);
});

test("locations shows records and puts the add action in the inventory storage header", async () => {
  const page = await html(
    "pages/inventory/locations/index",
    {},
    {},
    "/inventory/locations",
  );
  const main = page.slice(page.indexOf('<main id="main"'));
  assert.doesNotMatch(
    main,
    /inventory-stat-strip|<dt>|Test inventory<|Active stock records/,
  );
  assert.doesNotMatch(main, /This is not a customer pickup address/);
  assert.match(main, /<h2[^>]*>Pickup points<\/h2>/);
  const create = main.indexOf('id="new-location"');
  assert.ok(create > 0);
  assert.ok(create < main.indexOf('id="stock-locations-title"'));
  assert.ok(create < main.indexOf('id="pickup-points"'));
  assert.match(main, /<dialog id="new-location"(?![^>]*\sopen)/);
  assert.doesNotMatch(main, /href="#new-location"/);
  assert.match(
    main,
    /<button[^>]*aria-haspopup="dialog"[^>]*>\s*Add location\s*<\/button>/,
  );
  assert.ok(main.indexOf('name="name"') < main.indexOf('name="key"'));
  assert.match(main, /Location key \(made from the name\)/);
  assert.match(main, /2 locations · \s*2 active/);
  assert.match(main, /Test inventory only/);
});

test("locations outage names the problem and offers a retry", async () => {
  const outage = await render(
    "pages/inventory/locations/index",
    {},
    { unavailable: true },
    "/inventory/locations",
  );
  assert.equal(outage.status, 503);
  const text = await outage.text();
  assert.match(text, /Locations are temporarily unavailable/);
  assert.match(text, /Nothing was changed/);
  assert.match(text, /href="\/inventory\/locations"/);
});

test("location detail uses the tab wording, links to stock at the location and explains a missing record", async () => {
  const page = await html(
    "pages/inventory/locations/[key]",
    {},
    {},
    "/inventory/locations/fixture-stock",
    { key: "fixture-stock" },
  );
  assert.match(
    page,
    /<title>Synthetic stock room \| True Hive inventory<\/title>/,
  );
  assert.match(page, /<h1[^>]*>\s*Synthetic stock room\s*<\/h1>/);
  assert.match(page, />\s*Back to Locations &amp; pickup\s*</);
  assert.doesNotMatch(page, /Back to locations</);
  assert.match(page, /href="\/inventory\/products\?location=fixture-stock"/);
  assert.match(page, /href="\/inventory\/history\?locationKey=fixture-stock"/);
  assert.match(page, /readonly/);
  const missing = await render(
    "pages/inventory/locations/[key]",
    {},
    {},
    "/inventory/locations/nope",
    { key: "nope" },
  );
  assert.equal(missing.status, 404);
  const text = await missing.text();
  assert.match(text, /Location not found/);
  assert.match(
    text,
    /href="\/inventory\/locations"[^>]*>\s*Back to Locations &amp; pickup/,
  );
  const outage = await render(
    "pages/inventory/locations/[key]",
    {},
    { unavailable: true },
    "/inventory/locations/fixture-stock",
    { key: "fixture-stock" },
  );
  assert.equal(outage.status, 503);
  assert.match(await outage.text(), /temporarily unavailable/);
});

const runDom = process.env["INVENTORY_UI_BROWSER_TESTS"] === "1";
const domTest = runDom ? test : test.skip;
let browser: Browser;
const originalTmpDir = process.env["TMPDIR"];
test.before(async () => {
  if (!runDom) return;
  process.env["TMPDIR"] = root.pathname;
  const { chromium } = await import("@playwright/test");
  browser = await chromium.launch({
    env: { ...process.env, TMPDIR: root.pathname },
    timeout: 10000,
  });
});
test.after(async () => {
  await browser?.close();
  if (originalTmpDir === undefined) delete process.env["TMPDIR"];
  else process.env["TMPDIR"] = originalTmpDir;
});

type FixtureResponse = { status?: number; body: unknown };
type Handler = (
  path: string,
  method: string,
  body: string | null,
) => FixtureResponse | Promise<FixtureResponse>;

const CSS = [
  "inventory-tokens.css",
  "admin.css",
  "hive-type.css",
  "inventory-theme.css",
  "inventory-controls.css",
  "inventory-primitives.css",
  "inventory-field.css",
  "inventory-shell.css",
  "inventory-pages.css",
  "inventory-pickups.css",
  "pickup.css",
  "store-settings.css",
  "disclosure.css",
  "locations.css",
  "promotions.css",
  "money-field.css",
  "confirm-dialog.css",
];

async function open(
  page: Page,
  body: string,
  scripts: string[],
  handler: Handler,
) {
  page.setDefaultTimeout(5000);
  const css =
    (
      await Promise.all(
        CSS.map((file) =>
          readFile(new URL(`src/styles/${file}`, root), "utf8"),
        ),
      )
    ).join("\n") + [...styles.values()].flat().join("\n");
  const requests: { path: string; method: string; body: string | null }[] = [];
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith(".ts"))
      return route.fulfill({
        contentType: "text/javascript",
        body: stripTypeScriptTypes(
          await readFile(new URL(path.slice(1), root), "utf8"),
          { mode: "transform" },
        ),
      });
    if (path.startsWith("/api/")) {
      requests.push({
        path,
        method: request.method(),
        body: request.postData(),
      });
      const response = await handler(
        path,
        request.method(),
        request.postData(),
      );
      return route.fulfill({
        status: response.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(response.body),
      });
    }
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="csrf-token" content="fixture-csrf"><style>${css}</style></head><body class="admin-app inventory-themed"><main class="admin-wrap"><div class="inventory-pages store-page">${body}</div></main>${scripts.map((src) => `<script type="module" src="${src}"></script>`).join("")}<script type="module">window.fixtureReady=true;</script></body></html>`,
    });
  });
  await page.goto(`${origin}/fixture`);
  await page.waitForFunction(
    () => (window as Window & { fixtureReady?: boolean }).fixtureReady,
  );
  return requests;
}

const sections = (text: string) =>
  text.slice(text.indexOf('<main id="main"'), text.indexOf("</main>"));
const body = async (...args: Parameters<typeof render>) => {
  const text = await html(...args);
  const main = sections(text);
  return main
    .slice(main.indexOf(">") + 1)
    .replace(/^[\s\S]*?(<div class="inventory-pages)/, "$1");
};

domTest(
  "pausing every checkout asks first, defaults to keeping checkouts on and only then saves",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    try {
      const markup = await html("components/admin/StoreSettingsForm", {
        settings: { purchasesEnabled: true, revision: 7 },
        paymentReady: true,
        checkoutMode: "stripe-test",
      });
      const requests = await open(
        page,
        markup,
        ["/src/client/admin.ts", "/src/client/confirm-dialog.ts"],
        (_path, method) =>
          method === "PUT"
            ? { body: { settings: { purchasesEnabled: false, revision: 8 } } }
            : { body: { settings: { purchasesEnabled: false, revision: 8 } } },
      );
      await page.getByLabel("Allow new checkouts").uncheck();
      await page.getByRole("button", { name: "Save store setting" }).click();
      const dialog = page.getByRole("alertdialog", {
        name: "Turn off all new checkouts?",
      });
      await dialog.waitFor();
      const text = await dialog.innerText();
      assert.match(text, /will not be able to start a new checkout/);
      assert.match(
        text,
        /Existing orders, stock holds and payments are not canceled/,
      );
      assert.equal(
        await page.evaluate(() =>
          document.activeElement?.hasAttribute("data-confirm-cancel"),
        ),
        true,
        "the safe choice has initial focus",
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(requests.filter((r) => r.method === "PUT").length, 0);
      assert.equal(
        await page.getByLabel("Allow new checkouts").isChecked(),
        true,
        "cancelling restores the saved state",
      );
      await page.getByLabel("Allow new checkouts").uncheck();
      await page.getByRole("button", { name: "Save store setting" }).click();
      await dialog.waitFor();
      await page.getByRole("button", { name: "Keep checkouts on" }).click();
      assert.equal(
        await page.getByLabel("Allow new checkouts").isChecked(),
        true,
      );
      await page.getByLabel("Allow new checkouts").uncheck();

      await page.getByRole("button", { name: "Save store setting" }).click();
      await dialog.waitFor();
      await page.getByRole("button", { name: "Turn off checkouts" }).click();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-store-status]")?.textContent?.trim() ===
          "New checkouts paused",
      );
      const puts = requests.filter((r) => r.method === "PUT");
      assert.equal(puts.length, 1);
      assert.equal(JSON.parse(puts[0]!.body ?? "{}").purchasesEnabled, false);
      assert.equal(JSON.parse(puts[0]!.body ?? "{}").expectedRevision, 7);

      // Turning checkouts back on is the safe direction: no dialog.
      await page.getByLabel("Allow new checkouts").check();
      await page.getByRole("button", { name: "Save store setting" }).click();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-admin-receipt-text]")?.textContent
            ?.length,
      );
      assert.equal(await page.locator("dialog[open]").count(), 0);
    } finally {
      await page.close();
    }
  },
);

domTest(
  "promotion form takes percent and dollars, submits exact bps/cents, saves paused and confirms going live",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    try {
      const markup = await html("components/admin/PromotionsPanel", {
        promotions: [promotion()],
      });
      const saved = promotion({
        promoKey: "five-off",
        title: "Five Off",
        code: null,
        kind: "fixed_off",
        percentBps: null,
        amountMinor: 450,
        active: false,
        revision: 1,
      });
      const requests = await open(
        page,
        markup,
        ["/src/client/promotions-admin.ts", "/src/client/confirm-dialog.ts"],
        (_path, method) => {
          if (method === "POST") return { body: { promotion: saved } };
          if (method === "PUT")
            return {
              body: {
                promotion: promotion({ active: false, revision: 19 }),
              },
            };
          return { body: { promotions: [promotion(), saved] } };
        },
      );
      const newPromotion = page.getByRole("button", {
        name: "New promotion",
        exact: true,
      });
      const create = page.getByRole("dialog", {
        name: "New promotion",
        exact: true,
      });
      const title = create.getByLabel("Display title");
      assert.equal(await create.count(), 0);
      await newPromotion.focus();
      await page.keyboard.press("Enter");
      await title.waitFor();
      assert.ok(
        await title.evaluate((node) => node === document.activeElement),
      );
      await title.fill("Discarded offer");
      await page.keyboard.press("Escape");
      await create.waitFor({ state: "hidden" });
      assert.ok(
        await newPromotion.evaluate((node) => node === document.activeElement),
      );
      assert.equal(requests.filter((r) => r.method === "POST").length, 0);
      await newPromotion.click();
      assert.equal(await title.inputValue(), "");
      const percentHelp = create.getByLabel("Help: Percent off", {
        exact: true,
      });
      const example = create.getByText("For example, enter 25 for 25% off.", {
        exact: true,
      });
      await percentHelp.focus();
      assert.equal(await example.isVisible(), false);
      await page.keyboard.press("Enter");
      await example.waitFor();
      await page.keyboard.press("Enter");
      await example.waitFor({ state: "hidden" });
      assert.equal(
        await page
          .locator("[data-promo-key-details]")
          .evaluate((el: HTMLDetailsElement) => el.open),
        false,
        "the key is derived and tucked away",
      );
      await page.getByLabel("Display title").fill("Five Off!");
      assert.equal(
        await page.locator('input[name="promoKey"]').inputValue(),
        "five-off",
      );
      await page.getByLabel("Discount type").selectOption("fixed_off");
      const code = create.getByLabel("Code (blank = applies automatically)");
      await code.fill("bad code");
      assert.equal(
        await code.evaluate(
          (input: HTMLInputElement) => input.validity.patternMismatch,
        ),
        true,
      );
      await code.clear();
      const amount = page.getByLabel("Amount off", { exact: true });
      await amount.fill("4.505");
      await page.getByRole("button", { name: "Create promotion" }).click();
      await page.getByText(/at most 2 decimal places/).waitFor();
      assert.equal(requests.filter((r) => r.method === "POST").length, 0);
      await amount.fill("$4.50");
      await amount.blur();
      assert.equal(await amount.inputValue(), "4.50");
      assert.equal(
        await page.locator('input[name="amountMinor"]').inputValue(),
        "450",
      );
      assert.equal(
        await page.locator('input[name="active"]').isChecked(),
        false,
      );
      await page.getByRole("button", { name: "Create promotion" }).click();
      await page.waitForFunction(() =>
        document
          .querySelector("[data-promotions-status]")
          ?.textContent?.includes("Saved promotion"),
      );
      assert.equal(await page.locator("dialog[open]").count(), 0);
      const post = JSON.parse(
        requests.find((r) => r.method === "POST")!.body ?? "{}",
      );
      assert.equal(post.amountMinor, 450);
      assert.equal(post.promoKey, "five-off");
      assert.equal(post.active, false);
      assert.equal("percentBps" in post, false);
      assert.match(
        await page.locator("[data-promotions-status]").innerText(),
        /as paused/,
      );

      await newPromotion.click();
      await page.getByRole("button", { name: /FIRST25 \(25% off/ }).click();
      assert.equal(
        await page.locator('input[name="active"]').isChecked(),
        false,
      );
      await page.getByLabel("Discount type").selectOption("percent_off");
      const percent = page.getByLabel("Percent off", { exact: true });
      await percent.fill("12.5");
      await percent.blur();
      assert.equal(
        await page.locator('input[name="percentBps"]').inputValue(),
        "1250",
      );
      await page.getByLabel("Make it live now").check();
      await page.getByRole("button", { name: "Create promotion" }).click();
      const dialog = page.getByRole("dialog", {
        name: "Make this promotion live now?",
      });
      await dialog.waitFor();
      await dialog.getByRole("button", { name: "Review again" }).click();
      assert.equal(await create.isVisible(), true);
      assert.equal(requests.filter((r) => r.method === "POST").length, 1);
    } finally {
      await page.close();
    }
  },
);

domTest(
  "new promotion keeps the dialog and draft available after a rejected save",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    const response = Promise.withResolvers<void>();
    try {
      const markup = await html("components/admin/PromotionsPanel", {
        promotions: [],
      });
      await open(
        page,
        markup,
        ["/src/client/promotions-admin.ts"],
        async (_path, method) => {
          if (method === "POST") {
            await response.promise;
            return {
              status: 409,
              body: {
                error: { message: "That promotion key is already in use." },
              },
            };
          }
          return { body: { promotions: [] } };
        },
      );
      await page
        .getByRole("button", { name: "New promotion", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "New promotion",
        exact: true,
      });
      const title = dialog.getByLabel("Display title");
      const close = dialog.getByRole("button", { name: "Close", exact: true });
      await title.fill("Synthetic discount");
      await dialog.getByRole("button", { name: "Create promotion" }).click();
      await dialog.getByText("Saving promotion…").waitFor();
      assert.equal(await close.isDisabled(), true);
      await page.keyboard.press("Escape");
      assert.equal(await dialog.isVisible(), true);
      response.resolve();
      const error = dialog.getByText("That promotion key is already in use.", {
        exact: true,
      });
      await error.waitFor();
      assert.ok(
        await error.evaluate((node) => node === document.activeElement),
      );
      assert.equal(await title.inputValue(), "Synthetic discount");
      await close.click();
      await dialog.waitFor({ state: "hidden" });
    } finally {
      response.resolve();
      await page.close();
    }
  },
);

domTest(
  "pause confirms, then offers undo that restores the previous state",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    try {
      const markup = await html("components/admin/PromotionsPanel", {
        promotions: [promotion()],
      });
      let active = true;
      let revision = 18;
      const requests = await open(
        page,
        markup,
        ["/src/client/promotions-admin.ts", "/src/client/confirm-dialog.ts"],
        (_path, method, postData) => {
          if (method === "PUT") {
            active = JSON.parse(postData ?? "{}").active;
            revision += 1;
          }
          return {
            body: {
              promotion: promotion({ active, revision }),
              promotions: [promotion({ active, revision })],
            },
          };
        },
      );
      await page
        .getByRole("button", { name: "Pause First Bar 25% Off" })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Pause “First Bar 25% Off”?",
      });
      await dialog.waitFor();
      assert.equal(requests.filter((r) => r.method === "PUT").length, 0);
      await dialog.getByRole("button", { name: "Cancel" }).click();
      assert.equal(requests.filter((r) => r.method === "PUT").length, 0);
      await page
        .getByRole("button", { name: "Pause First Bar 25% Off" })
        .click();
      await dialog.getByRole("button", { name: "Pause discount" }).click();
      const undo = page.getByRole("button", { name: "Undo" });
      await undo.waitFor();
      assert.match(
        await page.locator("[data-promotions-status]").innerText(),
        /is now paused/,
      );
      assert.equal(
        (await page.locator("[data-promo-state-badge]").innerText()).trim(),
        "Paused",
      );
      await undo.click();
      await page.getByText(/Undone\./).waitFor();
      const puts = requests
        .filter((r) => r.method === "PUT")
        .map((r) => JSON.parse(r.body ?? "{}"));
      assert.equal(puts.length, 2);
      assert.equal(puts[0].active, false);
      assert.equal(puts[0].expectedRevision, 18);
      assert.equal(puts[1].active, true);
      assert.equal(puts[1].expectedRevision, 19);
      assert.equal(
        (await page.locator("[data-promo-state-badge]").innerText()).trim(),
        "Active",
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "store page keeps the promotions section near the top on a phone",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      const markup = await body("pages/inventory/store");
      await open(page, markup, [], () => ({ body: {} }));
      const top = await page.evaluate(() => {
        const rect = (selector: string) =>
          document.querySelector(selector)!.getBoundingClientRect();
        return {
          promotions: rect("[data-promotions-panel] h2").top + window.scrollY,
          width: document.documentElement.scrollWidth,
        };
      });
      assert.ok(
        top.promotions < 1000,
        `promotions heading at ${top.promotions}px`,
      );
      assert.ok(top.width <= 390, `page overflows: ${top.width}`);
    } finally {
      await page.close();
    }
  },
);

domTest(
  "Add location opens the create form in view, derives the key from the name and offers a next step",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 844 },
    });
    try {
      const markup = await html("components/admin/LocationWorkspace", {
        locations: LOCATIONS,
      });
      let attempts = 0;
      const requests = await open(
        page,
        markup,
        ["/src/client/admin.ts", "/src/client/location-create.ts"],
        (_path, method) =>
          method === "POST"
            ? ++attempts === 1
              ? {
                  status: 503,
                  body: { error: { message: "Synthetic outage" } },
                }
              : {
                  body: {
                    location: {
                      key: "main-studio-storage",
                      name: "Main Studio (Storage)",
                      publicLabel: null,
                      active: false,
                      pickupEnabled: false,
                      revision: 1,
                    },
                  },
                }
            : { body: { locations: LOCATIONS } },
      );
      const add = page.getByRole("button", {
        name: "Add location",
        exact: true,
      });
      const dialog = page.getByRole("dialog", { name: "Add location" });
      const name = dialog.getByLabel("Name", { exact: true });
      assert.equal(await dialog.count(), 0);
      await add.focus();
      await page.keyboard.press("Enter");
      await name.fill("Discarded draft");
      await dialog.locator("[data-location-key-details] > summary").click();
      await dialog.locator('input[name="key"]').fill("custom-key");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(
        await add.evaluate((node) => node === document.activeElement),
        true,
      );
      assert.equal(attempts, 0);
      await add.click();
      await name.waitFor();
      assert.equal(await name.inputValue(), "");
      const box = await name.boundingBox();
      assert.ok(
        box && box.y >= 0 && box.y + box.height <= 844,
        JSON.stringify(box),
      );
      await page.waitForFunction(
        () => document.activeElement?.getAttribute("name") === "name",
      );
      await name.fill("Main Studio (Storage)");
      assert.equal(
        await page.locator('input[name="key"]').inputValue(),
        "main-studio-storage",
      );
      assert.equal(
        await page
          .locator("[data-location-key-details]")
          .evaluate((el: HTMLDetailsElement) => el.open),
        false,
      );
      await dialog.getByRole("button", { name: "Create location" }).click();
      const retry = dialog.getByRole("button", {
        name: "Retry the same operation",
      });
      await retry.waitFor();
      await page.keyboard.press("Escape");
      assert.equal(await dialog.isVisible(), true);
      assert.equal(
        await dialog.getByRole("button", { name: "Close" }).isDisabled(),
        true,
      );
      await retry.click();
      await page
        .getByRole("link", { name: "Open Main Studio (Storage)" })
        .waitFor();
      const posts = requests.filter((r) => r.method === "POST");
      assert.equal(posts.length, 2);
      assert.equal(posts[0]!.body, posts[1]!.body);
      assert.equal(
        JSON.parse(posts[0]!.body ?? "{}").location.key,
        "main-studio-storage",
      );
      assert.equal(
        await page
          .getByRole("link", { name: "Show all locations" })
          .getAttribute("href"),
        "/inventory/locations",
      );
      await dialog.getByRole("button", { name: "Close" }).click();
      assert.equal(
        await add.evaluate((node) => node === document.activeElement),
        true,
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "every details summary shows one chevron that rotates when open; opt-outs and self-drawn summaries are left alone",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 800 },
    });
    try {
      await open(
        page,
        `<details id="plain"><summary>Record details</summary><p>Body</p></details>
         <details id="flex"><summary style="display:flex;justify-content:space-between"><span>Out of stock here</span><span>3</span></summary><p>Body</p></details>
         <details id="own"><summary><svg width="10" height="10" aria-hidden="true"></svg> Own chevron</summary><p>Body</p></details>
         <details id="optout"><summary data-no-chevron>Opted out</summary><p>Body</p></details>
         <details id="filter" class="inventory-filterbar-panel"><summary class="inventory-filterbar-summary">Filters</summary><p>Body</p></details>
         <details id="disc" class="inventory-disclosure"><summary>Disclosure</summary><p>Body</p></details>`,
        [],
        () => ({ body: {} }),
      );
      const chevron = (id: string) =>
        page.evaluate((target) => {
          const summary = document.querySelector(`#${target} > summary`)!;
          const after = getComputedStyle(summary, "::after");
          return {
            content: after.content,
            transform: after.transform,
            height: summary.getBoundingClientRect().height,
            marker: getComputedStyle(summary).listStyleType,
          };
        }, id);
      for (const id of ["plain", "flex", "disc"]) {
        const closed = await chevron(id);
        assert.notEqual(closed.content, "none", `${id} has a chevron`);
        assert.ok(closed.height >= 44, `${id} summary is ${closed.height}px`);
        await page.locator(`#${id} > summary`).click();
        // Let the 140ms transition finish.
        await page.waitForTimeout(250);
        const open = await chevron(id);
        assert.notEqual(open.transform, closed.transform, `${id} rotates`);
      }
      for (const id of ["own", "optout", "filter"])
        assert.equal(
          (await chevron(id)).content,
          "none",
          `${id} gets no second chevron`,
        );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "visible single-line inputs and selects on store and locations compute 16px and at least 44px at 390 and 1280",
  { timeout: 30000 },
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    try {
      const markup =
        (await html("components/admin/PromotionsPanel", {
          promotions: [promotion()],
        })) +
        (await html("components/admin/StoreSettingsForm", {
          settings: { purchasesEnabled: true, revision: 7 },
        })) +
        (await html("components/admin/LocationWorkspace", {
          locations: LOCATIONS,
        }));
      await open(
        page,
        markup,
        ["/src/client/promotions-admin.ts", "/src/client/money-field.ts"],
        () => ({ body: {} }),
      );
      await page
        .getByRole("button", { name: "New promotion", exact: true })
        .click();
      await page.evaluate(() => {
        for (const details of document.querySelectorAll("details"))
          details.open = true;
      });
      for (const kind of ["percent_off", "fixed_off", "bundle_fixed_price"]) {
        await page.locator('select[name="kind"]').selectOption(kind);
        for (const width of [390, 1280]) {
          await page.setViewportSize({ width, height: 900 });
          const bad = await page.evaluate(() =>
            [
              ...document.querySelectorAll<HTMLElement>(
                'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]), select',
              ),
            ]
              .filter((control) => control.getClientRects().length)
              .map((control) => {
                const style = getComputedStyle(control);
                return {
                  name: control.getAttribute("name") ?? control.id,
                  font: style.fontSize,
                  height: control.getBoundingClientRect().height,
                };
              })
              .filter((item) => item.font !== "16px" || item.height < 44),
          );
          assert.deepEqual(bad, [], `${kind} at ${width}`);
        }
      }
    } finally {
      await page.close();
    }
  },
);

domTest(
  "after a verified save, cancelling the next confirm restores the SAVED checkout state, not the page-load or submitted one",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 900 },
    });
    try {
      const markup = await html("components/admin/StoreSettingsForm", {
        settings: { purchasesEnabled: false, revision: 7 },
        paymentReady: true,
        checkoutMode: "stripe-test",
      });
      // The server answers that checkouts are ON (saved elsewhere), whatever was submitted.
      await open(
        page,
        markup,
        ["/src/client/admin.ts", "/src/client/confirm-dialog.ts"],
        () => ({ body: { settings: { purchasesEnabled: true, revision: 8 } } }),
      );
      const toggle = page.getByLabel("Allow new checkouts");
      assert.equal(await toggle.isChecked(), false);
      await page.getByRole("button", { name: "Save store setting" }).click();
      const dialog = page.getByRole("alertdialog", {
        name: "Turn off all new checkouts?",
      });
      await dialog.waitFor();
      await page.getByRole("button", { name: "Turn off checkouts" }).click();
      await page.waitForFunction(
        () =>
          document.querySelector("[data-store-status]")?.textContent?.trim() ===
          "New checkouts allowed",
      );
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLElement>("[data-admin-form]")?.dataset
            .phase === "idle",
      );
      await toggle.uncheck();
      await page.getByRole("button", { name: "Save store setting" }).click();
      await dialog.waitFor();
      await page.getByRole("button", { name: "Keep checkouts on" }).click();
      assert.equal(
        await toggle.isChecked(),
        true,
        "restored to the saved (on) state",
      );
    } finally {
      await page.close();
    }
  },
);
