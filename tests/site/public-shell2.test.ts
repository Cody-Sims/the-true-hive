import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const layout = readFileSync("src/layouts/SiteLayout.astro", "utf8");
const css = readFileSync("src/styles/site.css", "utf8");

test("site layout emits LocalBusiness data and a phone Call action from config only", () => {
  assert.match(layout, /"@type": "Organization"/);
  assert.match(layout, /additionalType: "https:\/\/schema.org\/LocalBusiness"/);
  assert.match(
    layout,
    /class="header-call" href=\{config\.contact\.phoneHref\}/,
  );
  assert.doesNotMatch(layout, /server\/(catalog|db)/);
});

test("main navigation is only hidden once the menu script has enhanced it", () => {
  const golden = readFileSync("src/styles/golden.css", "utf8");
  assert.match(
    golden,
    /\[data-nav-enhanced\] \.site-header-panel \{\s*display: none/,
  );
  assert.doesNotMatch(
    golden,
    /\.golden-shell \.site-header-panel \{[^}]*display: none/,
  );
});

test("breadcrumb links keep a 44px hit area", () => {
  assert.match(css, /\.breadcrumbs a \{[^}]*min-height: 2\.75rem/);
});
