import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const page = (path: string) =>
  readFile(
    new URL(`../../src/pages/inventory/${path}`, import.meta.url),
    "utf8",
  );

test("product pages carry crumbs that return to Products", async () => {
  for (const path of [
    "products/new.astro",
    "products/[key].astro",
    "products/[key]/labels.astro",
    "products/[key]/photo.astro",
  ]) {
    const source = await page(path);
    assert.match(source, /crumbs=\{\[/, path);
    assert.match(
      source,
      /label: "Products", href: "\/inventory\/products"/,
      path,
    );
  }
});

test("labels and photo crumbs name the product and link back to its editor", async () => {
  for (const path of [
    "products/[key]/labels.astro",
    "products/[key]/photo.astro",
  ]) {
    const source = await page(path);
    assert.match(
      source,
      /label: product\.title,\s*href: `\/inventory\/products\/\$\{encodeURIComponent\(product\.key\)\}`/,
      path,
    );
  }
});

test("an invalid location filter names the rejected value", async () => {
  const source = await page("products/index.astro");
  assert.match(source, /is not a listed inventory location/);
  assert.match(source, /query\.locationKey/);
});
