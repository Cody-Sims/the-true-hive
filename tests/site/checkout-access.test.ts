import assert from "node:assert/strict";
import test from "node:test";
import { createCheckoutAccessHandler } from "../../src/pages/api/checkout/access.ts";
import { readJsonBody } from "../../src/server/http-input.ts";

const config = {
  mode: "stripe-test" as const,
  locationKey: "test-stock",
  siteOrigin: "https://shop.example.test",
  secretKey: "sk_test_offlineFixture",
  webhookSecret: "whsec_offlineFixture",
};
const request = (body = "{}", origin = config.siteOrigin) =>
  new Request(`${config.siteOrigin}/api/checkout/access`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
    body,
  });

test("checkout establishes same-browser access in a separate no-stock preflight response", async () => {
  const nonce = "A".repeat(43);
  const handle = createCheckoutAccessHandler({
    getConfig: () => config,
    readJsonBody,
    allowAttempt: () => true,
    mint: () => nonce,
  });
  const response = await handle(request());
  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("Set-Cookie")!,
    /__Host-hive-buyer=.*HttpOnly/,
  );
  const body = await response.json();
  assert.deepEqual(Object.keys(body).sort(), ["csrfToken", "ready"]);
  assert.equal(body.ready, true);
  assert.equal(JSON.stringify(body).includes(nonce), false);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(
    (await handle(request('{"orderId":"not-an-access-proof"}'))).status,
    400,
  );
  assert.equal(
    (await handle(request("{}", "https://other.example.test"))).status,
    403,
  );
  const limited = createCheckoutAccessHandler({
    getConfig: () => config,
    readJsonBody,
    allowAttempt: () => false,
  });
  assert.equal((await limited(request())).status, 429);
});

test("checkout access supports stripe-live and fails closed without test-checkout copy when disabled", async () => {
  const liveConfig = {
    mode: "stripe-live" as const,
    locationKey: "madisonville-main",
    siteOrigin: "https://shop.example.test",
    secretKey: "rk_live_offlineFixture",
    webhookSecret: "whsec_liveOfflineFixture",
  };
  const liveHandle = createCheckoutAccessHandler({
    getConfig: () => liveConfig,
    readJsonBody,
    allowAttempt: () => true,
  });
  const liveResponse = await liveHandle(request());
  assert.equal(liveResponse.status, 200);
  const liveBody = await liveResponse.json();
  assert.equal(liveBody.ready, true);
  assert.equal(typeof liveBody.csrfToken, "string");

  const disabledHandle = createCheckoutAccessHandler({
    getConfig: () => ({ mode: "disabled" }),
    readJsonBody,
    allowAttempt: () => true,
  });
  const disabledResponse = await disabledHandle(request());
  assert.equal(disabledResponse.status, 503);
  const disabledBody = await disabledResponse.json();
  assert.equal(disabledBody.error.code, "CHECKOUT_DISABLED");
  assert.doesNotMatch(disabledBody.error.message, /test checkout/i);
});
