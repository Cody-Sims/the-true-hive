import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("public feedback.css carries no inventory samples/sales rules", async () => {
  const css = await read("src/styles/feedback.css");
  assert.doesNotMatch(css, /\.samples-|\.stand-sale|growth-/);
});

test("only the public feedback page imports feedback.css", async () => {
  assert.match(await read("src/pages/feedback.astro"), /styles\/feedback\.css/);
  for (const f of [
    "src/pages/inventory/sales/index.astro",
    "src/pages/inventory/sales/samples.astro",
  ]) {
    assert.doesNotMatch(await read(f), /feedback\.css/);
  }
});
