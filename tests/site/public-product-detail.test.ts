import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("buy box shows pickup note, one availability line and a cart link", () => {
  const source = read("src/components/AddToCart.astro");
  assert.match(source, /data-pickup-note/);
  assert.match(source, /href="\/cart#pickup"/);
  assert.match(source, /data-buy-availability/);
  assert.match(source, /<legend>Choose format<\/legend>/);
  assert.match(source, /"unverified"/);
  assert.match(source, /class="add-feedback-link" href="\/cart"/);
});

test("phone layout puts the buy box before the gallery", () => {
  const source = read("src/pages/goods/[slug].astro");
  assert.match(source, /\.detail-copy \{\s*order: -1;/);
});
