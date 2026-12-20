import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";

const suites = [
  "inventory-design-a11y",
  "ui-kit",
  "orders-ui",
  "order-detail-ui",
  "history-ui",
  "supplies-ui",
  "supplies-history-ui",
  "workspace-home-ui",
  "batches-ui",
  "pickups-ui",
  "slot-picker",
  "products-list-ui",
  "sales-samples-ui",
  "store-ui",
  "growth-ui",
  "confirm-dialog",
  "inventory-shell",
  "maker-pages",
];

for (const suite of suites)
  test(`${suite} passes with its browser checks enabled`, () => {
    test.setTimeout(300000);
    const result = spawnSync(
      process.execPath,
      ["--test", `tests/site/${suite}.test.ts`],
      {
        cwd: new URL("../../", import.meta.url),
        env: {
          ...process.env,
          TMPDIR: new URL("../../", import.meta.url).pathname,
          INVENTORY_UI_BROWSER_TESTS: "1",
        },
        encoding: "utf8",
        timeout: 280000,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(result.stdout).toMatch(/skipped 0/);
  });
