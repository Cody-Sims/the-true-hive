import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  retiredProductSlugs,
  retiredSlugTarget,
} from "../../src/content/retired-slugs.ts";

const page = readFileSync(
  new URL("../../src/pages/goods/[slug].astro", import.meta.url),
  "utf8",
);

test("every retired slug points at a different slug", () => {
  for (const [from, to] of Object.entries(retiredProductSlugs)) {
    assert.notEqual(from, to);
    assert.ok(to.length > 0);
  }
});

test("a mapped slug resolves to its target and unmapped slugs do not", () => {
  const map = { "old-soap": "new-soap", same: "same" };
  assert.equal(retiredSlugTarget("old-soap", map), "new-soap");
  assert.equal(retiredSlugTarget("same", map), null);
  assert.equal(retiredSlugTarget("unknown", map), null);
  assert.equal(retiredSlugTarget("toString", map), null);
  assert.equal(retiredSlugTarget(undefined, map), null);
});

test("the product page redirects only to an existing target and keeps 404 otherwise", () => {
  assert.match(page, /Astro\.redirect\([\s\S]*Astro\.url\.search[\s\S]*301/);
  assert.match(
    page,
    /getProduct\(config, retiredTarget\)[\s\S]*if \(current\)[\s\S]*Astro\.redirect/,
  );
  assert.match(
    page,
    /if \(!product\) Astro\.response\.status = unavailable \? 503 : 404;/,
  );
});
