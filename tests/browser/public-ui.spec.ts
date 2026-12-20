import { test, expect } from "@playwright/test";
import { spawnSync } from "node:child_process";

// Public (customer-facing) DOM suites: the order lookup form and the public
// header layout. They need the browser flag; plain `npm run test:site` skips them.
test("public order lookup and header layout pass their real browser checks", () => {
  test.setTimeout(300000);
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      "tests/site/order-lookup-ui.test.ts",
      "tests/site/public-header-layout.test.ts",
    ],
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
  expect(result.error, `${result.stdout}\n${result.stderr}`).toBeUndefined();
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  expect(result.stdout).toMatch(/skipped 0/);
});
