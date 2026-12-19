import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(path, "utf8");

test("404 and missing-product pages offer a GET search to /goods", () => {
  for (const file of ["src/pages/404.astro", "src/pages/goods/[slug].astro"]) {
    const source = read(file);
    assert.match(source, /action="\/goods"/);
    assert.match(source, /method="get"/);
    assert.match(source, /name="q"/);
  }
});

test("phone top strips are single-line short copy and keep required copy", () => {
  const layout = read("src/layouts/SiteLayout.astro");
  assert.match(layout, /class="top-strips"/);
  assert.match(layout, /Local Pickup Only/);
  assert.match(layout, /ariaLabel: "Shopping information"/);
  assert.match(layout, /class="strip-short" aria-hidden="true"/);
  assert.match(
    read("src/styles/golden.css"),
    /@media \(max-width: 40rem\) \{[^@]*\.opening-note \.wrap,[^@]*flex-wrap: nowrap/,
  );
  assert.match(
    read("src/styles/site.css"),
    /\.top-strips\s*\{\s*display: contents/,
  );
});

test("golden wrap uses the shared gutter", () => {
  assert.match(read("src/styles/golden.css"), /100% - var\(--gutter/);
});
