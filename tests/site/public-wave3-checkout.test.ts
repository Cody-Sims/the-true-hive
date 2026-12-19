import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";

test("buyer-less checkout return skips the buyer-status fetch and explains calmly", () => {
  const client = readFileSync("src/client/pickup.ts", "utf8");
  const page = readFileSync("src/pages/checkout/return.astro", "utf8");
  const component = readFileSync(
    "src/components/pickup/CustomerPickup.astro",
    "utf8",
  );
  assert.match(
    client,
    /pickupSession"\] === "none"[\s\S]*?return;\s*\}\s*void load\(\)/,
  );
  assert.match(page, /data-pickup-session=\{noBuyerSession/);
  assert.match(page, /<CustomerPickup noBuyerSession=\{noBuyerSession\}/);
  assert.match(component, /data-pickup-session=\{noBuyerSession/);
});

test("test-mode banner is not duplicated on checkout pages", () => {
  const layout = readFileSync("src/layouts/SiteLayout.astro", "utf8");
  assert.match(
    layout,
    /checkoutMode === "stripe-test" &&\s*!path\.startsWith\("\/checkout\/"\)/,
  );
});
