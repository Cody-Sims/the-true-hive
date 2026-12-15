import test from "node:test";
import assert from "node:assert/strict";
import { ConfigurationError, readConfig } from "../../src/server/config.ts";
import { CatalogUnavailableError } from "../../src/server/catalog.ts";
import {
  prepareStartup,
  prepareAdminStartup,
  startReconcileSchedulerIfConfigured,
} from "../../src/server/startup.ts";
import { readAdminConfig } from "../../src/server/admin/config.ts";

test("database-mode startup must not proceed without its configured backend", async () => {
  await assert.rejects(
    prepareStartup(readConfig({ CATALOG_SOURCE: "database" })),
    (error: unknown) =>
      error instanceof CatalogUnavailableError &&
      error.code === "NOT_CONFIGURED",
  );
});

test("deliberate showcase startup does not require a running database", async () => {
  await assert.doesNotReject(prepareStartup(readConfig({})));
});

test("native startup rejects an unsupported checkout mode before serving", async () => {
  const previous = process.env["CHECKOUT_MODE"];
  process.env["CHECKOUT_MODE"] = "stripe-unsupported";
  try {
    await assert.rejects(
      prepareStartup(readConfig({}), undefined, readAdminConfig({})),
      ConfigurationError,
    );
  } finally {
    if (previous === undefined) delete process.env["CHECKOUT_MODE"];
    else process.env["CHECKOUT_MODE"] = previous;
  }
});

test("admin config rejects stripe-live checkout unless inventory and database catalog are enabled", () => {
  assert.throws(() => readAdminConfig({ CHECKOUT_MODE: "stripe-live" }));
});

test("explicit disabled admin startup invokes neither database nor provider", async () => {
  let calls = 0;
  await prepareAdminStartup(readAdminConfig({}), {
    async checkDatabase() {
      calls++;
    },
    async checkProvider() {
      calls++;
    },
  });
  assert.equal(calls, 0);
});

test("enabled admin startup stops on an unsafe writer role before provider work", async () => {
  let providerCalls = 0;
  await assert.rejects(
    prepareAdminStartup(
      { ...readAdminConfig({}), enabled: true },
      {
        async checkDatabase() {
          throw new Error("unsafe role");
        },
        async checkProvider() {
          providerCalls++;
        },
      },
    ),
  );
  assert.equal(providerCalls, 0);
});

test("enabled admin startup requires ready TOTP configuration, not just database availability", async () => {
  let databaseCalls = 0;
  await assert.rejects(
    prepareAdminStartup(
      { ...readAdminConfig({}), enabled: true },
      {
        async checkDatabase() {
          databaseCalls++;
        },
        async checkProvider() {
          throw new Error("TOTP disabled");
        },
      },
    ),
  );
  assert.equal(databaseCalls, 1);
});

test("native startup validates CHECKOUT_RECONCILE_INTERVAL_SECONDS fail-fast", async () => {
  const previous = process.env["CHECKOUT_RECONCILE_INTERVAL_SECONDS"];
  try {
    process.env["CHECKOUT_RECONCILE_INTERVAL_SECONDS"] = "30";
    await assert.rejects(
      prepareStartup(readConfig({}), undefined, readAdminConfig({})),
      ConfigurationError,
    );
    process.env["CHECKOUT_RECONCILE_INTERVAL_SECONDS"] = "300";
    await assert.doesNotReject(
      prepareStartup(readConfig({}), undefined, readAdminConfig({})),
    );
  } finally {
    if (previous === undefined)
      delete process.env["CHECKOUT_RECONCILE_INTERVAL_SECONDS"];
    else process.env["CHECKOUT_RECONCILE_INTERVAL_SECONDS"] = previous;
  }
});

test("startReconcileSchedulerIfConfigured is a safe no-op when interval is 0 or checkout is disabled", () => {
  assert.equal(startReconcileSchedulerIfConfigured({}), null);
  assert.equal(
    startReconcileSchedulerIfConfigured({
      CHECKOUT_RECONCILE_INTERVAL_SECONDS: "0",
    }),
    null,
  );
  assert.equal(
    startReconcileSchedulerIfConfigured({
      CHECKOUT_MODE: "disabled",
      CHECKOUT_RECONCILE_INTERVAL_SECONDS: "300",
    }),
    null,
  );
  assert.throws(
    () =>
      startReconcileSchedulerIfConfigured({
        CHECKOUT_RECONCILE_INTERVAL_SECONDS: "59",
      }),
    ConfigurationError,
  );
});

test("startReconcileSchedulerIfConfigured starts a leader-safe scheduler when checkout and interval are configured", async (t) => {
  const configured: NodeJS.ProcessEnv = {
    CHECKOUT_MODE: "stripe-test",
    INVENTORY_ENABLED: "true",
    CATALOG_SOURCE: "database",
    DATABASE_URL: "postgresql://offline:offline@db.example/hive",
    ADMIN_DATABASE_URL: "postgresql://offline_writer:offline@db.example/hive",
    CHECKOUT_LOCATION_KEY: "pickup-main",
    SITE_URL: "https://shop.example",
    STRIPE_SECRET_KEY: "sk_test_offlineFixture",
    STRIPE_WEBHOOK_SECRET: "whsec_offlineFixture",
    CHECKOUT_RECONCILE_INTERVAL_SECONDS: "300",
  };
  let reconciled = 0;
  const mockPool = {
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("pg_try_advisory_lock"))
            return { rows: [{ locked: true }] };
          return { rows: [{ pg_advisory_unlock: true }] };
        },
        release() {},
      };
    },
  };
  const scheduler = startReconcileSchedulerIfConfigured(configured, {
    pool: mockPool as never,
    hasPendingWork: async () => true,
    reconcile: async () => {
      reconciled += 1;
      return { checked: 1, settled: 1, pending: 0, quarantined: 0, failed: 0 };
    },
  });
  assert.ok(scheduler);
  t.after(() => scheduler.stop());
  const result = await scheduler.runOnce();
  assert.equal(result.status, "completed");
  assert.equal(reconciled, 1);
});
