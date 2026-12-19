import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFile(new URL(path, root), "utf8");

test("workspace tabs show scroll cues that respect reduced motion", async () => {
  const tabs = await read("src/components/admin/WorkspaceTabs.astro");
  assert.match(tabs, /data-cue="start"[^>]*aria-hidden="true"/);
  assert.match(tabs, /data-cue="end"[^>]*aria-hidden="true"/);
  assert.doesNotMatch(tabs, /transition/);
  assert.match(
    await read("src/client/inventory-nav.ts"),
    /prefers-reduced-motion: reduce/,
  );
});

test("store nav offers a Promotions jump with focus management", async () => {
  const nav = await read("src/components/admin/StoreWorkspaceNav.astro");
  const store = await read("src/pages/inventory/store.astro");
  const client = await read("src/client/inventory-nav.ts");
  assert.match(nav, /href="#promotions-heading"/);
  assert.match(nav, /data-jump-focus="promotions-heading"/);
  assert.match(store, /promotionsJump=\{!!settings\}/);
  assert.match(client, /a\[data-jump-focus\]/);
  assert.match(client, /target\.focus\(/);
  assert.match(
    await read("src/components/admin/PromotionsPanel.astro"),
    /id="promotions-heading"/,
  );
});

test("Growth and QR cards link to each other with labelled sections", async () => {
  const growth = await read("src/pages/inventory/growth/index.astro");
  const cards = await read("src/pages/inventory/growth/cards.astro");
  assert.match(
    growth,
    /href="\/inventory\/growth\/cards">QR cards \(Store settings\)/,
  );
  assert.match(cards, /Loyalty and referral rules \(Orders &rsaquo; Growth\)/);
  assert.match(cards, /<StoreWorkspaceNav current="cards" \/>/);
  assert.match(growth, /<OrderWorkspaceNav current="growth" \/>/);
});
