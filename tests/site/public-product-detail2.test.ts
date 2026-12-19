import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("breadcrumb says Shop like the main navigation", () => {
  const source = read("src/pages/goods/[slug].astro");
  assert.match(source, /href="\/goods">\s*Shop\s*<\/a>/);
  assert.doesNotMatch(source, />\s*Store\s*<\/a>/);
});

test("concept products explain how to ask or call instead of a dead end", () => {
  const source = read("src/pages/goods/[slug].astro");
  assert.match(source, /product\.kind === "concept"[\s\S]*data-concept-help/);
  assert.match(source, /href="\/contact"/);
  assert.match(source, /serviceContact\.phoneHref/);
});

test("specs render as a compact list and scent pills meet the 44px target", () => {
  assert.match(read("src/pages/goods/[slug].astro"), /class="spec-list"/);
  assert.match(
    read("src/components/AddToCart.astro"),
    /\.scent-pill \{[^}]*min-height: 2\.75rem/,
  );
});
