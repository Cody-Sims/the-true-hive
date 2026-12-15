import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_FREE_BAR_MAX_VALUE_MINOR,
  PromotionInputError,
  STRIPE_MIN_TOTAL_MINOR,
  normalizePromoCode,
  quoteCart,
  type PromotionRule,
  type QuoteLineInput,
  type VoucherRule,
} from "../../src/domain/promotions.ts";

const NOW = "2026-12-15T12:00:00.000Z";

function soapLine(overrides: Partial<QuoteLineInput> = {}): QuoteLineInput {
  return {
    variantKey: "the-true-soap-4oz-bar",
    productKey: "the-true-soap",
    category: "soap",
    lineKey: "the-true-soap",
    label: "4 oz Bar",
    quantity: 1,
    priceMinor: 1200,
    barEquivalent: 1,
    ...overrides,
  };
}

const BUNDLE_3_FOR_25: PromotionRule = {
  promoKey: "bundle-3-for-25",
  code: null,
  label: "3-for-$25 Soap Bundle",
  kind: "bundle_fixed_price",
  autoApply: true,
  bundleQty: 3,
  bundlePriceMinor: 2500,
  eligibleCategory: "soap",
  eligibleLineKey: null,
  active: true,
};

const FIRST25_PROMO: PromotionRule = {
  promoKey: "first-25",
  code: "FIRST25",
  label: "First Bar 25% Off",
  kind: "percent_off",
  percentBps: 2500,
  eligibleCategory: "soap",
  firstOrderOnly: true,
  startsAt: "2026-12-01T00:00:00.000Z",
  endsAt: "2026-12-31T23:59:59.000Z",
  maxRedemptions: 100,
  redemptionCount: 10,
  active: true,
};

const FREE_BAR_VOUCHER: VoucherRule = {
  voucherId: "vch-free-1",
  code: "FREE-8N2P",
  label: "Free Bar Reward Voucher",
  kind: "free_bar",
  state: "active",
  maxValueMinor: DEFAULT_FREE_BAR_MAX_VALUE_MINOR,
};

test("empty cart produces zeroed quote without discounts or nudges", () => {
  assert.deepEqual(
    quoteCart({ lines: [], promotions: [BUNDLE_3_FOR_25], now: NOW }),
    {
      subtotalMinor: 0,
      discountMinor: 0,
      totalMinor: 0,
      appliedKind: "none",
      appliedKey: null,
      appliedCode: null,
      appliedLabel: null,
      bundleNudge: null,
      stackingBlockedReason: null,
      standaloneFreeBarEligible: false,
    },
  );
});

test("bundle_fixed_price computes exact integer-cent discounts, sorts mixed unit prices descending, and emits nudges", () => {
  // 3 identical $12 bars -> $25 exact
  const exact3 = quoteCart({
    lines: [soapLine({ quantity: 3, priceMinor: 1200 })],
    promotions: [BUNDLE_3_FOR_25],
    now: NOW,
  });
  assert.equal(exact3.subtotalMinor, 3600);
  assert.equal(exact3.discountMinor, 1100);
  assert.equal(exact3.totalMinor, 2500);
  assert.equal(exact3.appliedKind, "promotion");
  assert.equal(exact3.appliedKey, "bundle-3-for-25");
  assert.equal(exact3.bundleNudge, null);
  assert.equal(exact3.standaloneFreeBarEligible, false);

  // 4 mixed bars: 2 @ $12 + 2 @ $10 -> top 3 ($12+$12+$10 = $34) bundled to $25 => $9 off, $35 total
  const mixed4 = quoteCart({
    lines: [
      soapLine({
        variantKey: "coconut-bar",
        productKey: "coconut-milk-delight",
        lineKey: "coconut-milk-soap",
        quantity: 2,
        priceMinor: 1000,
      }),
      soapLine({ quantity: 2, priceMinor: 1200 }),
    ],
    promotions: [BUNDLE_3_FOR_25],
    now: NOW,
  });
  assert.equal(mixed4.subtotalMinor, 4400);
  assert.equal(mixed4.discountMinor, 900);
  assert.equal(mixed4.totalMinor, 3500);
  assert.equal(mixed4.bundleNudge, null);

  // 6 bars @ $10 -> 2 complete bundles = $50 ($10 off)
  const sixBars = quoteCart({
    lines: [soapLine({ quantity: 6, priceMinor: 1000 })],
    promotions: [BUNDLE_3_FOR_25],
    now: NOW,
  });
  assert.equal(sixBars.subtotalMinor, 6000);
  assert.equal(sixBars.discountMinor, 1000);
  assert.equal(sixBars.totalMinor, 5000);

  // Non-soap items excluded from soap bundle
  const withHoney = quoteCart({
    lines: [
      soapLine({ quantity: 2, priceMinor: 1200 }),
      {
        variantKey: "wildflower-honey-12oz",
        productKey: "wildflower-honey",
        category: "honey",
        lineKey: null,
        label: "12 oz Jar",
        quantity: 1,
        priceMinor: 1500,
        barEquivalent: null,
      },
    ],
    promotions: [BUNDLE_3_FOR_25],
    now: NOW,
  });
  assert.equal(withHoney.subtotalMinor, 3900);
  assert.equal(withHoney.discountMinor, 0);
  assert.equal(withHoney.appliedKind, "none");
  assert.equal(
    withHoney.bundleNudge,
    "Add 1 more eligible bar to unlock the 3-for-$25 bundle!",
  );

  // 5 bars triggers nudge for next bundle while applying 1st bundle
  const fiveBars = quoteCart({
    lines: [soapLine({ quantity: 5, priceMinor: 1200 })],
    promotions: [BUNDLE_3_FOR_25],
    now: NOW,
  });
  assert.equal(fiveBars.discountMinor, 1100);
  assert.equal(fiveBars.totalMinor, 4900);
  assert.equal(
    fiveBars.bundleNudge,
    "Add 1 more eligible bar to unlock the 3-for-$25 bundle!",
  );

  // Never raises price when bundle price exceeds unit sum (3x $8 = $24 vs $25 bundle)
  const cheaperThanBundle = quoteCart({
    lines: [soapLine({ quantity: 3, priceMinor: 800 })],
    promotions: [BUNDLE_3_FOR_25],
    now: NOW,
  });
  assert.equal(cheaperThanBundle.discountMinor, 0);
  assert.equal(cheaperThanBundle.totalMinor, 2400);
  assert.equal(cheaperThanBundle.appliedKind, "none");
});

test("percent_off enforces exact rounding, maxDiscountMinor, firstOrderOnly, time window, and maxRedemptions", () => {
  // Exact rounding: 1199 * 2500 / 10000 = 299.75 -> 300
  const rounded = quoteCart({
    lines: [soapLine({ priceMinor: 1199 })],
    promotions: [FIRST25_PROMO],
    enteredCode: "  first25 ",
    isFirstOrder: true,
    now: NOW,
  });
  assert.equal(rounded.discountMinor, 300);
  assert.equal(rounded.totalMinor, 899);
  assert.equal(rounded.appliedKind, "promotion");
  assert.equal(rounded.appliedCode, "FIRST25");

  // Clamped by maxDiscountMinor
  const capped = quoteCart({
    lines: [soapLine({ quantity: 4, priceMinor: 1200 })],
    promotions: [{ ...FIRST25_PROMO, maxDiscountMinor: 500 }],
    enteredCode: "FIRST25",
    isFirstOrder: true,
    now: NOW,
  });
  assert.equal(capped.discountMinor, 500);
  assert.equal(capped.totalMinor, 4300);

  // Blocked for repeat customer or omitted isFirstOrder (fail closed)
  for (const isFirstOrder of [false, undefined]) {
    const blocked = quoteCart({
      lines: [soapLine()],
      promotions: [FIRST25_PROMO],
      enteredCode: "FIRST25",
      ...(isFirstOrder !== undefined ? { isFirstOrder } : {}),
      now: NOW,
    });
    assert.equal(blocked.discountMinor, 0);
    assert.equal(blocked.appliedKind, "none");
  }

  // Time window enforcement (before startsAt / after endsAt)
  assert.equal(
    quoteCart({
      lines: [soapLine()],
      promotions: [FIRST25_PROMO],
      enteredCode: "FIRST25",
      isFirstOrder: true,
      now: "2026-11-30T23:59:59.000Z",
    }).discountMinor,
    0,
  );
  assert.equal(
    quoteCart({
      lines: [soapLine()],
      promotions: [FIRST25_PROMO],
      enteredCode: "FIRST25",
      isFirstOrder: true,
      now: "2027-01-01T00:00:00.000Z",
    }).discountMinor,
    0,
  );

  // Exhausted maxRedemptions
  assert.equal(
    quoteCart({
      lines: [soapLine()],
      promotions: [{ ...FIRST25_PROMO, redemptionCount: 100 }],
      enteredCode: "FIRST25",
      isFirstOrder: true,
      now: NOW,
    }).discountMinor,
    0,
  );
});

test("fixed_off applies bounded fixed cent reduction scoped by eligibleLineKey", () => {
  const linePromo: PromotionRule = {
    promoKey: "true-soap-5off",
    code: "TRUE5",
    label: "$5 Off The True Soap",
    kind: "fixed_off",
    amountMinor: 500,
    eligibleLineKey: "the-true-soap",
    active: true,
  };

  const result = quoteCart({
    lines: [
      soapLine({
        variantKey: "coconut-bar",
        productKey: "coconut-milk-delight",
        lineKey: "coconut-milk-soap",
        priceMinor: 1200,
      }),
      soapLine({ priceMinor: 400 }),
    ],
    promotions: [linePromo],
    enteredCode: "TRUE5",
    now: NOW,
  });
  // Eligible subtotal is 400 (< 500), so clamped to 400
  assert.equal(result.subtotalMinor, 1600);
  assert.equal(result.discountMinor, 400);
  assert.equal(result.totalMinor, 1200);
});

test("free_bar voucher supports standalone $0 redemption, caps at maxValueMinor, and covers at most 1 bar", () => {
  // 1x $12 bar -> $0 standalone free bar eligible!
  const free12 = quoteCart({
    lines: [soapLine({ priceMinor: 1200 })],
    voucher: FREE_BAR_VOUCHER,
    now: NOW,
  });
  assert.equal(free12.subtotalMinor, 1200);
  assert.equal(free12.discountMinor, 1200);
  assert.equal(free12.totalMinor, 0);
  assert.equal(free12.appliedKind, "voucher");
  assert.equal(free12.appliedCode, "FREE-8N2P");
  assert.equal(free12.standaloneFreeBarEligible, true);

  // 1x $10 bar -> $0 standalone free bar eligible!
  const free10 = quoteCart({
    lines: [soapLine({ priceMinor: 1000 })],
    voucher: FREE_BAR_VOUCHER,
    now: NOW,
  });
  assert.equal(free10.discountMinor, 1000);
  assert.equal(free10.totalMinor, 0);
  assert.equal(free10.standaloneFreeBarEligible, true);

  // 1x $15 specialty bar -> capped at $12, buyer pays $3 difference via Stripe
  const premium = quoteCart({
    lines: [soapLine({ priceMinor: 1500 })],
    voucher: FREE_BAR_VOUCHER,
    now: NOW,
  });
  assert.equal(premium.discountMinor, 1200);
  assert.equal(premium.totalMinor, 300);
  assert.equal(premium.standaloneFreeBarEligible, false);

  // 2x $12 bars -> covers only 1 bar
  const twoBars = quoteCart({
    lines: [soapLine({ quantity: 2, priceMinor: 1200 })],
    voucher: FREE_BAR_VOUCHER,
    now: NOW,
  });
  assert.equal(twoBars.discountMinor, 1200);
  assert.equal(twoBars.totalMinor, 1200);
  assert.equal(twoBars.standaloneFreeBarEligible, false);

  // Non-active or expired voucher ignored
  assert.equal(
    quoteCart({
      lines: [soapLine()],
      voucher: { ...FREE_BAR_VOUCHER, state: "redeemed" },
      now: NOW,
    }).discountMinor,
    0,
  );
  assert.equal(
    quoteCart({
      lines: [soapLine()],
      voucher: {
        ...FREE_BAR_VOUCHER,
        expiresAt: "2026-12-14T23:59:59.000Z",
      },
      now: NOW,
    }).discountMinor,
    0,
  );
});

test("anti-stacking guardrail enforces max 1 discount per cart and explains why stacking was blocked", () => {
  // FIRST25 ($3 off) vs hive_ref referral ($3 off) on 1 bar -> exact tie picks explicit code, NEVER $6 off
  const codeVsReferral = quoteCart({
    lines: [soapLine({ priceMinor: 1200 })],
    promotions: [FIRST25_PROMO],
    enteredCode: "FIRST25",
    referral: {
      code: "HIVE-7K4M",
      label: "Friend Referral 25% Off",
      percentBps: 2500,
    },
    isFirstOrder: true,
    now: NOW,
  });
  assert.equal(codeVsReferral.discountMinor, 300);
  assert.equal(codeVsReferral.totalMinor, 900);
  assert.equal(codeVsReferral.appliedKind, "promotion");
  assert.equal(codeVsReferral.appliedCode, "FIRST25");
  assert.ok(codeVsReferral.stackingBlockedReason);
  assert.match(codeVsReferral.stackingBlockedReason, /one discount/i);

  // FIRST25 ($9 off) vs auto 3-for-$25 bundle ($11 off) on 3 bars -> bundle wins ($11 off), NEVER $20 off
  const codeVsBundle = quoteCart({
    lines: [soapLine({ quantity: 3, priceMinor: 1200 })],
    promotions: [BUNDLE_3_FOR_25, FIRST25_PROMO],
    enteredCode: "FIRST25",
    isFirstOrder: true,
    now: NOW,
  });
  assert.equal(codeVsBundle.discountMinor, 1100);
  assert.equal(codeVsBundle.totalMinor, 2500);
  assert.equal(codeVsBundle.appliedKind, "promotion");
  assert.equal(codeVsBundle.appliedKey, "bundle-3-for-25");
  assert.ok(codeVsBundle.stackingBlockedReason);

  // Free Bar voucher ($12 off) vs auto 3-for-$25 bundle ($11 off) + FIRST25 + referral -> voucher wins ($12 off)
  const allFour = quoteCart({
    lines: [soapLine({ quantity: 3, priceMinor: 1200 })],
    promotions: [BUNDLE_3_FOR_25, FIRST25_PROMO],
    enteredCode: "FIRST25",
    referral: { code: "HIVE-7K4M", percentBps: 2500 },
    voucher: FREE_BAR_VOUCHER,
    isFirstOrder: true,
    now: NOW,
  });
  assert.equal(allFour.discountMinor, 1200);
  assert.equal(allFour.totalMinor, 2400);
  assert.equal(allFour.appliedKind, "voucher");
  assert.equal(allFour.standaloneFreeBarEligible, false);
  assert.ok(allFour.stackingBlockedReason);
});

test("Stripe minimum guardrail caps non-standalone discounts so totalMinor stays >= 50 cents", () => {
  // 100% percent_off promo cannot create a $0 Stripe order
  const fullPercentPromo: PromotionRule = {
    promoKey: "comp-100",
    code: "COMP100",
    label: "100% Off Promo",
    kind: "percent_off",
    percentBps: 10000,
    active: true,
  };
  const cappedPromo = quoteCart({
    lines: [soapLine({ priceMinor: 1000 })],
    promotions: [fullPercentPromo],
    enteredCode: "COMP100",
    now: NOW,
  });
  assert.equal(cappedPromo.totalMinor, STRIPE_MIN_TOTAL_MINOR);
  assert.equal(cappedPromo.discountMinor, 950);
  assert.equal(cappedPromo.standaloneFreeBarEligible, false);

  // fixed_off matching full subtotal also keeps >= 50c for Stripe
  const fixedFull: PromotionRule = {
    promoKey: "fixed-12",
    code: "TAKE12",
    label: "$12 Off",
    kind: "fixed_off",
    amountMinor: 1200,
    active: true,
  };
  const cappedFixed = quoteCart({
    lines: [soapLine({ priceMinor: 1200 })],
    promotions: [fixedFull],
    enteredCode: "TAKE12",
    now: NOW,
  });
  assert.equal(cappedFixed.totalMinor, 50);
  assert.equal(cappedFixed.discountMinor, 1150);
  assert.equal(cappedFixed.standaloneFreeBarEligible, false);

  // Partial free_bar voucher leaving 30c remainder (< 50c Stripe minimum) caps discount to leave 50c
  const partialFreeBar = quoteCart({
    lines: [soapLine({ priceMinor: 1230 })],
    voucher: FREE_BAR_VOUCHER,
    now: NOW,
  });
  assert.equal(partialFreeBar.totalMinor, 50);
  assert.equal(partialFreeBar.discountMinor, 1180);
  assert.equal(partialFreeBar.standaloneFreeBarEligible, false);

  // percent_off voucher obeys Stripe minimum too
  const pctVoucher = quoteCart({
    lines: [soapLine({ priceMinor: 1000 })],
    voucher: {
      voucherId: "vch-pct-1",
      code: "PCT-100",
      kind: "percent_off",
      percentBps: 10000,
      state: "active",
    },
    now: NOW,
  });
  assert.equal(pctVoucher.totalMinor, 50);
  assert.equal(pctVoucher.discountMinor, 950);
  assert.equal(pctVoucher.standaloneFreeBarEligible, false);
});

test("invalid quote lines and malformed promo codes fail closed with PromotionInputError", () => {
  assert.equal(normalizePromoCode("  first25 "), "FIRST25");
  assert.throws(() => normalizePromoCode(""), PromotionInputError);
  assert.throws(() => normalizePromoCode("BAD CODE!"), PromotionInputError);

  for (const badLine of [
    soapLine({ quantity: 0 }),
    soapLine({ quantity: 1.5 }),
    soapLine({ priceMinor: 0 }),
    soapLine({ priceMinor: -100 }),
    soapLine({ variantKey: "" }),
    soapLine({ barEquivalent: -1 }),
  ]) {
    assert.throws(
      () => quoteCart({ lines: [badLine], now: NOW }),
      PromotionInputError,
    );
  }
});
