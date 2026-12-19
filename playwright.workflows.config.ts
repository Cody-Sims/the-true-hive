import { defineConfig } from "@playwright/test";
import { assertLocalTestDatabase } from "./scripts/assert-local-test-database.mjs";

const port = process.env["WORKFLOW_E2E_PORT"] ?? "4329";

const testDatabaseUrl = assertLocalTestDatabase(
  process.env["TEST_DATABASE_URL"] ??
    "postgresql://true_hive_test:ci-test-fixture@127.0.0.1:54329/true_hive_test",
);

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: "**/full-workflows.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60000,
  reporter: "line",
  use: {
    baseURL: `http://127.0.0.1:${port}`,
    browserName: "chromium",
    viewport: { width: 1440, height: 900 },
  },
  webServer: {
    command: "node tests/browser/fixtures/full-stack-harness.mjs --seed-demo",
    url: `http://127.0.0.1:${port}/api/health/live`,
    timeout: 30000,
    reuseExistingServer: false,
    env: {
      NODE_ENV: "test",
      PORT: port,
      TEST_DATABASE_URL: testDatabaseUrl,
      SEED_DEMO: "1",
    },
  },
});
