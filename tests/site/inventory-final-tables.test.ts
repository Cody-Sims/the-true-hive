import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("samples and growth tables all use the DataTable kit with a caption", async () => {
  const samples = await read("src/pages/inventory/sales/samples.astro");
  const growth = await read("src/pages/inventory/growth/index.astro");
  const comparison = await read(
    "src/components/admin/SoapComparisonTable.astro",
  );
  assert.equal(samples.match(/<SoapComparisonTable\b/g)?.length, 1);
  assert.equal(growth.match(/<SoapComparisonTable\b/g)?.length, 1);
  for (const [source, count] of [
    [samples, 4],
    [growth, 3],
    [comparison, 1],
  ] as const) {
    assert.doesNotMatch(source, /<table\b/);
    assert.equal(source.match(/<DataTable\b/g)?.length, count);
    assert.equal(source.match(/<\/DataTable>/g)?.length, count);
    assert.equal(source.match(/\bcaption=/g)?.length, count);
    assert.doesNotMatch(source, /tabindex="0"/);
  }
});

test("the distributions table keeps its hidden toggle and client hook on the scroller", async () => {
  const samples = await read("src/pages/inventory/sales/samples.astro");
  assert.match(
    samples,
    /caption="Recent sample distributions"[\s\S]*?hidden=\{workspace\.distributions\.length === 0\}[\s\S]*?"data-distributions-table-wrap": true/,
  );
  const client = await read("src/client/samples-admin.ts");
  assert.match(client, /\[data-distributions-table-wrap\]/);
});

test("table CSS leaves phone stacking to the kit and keeps one scroller rule", async () => {
  const sales = await read("src/styles/inventory-sales.css");
  const growth = await read("src/styles/growth-analytics.css");
  assert.doesNotMatch(sales, /samples-table-wrap/);
  assert.doesNotMatch(growth, /[^-]table-scroll/);
  assert.match(sales, /\.inventory-table\.samples-data-table/);
  assert.match(growth, /\.inventory-table\.growth-data-table/);
  assert.doesNotMatch(
    sales,
    /\.samples-data-table\s*,?\s*\n?\s*\.samples-data-table tbody\s*\{\s*display: grid/,
  );
});
