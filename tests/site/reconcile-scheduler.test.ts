import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { ConfigurationError } from "../../src/server/config.ts";
import {
  countOrderAlerts,
  createReconcileScheduler,
  hasPendingCheckoutWork,
  markCheckoutActivity,
  readReconcileIntervalSeconds,
  type ReconcileSummary,
} from "../../src/server/commerce/reconcile-scheduler.ts";
import {
  createReconcileOrdersHandler,
  POST as reconcilePost,
  type ReconcileAuditEntry,
  type ReconcileOrdersDependencies,
} from "../../src/pages/api/admin/orders/reconcile.ts";
import { CheckoutBoundaryError } from "../../src/server/commerce/stripe.ts";
import {
  createAdminAuth,
  type VerifiedIdentity,
} from "../../src/server/auth/service.ts";
import {
  createAdminBoundary,
  cookieNames,
} from "../../src/server/auth/http.ts";
import { issueCsrf } from "../../src/server/auth/csrf.ts";
import type { AdminConfig } from "../../src/server/admin/config.ts";
import type { AdminOrder } from "../../src/domain/admin.ts";

const ORDER_ID = "c995d058-17dc-46b6-9c63-0984c9dc3f17";

function sampleOrder(state: AdminOrder["state"] = "open"): AdminOrder {
  return {
    id: ORDER_ID,
    state,
    locationKey: "pickup-main",
    totalMinor: 1500,
    currency: "USD",
    revision: 2,
    createdAt: "2026-11-18T10:00:00.000Z",
    paidAt:
      state === "paid" || state === "picked_up"
        ? "2026-11-18T10:05:00.000Z"
        : null,
    pickedUpAt: state === "picked_up" ? "2026-11-18T11:00:00.000Z" : null,
    reconciliationReason:
      state === "reconciliation_required" ? "checkout_create_uncertain" : null,
    lines: [
      {
        variantKey: "soap-bar",
        title: "Soap",
        label: "Unscented",
        quantity: 2,
        priceMinor: 750,
      },
    ],
  };
}

interface MockLockPoolOptions {
  locked?: boolean;
  unlockThrows?: boolean;
}

function createMockLockPool(options: MockLockPoolOptions = {}) {
  const queries: string[] = [];
  const releases: (boolean | undefined)[] = [];
  let connects = 0;

  const pool = {
    async connect() {
      connects += 1;
      const client = {
        async query(sql: string) {
          queries.push(sql);
          if (sql.includes("pg_try_advisory_lock")) {
            return { rows: [{ locked: options.locked ?? true }] };
          }
          if (sql.includes("pg_advisory_unlock")) {
            if (options.unlockThrows) {
              throw new Error("connection lost during unlock");
            }
            return { rows: [{ pg_advisory_unlock: true }] };
          }
          throw new Error(`Unexpected SQL: ${sql}`);
        },
        release(destroy?: boolean) {
          releases.push(destroy);
        },
      };
      return client as unknown as PoolClient;
    },
  } as unknown as Pool;

  return {
    pool,
    queries,
    releases,
    connects: () => connects,
  };
}

test("readReconcileIntervalSeconds accepts disabled values and strict integers in [60, 3600]", () => {
  assert.equal(readReconcileIntervalSeconds({}), 0);
  assert.equal(
    readReconcileIntervalSeconds({ CHECKOUT_RECONCILE_INTERVAL_SECONDS: "" }),
    0,
  );
  assert.equal(
    readReconcileIntervalSeconds({ CHECKOUT_RECONCILE_INTERVAL_SECONDS: "0" }),
    0,
  );
  assert.equal(
    readReconcileIntervalSeconds({ CHECKOUT_RECONCILE_INTERVAL_SECONDS: "60" }),
    60,
  );
  assert.equal(
    readReconcileIntervalSeconds({
      CHECKOUT_RECONCILE_INTERVAL_SECONDS: "300",
    }),
    300,
  );
  assert.equal(
    readReconcileIntervalSeconds({
      CHECKOUT_RECONCILE_INTERVAL_SECONDS: "3600",
    }),
    3600,
  );
});

test("readReconcileIntervalSeconds rejects out-of-range and non-strict values with ConfigurationError", () => {
  const expectedMessage =
    "CHECKOUT_RECONCILE_INTERVAL_SECONDS must be 0 or an integer from 60 to 3600.";
  for (const invalid of [
    "59",
    "3601",
    "-60",
    "00",
    "060",
    "+60",
    "60.0",
    "60.5",
    " 60",
    "60 ",
    "   ",
    "1e2",
    "abc",
    "Infinity",
  ]) {
    assert.throws(
      () =>
        readReconcileIntervalSeconds({
          CHECKOUT_RECONCILE_INTERVAL_SECONDS: invalid,
        }),
      (error: unknown) =>
        error instanceof ConfigurationError &&
        error.message === expectedMessage,
      `Expected ConfigurationError for ${JSON.stringify(invalid)}`,
    );
  }
});

test("createReconcileScheduler acquires session advisory lock without a transaction, runs reconcile, and unlocks", async (t) => {
  const mock = createMockLockPool({ locked: true });
  let reconcileCalls = 0;
  const expected: ReconcileSummary = {
    checked: 2,
    settled: 1,
    pending: 1,
    quarantined: 0,
    failed: 0,
  };
  const scheduler = createReconcileScheduler({
    intervalSeconds: 300,
    pool: mock.pool,
    reconcile: async () => {
      reconcileCalls += 1;
      return expected;
    },
  });
  t.after(() => scheduler.stop());

  const outcome = await scheduler.runOnce();
  assert.equal(outcome.status, "completed");
  assert.deepEqual(outcome.summary, expected);
  assert.equal(reconcileCalls, 1);
  assert.equal(mock.connects(), 1);
  assert.equal(mock.queries.length, 2);
  assert.match(
    mock.queries[0]!,
    /SELECT pg_try_advisory_lock\(hashtextextended\('true-hive:checkout-reconcile', 0\)\) AS locked/,
  );
  assert.match(
    mock.queries[1]!,
    /SELECT pg_advisory_unlock\(hashtextextended\('true-hive:checkout-reconcile', 0\)\)/,
  );
  assert.equal(
    mock.queries.some((sql) => /\bBEGIN\b/i.test(sql)),
    false,
  );
  assert.deepEqual(mock.releases, [false]);
});

test("createReconcileScheduler skips reconcile cleanly when another leader holds the advisory lock", async (t) => {
  const mock = createMockLockPool({ locked: false });
  let reconcileCalls = 0;
  const scheduler = createReconcileScheduler({
    intervalSeconds: 300,
    pool: mock.pool,
    reconcile: async () => {
      reconcileCalls += 1;
      return { checked: 1, settled: 1, pending: 0, quarantined: 0, failed: 0 };
    },
  });
  t.after(() => scheduler.stop());

  const outcome = await scheduler.runOnce();
  assert.equal(outcome.status, "locked");
  assert.equal(reconcileCalls, 0);
  assert.equal(mock.queries.length, 1);
  assert.match(mock.queries[0]!, /pg_try_advisory_lock/);
  assert.deepEqual(mock.releases, [false]);
});

test("createReconcileScheduler prevents overlapping in-process ticks", async (t) => {
  const mock = createMockLockPool({ locked: true });
  let reconcileCalls = 0;
  let releaseFirst!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });

  const scheduler = createReconcileScheduler({
    intervalSeconds: 300,
    pool: mock.pool,
    reconcile: async () => {
      reconcileCalls += 1;
      if (reconcileCalls === 1) await gate;
      return { checked: 1, settled: 0, pending: 1, quarantined: 0, failed: 0 };
    },
  });
  t.after(() => scheduler.stop());

  const first = scheduler.runOnce();
  await Promise.resolve();
  const overlapped = await scheduler.runOnce();
  assert.equal(overlapped.status, "skipped_overlap");
  assert.equal(reconcileCalls, 1);
  assert.equal(mock.connects(), 1);

  releaseFirst();
  const firstOutcome = await first;
  assert.equal(firstOutcome.status, "completed");

  const nextOutcome = await scheduler.runOnce();
  assert.equal(nextOutcome.status, "completed");
  assert.equal(reconcileCalls, 2);
});

test("createReconcileScheduler unlocks on reconcile error and discards client if unlock fails", async (t) => {
  const errors: unknown[] = [];
  const mock = createMockLockPool({ locked: true });
  let shouldThrow = true;
  const scheduler = createReconcileScheduler({
    intervalSeconds: 300,
    pool: mock.pool,
    reconcile: async () => {
      if (shouldThrow) throw new Error("Stripe timeout");
      return { checked: 1, settled: 1, pending: 0, quarantined: 0, failed: 0 };
    },
    onError: (error) => errors.push(error),
  });
  t.after(() => scheduler.stop());

  const failed = await scheduler.runOnce();
  assert.equal(failed.status, "error");
  assert.equal(errors.length, 1);
  assert.equal(mock.queries.length, 2);
  assert.match(mock.queries[1]!, /pg_advisory_unlock/);
  assert.deepEqual(mock.releases, [false]);

  shouldThrow = false;
  const recovered = await scheduler.runOnce();
  assert.equal(recovered.status, "completed");

  const brokenUnlock = createMockLockPool({ locked: true, unlockThrows: true });
  const scheduler2 = createReconcileScheduler({
    intervalSeconds: 300,
    pool: brokenUnlock.pool,
    reconcile: async () => {
      throw new Error("Stripe unavailable");
    },
    onError: () => {},
  });
  t.after(() => scheduler2.stop());
  await scheduler2.runOnce();
  assert.deepEqual(brokenUnlock.releases, [true]);
});

test("createReconcileScheduler honors Neon sleep guard backoff and wakes on markCheckoutActivity", async (t) => {
  let currentTime = 1_900_000_000_000;
  let pendingWork = false;
  let pendingChecks = 0;
  let reconcileCalls = 0;
  const mock = createMockLockPool({ locked: true });

  const scheduler = createReconcileScheduler({
    intervalSeconds: 60,
    pool: mock.pool,
    idleBackoffMs: 600_000,
    now: () => currentTime,
    hasPendingWork: async () => {
      pendingChecks += 1;
      return pendingWork;
    },
    reconcile: async () => {
      reconcileCalls += 1;
      return { checked: 1, settled: 1, pending: 0, quarantined: 0, failed: 0 };
    },
  });
  t.after(() => scheduler.stop());

  // First tick checks once on startup, finds no pending work, avoids lock/Stripe.
  const tick1 = await scheduler.runOnce();
  assert.equal(tick1.status, "idle");
  assert.equal(pendingChecks, 1);
  assert.equal(mock.connects(), 0);
  assert.equal(reconcileCalls, 0);

  // Within backoff window with no activity: skips even hasPendingWork so Neon can sleep.
  currentTime += 60_000;
  const tick2 = await scheduler.runOnce();
  assert.equal(tick2.status, "idle");
  assert.equal(pendingChecks, 1);
  assert.equal(mock.connects(), 0);

  // Checkout activity immediately wakes the next tick.
  pendingWork = true;
  markCheckoutActivity();
  currentTime += 60_000;
  const tick3 = await scheduler.runOnce();
  assert.equal(tick3.status, "completed");
  assert.equal(pendingChecks, 2);
  assert.equal(mock.connects(), 1);
  assert.equal(reconcileCalls, 1);

  // Clean again, then verify backoff expiry triggers a periodic convergence probe.
  pendingWork = false;
  const tick4 = await scheduler.runOnce();
  assert.equal(tick4.status, "idle");
  assert.equal(pendingChecks, 3);

  currentTime += 600_000;
  const tick5 = await scheduler.runOnce();
  assert.equal(tick5.status, "idle");
  assert.equal(pendingChecks, 4);
});

test("createReconcileScheduler enters clean-idle after zero-checked batch without hasPendingWork and never misses in-flight activity", async (t) => {
  let currentTime = 1_900_000_000_000;
  let calls = 0;
  const mock = createMockLockPool({ locked: true });
  const scheduler = createReconcileScheduler({
    intervalSeconds: 60,
    pool: mock.pool,
    idleBackoffMs: 600_000,
    now: () => currentTime,
    reconcile: async () => {
      calls += 1;
      if (calls === 2) {
        // Activity arriving while a zero-result tick is in flight must wake the next tick.
        markCheckoutActivity();
      }
      return { checked: 0, settled: 0, pending: 0, quarantined: 0, failed: 0 };
    },
  });
  t.after(() => scheduler.stop());

  assert.equal((await scheduler.runOnce()).status, "completed");
  assert.equal(calls, 1);

  currentTime += 60_000;
  assert.equal((await scheduler.runOnce()).status, "idle");
  assert.equal(calls, 1);
  assert.equal(mock.connects(), 1);

  markCheckoutActivity();
  assert.equal((await scheduler.runOnce()).status, "completed");
  assert.equal(calls, 2);

  // Because markCheckoutActivity ran mid-tick on call 2, call 3 must not be suppressed.
  assert.equal((await scheduler.runOnce()).status, "completed");
  assert.equal(calls, 3);

  assert.throws(
    () =>
      createReconcileScheduler({
        intervalSeconds: 30,
        pool: mock.pool,
        reconcile: async () => ({
          checked: 0,
          settled: 0,
          pending: 0,
          quarantined: 0,
          failed: 0,
        }),
      }),
    ConfigurationError,
  );
});

test("hasPendingCheckoutWork and countOrderAlerts query safe bounded aggregates", async () => {
  const queries: string[] = [];
  const pool = {
    async query(sql: string) {
      queries.push(sql);
      if (sql.includes("EXISTS")) return { rows: [{ pending: true }] };
      return { rows: [{ total: 3 }] };
    },
  } as unknown as Pool;

  assert.equal(await hasPendingCheckoutWork(pool), true);
  const total = await countOrderAlerts(pool);
  assert.equal(total, 3);
  assert.equal(queries.length, 2);
  assert.match(
    queries[0]!,
    /SELECT EXISTS \(SELECT 1 FROM orders WHERE state IN \('creating', 'open'\) OR \(state = 'reconciliation_required' AND checkout_session_id IS NOT NULL\)\) AS pending/,
  );
  assert.match(
    queries[1]!,
    /SELECT count\(\*\)::int AS total FROM orders WHERE state = 'reconciliation_required' OR dispute_state = 'needs_response' OR reconciliation_reason IS NOT NULL/,
  );
});

test("reconcile scheduler discards client when lock query times out or unlock returns false, and avoids SKIP LOCKED backoff", async () => {
  const releases: boolean[] = [];
  const lockTimeoutPool = {
    async connect() {
      return {
        async query() {
          throw new Error("query timeout");
        },
        release(destroy = false) {
          releases.push(Boolean(destroy));
        },
      };
    },
  } as unknown as Pool;
  const timeoutScheduler = createReconcileScheduler({
    intervalSeconds: 0,
    pool: lockTimeoutPool,
    reconcile: async () => ({
      checked: 0,
      settled: 0,
      pending: 0,
      quarantined: 0,
      failed: 0,
    }),
    onError: () => {},
  });
  assert.equal((await timeoutScheduler.runOnce()).status, "error");
  assert.deepEqual(releases, [true]);

  const unlockFalseReleases: boolean[] = [];
  let reconcileCalls = 0;
  const poolerPool = {
    async connect() {
      return {
        async query(sql: string) {
          if (sql.includes("pg_try_advisory_lock"))
            return { rows: [{ locked: true }] };
          return { rows: [{ unlocked: false }] };
        },
        release(destroy = false) {
          unlockFalseReleases.push(Boolean(destroy));
        },
      };
    },
  } as unknown as Pool;
  let clock = 1_000;
  const skipLockedScheduler = createReconcileScheduler({
    intervalSeconds: 0,
    idleBackoffMs: 600_000,
    now: () => clock,
    pool: poolerPool,
    hasPendingWork: async () => true,
    reconcile: async () => {
      reconcileCalls++;
      return { checked: 0, settled: 0, pending: 0, quarantined: 0, failed: 0 };
    },
  });
  assert.equal((await skipLockedScheduler.runOnce()).status, "completed");
  assert.deepEqual(unlockFalseReleases, [true]);
  clock += 5_000;
  // Must NOT enter 10-minute idle backoff when hasPendingWork was true and SKIP LOCKED returned 0 rows.
  assert.equal((await skipLockedScheduler.runOnce()).status, "completed");
  assert.equal(reconcileCalls, 2);
});

test("POST /api/admin/orders/reconcile enforces admin auth and CSRF boundary before opening services", async () => {
  // Direct route call without verified admin locals fails closed with 401.
  const unauthorized = await reconcilePost({
    locals: {},
    request: new Request(
      "https://inventory.example/api/admin/orders/reconcile",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ actorId: "operator:forged" }),
      },
    ),
  } as unknown as Parameters<typeof reconcilePost>[0]);
  assert.equal(unauthorized.status, 401);
  assert.equal((await unauthorized.json()).error.code, "UNAUTHORIZED");
  assert.equal(unauthorized.headers.get("Cache-Control"), "no-store");
  assert.equal(unauthorized.headers.get("X-Robots-Tag"), "noindex, nofollow");

  // Middleware boundary enforces session + Origin + signed CSRF on /api/admin/orders/reconcile.
  const now = 1_800_000_000_000;
  const adminConfig: AdminConfig = {
    enabled: true,
    origin: "https://inventory.example",
    secureCookies: true,
    databaseUrl: "postgres://writer:private@database.example/hive",
    csrfSecret: randomBytes(32).toString("base64"),
    projectId: "hive-test",
    apiKey: "public-test-key",
    serviceAccount: null,
  };
  const identity: VerifiedIdentity = {
    uid: "operator-uid",
    aud: "hive-test",
    iss: "https://session.firebase.google.com/hive-test",
    email_verified: true,
    auth_time: now / 1000,
    firebase: { sign_in_provider: "google.com", sign_in_second_factor: "totp" },
  };
  const auth = createAdminAuth(
    adminConfig,
    {
      verifyIdToken: async () => identity,
      verifySessionCookie: async () => identity,
      createSessionCookie: async () => "session-cookie",
      isMember: async () => true,
      isSessionActive: async () => true,
      saveSession: async () => {},
      revokeSession: async () => {},
    },
    () => now,
  );
  const boundary = createAdminBoundary(adminConfig, auth);
  const names = cookieNames(adminConfig);
  const csrf = issueCsrf(
    adminConfig.csrfSecret!,
    "verified-session",
    Date.now(),
  );

  const missingCsrf = await boundary.gate(
    new Request(`${adminConfig.origin}/api/admin/orders/reconcile`, {
      method: "POST",
      headers: {
        Origin: adminConfig.origin,
        Cookie: `${names.session}=verified-session; ${names.csrf}=${csrf.nonce}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    }),
    {},
  );
  assert.equal(missingCsrf.response?.status, 403);

  const validLocals: { admin?: { uid: string; actorId: string } } = {};
  const validGate = await boundary.gate(
    new Request(`${adminConfig.origin}/api/admin/orders/reconcile`, {
      method: "POST",
      headers: {
        Origin: adminConfig.origin,
        Cookie: `${names.session}=verified-session; ${names.csrf}=${csrf.nonce}`,
        "X-CSRF-Token": csrf.token,
        "Content-Type": "application/json",
      },
      body: "{}",
    }),
    validLocals,
  );
  assert.equal(validGate.response, null);
  assert.ok(validLocals.admin?.actorId);
});

test("POST /api/admin/orders/reconcile validates JSON limits, bounds, UUIDs, batch, and single-order refresh", async () => {
  const batchCalls: number[] = [];
  const singleCalls: string[] = [];
  const audits: ReconcileAuditEntry[] = [];
  let currentOrder: AdminOrder | null = sampleOrder("open");
  let checkoutDisabled = false;

  const dependencies: ReconcileOrdersDependencies = {
    async reconcileBatch(limit) {
      if (checkoutDisabled) {
        throw new CheckoutBoundaryError(
          "CHECKOUT_UNAVAILABLE",
          503,
          "Checkout is unavailable.",
        );
      }
      batchCalls.push(limit);
      return { checked: 3, settled: 2, pending: 1, quarantined: 0, failed: 0 };
    },
    async getOrder(orderId) {
      if (checkoutDisabled) {
        throw new CheckoutBoundaryError(
          "CHECKOUT_UNAVAILABLE",
          503,
          "Checkout is unavailable.",
        );
      }
      return currentOrder?.id === orderId ? currentOrder : null;
    },
    async reconcileOrder(orderId) {
      if (checkoutDisabled) {
        throw new CheckoutBoundaryError(
          "CHECKOUT_UNAVAILABLE",
          503,
          "Checkout is unavailable.",
        );
      }
      singleCalls.push(orderId);
      currentOrder = sampleOrder("paid");
      return {
        summary: {
          checked: 1,
          settled: 1,
          pending: 0,
          quarantined: 0,
          failed: 0,
        },
        order: currentOrder,
      };
    },
    audit(entry) {
      audits.push(entry);
    },
  };

  const handler = createReconcileOrdersHandler(dependencies);
  const invoke = (body: string | null) =>
    handler({
      locals: { admin: { uid: "admin-1", actorId: "fb-verified-actor" } },
      request: new Request(
        "https://inventory.example/api/admin/orders/reconcile",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          ...(body !== null ? { body } : {}),
        },
      ),
    });

  // Invalid inputs fail closed with 400/413 before invoking reconciliation.
  assert.equal((await invoke("not-json")).status, 400);
  assert.equal((await invoke("[]")).status, 400);
  assert.equal((await invoke("null")).status, 400);
  assert.equal((await invoke(JSON.stringify({ limit: 0 }))).status, 400);
  assert.equal((await invoke(JSON.stringify({ limit: 101 }))).status, 400);
  assert.equal((await invoke(JSON.stringify({ limit: 1.5 }))).status, 400);
  assert.equal((await invoke(JSON.stringify({ limit: "25" }))).status, 400);
  assert.equal(
    (await invoke(JSON.stringify({ orderId: "not-a-uuid" }))).status,
    400,
  );
  assert.equal(
    (await invoke(JSON.stringify({ limit: 10, orderId: ORDER_ID }))).status,
    400,
  );
  assert.equal(
    (await invoke(JSON.stringify({ actorId: "forged" }))).status,
    400,
  );
  const oversized = await invoke(JSON.stringify({ orderId: "a".repeat(5000) }));
  assert.equal(oversized.status, 413);
  assert.equal(oversized.headers.get("Cache-Control"), "no-store");
  assert.equal(batchCalls.length, 0);
  assert.equal(singleCalls.length, 0);

  // Default batch {} uses limit 25 and returns safe summary counts.
  const defaultBatch = await invoke("{}");
  assert.equal(defaultBatch.status, 200);
  assert.equal(defaultBatch.headers.get("Cache-Control"), "no-store");
  assert.equal(defaultBatch.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.deepEqual(await defaultBatch.json(), {
    summary: { checked: 3, settled: 2, pending: 1, quarantined: 0, failed: 0 },
  });
  assert.deepEqual(batchCalls, [25]);

  // Bounded custom limit.
  const customBatch = await invoke(JSON.stringify({ limit: 10 }));
  assert.equal(customBatch.status, 200);
  assert.deepEqual(batchCalls, [25, 10]);

  // Single-order refresh for pending order.
  const single = await invoke(JSON.stringify({ orderId: ORDER_ID }));
  assert.equal(single.status, 200);
  assert.equal(single.headers.get("Cache-Control"), "no-store");
  const singleBody = await single.json();
  assert.deepEqual(singleBody.summary, {
    checked: 1,
    settled: 1,
    pending: 0,
    quarantined: 0,
    failed: 0,
  });
  assert.equal(singleBody.order.state, "paid");
  assert.deepEqual(singleCalls, [ORDER_ID]);

  // Single-order refresh on already-terminal order does not call Stripe again.
  const terminal = await invoke(JSON.stringify({ orderId: ORDER_ID }));
  assert.equal(terminal.status, 200);
  const terminalBody = await terminal.json();
  assert.deepEqual(terminalBody.summary, {
    checked: 0,
    settled: 0,
    pending: 0,
    quarantined: 0,
    failed: 0,
  });
  assert.equal(terminalBody.order.state, "paid");
  assert.deepEqual(singleCalls, [ORDER_ID]);

  // Missing order returns 404.
  currentOrder = null;
  const missing = await invoke(JSON.stringify({ orderId: ORDER_ID }));
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "NOT_FOUND");

  // Disabled checkout returns 503 safely.
  checkoutDisabled = true;
  const disabled = await invoke("{}");
  assert.equal(disabled.status, 503);
  assert.equal(disabled.headers.get("Cache-Control"), "no-store");

  // Audited with verified actor identity.
  assert.equal(audits.length, 4);
  assert.equal(audits[0]?.actorId, "fb-verified-actor");
  assert.equal(audits[0]?.mode, "batch");
  assert.equal(audits[2]?.mode, "single");
});
