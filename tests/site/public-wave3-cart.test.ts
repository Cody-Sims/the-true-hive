import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("missing product page suggests active catalog products and keeps 404", async () => {
  const page = await read("src/pages/goods/[slug].astro");
  assert.match(page, /Astro\.response\.status = unavailable \? 503 : 404/);
  assert.match(page, /aria-label="Popular products"/);
  assert.match(page, /entry\.kind === "active"/);
});

test("empty cart de-emphasizes but keeps summary, actions and pickup column", async () => {
  const page = await read("src/pages/cart.astro");
  assert.match(page, /data-cart-empty-state="true"\] \.cart-summary/);
  assert.match(page, /data-cart-pickup-column/);
  assert.match(page, /class="button" data-cart-clear/);
  assert.match(page, /cart-rewards-link/);
});
