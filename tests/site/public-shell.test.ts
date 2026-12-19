import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string) =>
  readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const layout = read("src/layouts/SiteLayout.astro");
const site = read("src/styles/site.css");

test("footer product links derive from the catalog", () => {
  assert.doesNotMatch(layout, /\/goods\/(coconut-milk-delight|the-true-soap)/);
  assert.match(layout, /footerProducts\.map/);
});

test("footer has no duplicate contact link and a slim cart variant", () => {
  assert.doesNotMatch(layout, /Contact us/);
  assert.match(layout, /slimFooter/);
});

test("global focus ring, reduced motion and font floor", () => {
  assert.match(site, /:focus-visible/);
  assert.match(site, /prefers-reduced-motion: reduce[\s\S]*animation-duration/);
  const tiny = [...site.matchAll(/font-size:\s*(0?\.\d+)rem/g)].filter(
    (m) => Number(m[1]) < 0.75,
  );
  assert.deepEqual(tiny, []);
});

test("home hero keeps copy before imagery on phones", () => {
  assert.doesNotMatch(read("src/pages/index.astro"), /order:\s*-1/);
});
