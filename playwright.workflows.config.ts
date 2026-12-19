import { defineConfig } from "@playwright/test";

const port = process.env["WORKFLOW_E2E_PORT"] ?? "4329";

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
      TEST_DATABASE_URL:
        process.env["TEST_DATABASE_URL"] ??
        "postgresql://true_hive_test:ci-test-fixture@127.0.0.1:54329/true_hive_test",
      SEED_DEMO: "1",
    },
  },
});
