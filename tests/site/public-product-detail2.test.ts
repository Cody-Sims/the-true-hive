import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

test("breadcrumb keeps the Store label the browser specs rely on", () => {
  const source = read("src/pages/goods/[slug].astro");
  assert.match(source, /href="\/goods">\s*Store\s*<\/a>/);
});

test("concept products explain how to ask or call instead of a dead end", () => {
  const source = read("src/pages/goods/[slug].astro");
  assert.match(source, /product\.kind === "concept"[\s\S]*data-concept-help/);
  assert.match(source, /mailto:\$\{INQUIRY_EMAIL\}/);
  assert.match(source, /serviceContact\.phoneHref/);
});

test("specs render as a compact list and scent pills meet the 44px target", () => {
  assert.match(read("src/pages/goods/[slug].astro"), /class="spec-list"/);
  assert.match(
    read("src/components/AddToCart.astro"),
    /\.scent-pill \{[^}]*min-height: 2\.75rem/,
  );
});
