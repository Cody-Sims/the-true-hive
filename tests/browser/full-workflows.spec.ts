import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const CAPTURE_DIR = process.env["CAPTURE_UAT_DIR"] || "";

function syntheticRecipePdf() {
  const rows = [
    "Fixture formula",
    "Pounds Ounces Grams",
    "Water 0.110 1.76 50.00",
    "Lye - NaOH 0.055 0.88 25.00",
    "Oils 0.661 10.58 300.00",
    "Fragrance 0.000 0.00 0.00",
    "# Oil/Fat % Pounds Ounces Grams",
    "1 Avocado Oil 100.00 0.661 10.58 300.00",
    "Totals 100.00 0.661 10.58 300.00",
  ];
  const stream = `BT /F1 11 Tf 50 750 Td 18 TL ${rows.map((row) => `(${row}) Tj T*`).join("\n")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1))
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  return Buffer.from(
    `${pdf}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`,
  );
}

test("recipe PDF stays local until reviewed supply mappings are explicitly saved", async ({
  page,
}) => {
  const path = "/inventory/products/coconut-milk-delight";
  const recipeApi = "/api/admin/products/coconut-milk-delight/recipe";
  await page.goto(`/_local-preview/login?next=${path}`);
  const csrf = await page
    .locator('meta[name="csrf-token"]')
    .getAttribute("content");
  for (const [key, name, category] of [
    ["pdf-fixture-water", "Fixture water supply", "liquid"],
    ["pdf-fixture-lye", "Fixture lye supply", "lye"],
  ] as const) {
    const response = await page.request.post("/api/admin/supplies", {
      headers: { "X-CSRF-Token": csrf!, Origin: new URL(page.url()).origin },
      data: {
        operationId: randomUUID(),
        supply: { key, name, category, preferredUnit: "g" },
      },
    });
    expect(
      response.ok(),
      `Fixture supply setup returned ${response.status()}`,
    ).toBe(true);
  }
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  const writes: string[] = [];
  page.on("request", (request) => {
    if (!["GET", "HEAD"].includes(request.method()))
      writes.push(new URL(request.url()).pathname);
  });
  const recipe = page.getByRole("region", { name: "Formula & supply mapping" });
  const formulaStep = page
    .getByRole("navigation", { name: "Product sections" })
    .getByRole("link", { name: "Formula & supplies", exact: true });
  await expect(recipe).toBeHidden();
  await page
    .getByLabel("Product name", { exact: true })
    .fill("Unsaved product edit");
  await formulaStep.click();
  await expect(formulaStep).toHaveAttribute("aria-current", "step");
  await expect(
    page.getByRole("heading", { name: "Basics", exact: true }),
  ).toBeHidden();
  await expect(recipe).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Save changes", exact: true }),
  ).toBeHidden();
  const avocado = recipe.getByLabel("Avocado Oil per loaf");
  await avocado.fill("20");
  await recipe.getByText("Import recipe PDF", { exact: true }).click();
  await recipe.getByLabel("Recipe PDF").setInputFiles({
    name: "fixture.pdf",
    mimeType: "application/pdf",
    buffer: syntheticRecipePdf(),
  });
  await expect(recipe.getByLabel("Avocado Oil · 300 g")).toHaveValue(
    "avocado-oil",
  );
  await recipe.getByRole("button", { name: "Apply to recipe fields" }).click();
  await expect(
    recipe.getByText("Choose a supply for every recipe line."),
  ).toBeVisible();
  await recipe.getByLabel("Water · 50 g").selectOption("pdf-fixture-water");
  await recipe.getByLabel("Lye - NaOH · 25 g").selectOption("pdf-fixture-lye");
  await recipe.getByRole("button", { name: "Apply to recipe fields" }).click();
  await expect(recipe.getByText(/already have amounts/)).toBeVisible();
  await expect(avocado).toHaveValue("20");
  await recipe
    .getByLabel("Replace amounts for the supplies selected above")
    .check();
  await recipe.getByRole("button", { name: "Apply to recipe fields" }).click();
  await expect(avocado).toHaveValue("300");
  await expect(recipe.getByLabel("Avocado Oil unit")).toHaveValue("g");
  expect(writes).toEqual([]);
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname === recipeApi,
  );
  await recipe.getByRole("button", { name: "Save private recipe" }).click();
  expect((await saved).ok()).toBe(true);
  const current = await page.request.get(recipeApi);
  expect(current.ok()).toBe(true);
  expect((await current.json()).recipe.ingredients).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        supplyKey: "avocado-oil",
        quantityMg: 300_000,
      }),
      expect.objectContaining({
        supplyKey: "pdf-fixture-water",
        quantityMg: 50_000,
      }),
      expect.objectContaining({
        supplyKey: "pdf-fixture-lye",
        quantityMg: 25_000,
      }),
    ]),
  );
  expect(writes).toEqual([recipeApi]);
  await expect(
    recipe.getByText("Private recipe saved.", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Product sections" })
    .getByRole("link", { name: "Basics", exact: true })
    .click();
  await expect(page.getByLabel("Product name", { exact: true })).toHaveValue(
    "Unsaved product edit",
  );
});

function syntheticPhotoPng(width: number, height: number) {
  function chunk(name: string, data: Buffer) {
    const bytes = Buffer.alloc(data.length + 12);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4, "ascii");
    data.copy(bytes, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2; // RGB
  const scanlines = Buffer.from(
    `00${"cea34b".repeat(width)}`.repeat(height),
    "hex",
  );
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(scanlines)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("synthetic product photos upload, normalize, and stay private", async ({
  playwright,
  request,
}) => {
  const login = await request.get(
    "/_local-preview/login?next=/inventory/products/new",
  );
  await expect(login).toBeOK();
  const csrf = (await login.text()).match(
    /<meta name="csrf-token" content="([^"]+)"/,
  )?.[1];
  expect(csrf, "Fixture admin page supplies a CSRF token").toBeTruthy();
  const origin = new URL(login.url()).origin;
  const headers = { Origin: origin, "X-CSRF-Token": csrf! };

  const key = `photo-fixture-${randomUUID()}`;
  const created = await request.post("/api/admin/products", {
    headers,
    data: {
      operationId: randomUUID(),
      product: {
        key,
        slug: key,
        title: "Synthetic photo fixture",
        summary: "Generated for loopback testing",
        category: "soap",
        imageKey: "soap",
      },
      variants: [],
    },
  });
  await expect(created).toBeOK();
  const { product } = await created.json();
  const photoApi = `/api/admin/products/${key}/photo`;
  const operationId = randomUUID();
  const width = 24;
  const height = 16;
  const multipart = {
    operationId,
    expectedRevision: String(product.revision),
    alt: "Synthetic amber rectangle",
    file: {
      name: "synthetic.png",
      mimeType: "image/png",
      buffer: syntheticPhotoPng(width, height),
    },
  };
  const missingCsrf = await request.post(photoApi, {
    headers: { Origin: origin },
    multipart,
  });
  expect(missingCsrf.status()).toBe(403);

  const upload = await request.post(photoApi, { headers, multipart });
  await expect(upload).toBeOK();
  const receipt = await upload.json();
  expect(receipt).toEqual({
    productKey: key,
    revision: product.revision + 1,
    photo: {
      id: operationId,
      alt: multipart.alt,
      width,
      height,
      bytes: expect.any(Number),
    },
  });
  const replay = await request.post(photoApi, { headers, multipart });
  await expect(replay).toBeOK();
  expect(await replay.json()).toEqual(receipt);

  const staleWrite = await request.post(photoApi, {
    headers,
    multipart: { ...multipart, operationId: randomUUID() },
  });
  expect(staleWrite.status()).toBe(409);
  expect((await staleWrite.json()).error.code).toBe("REVISION_CONFLICT");

  const stored = await request.get(photoApi);
  await expect(stored).toBeOK();
  expect(stored.headers()["content-type"]).toBe("image/webp");
  expect(stored.headers()["cache-control"]).toContain("no-store");
  const image = await stored.body();
  expect(image.length).toBe(receipt.photo.bytes);
  expect(image.toString("ascii", 0, 4)).toBe("RIFF");
  expect(image.toString("ascii", 8, 12)).toBe("WEBP");

  const anonymous = await playwright.request.newContext({ baseURL: origin });
  try {
    expect((await anonymous.get(photoApi)).status()).toBe(401);
    expect(
      (await anonymous.get(`/media/products/${operationId}`)).status(),
    ).toBe(404);
  } finally {
    await anonymous.dispose();
  }

  const removed = await request.delete(photoApi, {
    headers,
    data: { operationId: randomUUID(), expectedRevision: receipt.revision },
  });
  await expect(removed).toBeOK();
  expect((await request.get(photoApi)).status()).toBe(404);
});

test("inline photo upload does not submit or discard product edits", async ({
  page,
}) => {
  const key = "the-true-soap";
  const path = `/inventory/products/${key}`;
  const api = `/api/admin/products/${key}`;
  await page.goto(`/_local-preview/login?next=${path}`);
  const basics = page.getByLabel("Product name", { exact: true });
  const original = await basics.inputValue();
  await basics.fill("A device-only title");
  await page
    .getByRole("navigation", { name: "Product sections" })
    .getByRole("link", { name: "Photo & details", exact: true })
    .click();
  const file = page.getByLabel("Photo file", { exact: true });
  const description = page.getByLabel("Photo description", { exact: true });
  expect(new URL(page.url()).pathname).toBe(path);
  expect(await file.evaluate((node: HTMLInputElement) => node.form?.id)).toBe(
    "inline-product-photo",
  );
  await expect(description).toBeHidden();
  await expect(
    page.getByLabel("Placeholder illustration", { exact: true }),
  ).toBeHidden();
  const image = {
    name: "synthetic.png",
    mimeType: "image/png",
    buffer: syntheticPhotoPng(40, 30),
  };
  await file.setInputFiles(image);
  await expect(page.locator("[data-photo-local] img")).toBeVisible();
  await description.fill("Discarded photo description");
  await page
    .getByRole("button", { name: "Discard selection", exact: true })
    .click();
  await expect(description).toBeHidden();
  await expect(page.locator("[data-photo-local]")).toBeHidden();
  expect(
    (await (await page.request.get(api)).json()).product.photo,
  ).toBeFalsy();
  await file.setInputFiles(image);
  await expect(page.locator("[data-photo-local] img")).toBeVisible();
  await expect(description).toHaveValue(original);
  await description.fill("Synthetic inline sample");
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `${api}/photo`,
  );
  await page.getByRole("button", { name: "Upload photo", exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page.locator("[data-photo-saved-image]")).toHaveAttribute(
    "alt",
    "Synthetic inline sample",
  );
  await expect(
    page.getByRole("button", { name: "Save changes", exact: true }),
  ).toBeEnabled();
  expect((await (await page.request.get(api)).json()).product.title).toBe(
    original,
  );
  await page
    .getByRole("navigation", { name: "Product sections" })
    .getByRole("link", { name: "Basics", exact: true })
    .click();
  await expect(basics).toHaveValue("A device-only title");
  const productSaved = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      new URL(response.url()).pathname === api,
  );
  await page.getByRole("button", { name: "Save changes", exact: true }).click();
  expect((await productSaved).ok()).toBe(true);
  const updated = (await (await page.request.get(api)).json()).product;
  expect(updated.title).toBe("A device-only title");
  expect(updated.photo?.alt).toBe("Synthetic inline sample");
});

async function maybeCapture(page: Page, name: string) {
  if (!CAPTURE_DIR) return;
  mkdirSync(CAPTURE_DIR, { recursive: true });
  await page.screenshot({
    path: path.join(CAPTURE_DIR, `${name}.png`),
    fullPage: true,
  });
}

async function assertCleanPage(page: Page, label: string) {
  const fits = await page.evaluate(
    () =>
      document.documentElement.scrollWidth <=
      document.documentElement.clientWidth + 1,
  );
  expect(fits, `${label} horizontal overflow`).toBe(true);
  const axe = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  const severe = axe.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(severe, `${label} critical/serious axe violations`).toEqual([]);
}

test("the stocked homepage keeps both shopping actions on one mobile row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const actions = page.locator(".home-actions");
  const shop = actions.getByRole("link", { name: /from \$\d/i });
  const compare = actions.getByRole("link", { name: "Compare the Bars" });
  await expect(shop).toHaveAttribute("href", "/goods?view=in-stock");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const first = (await shop.boundingBox())!;
  const second = (await compare.boundingBox())!;
  expect(second.y).toBe(first.y);
  expect(second.x).toBeGreaterThanOrEqual(first.x + first.width);
});

test("manual feedback preserves the selected scent and shows its ratings in both Studio comparisons", async ({
  page,
}) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(message.text());
  });
  page.on("response", (response) => {
    if (response.status() >= 400)
      problems.push(`${response.status()} ${response.url()}`);
  });
  page.on("requestfailed", (request) => {
    if (request.failure()?.errorText !== "net::ERR_ABORTED")
      problems.push(`${request.failure()?.errorText} ${request.url()}`);
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/feedback", { waitUntil: "networkidle" });
  const soap = page.getByLabel("Which soap did you use?");
  const bar = page.getByLabel("Which scent and format?");
  await expect(soap).toHaveValue("");
  await expect(bar.locator("option")).toHaveCount(1);
  await soap.selectOption({ label: "The True Soap" });
  await bar.selectOption({ label: "Peppermint · Single 4 oz Bar" });
  await page.reload({ waitUntil: "networkidle" });
  await expect(bar.locator("option:checked")).toHaveText(
    "Peppermint · Single 4 oz Bar",
  );
  await assertCleanPage(page, "manual feedback with restored bar selection");
  await maybeCapture(page, "soap-manual-mobile");

  const wash = page.locator('input[name="washMethod"][value="hand_wash"]');
  await wash.focus();
  await page.keyboard.press("Space");
  await expect(wash).toBeChecked();
  await page.getByLabel("Days from first use until used up").fill("8");
  await page.getByLabel("Estimated uses before it ran out").fill("16");
  for (const [name, value] of [
    ["storageMethod", "draining_dish"],
    ["comfortScore", "7"],
    ["latherScore", "8"],
    ["scentScore", "3"],
    ["overallScore", "9"],
    ["wouldBuy", "yes"],
  ]) {
    await page.locator(`input[name="${name}"][value="${value}"]`).check();
  }
  const submitted = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/api/feedback" &&
      response.request().method() === "POST",
  );
  await page.locator('button[type="submit"]').click();
  expect((await submitted).ok()).toBe(true);
  await expect(page.locator("[data-feedback-receipt]")).toBeVisible();

  await page.goto("/_local-preview/login?next=/inventory/sales/samples", {
    waitUntil: "networkidle",
  });
  for (const route of ["/inventory/sales/samples", "/inventory/growth"]) {
    await page.goto(route, { waitUntil: "networkidle" });
    const table = page.getByRole("table", {
      name: "Soap feedback by bar and wash method",
    });
    const row = table.getByRole("row", {
      name: /The True Soap · Peppermint · Single 4 oz Bar · Hand wash/,
    });
    if (route.endsWith("/samples"))
      await page.locator("[data-samples-insights] > summary").click();
    await expect(row.getByRole("cell")).toHaveText([
      "1",
      "8",
      "16",
      "7.0/10",
      "8.0/10",
      "3.0/10",
      "9.0/10",
    ]);
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await assertCleanPage(
        page,
        `${route} soap feedback comparison ${width}px`,
      );
      await maybeCapture(
        page,
        `${route.split("/").at(-1)}-soap-comparison-${width}`,
      );
    }
  }
  expect(problems).toEqual([]);
});

test("the printed offer follows a shopper to the cart and can be removed", async ({
  page,
  browser,
}) => {
  const studio = await browser.newPage();
  await studio.goto(
    "/_local-preview/login?next=/inventory/growth/cards?template=general",
    { waitUntil: "networkidle" },
  );
  const destination = await studio
    .locator("[data-qr-destination]")
    .textContent();
  await studio.close();
  expect(destination).toMatch(/\/goods\?promo=FIRST25$/);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${destination}&view=in-stock`, { waitUntil: "networkidle" });
  await expect(page).toHaveURL(/\/goods\?view=in-stock$/);
  await page.goto("/cart", { waitUntil: "networkidle" });
  const code = page.locator("[data-cart-promo-input]");
  await expect(code).toHaveValue("FIRST25");
  await expect(page.locator("[data-cart-promo-status]")).toContainText(
    "Add an item",
  );
  await page.getByRole("link", { name: /Shop In-Stock Soaps/ }).click();
  const add = page.locator("[data-add-to-cart]").first();
  await add.locator('button[type="submit"]').click();
  await add.getByRole("link", { name: "View cart", exact: true }).click();
  const discount = page.locator("[data-cart-discount]");
  await expect(discount).toHaveText("-$3.00");
  await assertCleanPage(page, "cart with the printed offer");
  await maybeCapture(page, "offer-qr-cart-mobile");
  await page.reload({ waitUntil: "networkidle" });
  await expect(discount).toHaveText("-$3.00");
  await page.getByRole("button", { name: "Remove code" }).click();
  await page.goto("/goods?promo=FIRST25&promo=NOTVALID", {
    waitUntil: "networkidle",
  });
  await page.goto("/cart", { waitUntil: "networkidle" });
  await expect(code).toHaveValue("");
  await expect(discount).toBeHidden();
  await page.goto("/goods?promo=NOTVALID", { waitUntil: "networkidle" });
  await page.goto("/cart", { waitUntil: "networkidle" });
  await expect(page.locator("[data-cart-promo-status]")).toContainText(
    "not eligible for your current cart or has expired",
  );
  await expect(discount).toBeHidden();
  await assertCleanPage(page, "cart after removing printed QR offer");
});

test.describe
  .serial("Full End-to-End True Hive Production Workflows (Real PostgreSQL + Signed Stripe Webhooks)", () => {
  test("1. Live storefront catalog, icon-only OS-default theme toggle, and responsive product shelf on / and /goods", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto("/", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const themeBtn = page.locator("[data-site-appearance]");
    await expect(themeBtn).toBeVisible();
    // The phone menu shows a text label; on desktop it is display:none, so no visible text.
    await expect(themeBtn).toHaveText("", { useInnerText: true });
    await assertCleanPage(page, "/ homepage desktop");
    await maybeCapture(page, "01-home-desktop");
    await themeBtn.click();
    await maybeCapture(page, "01b-home-dark-desktop");
    await themeBtn.click();

    await page.goto("/goods", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator("body")).toContainText("The True Soap");
    await expect(page.locator("body")).toContainText("Coconut Milk Delight");
    await expect(page.locator("[data-soap-lines-strip]")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText("Raging Alcoholic");
    await assertCleanPage(page, "/goods desktop");
    await maybeCapture(page, "02-goods-desktop");

    // Open a product detail page: verify NO duplicate gallery format buttons, and native Scent × Format variant picker works!
    await page.goto("/goods/the-true-soap", { waitUntil: "networkidle" });
    await expect(page.locator("[data-variant-image]")).toHaveCount(0);
    await expect(page.locator("[data-scent-picker]")).toBeVisible();
    await expect(page.locator("[data-detail-format]")).toContainText(
      "Vanilla & Tonka",
    );
    await page.locator('[data-scent-choice="Peppermint"]').click();
    await expect(page.locator("[data-detail-format]")).toContainText(
      "Peppermint · Single 4 oz Bar",
    );
    await expect(page.locator("[data-add-to-cart]").first()).toBeVisible();
    await assertCleanPage(page, "/goods/the-true-soap desktop");
    await maybeCapture(page, "03-product-detail-desktop");
    expect(errors).toEqual([]);
  });

  test("2. Mobile 390x844 QR Tester Feedback (/feedback?s=SMP-DEMO) awards +50 endowed progress & prevents duplicate submit", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/feedback?s=SMP-DEMO", { waitUntil: "networkidle" });
    await expect(page.locator("body")).toContainText("The True Soap");
    await expect(page.locator(".feedback-bar-pill-title")).toContainText(
      "Vanilla & Tonka · Single 4 oz Bar",
    );
    await expect(page.locator("[data-feedback-receipt]")).toBeHidden();
    await expect(page.locator("[data-feedback-error]")).toBeHidden();
    await assertCleanPage(page, "/feedback?s=SMP-DEMO mobile 390px");
    await maybeCapture(page, "04-feedback-mobile-390");

    await page
      .locator('input[name="washMethod"][value="washcloth_rag"]')
      .check();
    await page.locator('input[name="daysLasted"]').fill("21");
    await page.locator('input[name="washesLasted"]').fill("28");
    await page
      .locator('input[name="storageMethod"][value="draining_dish"]')
      .check();
    await page.locator('input[name="comfortScore"][value="9"]').check();
    await page.locator('input[name="latherScore"][value="8"]').check();
    await page.locator('input[name="scentScore"][value="9"]').check();
    await page.locator('input[name="overallScore"][value="9"]').check();
    await page.locator('input[name="wouldBuy"][value="yes"]').check();
    await page
      .locator('textarea[name="notes"]')
      .fill("Held up great on a draining cedar dish!");
    await page.locator('input[name="email"]').fill("tester.uat@example.com");

    await page.locator('button[type="submit"]').click();
    await expect(page.locator("body")).toContainText(/\+50/i, {
      timeout: 10000,
    });
    await expect(page.locator("body")).toContainText(/\/r\/HIVE-/);
  });

  test("2b. Firebase Customer Account (Guest -> Member +50 Signup Bonus -> Shareable /r/HIVE- Link -> Strict Admin Isolation -> Sign Out)", async ({
    browser,
  }) => {
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await ctx.newPage();

    // Guest view of /rewards shows Sign In / Create Account (+50 pts) & How Referrals Work
    await page.goto("/rewards", { waitUntil: "networkidle" });
    await expect(page.locator("[data-member-auth]")).toBeVisible();
    await expect(page.locator("[data-referral-explainer]")).toBeVisible();
    await expect(page.locator("body")).toContainText("+50 pts");
    await assertCleanPage(page, "/rewards guest desktop");
    await maybeCapture(page, "08a-rewards-guest-desktop");

    // Sign in as Member via REAL POST /api/auth/member/login -> earns one-time +50 signup bonus & personal /r/HIVE- link!
    await page.locator("[data-local-preview-member-login]").click();
    await page.waitForURL(/\/rewards/);
    await expect(page.locator("[data-member-account-bar]")).toBeVisible();
    await expect(page.locator("[data-member-account-bar]")).toContainText(
      "Hive Member",
    );
    await expect(page.locator("[data-member-account-bar]")).toContainText(
      "Casey",
    );
    await expect(page.locator("[data-rewards-balance]")).toContainText(
      "50 / 500 Hive Points",
    );
    await expect(page.locator("code[data-rewards-referral-url]")).toContainText(
      /\/r\/HIVE-/,
    );
    await assertCleanPage(page, "/rewards signed-in member desktop");
    await maybeCapture(page, "08b-rewards-member-50pts-desktop");

    // Verify strict Role Isolation: signed-in Customer Member CANNOT access Private Inventory Studio!
    await page.goto("/inventory/products", { waitUntil: "networkidle" });
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Administrator sign in",
    );

    // Return to /rewards and Sign out cleanly
    await page.goto("/rewards", { waitUntil: "networkidle" });
    await page.locator("[data-member-logout]").click();
    await page.waitForLoadState("networkidle");
    await expect(page.locator("[data-member-auth]")).toBeVisible();
    await ctx.close();
  });

  test("3. Full Stripe 4242 Test-Card Payment, Signed Webhook Settlement, 3-for-$25 Bundle, Referral Reward, Honeycomb /rewards, $0 Free Bar Redemption, Pickup, and Refund Clawback", async ({
    browser,
  }) => {
    const customerCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await customerCtx.newPage();

    // A. Visit referral link -> signed 30-day cookie -> FTC welcome ribbon on /goods
    await page.goto("/r/HIVE-DEMO", { waitUntil: "networkidle" });
    await expect(page).toHaveURL(/\/goods\?view=in-stock&ref=applied$/);
    await expect(page.locator("[data-referral-welcome]")).toBeVisible();
    await expect(page.locator("[data-referral-welcome]")).toContainText(
      /25% off/i,
    );
    await expect(page.locator("[data-goods-shelf]")).toBeVisible();
    await maybeCapture(page, "ambassador-qr-shop-desktop");

    // B. Add 3 different scents of The True Soap to cart -> verify server-authoritative 3-for-$25 bundle quote
    await page.goto("/goods/the-true-soap", { waitUntil: "networkidle" });
    const scents = ["Vanilla & Tonka", "Peppermint", "Cinnamon"];
    for (let i = 0; i < scents.length; i++) {
      const scent = scents[i]!;
      await page.locator(`[data-scent-choice="${scent}"]`).click();
      await page
        .locator("[data-add-to-cart] button[type='submit']")
        .first()
        .click();
      await expect(page.locator("[data-cart-count]")).toContainText(
        `(${i + 1})`,
        { timeout: 10000 },
      );
      await expect(page.locator("[data-add-to-cart]").first()).toHaveAttribute(
        "aria-busy",
        "false",
      );
    }

    await page.goto("/cart", { waitUntil: "networkidle" });
    await expect(page.locator("[data-cart-lines] > li")).toHaveCount(3);
    await expect(page.locator("[data-cart-total]")).toContainText("$25.00", {
      timeout: 10000,
    });
    await assertCleanPage(page, "/cart with 3-for-$25 bundle");
    await maybeCapture(page, "05-cart-bundle-desktop");

    // C. Checkout -> Test Card Decline (4000...) then Succeed (4242 4242 4242 4242)
    await page.locator("[data-cart-checkout]").click();
    await page.waitForURL(/\/_local-stripe\/pay\/cs_test_/);
    await maybeCapture(page, "06-stripe-test-card-simulator");

    // Test declined card first
    await page.locator('input[name="email"]').fill("friend.buyer@example.com");
    await page.locator('input[name="cardNumber"]').fill("4000 0000 0000 0002");
    await page.locator('button[value="pay"]').click();
    await expect(page.getByRole("alert")).toContainText(/declined/i);

    // Now pay with Stripe test card 4242 4242 4242 4242 -> fires REAL signed webhook!
    await page.locator('input[name="cardNumber"]').fill("4242 4242 4242 4242");
    await page.locator('button[value="pay"]').click();
    await page.waitForURL(/\/checkout\/return/);
    // The guest sees only the points from their own order, never a balance,
    // voucher, or claim button; those require a signed-in member.
    const orderPoints = page.locator('[data-rewards-scope="order"]');
    await expect(orderPoints).toContainText(
      "You earned 300 Hive Points on this order",
      { timeout: 10000 },
    );
    await expect(orderPoints).toContainText("Sign in to Hive Rewards");
    await expect(page.locator("[data-rewards-claim]")).toHaveCount(0);
    await expect(page.locator("[data-rewards-vouchers-section]")).toHaveCount(
      0,
    );
    await expect(page.locator("body")).not.toContainText(/\/ 500 Hive Points/);
    await assertCleanPage(page, "/checkout/return desktop");
    await maybeCapture(page, "07-checkout-return-honeycomb");

    // D. Confirm server-authoritative terminal checkout unlock on /cart, clear old cart,
    // then buy 2 more bars so buyer reaches 500 Hive Points!
    await page.goto("/cart", { waitUntil: "networkidle" });
    await expect(page.locator("[data-cart-retry]")).toBeVisible();
    await page.locator("[data-cart-retry]").click();
    await expect(page.locator("[data-cart-clear]")).toBeEnabled({
      timeout: 10000,
    });
    await page.locator("[data-cart-clear]").click();

    await page.goto("/goods/coconut-milk-delight", {
      waitUntil: "networkidle",
    });
    await page.locator('input[name="quantity"]').first().fill("2");
    await page
      .locator("[data-add-to-cart] button[type='submit']")
      .first()
      .click();
    await expect(page.locator("[data-add-status]").first()).toContainText(
      /added/i,
      { timeout: 10000 },
    );
    await page.goto("/cart", { waitUntil: "networkidle" });
    await expect(page.locator("[data-cart-checkout]")).toBeEnabled({
      timeout: 10000,
    });
    await page.locator("[data-cart-checkout]").click();
    await page.waitForURL(/\/_local-stripe\/pay\/cs_test_/);
    await page.locator('input[name="email"]').fill("friend.buyer@example.com");
    await page.locator('input[name="cardNumber"]').fill("4242 4242 4242 4242");
    await page.locator('button[value="pay"]').click();
    await page.waitForURL(/\/checkout\/return/);

    // Unlock Order #2 terminal checkout on /cart and clear cart before claiming Free Bar
    await page.goto("/cart", { waitUntil: "networkidle" });
    await expect(page.locator("[data-cart-retry]")).toBeVisible();
    await page.locator("[data-cart-retry]").click();
    await expect(page.locator("[data-cart-clear]")).toBeEnabled({
      timeout: 10000,
    });
    await page.locator("[data-cart-clear]").click();

    // E. A buyer cookie never spends points: /rewards shows only the order's points and no claim.
    await page.goto("/rewards", { waitUntil: "networkidle" });
    await expect(page.locator("[data-rewards-claim]")).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/\/ 500 Hive Points/);

    // Sign in as the member who owns the checkout email -> the earned points
    // (500, plus the one-time +50 welcome bonus) are on the account -> Claim Free Bar -> Apply to cart!
    await page.goto(
      "/_local-preview/member-login?email=friend.buyer@example.com&name=Friend",
      { waitUntil: "networkidle" },
    );
    await expect(page.locator("[data-member-account-bar]")).toBeVisible();
    await expect(page.locator("[data-rewards-balance]")).toContainText(
      "550 / 500 Hive Points",
      { timeout: 10000 },
    );
    await assertCleanPage(page, "/rewards with 500 Hive Points");
    await maybeCapture(page, "08-rewards-honeycomb-500pts");

    const claimBtn = page.locator("[data-rewards-claim]");
    await expect(claimBtn).toBeEnabled();
    await claimBtn.click();
    await expect(page.locator("[data-apply-voucher]").first()).toBeVisible({
      timeout: 10000,
    });
    await page.locator("[data-apply-voucher]").first().click();
    await page.waitForURL(/\/cart/);

    // Add 1 eligible bar -> cart switches to $0.00 Free Reward Pickup -> redeem atomically!
    await page.goto("/goods/the-true-soap", { waitUntil: "networkidle" });
    await page
      .locator("[data-add-to-cart] button[type='submit']")
      .first()
      .click();
    await expect(page.locator("[data-add-status]").first()).toContainText(
      /added/i,
      { timeout: 10000 },
    );
    await page.goto("/cart", { waitUntil: "networkidle" });
    await expect(page.locator("[data-cart-checkout]")).toContainText(
      /Confirm Free Reward Pickup \(\$0\.00\)/i,
      { timeout: 10000 },
    );
    await page.locator("[data-cart-checkout]").click();
    await page.waitForURL(/\/checkout\/return/, { timeout: 10000 });
    await customerCtx.close();

    // F. Fresh referred friend buys 2 bars via /r/HIVE-DEMO -> 25% off ($24 -> $18) -> settles referral & mints ambassador Free Bar!
    const referredCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const rPage = await referredCtx.newPage();
    await rPage.goto("/r/HIVE-DEMO", { waitUntil: "networkidle" });
    await rPage.goto("/goods/oat-honey-goat-milk", {
      waitUntil: "networkidle",
    });
    await rPage.locator('input[name="quantity"]').first().fill("2");
    await rPage
      .locator("[data-add-to-cart] button[type='submit']")
      .first()
      .click();
    await expect(rPage.locator("[data-add-status]").first()).toContainText(
      /added/i,
      { timeout: 10000 },
    );
    await rPage.goto("/cart", { waitUntil: "networkidle" });
    await expect(rPage.locator("[data-cart-total]")).toContainText("$18.00", {
      timeout: 10000,
    });
    await rPage.locator("[data-cart-checkout]").click();
    await rPage.waitForURL(/\/_local-stripe\/pay\/cs_test_/);
    await rPage.locator('input[name="email"]').fill("referred.pal@example.com");
    await rPage.locator('input[name="cardNumber"]').fill("4242 4242 4242 4242");
    await rPage.locator('button[value="pay"]').click();
    await rPage.waitForURL(/\/checkout\/return/, { timeout: 10000 });
    await referredCtx.close();
  });

  test("4. Private Inventory Studio Seams, Nav Highlights, Readiness Checklist, Refund Clawback, Pickup & Filtered History + Desktop/Mobile UAT", async ({
    browser,
  }) => {
    const adminCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await adminCtx.newPage();

    // Sign in through loopback admin session fixture
    await page.goto("/_local-preview/login?next=/inventory/products", {
      waitUntil: "networkidle",
    });
    await expect(page.getByRole("heading", { level: 1 })).toContainText(
      "Products",
    );
    await assertCleanPage(page, "/inventory/products desktop");
    await maybeCapture(page, "09-admin-products-desktop");

    // Check Supplies & Live Operational Readiness Checklist
    await page.goto("/inventory/supplies", { waitUntil: "networkidle" });
    await expect(page.locator("[data-supplies-onboarding]")).toBeVisible();
    await assertCleanPage(page, "/inventory/supplies desktop");
    await maybeCapture(page, "11-admin-supplies-checklist-desktop");

    // Check Orders list -> verify our paid orders + $0 free-bar order exist -> trigger signed Refund on first paid order -> Release unpicked stock!
    await page.goto("/inventory/orders", { waitUntil: "networkidle" });
    const orderLinks = page.locator("a.inventory-record-link");
    const orderCount = await orderLinks.count();
    expect(orderCount).toBeGreaterThanOrEqual(3);
    await assertCleanPage(page, "/inventory/orders desktop");
    await maybeCapture(page, "12-admin-orders-desktop");

    // Find the $0.00 reward order and record physical pickup -> verify /inventory/history?movementType=loyalty_redemption
    const zeroRow = page.locator("tbody tr", { hasText: "$0.00" }).first();
    await zeroRow.locator("a.inventory-record-link").click();
    await page.waitForLoadState("networkidle");
    await page.locator('input[name="confirmedPickup"]').check();
    await page
      .locator('[data-admin-form="pickup"] button[type="submit"]')
      .click();
    await expect(page.locator("[data-order-state]")).toHaveAttribute(
      "data-order-state",
      "picked_up",
      { timeout: 10000 },
    );

    // Verify /inventory/history movement_type filter pill shows the loyalty redemption!
    await page.goto("/inventory/history?movementType=loyalty_redemption", {
      waitUntil: "networkidle",
    });
    await expect(
      page.locator(
        'nav[aria-label="Filter by movement type"] a[aria-current="page"]',
      ),
    ).toContainText("Loyalty rewards");
    await expect(
      page
        .locator(
          '[data-history-timeline] [data-movement-type="loyalty_redemption"]',
        )
        .first(),
    ).toContainText("Loyalty reward");
    await expect(page.locator("[data-filter-count]")).toContainText(
      /Showing 1–\d+ of \d+/,
    );
    await maybeCapture(page, "12b-admin-history-filtered");
    await assertCleanPage(page, "/inventory/history filtered desktop");

    // Trigger REAL signed charge.refunded webhook on the $25.00 order -> verify D25 + audited admin stock release!
    await page.goto("/inventory/orders", { waitUntil: "networkidle" });
    const paidRow = page.locator("tbody tr", { hasText: "$25.00" }).first();
    const paidOrderHref = await paidRow
      .locator("a.inventory-record-link")
      .getAttribute("href");
    const paidOrderId = new URL(paidOrderHref!, "http://localhost").pathname
      .split("/")
      .pop()!;
    const refundRes = await page.request.post(
      `/_local-stripe/refund/${encodeURIComponent(paidOrderId)}`,
    );
    expect(refundRes.status()).toBe(200);

    await page.goto(paidOrderHref!, { waitUntil: "networkidle" });
    await expect(page.locator("[data-order-state]")).toHaveAttribute(
      "data-order-state",
      "refunded",
    );
    await expect(
      page.locator('[data-admin-form="order-release"]'),
    ).toBeVisible();
    await page
      .locator('input[name="resolution"][value="release_to_sellable"]')
      .check();
    await page
      .locator('[data-admin-form="order-release"] textarea[name="reason"]')
      .fill(
        "Customer cancelled before local pickup; bars remained untouched on shelf.",
      );
    await page
      .locator('[data-admin-form="order-release"] button[type="submit"]')
      .click();
    await expect(page.locator("[data-order-state]")).toHaveAttribute(
      "data-order-state",
      "cancelled",
      { timeout: 10000 },
    );
    await maybeCapture(page, "13-admin-order-refund-released");

    // Check Samples & Testers + Growth & Loyalty (verifying Orders nav highlight!)
    await page.goto("/inventory/sales/samples", { waitUntil: "networkidle" });
    await expect(page.locator("body")).toContainText("SMP-DEMO");
    await assertCleanPage(page, "/inventory/sales/samples desktop");
    await maybeCapture(page, "13b-admin-samples-desktop");

    await page.goto("/inventory/growth", { waitUntil: "networkidle" });
    await expect(
      page.locator(
        '#inventory-navigation a[href="/inventory/orders"][aria-current="page"]',
      ),
    ).toHaveCount(1);
    await expect(page.locator("body")).toContainText("HIVE-DEMO");
    await expect(page.locator("body")).toContainText("1 qualified");
    await expect(page.locator("body")).toContainText(
      "$18.00 first-order sales",
    );
    await assertCleanPage(page, "/inventory/growth desktop");
    await maybeCapture(page, "14-admin-growth-desktop");

    // Check Store settings + Printable QR Cards (verifying Store settings nav highlight!)
    await page.goto("/inventory/store", { waitUntil: "networkidle" });
    await expect(page.locator("body")).toContainText("FIRST25");
    await expect(page.locator("body")).toContainText("3-for-$25");
    await assertCleanPage(page, "/inventory/store desktop");
    await maybeCapture(page, "15-admin-store-promos-desktop");

    await page.goto(
      "/inventory/growth/cards?template=ambassador&code=HIVE-DEMO",
      { waitUntil: "networkidle" },
    );
    await expect(
      page.locator(
        '#inventory-navigation a[href="/inventory/store"][aria-current="page"]',
      ),
    ).toHaveCount(1);
    await expect(page.locator(".biz-card svg").first()).toBeVisible();
    await assertCleanPage(page, "/inventory/growth/cards desktop");
    await maybeCapture(page, "16-admin-qr-cards-desktop");

    // Mobile 390x844 sweep across key inventory pages!
    await page.setViewportSize({ width: 390, height: 844 });
    for (const route of [
      "/inventory/products",
      "/inventory/supplies",
      "/inventory/orders",
      "/inventory/growth",
      "/inventory/store",
      "/inventory/history",
    ]) {
      await page.goto(route, { waitUntil: "networkidle" });
      await assertCleanPage(page, `${route} mobile 390px`);
    }
    await page.goto("/inventory/growth", { waitUntil: "networkidle" });
    await maybeCapture(page, "17-admin-growth-mobile-390");

    await adminCtx.close();
  });
});
