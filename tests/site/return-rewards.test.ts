import assert from "node:assert/strict";
import test from "node:test";
import type { BuyerRewardsSummary } from "../../src/server/growth/loyalty.ts";
import {
  resolveReturnRewards,
  type ReturnRewardsDeps,
} from "../../src/server/growth/return-rewards.ts";

const summary = (over: Partial<BuyerRewardsSummary>) =>
  ({ enrolled: false, pointsBalance: 0, ...over }) as BuyerRewardsSummary;
const memberSummary = summary({ enrolled: true, pointsBalance: 550 });
const buyerSummary = summary({ orderPointsEarned: 300 });

function deps(over: Partial<ReturnRewardsDeps> = {}): ReturnRewardsDeps {
  return {
    readMember: async () => null,
    memberSummary: async () => memberSummary,
    readBuyer: () => ({ hash: "a".repeat(64) }),
    buyerSummary: async () => buyerSummary,
    buyerHasPaidOrder: async () => true,
    ...over,
  };
}

test("a signed-in member who also holds a buyer cookie gets their own account summary", async () => {
  const result = await resolveReturnRewards(
    deps({ readMember: async () => ({ customerId: "c1" }) }),
  );
  assert.equal(result.show, true);
  assert.equal(result.summary, memberSummary);
  assert.equal(result.summary?.orderPointsEarned, undefined);
  assert.equal(result.noBuyerSession, false);
});

test("a member without a buyer cookie still sees their summary and the calm no-session state", async () => {
  const result = await resolveReturnRewards(
    deps({
      readMember: async () => ({ customerId: "c1" }),
      readBuyer: () => null,
    }),
  );
  assert.equal(result.summary, memberSummary);
  assert.equal(result.noBuyerSession, true);
});

test("a guest buyer sees only the points from their own orders", async () => {
  const result = await resolveReturnRewards(deps());
  assert.equal(result.show, true);
  assert.equal(result.summary, buyerSummary);
});

test("a buyer with no paid order and no account shows no card", async () => {
  const result = await resolveReturnRewards(
    deps({ buyerHasPaidOrder: async () => false }),
  );
  assert.deepEqual(result, {
    summary: null,
    show: false,
    noBuyerSession: false,
  });
});

test("lookup failures never block the page and never fall back to another credential's data", async () => {
  const memberDown = await resolveReturnRewards(
    deps({
      readMember: async () => ({ customerId: "c1" }),
      memberSummary: async () => {
        throw new Error("down");
      },
    }),
  );
  assert.equal(memberDown.show, false);
  assert.equal(memberDown.summary, null);
  const sessionError = await resolveReturnRewards(
    deps({
      readMember: async () => {
        throw new Error("bad session");
      },
    }),
  );
  assert.equal(sessionError.summary, buyerSummary);
  const ambiguous = await resolveReturnRewards(
    deps({
      readBuyer: () => {
        throw new Error("ambiguous cookie");
      },
    }),
  );
  assert.equal(ambiguous.show, false);
  assert.equal(ambiguous.noBuyerSession, true);
});
