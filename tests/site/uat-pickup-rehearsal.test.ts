import assert from "node:assert/strict";
import test from "node:test";
import { runUatPickup } from "../../scripts/uat-pickup-rehearsal.mjs";

const orderId = "111aaaaa-2222-4333-8444-555555555555";
const environment = {
  HIVE_HOSTING_ENV: "uat",
  SITE_URL: "https://uat.thetruehive.com",
  SITE_INDEXABLE: "false",
  CHECKOUT_MODE: "stripe-test",
  CHECKOUT_LOCATION_KEY: "uat-test-stock",
  STOREFRONT_LOCATION_KEY: "uat-test-stock",
  UAT_PICKUP_STEP: "collect",
  UAT_PICKUP_ORDER: orderId,
  UAT_PICKUP_BUYER_EMAIL: "truehive-uat-test@example.com",
};

test("the private pickup job refuses a non-UAT runtime before opening resources", async () => {
  let opened = false;
  await assert.rejects(
    runUatPickup({
      environment,
      getProject: async () => "the-true-hive",
      openRuntime: async () => {
        opened = true;
        throw new Error("Runtime must not open");
      },
    }),
    /requires the isolated UAT project/,
  );
  assert.equal(opened, false);
});

test("collection refuses a paid order from a different pickup point", async () => {
  let wrote = false;
  await assert.rejects(
    runUatPickup({
      environment,
      getProject: async () => "the-true-hive-uat",
      openRuntime: async () => ({
        async getOrder() {
          return {
            id: orderId,
            state: "paid",
            revision: 3,
            location: "uat-test-stock",
            site: "different-pickup",
            session: "cs_test_example",
          };
        },
        async verifySandboxOrder() {
          return true;
        },
        async collect() {
          wrote = true;
        },
        async close() {},
      }),
    }),
    /requires a paid sandbox order booked at the rehearsal point/,
  );
  assert.equal(wrote, false);
});

test("the pinned sandbox order reaches audited collection and the runtime is closed", async () => {
  const calls: string[] = [];
  assert.deepEqual(
    await runUatPickup({
      environment: { ...environment, UAT_PICKUP_ORDER: orderId.toUpperCase() },
      getProject: async () => "the-true-hive-uat",
      openRuntime: async () => ({
        async getOrder(id) {
          assert.equal(id, orderId);
          return {
            id,
            state: "paid",
            revision: 3,
            location: "uat-test-stock",
            site: "uat-test-pickup",
            session: "cs_test_example",
            bookingStatus: "scheduled",
          };
        },
        async verifySandboxOrder(order) {
          calls.push("verify");
          return order.id === orderId;
        },
        async collect(order) {
          assert.equal(order.revision, 3);
          calls.push("collect");
        },
        async close() {
          calls.push("close");
        },
      }),
    }),
    { collected: true, replayVerified: true },
  );
  assert.deepEqual(calls, ["verify", "collect", "close"]);
});
