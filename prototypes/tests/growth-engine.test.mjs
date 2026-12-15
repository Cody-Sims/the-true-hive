import test from "node:test";
import assert from "node:assert/strict";
import {
  FEEDBACK_BONUS_POINTS,
  FIRST_ORDER_CODE,
  POINTS_FOR_FREE_BAR,
  addCartBar,
  claimFreeBarVoucher,
  confirmStandaloneFreeBarPickup,
  createGrowthPrototypeState,
  filterCatalogProducts,
  formatMoney,
  generateQrSvg,
  getCardTemplateSpec,
  getGrowthMetrics,
  getHoneycombCells,
  getSiblingScents,
  quoteCart,
  setCartItemQty,
  setLoyaltyPreset,
  submitTesterFeedback,
  summarizeLongevity,
  toggleStandaloneFreeBar,
} from "../growth-engine/model.mjs";

test("catalog models all six soap lines, scent filtering, search indexing, and sibling scent switching", () => {
  const state = createGrowthPrototypeState();
  assert.deepEqual(
    state.lines.map((line) => line.title),
    [
      "The True Soap",
      "Coconut Milk Soap",
      "Goat Milk Soap",
      "Tallow Soap",
      "Design Soaps",
      "Raging Alcoholic",
    ],
  );

  for (const product of state.products) {
    assert.ok(
      state.lines.some((line) => line.key === product.lineKey),
      `product ${product.productKey} maps to a known soap line`,
    );
    const formatLabels = product.variants.map((variant) => variant.label);
    assert.ok(formatLabels.includes("4 oz Bar"), `${product.productKey} includes 4 oz Bar`);
    assert.ok(formatLabels.includes("4 oz Wolf Mold"), `${product.productKey} includes 4 oz Wolf Mold`);
  }

  const trueLine = filterCatalogProducts(state, { lineKey: "the-true-soap" });
  assert.ok(trueLine.length >= 3, "The True Soap exposes multiple scents for switching");
  assert.ok(trueLine.every((product) => product.lineKey === "the-true-soap"));

  const byIngredient = filterCatalogProducts(state, { query: "mango butter" });
  assert.ok(byIngredient.length >= 1, "search indexes ingredient text");
  assert.ok(byIngredient.every((product) => product.lineKey === "coconut-milk-soap"));

  const byFormat = filterCatalogProducts(state, { query: "Wolf Mold" });
  assert.equal(byFormat.length, state.products.length, "search indexes variant format labels");

  const siblings = getSiblingScents(state, trueLine[0].productKey);
  assert.equal(siblings.length, trueLine.length);
  assert.ok(siblings.some((entry) => entry.productKey !== trueLine[0].productKey));
});

test("QR tester feedback grants +50 endowed progress points without review-gating and preserves FTC flags", () => {
  const state = createGrowthPrototypeState();
  setLoyaltyPreset(state, 0);
  const initialCount = state.feedbackEntries.length;

  const lowRating = submitTesterFeedback(state, {
    sampleCode: "SMP-4K9R",
    productKey: "the-true-soap-vanilla",
    variantKey: "the-true-soap-vanilla-4oz-bar",
    washMethod: "washcloth",
    daysLasted: 19,
    washesLasted: 24,
    storageMethod: "draining_dish",
    comfortScore: 2,
    latherScore: 1,
    scentScore: 2,
    overallScore: 1,
    wouldBuy: "no",
    notes: "Too subtle for me, melted fast with a rough cloth.",
    email: "honest.tester@example.invalid",
    receivedFreeSample: false, // caller attempt to clear immutable FTC flag must be ignored
  });

  assert.equal(lowRating.ok, true);
  assert.equal(lowRating.pointsAwarded, FEEDBACK_BONUS_POINTS);
  assert.equal(state.loyalty.points, 50, "low 1/10 score still awards full +50 Hive Points");
  assert.equal(lowRating.entry.receivedFreeSample, true, "receivedFreeSample is immutable true");
  assert.equal(lowRating.entry.publicQuoteConsent, false, "publicQuoteConsent defaults to false");
  assert.equal(state.feedbackEntries.length, initialCount + 1);
  assert.match(lowRating.referralUrl, /^https:\/\/thetruehive\.com\/r\/HIVE-/);

  const duplicate = submitTesterFeedback(state, {
    sampleCode: "SMP-4K9R",
    productKey: "the-true-soap-vanilla",
    variantKey: "the-true-soap-vanilla-4oz-bar",
    washMethod: "direct_skin",
    daysLasted: 28,
    washesLasted: 32,
    storageMethod: "draining_dish",
    comfortScore: 10,
    latherScore: 10,
    scentScore: 10,
    overallScore: 10,
    wouldBuy: "yes",
    publicQuoteConsent: true,
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "DUPLICATE_SAMPLE");
  assert.equal(state.loyalty.points, 50, "duplicate sample code cannot farm points");

  const consented = submitTesterFeedback(state, {
    sampleCode: "SMP-7M2T",
    productKey: "coconut-milk-teawood",
    variantKey: "coconut-milk-teawood-4oz-bar",
    washMethod: "direct_skin",
    daysLasted: 34,
    washesLasted: 38,
    storageMethod: "draining_dish",
    comfortScore: 9,
    latherScore: 9,
    scentScore: 8,
    overallScore: 9,
    wouldBuy: "yes",
    notes: "Creamy lather and lasted over a month on a draining dish.",
    publicQuoteConsent: true,
  });
  assert.equal(consented.ok, true);
  assert.equal(state.loyalty.points, 100);
  const longevity = summarizeLongevity(state);
  assert.ok(
    longevity.consentedQuotes.some(
      (quote) =>
        quote.id === consented.entry.id && quote.disclosureLabel === "Gifted evaluation bar",
    ),
    "consented public quotes always carry the FTC gifted-sample disclosure badge",
  );
  assert.ok(
    !longevity.consentedQuotes.some((quote) => quote.id === lowRating.entry.id),
    "unconsented feedback never enters public quotes",
  );
});

test("hybrid Hive Points loyalty enforces the 500-point redemption floor and renders 5 honeycomb cells", () => {
  const state = createGrowthPrototypeState();

  setLoyaltyPreset(state, 50);
  const cells50 = getHoneycombCells(state.loyalty.points);
  assert.equal(cells50.length, 5);
  assert.equal(cells50[0].fill, "half");
  assert.equal(cells50[0].percent, 50);
  assert.equal(cells50[1].fill, "empty");

  const blockedAt50 = claimFreeBarVoucher(state);
  assert.equal(blockedAt50.ok, false);
  assert.equal(blockedAt50.code, "INSUFFICIENT_POINTS");
  assert.equal(state.loyalty.points, 50);
  assert.equal(state.loyalty.vouchers.length, 0);

  setLoyaltyPreset(state, 250);
  const cells250 = getHoneycombCells(state.loyalty.points);
  assert.deepEqual(
    cells250.map((cell) => cell.fill),
    ["full", "full", "half", "empty", "empty"],
  );
  assert.equal(claimFreeBarVoucher(state).ok, false);

  setLoyaltyPreset(state, POINTS_FOR_FREE_BAR);
  const cells500 = getHoneycombCells(state.loyalty.points);
  assert.ok(cells500.every((cell) => cell.fill === "full"));

  const claimed = claimFreeBarVoucher(state);
  assert.equal(claimed.ok, true);
  assert.match(claimed.voucher.code, /^FREE-HIVE-\d+$/);
  assert.equal(claimed.voucher.state, "active");
  assert.equal(claimed.balanceAfter, 0);
  assert.equal(state.loyalty.points, 0);
  assert.equal(state.loyalty.ledger[0].type, "voucher_redeem");
  assert.equal(state.loyalty.ledger[0].pointsDelta, -500);
});

test("cart quote engine calculates 3-for-$25 bundles, 2-bar nudge, 25% off codes, single-promo anti-stacking, and $0 free-bar pickup", () => {
  const state = createGrowthPrototypeState();
  const barKey = "the-true-soap-vanilla-4oz-bar";
  const wolfKey = "coconut-milk-teawood-4oz-wolf";

  // 2 bars -> $24.00 with "Add 1 more bar" nudge
  setCartItemQty(state, barKey, 2);
  setCartItemQty(state, wolfKey, 0);
  const twoBarQuote = quoteCart(state);
  assert.equal(twoBarQuote.subtotalMinor, 2400);
  assert.equal(twoBarQuote.discountMinor, 0);
  assert.equal(twoBarQuote.totalMinor, 2400);
  assert.equal(twoBarQuote.bundleNudge?.barsNeeded, 1);
  assert.match(twoBarQuote.bundleNudge?.message ?? "", /Add 1 more/i);

  // Add 1 wolf mold (3 eligible 4 oz bars total) -> automatic 3-for-$25 (-$11.00)
  addCartBar(state, wolfKey, 1);
  const threeBarQuote = quoteCart(state);
  assert.equal(threeBarQuote.subtotalMinor, 3600);
  assert.equal(threeBarQuote.discountMinor, 1100);
  assert.equal(threeBarQuote.totalMinor, 2500);
  assert.equal(threeBarQuote.appliedDiscount?.kind, "bundle");
  assert.equal(threeBarQuote.bundleNudge, null);

  // Attempt to stack FIRST25 on top of 3-for-$25 bundle -> blocked, only 1 promo applies
  state.cart.promoCode = FIRST_ORDER_CODE;
  const stackedBundle = quoteCart(state);
  assert.equal(stackedBundle.stackingBlocked, true);
  assert.equal(stackedBundle.discountMinor, 1100, "does not stack FIRST25 with 3-for-$25");
  assert.equal(stackedBundle.totalMinor, 2500);
  assert.ok(stackedBundle.blockedPromotions.some((item) => item.code === "FIRST25"));

  // Single bar with FIRST25 -> 25% off ($12.00 -> -$3.00 -> $9.00)
  setCartItemQty(state, barKey, 1);
  setCartItemQty(state, wolfKey, 0);
  const first25Quote = quoteCart(state);
  assert.equal(first25Quote.subtotalMinor, 1200);
  assert.equal(first25Quote.discountMinor, 300);
  assert.equal(first25Quote.totalMinor, 900);
  assert.equal(first25Quote.stackingBlocked, false);

  // Attempt to stack referral + FIRST25 on 1 bar -> blocked, only one 25% discount applies
  state.cart.referralApplied = true;
  const stackedReferral = quoteCart(state);
  assert.equal(stackedReferral.stackingBlocked, true);
  assert.equal(stackedReferral.discountMinor, 300, "never stacks referral 25% + FIRST25");
  assert.equal(stackedReferral.totalMinor, 900);

  // Standalone $0 Free Bar pickup toggle
  state.cart.promoCode = "";
  state.cart.referralApplied = false;
  toggleStandaloneFreeBar(state, true);
  const freeBarQuote = quoteCart(state);
  assert.equal(freeBarQuote.subtotalMinor, 1200);
  assert.equal(freeBarQuote.discountMinor, 1200);
  assert.equal(freeBarQuote.totalMinor, 0);
  assert.equal(freeBarQuote.isStandaloneFreePickup, true);
  assert.match(freeBarQuote.checkoutActionLabel, /\$0\.00/);

  // Attempt to stack FIRST25 on top of Free Bar voucher -> blocked, still 1 promo ($0.00)
  const stackedVoucher = quoteCart(state, { promoCode: FIRST_ORDER_CODE });
  assert.equal(stackedVoucher.stackingBlocked, true);
  assert.equal(stackedVoucher.discountMinor, 1200);
  assert.equal(stackedVoucher.totalMinor, 0);

  // Confirming standalone $0 pickup marks voucher redeemed and returns pickup receipt
  const confirmed = confirmStandaloneFreeBarPickup(state);
  assert.equal(confirmed.ok, true);
  assert.equal(confirmed.receipt.totalMinor, 0);
  assert.equal(formatMoney(0), "$0.00");
  assert.equal(formatMoney(-1100), "-$11.00");
});

test("studio longevity summary, retention metrics, and printable 10-up QR card specs stay local with FTC disclosures", () => {
  const state = createGrowthPrototypeState();
  const longevity = summarizeLongevity(state);
  assert.ok(longevity.byWashMethod.length >= 3);
  assert.ok(longevity.byCureAge.length >= 2);
  for (const row of longevity.rows) {
    assert.equal(row.receivedFreeSample, true);
  }

  const metrics = getGrowthMetrics(state);
  assert.ok(metrics.retention30DayPct > 0 && metrics.retention30DayPct <= 100);
  assert.ok(metrics.retention60DayPct > 0 && metrics.retention60DayPct <= 100);

  const general = getCardTemplateSpec("general");
  const tester = getCardTemplateSpec("tester", { sampleCode: "SMP-4K9R" });
  const ambassador = getCardTemplateSpec("ambassador", { referralCode: "HIVE-7K4M" });

  assert.equal(general.sheetCards, 10);
  assert.deepEqual(general.dimensions, { widthIn: 3.5, heightIn: 2.0 });
  assert.match(general.backBody, /FIRST25/);
  assert.match(tester.url, /\/feedback\?s=SMP-4K9R$/);
  assert.match(ambassador.url, /\/r\/HIVE-7K4M$/);
  assert.match(
    ambassador.backBody,
    /25% off.*free bar/i,
    "ambassador referral card discloses mutual reward clearly per FTC 16 CFR Part 255",
  );

  const svg = generateQrSvg(ambassador.url, "Ambassador referral QR");
  assert.match(svg, /^<svg\b/);
  assert.doesNotMatch(svg, /https?:\/\//i, "inline SVG QR uses zero remote asset URLs");
  assert.equal(svg, generateQrSvg(ambassador.url, "Ambassador referral QR"), "QR SVG is deterministic");
});
