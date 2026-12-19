import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_LOYALTY_POLICY,
  LoyaltyInputError,
  calculateOrderEarnPoints,
  calculateRefundClawback,
  computeHoneycombProgress,
  type LoyaltyPolicy,
} from "../../src/domain/loyalty.ts";

test("DEFAULT_LOYALTY_POLICY defines the research-backed 100/500/50/50 5-cell Hive Points policy", () => {
  assert.deepEqual(DEFAULT_LOYALTY_POLICY, {
    pointsPerBar: 100,
    pointsForFreeBar: 500,
    signupBonusPoints: 50,
    feedbackBonusPoints: 50,
    honeycombCells: 5,
  });
});

test("calculateOrderEarnPoints awards exact integer points per bar equivalent and 0 on free $0 voucher orders", () => {
  // Single 4 oz Bar (1.0) -> 100 pts
  assert.equal(
    calculateOrderEarnPoints(
      [{ quantity: 1, barEquivalent: 1 }],
      DEFAULT_LOYALTY_POLICY,
    ),
    100,
  );

  // Single 1 oz Wolf (0.5) -> 50 pts
  assert.equal(
    calculateOrderEarnPoints(
      [{ quantity: 1, barEquivalent: 0.5 }],
      DEFAULT_LOYALTY_POLICY,
    ),
    50,
  );

  // 3-bar bundle -> 300 pts
  assert.equal(
    calculateOrderEarnPoints(
      [{ quantity: 3, barEquivalent: 1 }],
      DEFAULT_LOYALTY_POLICY,
    ),
    300,
  );

  // Mixed formats + default null/undefined barEquivalent (1.0) + explicit ineligible line
  assert.equal(
    calculateOrderEarnPoints([
      { quantity: 2, barEquivalent: 1 },
      { quantity: 1, barEquivalent: 0.5 },
      { quantity: 1, barEquivalent: null },
      { quantity: 1, barEquivalent: 0.25 },
      { quantity: 2, barEquivalent: 1, eligible: false },
    ]),
    375,
  );

  // Empty cart -> 0 pts
  assert.equal(calculateOrderEarnPoints([]), 0);

  // Free $0 voucher orders earn 0 pts across all free-order signals
  assert.equal(
    calculateOrderEarnPoints(
      [{ quantity: 1, barEquivalent: 1 }],
      DEFAULT_LOYALTY_POLICY,
      { totalMinor: 0 },
    ),
    0,
  );
  assert.equal(
    calculateOrderEarnPoints(
      [{ quantity: 1, barEquivalent: 1 }],
      DEFAULT_LOYALTY_POLICY,
      { paymentChannel: "reward_voucher" },
    ),
    0,
  );
  assert.equal(
    calculateOrderEarnPoints([
      { quantity: 1, barEquivalent: 1, priceMinor: 0 },
    ]),
    0,
  );

  // Alternative stamp-scale policy (1 stamp/bar, 5 = free)
  const stampPolicy: LoyaltyPolicy = {
    pointsPerBar: 1,
    pointsForFreeBar: 5,
    feedbackBonusPoints: 1,
    honeycombCells: 5,
  };
  assert.equal(
    calculateOrderEarnPoints([{ quantity: 3, barEquivalent: 1 }], stampPolicy),
    3,
  );

  // Invalid inputs fail closed
  for (const badLines of [
    [{ quantity: -1, barEquivalent: 1 }],
    [{ quantity: 1.5, barEquivalent: 1 }],
    [{ quantity: 1, barEquivalent: -0.5 }],
    [{ quantity: 1, barEquivalent: Number.NaN }],
  ]) {
    assert.throws(() => calculateOrderEarnPoints(badLines), LoyaltyInputError);
  }
});

test("computeHoneycombProgress models 0 pts, 50 pts endowed progress, 250 pts mid-cycle, and 500+ pts redeemable states", () => {
  // 0 pts: all 5 empty
  const zero = computeHoneycombProgress(0);
  assert.equal(zero.pointsBalance, 0);
  assert.equal(zero.pointsForFreeBar, 500);
  assert.equal(zero.redeemableFreeBars, 0);
  assert.equal(zero.cyclePoints, 0);
  assert.equal(zero.pointsRemaining, 500);
  assert.deepEqual(
    zero.cells,
    [0, 1, 2, 3, 4].map((index) => ({
      index,
      fill: "empty",
      percent: 0,
      pointsInCell: 0,
    })),
  );

  // 50 pts (Endowed Progress from tester feedback): Cell 0 partial 50%
  const endowed = computeHoneycombProgress(50);
  assert.equal(endowed.redeemableFreeBars, 0);
  assert.equal(endowed.cyclePoints, 50);
  assert.equal(endowed.pointsRemaining, 450);
  assert.deepEqual(endowed.cells[0], {
    index: 0,
    fill: "partial",
    percent: 50,
    pointsInCell: 50,
  });
  assert.equal(
    endowed.cells.slice(1).every((cell) => cell.fill === "empty"),
    true,
  );

  // 250 pts: Cells 0-1 full, Cell 2 partial 50%, Cells 3-4 empty
  const half = computeHoneycombProgress(250);
  assert.equal(half.redeemableFreeBars, 0);
  assert.equal(half.cyclePoints, 250);
  assert.equal(half.pointsRemaining, 250);
  assert.deepEqual(half.cells, [
    { index: 0, fill: "full", percent: 100, pointsInCell: 100 },
    { index: 1, fill: "full", percent: 100, pointsInCell: 100 },
    { index: 2, fill: "partial", percent: 50, pointsInCell: 50 },
    { index: 3, fill: "empty", percent: 0, pointsInCell: 0 },
    { index: 4, fill: "empty", percent: 0, pointsInCell: 0 },
  ]);

  // 500 pts: all 5 full, 1 redeemable free bar
  const ready = computeHoneycombProgress(500);
  assert.equal(ready.redeemableFreeBars, 1);
  assert.equal(ready.cyclePoints, 500);
  assert.equal(ready.pointsRemaining, 0);
  assert.equal(
    ready.cells.every(
      (cell) =>
        cell.fill === "full" &&
        cell.percent === 100 &&
        cell.pointsInCell === 100,
    ),
    true,
  );

  // 1150 pts (500+): all 5 full, 2 redeemable free bars
  const multi = computeHoneycombProgress(1150);
  assert.equal(multi.pointsBalance, 1150);
  assert.equal(multi.redeemableFreeBars, 2);
  assert.equal(multi.cyclePoints, 500);
  assert.equal(multi.pointsRemaining, 0);
  assert.equal(
    multi.cells.every((cell) => cell.fill === "full" && cell.percent === 100),
    true,
  );

  // Invalid balance / policy fails closed
  for (const bad of [-1, 10.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => computeHoneycombProgress(bad), LoyaltyInputError);
  }
  assert.throws(
    () =>
      computeHoneycombProgress(100, {
        ...DEFAULT_LOYALTY_POLICY,
        honeycombCells: 0,
      }),
    LoyaltyInputError,
  );
});

test("calculateRefundClawback clamps nextBalance at >= 0 and reports unrecoveredShortfall for audit logs", () => {
  // Full recovery
  assert.deepEqual(calculateRefundClawback(200, 350), {
    clawbackDelta: -200,
    nextBalance: 150,
    unrecoveredShortfall: 0,
  });

  // Exact zero balance
  assert.deepEqual(calculateRefundClawback(200, 200), {
    clawbackDelta: -200,
    nextBalance: 0,
    unrecoveredShortfall: 0,
  });

  // Already partially redeemed -> clamp at 0 and report shortfall
  assert.deepEqual(calculateRefundClawback(300, 100), {
    clawbackDelta: -100,
    nextBalance: 0,
    unrecoveredShortfall: 200,
  });

  // Balance already 0 -> zero delta (not -0) and full shortfall
  const zeroBal = calculateRefundClawback(200, 0);
  assert.deepEqual(zeroBal, {
    clawbackDelta: 0,
    nextBalance: 0,
    unrecoveredShortfall: 200,
  });
  assert.equal(Object.is(zeroBal.clawbackDelta, 0), true);

  // 0 original earned -> no-op
  assert.deepEqual(calculateRefundClawback(0, 150), {
    clawbackDelta: 0,
    nextBalance: 150,
    unrecoveredShortfall: 0,
  });

  // Invalid inputs fail closed
  for (const [earned, balance] of [
    [-1, 100],
    [100, -1],
    [10.5, 100],
    [100, Number.NaN],
  ] as const) {
    assert.throws(
      () => calculateRefundClawback(earned, balance),
      LoyaltyInputError,
    );
  }
});
