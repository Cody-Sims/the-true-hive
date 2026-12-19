import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createRewardsClaimHandler } from "../../src/pages/api/rewards/claim.ts";
import { readJsonBody } from "../../src/server/http-input.ts";
import { buyerHeaders } from "../fixtures/buyer.ts";

const origin = "https://thetruehive.com";

test("rewards claim never spends points for a buyer-order cookie, even with a valid pickup CSRF", async () => {
  let claims = 0;
  const handler = createRewardsClaimHandler({
    getOrigin: () => origin,
    allowAttempt: () => true,
    readJsonBody,
    async claim() {
      claims += 1;
      throw new Error("claim must not be reached");
    },
  });
  const response = await handler(
    new Request(`${origin}/api/rewards/claim`, {
      method: "POST",
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        ...buyerHeaders(origin),
      },
      body: JSON.stringify({ operationId: randomUUID() }),
    }),
  );
  assert.equal(response.status, 403);
  assert.equal(
    ((await response.json()) as { error: { code: string } }).error.code,
    "MEMBER_REQUIRED",
  );
  assert.equal(claims, 0);
});
