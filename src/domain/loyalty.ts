export class LoyaltyInputError extends Error {
  readonly code = "INVALID_LOYALTY_INPUT";
  constructor(message: string) {
    super(message);
    this.name = "LoyaltyInputError";
  }
}

export interface LoyaltyPolicy {
  readonly pointsPerBar: number;
  readonly pointsForFreeBar: number;
  readonly signupBonusPoints?: number;
  readonly feedbackBonusPoints: number;
  readonly honeycombCells: number;
}

export const DEFAULT_LOYALTY_POLICY: LoyaltyPolicy = Object.freeze({
  pointsPerBar: 100,
  pointsForFreeBar: 500,
  signupBonusPoints: 50,
  feedbackBonusPoints: 50,
  honeycombCells: 5,
});

export interface LoyaltyOrderLineInput {
  quantity: number;
  barEquivalent?: number | null | undefined;
  eligible?: boolean | undefined;
  priceMinor?: number | null | undefined;
}

export interface OrderEarnOptions {
  totalMinor?: number | null | undefined;
  paymentChannel?: "stripe" | "reward_voucher" | "stand_sale" | undefined;
}

export interface HoneycombCell {
  index: number;
  fill: "full" | "partial" | "empty";
  percent: number;
  pointsInCell: number;
}

export interface HoneycombProgress {
  pointsBalance: number;
  pointsForFreeBar: number;
  redeemableFreeBars: number;
  cyclePoints: number;
  pointsRemaining: number;
  cells: HoneycombCell[];
}

export interface RefundClawbackResult {
  clawbackDelta: number;
  nextBalance: number;
  unrecoveredShortfall: number;
}

function positiveInt(value: unknown, max: number, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value > max
  ) {
    throw new LoyaltyInputError(
      `${label} must be a whole number between 1 and ${max}.`,
    );
  }
  return value;
}

function nonNegativeInt(value: unknown, max: number, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > max
  ) {
    throw new LoyaltyInputError(
      `${label} must be a non-negative whole number.`,
    );
  }
  return value;
}

function validatePolicy(policy: LoyaltyPolicy): LoyaltyPolicy {
  if (!policy || typeof policy !== "object") {
    throw new LoyaltyInputError("A valid loyalty policy is required.");
  }
  positiveInt(policy.pointsPerBar, 100_000, "pointsPerBar");
  positiveInt(policy.pointsForFreeBar, 1_000_000, "pointsForFreeBar");
  nonNegativeInt(policy.feedbackBonusPoints, 100_000, "feedbackBonusPoints");
  positiveInt(policy.honeycombCells, 20, "honeycombCells");
  if (policy.pointsForFreeBar < policy.honeycombCells) {
    throw new LoyaltyInputError(
      "pointsForFreeBar must be at least honeycombCells.",
    );
  }
  return policy;
}

export function calculateOrderEarnPoints(
  lines: readonly LoyaltyOrderLineInput[],
  policy: LoyaltyPolicy = DEFAULT_LOYALTY_POLICY,
  options?: OrderEarnOptions,
): number {
  validatePolicy(policy);
  if (!Array.isArray(lines)) {
    throw new LoyaltyInputError("Order lines must be an array.");
  }

  if (options?.totalMinor !== undefined && options.totalMinor !== null) {
    nonNegativeInt(options.totalMinor, Number.MAX_SAFE_INTEGER, "totalMinor");
  }

  for (const line of lines) {
    if (!line || typeof line !== "object") {
      throw new LoyaltyInputError("Each order line must be an object.");
    }
    nonNegativeInt(line.quantity, 10_000, "quantity");
    if (line.barEquivalent !== undefined && line.barEquivalent !== null) {
      if (
        typeof line.barEquivalent !== "number" ||
        !Number.isFinite(line.barEquivalent) ||
        line.barEquivalent < 0 ||
        line.barEquivalent > 1000
      ) {
        throw new LoyaltyInputError(
          "barEquivalent must be a non-negative finite number.",
        );
      }
    }
    if (line.priceMinor !== undefined && line.priceMinor !== null) {
      nonNegativeInt(line.priceMinor, Number.MAX_SAFE_INTEGER, "priceMinor");
    }
  }

  if (
    options?.paymentChannel === "reward_voucher" ||
    options?.totalMinor === 0
  ) {
    return 0;
  }

  let totalPoints = 0;
  for (const line of lines) {
    if (
      line.eligible === false ||
      line.priceMinor === 0 ||
      line.quantity === 0
    ) {
      continue;
    }
    const barEquivalent = line.barEquivalent ?? 1;
    if (barEquivalent === 0) continue;
    totalPoints += Math.round(
      line.quantity * barEquivalent * policy.pointsPerBar,
    );
  }

  if (!Number.isSafeInteger(totalPoints)) {
    throw new LoyaltyInputError("Earned points exceed safe integer bounds.");
  }
  return totalPoints;
}

export function computeHoneycombProgress(
  pointsBalance: number,
  policy: LoyaltyPolicy = DEFAULT_LOYALTY_POLICY,
): HoneycombProgress {
  validatePolicy(policy);
  const balance = nonNegativeInt(
    pointsBalance,
    Number.MAX_SAFE_INTEGER,
    "pointsBalance",
  );
  const { pointsForFreeBar, honeycombCells } = policy;

  const redeemableFreeBars = Math.floor(balance / pointsForFreeBar);
  const cyclePoints = Math.min(balance, pointsForFreeBar);
  const pointsRemaining = Math.max(0, pointsForFreeBar - balance);

  const cells: HoneycombCell[] = [];
  for (let index = 0; index < honeycombCells; index++) {
    const cellStart = Math.round((index * pointsForFreeBar) / honeycombCells);
    const cellEnd = Math.round(
      ((index + 1) * pointsForFreeBar) / honeycombCells,
    );
    const cellCapacity = cellEnd - cellStart;
    const pointsInCell = Math.max(
      0,
      Math.min(cellCapacity, cyclePoints - cellStart),
    );
    const percent =
      cellCapacity <= 0 ? 100 : Math.round((pointsInCell / cellCapacity) * 100);
    const fill: HoneycombCell["fill"] =
      pointsInCell >= cellCapacity
        ? "full"
        : pointsInCell > 0
          ? "partial"
          : "empty";
    cells.push({ index, fill, percent, pointsInCell });
  }

  return {
    pointsBalance: balance,
    pointsForFreeBar,
    redeemableFreeBars,
    cyclePoints,
    pointsRemaining,
    cells,
  };
}

export function calculateRefundClawback(
  originalEarnedPoints: number,
  currentBalance: number,
): RefundClawbackResult {
  const earned = nonNegativeInt(
    originalEarnedPoints,
    Number.MAX_SAFE_INTEGER,
    "originalEarnedPoints",
  );
  const balance = nonNegativeInt(
    currentBalance,
    Number.MAX_SAFE_INTEGER,
    "currentBalance",
  );

  const recovered = Math.min(earned, balance);
  const clawbackDelta = recovered === 0 ? 0 : -recovered;
  const nextBalance = balance - recovered;
  const unrecoveredShortfall = earned - recovered;

  return {
    clawbackDelta,
    nextBalance,
    unrecoveredShortfall,
  };
}

export interface OrderPointsNotice {
  heading: string;
  copy: string;
}

/** Copy for the guest checkout-return card: points from the buyer's own order only. */
export function describeOrderPoints(
  orderPointsEarned: number,
  loyaltyEnabled: boolean,
): OrderPointsNotice {
  if (!loyaltyEnabled) {
    return {
      heading: "Hive Points are paused",
      copy: "Points are not being earned right now. Your order is unaffected.",
    };
  }
  if (orderPointsEarned > 0) {
    return {
      heading: `You earned ${orderPointsEarned} Hive Points on this order`,
      copy: "Sign in to Hive Rewards with the email you used at checkout to keep and spend them.",
    };
  }
  return {
    heading: "Hive Points for this order",
    copy: "Points from this order appear here once your payment is confirmed. Sign in to Hive Rewards with the email you used at checkout to keep and spend them.",
  };
}
