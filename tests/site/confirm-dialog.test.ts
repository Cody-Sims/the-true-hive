import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import type { Browser, Page } from "@playwright/test";

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";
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

async function open(page: Page, body: string) {
  page.setDefaultTimeout(5000);
  const css = (
    await Promise.all(
      [
        "inventory-tokens.css",
        "inventory-primitives.css",
        "confirm-dialog.css",
      ].map((file) => readFile(new URL(`src/styles/${file}`, root), "utf8")),
    )
  ).join("\n");
  await page.route(`${origin}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith(".ts"))
      return route.fulfill({
        contentType: "text/javascript",
        body: stripTypeScriptTypes(
          await readFile(new URL(path.slice(1), root), "utf8"),
          { mode: "transform" },
        ),
      });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}<script type="module">import "/src/client/confirm-dialog.ts";window.fixtureReady=true;</script></body></html>`,
    });
  });
  await page.goto(`${origin}/fixture`);
  await page.waitForFunction(
    () => (window as Window & { fixtureReady?: boolean }).fixtureReady,
  );
}

const FIXTURE = `
<button id="act" type="button" data-confirm="Customers will not be able to check out." data-confirm-title="Pause checkout?" data-confirm-label="Pause checkout" data-confirm-tone="danger">Pause</button>
<form id="store" data-confirm="Stop all new checkouts?" data-confirm-when-unchecked="enabled">
  <label><input type="checkbox" name="enabled" checked /> Allow</label>
  <button id="save" type="submit">Save</button>
</form>
<p id="log"></p>
<script>
  window.clicks = 0; window.submits = 0;
  document.getElementById("act").addEventListener("click", () => { window.clicks += 1; });
  document.getElementById("store").addEventListener("submit", (e) => { e.preventDefault(); window.submits += 1; });
</script>`;

const count = (page: Page, key: "clicks" | "submits") =>
  page.evaluate(
    (name) => (window as never as Record<string, number>)[name],
    key,
  );

domTest(
  "button confirm: dialog names the action, defaults to Cancel, Escape and Cancel do nothing, focus returns",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 800 },
    });
    try {
      await open(page, FIXTURE);
      const trigger = page.locator("#act");
      await trigger.click();
      const dialog = page.getByRole("alertdialog", { name: "Pause checkout?" });
      await dialog.waitFor();
      assert.match(
        (await dialog.getAttribute("aria-describedby")) ?? "",
        /confirm-dialog-body/,
      );
      assert.match(await dialog.innerText(), /will not be able to check out/);
      assert.equal(await count(page, "clicks"), 0);
      assert.equal(
        await page.evaluate(() =>
          document.activeElement?.hasAttribute("data-confirm-cancel"),
        ),
        true,
      );
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await count(page, "clicks"), 0);
      assert.equal(
        await page.evaluate(() => document.activeElement?.id),
        "act",
      );
      await trigger.click();
      await page.getByRole("button", { name: "Cancel" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await count(page, "clicks"), 0);
      await trigger.click();
      await page.getByRole("button", { name: "Pause checkout" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await count(page, "clicks"), 1);
      assert.equal(
        await page.evaluate(() => document.activeElement?.id),
        "act",
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "form confirm only asks when the named checkbox is unchecked and submits after approval",
  async () => {
    const page = await browser.newPage({
      viewport: { width: 390, height: 800 },
    });
    try {
      await open(page, FIXTURE);
      await page.locator("#save").click();
      assert.equal(await page.locator("dialog[open]").count(), 0);
      assert.equal(await count(page, "submits"), 1);

      await page.getByLabel("Allow").uncheck();
      await page.locator("#save").click();
      const dialog = page.getByRole("dialog", { name: "Are you sure?" });
      await dialog.waitFor();
      assert.equal(
        await page.evaluate(() =>
          document.activeElement?.hasAttribute("data-confirm-cancel"),
        ),
        true,
        "non-danger confirms also start on the safe action",
      );
      assert.equal(await count(page, "submits"), 1);
      await page.getByRole("button", { name: "Cancel" }).click();
      assert.equal(await count(page, "submits"), 1);

      await page.locator("#save").click();
      await dialog.waitFor();
      await page.getByRole("button", { name: "Confirm" }).click();
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await count(page, "submits"), 2);
    } finally {
      await page.close();
    }
  },
);
