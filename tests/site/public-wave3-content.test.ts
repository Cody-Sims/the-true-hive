import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) =>
  readFile(new URL(`../../${path}`, import.meta.url), "utf8");

test("services hero uses the shared PageIntro compact variant", async () => {
  const page = await read("src/pages/services.astro");
  assert.match(page, /<PageIntro\s+variant="compact"/);
  assert.doesNotMatch(page, /services-heading/);
  assert.match(page, /href=\{contact\.phoneHref\}/);
});

test("contact safety note uses the shared NoticePanel safety variant", async () => {
  const section = await read("src/components/ContactSection.astro");
  assert.match(section, /<NoticePanel variant="safety">/);
  assert.doesNotMatch(section, /contact-safety/);
  const panel = await read("src/components/NoticePanel.astro");
  assert.match(panel, /notice-safety/);
  assert.match(panel, /"notice"/);
});

test("accessibility page claims are backed by code", async () => {
  const page = await read("src/pages/accessibility.astro");
  const layout = await read("src/layouts/SiteLayout.astro");
  const css = await read("src/styles/site.css");
  const goods = await read("src/pages/goods/index.astro");

  // Skip link
  assert.match(page, /“Skip to content,”/);
  assert.match(layout, /class="skip-link" href="#main"/);
  assert.match(css, /\.skip-link:focus \{\s*top: 0\.75rem/);
  // Visible focus styles
  assert.match(
    css,
    /:is\(a, button, input, select, summary\):focus-visible \{\s*outline: 3px solid/,
  );
  // Reduced motion
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /transition-duration: 0s !important/);
  // No-JS filters: native GET form with a Find goods submit and Clear filters
  assert.match(goods, /action="\/goods"\s+method="get"/);
  assert.match(goods, /Find goods/);
  assert.match(goods, /Clear filters/);
  // Claims that were not true are not made
  assert.doesNotMatch(page, /skipped by screen readers/);
  assert.match(page, /Last reviewed: December 2026/);
  assert.match(page, /not a certification/);
});

test("privacy contents list anchors resolve", async () => {
  const page = await read("src/pages/privacy.astro");
  const hrefs = [
    ...page.matchAll(/class="policy-jump-pill" href="#([\w-]+)"/g),
  ];
  assert(hrefs.length >= 4);
  for (const [, id] of hrefs) {
    assert.match(page, new RegExp(`id="${id}"`), `missing #${id}`);
  }
});
