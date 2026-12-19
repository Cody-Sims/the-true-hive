import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("cart shows one availability message per line and a specific refresh result", async () => {
  const client = await read("src/client/cart.ts");
  assert.match(client, /text\("p", stockLabel\(line\.variant\)\)/);
  assert.match(client, /line\.variant && !line\.issue/);
  assert.doesNotMatch(client, /Your cart is up to date/);
  assert.match(client, /attention before checkout/);
});

test("cart uses a stepper and hides summary actions when empty", async () => {
  const client = await read("src/client/cart.ts");
  const page = await read("src/pages/cart.astro");
  assert.match(client, /cart-stepper/);
  assert.doesNotMatch(client, /Update quantity/);
  assert.match(client, /cartEmptyState/);
  assert.match(page, /data-cart-empty-state="true"\] \[data-cart-clear\]/);
});

test("disabled checkout explains why and offers call and email", async () => {
  const page = await read("src/pages/cart.astro");
  assert.doesNotMatch(page, />\s*Checkout unavailable\s*</);
  assert.match(page, /Online checkout isn't open here/);
  assert.match(page, /serviceContact\.phoneHref/);
  assert.match(page, /mailto:\$\{INQUIRY_EMAIL\}/);
});

test("cart offers a stalled-load retry", async () => {
  const page = await read("src/pages/cart.astro");
  assert.match(page, /data-cart-stalled/);
});
