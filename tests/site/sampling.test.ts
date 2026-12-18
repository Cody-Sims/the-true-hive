import assert from "node:assert/strict";
import test from "node:test";
import {
  SamplingInputError,
  STORAGE_METHODS,
  WASH_METHODS,
  WOULD_BUY_OPTIONS,
  classifyCureAgeBucket,
  computeMedian,
  summarizeLongevityByGroup,
  validateSampleCode,
  validateSampleDistribution,
  validateSampleFeedback,
  type LongevityRecord,
  type SampleFeedbackInput,
} from "../../src/domain/sampling.ts";

function baseFeedback(
  overrides: Partial<SampleFeedbackInput> = {},
): SampleFeedbackInput {
  return {
    sampleCode: "smp-4k9r",
    productKey: "the-true-soap",
    variantKey: "the-true-soap-4oz-bar",
    washMethod: "direct_skin",
    storageMethod: "draining_dish",
    daysLasted: 28,
    washesLasted: 42,
    comfortScore: 9,
    latherScore: 8,
    scentScore: 9,
    overallScore: 9,
    wouldBuy: "yes",
    notes: "  Held its shape well on a slatted dish.  ",
    receivedFreeSample: true,
    publicQuoteConsent: true,
    email: "  Tester+Bar1@Example.COM ",
    ...overrides,
  };
}

test("validateSampleCode trims, uppercases, and enforces strict length and character bounds", () => {
  assert.equal(validateSampleCode("  smp-4k9r  "), "SMP-4K9R");
  assert.equal(validateSampleCode("a123"), "A123");
  assert.equal(validateSampleCode("A".repeat(32)), "A".repeat(32));
  assert.equal(validateSampleCode("9-Z0-TEST-2026"), "9-Z0-TEST-2026");

  for (const invalid of [
    "",
    "   ",
    "A12",
    "A".repeat(33),
    "-SMP-4K9R",
    "SMP_4K9R",
    "SMP 4K9R",
    "SMP-4K9R!",
    "SMP-4K9R\n",
    null,
    undefined,
    12345,
  ]) {
    assert.throws(
      () => validateSampleCode(invalid),
      SamplingInputError,
      String(invalid),
    );
  }
});

test("validateSampleFeedback validates normal, optional, and boundary inputs", () => {
  const valid = validateSampleFeedback(baseFeedback());
  assert.deepEqual(valid, {
    sampleCode: "SMP-4K9R",
    productKey: "the-true-soap",
    variantKey: "the-true-soap-4oz-bar",
    washMethod: "direct_skin",
    storageMethod: "draining_dish",
    daysLasted: 28,
    washesLasted: 42,
    comfortScore: 9,
    latherScore: 8,
    scentScore: 9,
    overallScore: 9,
    wouldBuy: "yes",
    notes: "Held its shape well on a slatted dish.",
    receivedFreeSample: true,
    publicQuoteConsent: true,
    email: "tester+bar1@example.com",
  });

  // Defaults and optional omissions
  const minimal = validateSampleFeedback({
    productKey: "coconut-milk-delight",
    washMethod: "mixed",
    storageMethod: "other",
    daysLasted: 1,
    washesLasted: 1,
    comfortScore: 1,
    latherScore: 1,
    scentScore: 1,
    overallScore: 1,
    wouldBuy: "no",
    receivedFreeSample: false,
    notes: "   ",
    email: "   ",
  });
  assert.equal(minimal.sampleCode, null);
  assert.equal(minimal.variantKey, null);
  assert.equal(minimal.notes, null);
  assert.equal(minimal.email, null);
  assert.equal(minimal.publicQuoteConsent, false);

  // Upper bounds and 500-codepoint Unicode notes
  const maxNote = "🐝".repeat(500);
  const upper = validateSampleFeedback(
    baseFeedback({
      daysLasted: 365,
      washesLasted: 1000,
      comfortScore: 10,
      latherScore: 10,
      scentScore: 10,
      overallScore: 10,
      notes: maxNote,
      email: null,
      sampleCode: null,
      variantKey: null,
    }),
  );
  assert.equal(upper.daysLasted, 365);
  assert.equal(upper.washesLasted, 1000);
  assert.equal(upper.notes, maxNote);

  // Exhaustive enum acceptance
  for (const washMethod of WASH_METHODS) {
    assert.equal(
      validateSampleFeedback(baseFeedback({ washMethod })).washMethod,
      washMethod,
    );
  }
  for (const storageMethod of STORAGE_METHODS) {
    assert.equal(
      validateSampleFeedback(baseFeedback({ storageMethod })).storageMethod,
      storageMethod,
    );
  }
  for (const wouldBuy of WOULD_BUY_OPTIONS) {
    assert.equal(
      validateSampleFeedback(baseFeedback({ wouldBuy })).wouldBuy,
      wouldBuy,
    );
  }
});

test("validateSampleFeedback never gates or rejects honest low-score reviews (FTC 16 CFR Part 255)", () => {
  const harsh = validateSampleFeedback(
    baseFeedback({
      comfortScore: 1,
      latherScore: 1,
      scentScore: 1,
      overallScore: 1,
      wouldBuy: "no",
      notes: "Too drying for my hands and melted fast in the shower.",
      receivedFreeSample: true,
      publicQuoteConsent: false,
    }),
  );
  assert.equal(harsh.overallScore, 1);
  assert.equal(harsh.wouldBuy, "no");
  assert.equal(harsh.receivedFreeSample, true);
  assert.equal(harsh.publicQuoteConsent, false);
});

test("validateSampleFeedback rejects out-of-range bounds, bad enums, bad notes, and bad emails", () => {
  const invalidCases: unknown[] = [
    null,
    "not-an-object",
    baseFeedback({ productKey: "BAD KEY" }),
    baseFeedback({ variantKey: "BAD_VARIANT" }),
    baseFeedback({ sampleCode: "NO" }),
    baseFeedback({ washMethod: "bath" as never }),
    baseFeedback({ storageMethod: "pocket" as never }),
    baseFeedback({ wouldBuy: "definitely" as never }),
    baseFeedback({ daysLasted: 0 }),
    baseFeedback({ daysLasted: 366 }),
    baseFeedback({ daysLasted: 14.5 }),
    baseFeedback({ daysLasted: Number.NaN }),
    baseFeedback({ washesLasted: 0 }),
    baseFeedback({ washesLasted: 1001 }),
    baseFeedback({ washesLasted: 10.2 }),
    baseFeedback({ comfortScore: 0 }),
    baseFeedback({ comfortScore: 11 }),
    baseFeedback({ latherScore: 0 }),
    baseFeedback({ latherScore: 5.5 }),
    baseFeedback({ scentScore: 11 }),
    baseFeedback({ overallScore: 0 }),
    baseFeedback({ overallScore: 11 }),
    baseFeedback({ notes: "a".repeat(501) }),
    baseFeedback({ notes: "bad\u0000note" }),
    baseFeedback({ receivedFreeSample: "yes" as never }),
    baseFeedback({ publicQuoteConsent: 1 as never }),
    baseFeedback({ email: "not-an-email" }),
    baseFeedback({ email: "a@b.com\r\nBcc: evil@example.com" }),
  ];

  for (const invalid of invalidCases) {
    assert.throws(
      () => validateSampleFeedback(invalid as SampleFeedbackInput),
      SamplingInputError,
    );
  }
});

test("validateSampleDistribution validates audited sample bar stock records", () => {
  const valid = validateSampleDistribution({
    sampleCode: "smp-9x2m",
    variantKey: "the-true-soap-4oz-bar",
    locationKey: "studio-main",
    batchId: "550e8400-e29b-41d4-a716-446655440000",
    quantity: 3,
    unitCogsMinor: 450,
    recipientAlias: "  Neighbor Sarah  ",
    ambassadorCustomerId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
  });
  assert.deepEqual(valid, {
    sampleCode: "SMP-9X2M",
    variantKey: "the-true-soap-4oz-bar",
    locationKey: "studio-main",
    batchId: "550e8400-e29b-41d4-a716-446655440000",
    quantity: 3,
    unitCogsMinor: 450,
    recipientAlias: "Neighbor Sarah",
    ambassadorCustomerId: "6ba7b810-9dad-41d1-80b4-00c04fd430c8",
  });

  for (const bad of [
    { variantKey: "bar", locationKey: "main", quantity: 0 },
    { variantKey: "bar", locationKey: "main", quantity: 101 },
    { variantKey: "bar", locationKey: "main", quantity: 1.5 },
    { variantKey: "BAD", locationKey: "main", quantity: 1 },
    { variantKey: "bar", locationKey: "main", quantity: 1, unitCogsMinor: -1 },
    {
      variantKey: "bar",
      locationKey: "main",
      quantity: 1,
      batchId: "not-a-uuid",
    },
    {
      variantKey: "bar",
      locationKey: "main",
      quantity: 1,
      recipientAlias: "x".repeat(81),
    },
  ]) {
    assert.throws(
      () => validateSampleDistribution(bad as never),
      SamplingInputError,
    );
  }
});

test("computeMedian handles empty, odd, even, unsorted inputs without mutating caller array", () => {
  assert.equal(computeMedian([]), null);
  assert.equal(computeMedian([21]), 21);

  const odd = [35, 14, 28, 21, 42];
  assert.equal(computeMedian(odd), 28);
  assert.deepEqual(odd, [35, 14, 28, 21, 42]);

  assert.equal(computeMedian([30, 10, 40, 20]), 25);
  assert.equal(computeMedian([10, 21]), 15.5);

  for (const bad of [
    [Number.NaN],
    [1, Number.POSITIVE_INFINITY],
    [-Infinity],
  ]) {
    assert.throws(() => computeMedian(bad), SamplingInputError);
  }
});

test("classifyCureAgeBucket maps cure weeks into deterministic cold-process cure buckets", () => {
  assert.equal(classifyCureAgeBucket(null), "unknown");
  assert.equal(classifyCureAgeBucket(undefined), "unknown");
  assert.equal(classifyCureAgeBucket(0), "0-3w");
  assert.equal(classifyCureAgeBucket(3.9), "0-3w");
  assert.equal(classifyCureAgeBucket(4), "4-5w");
  assert.equal(classifyCureAgeBucket(5.5), "4-5w");
  assert.equal(classifyCureAgeBucket(6), "6-7w");
  assert.equal(classifyCureAgeBucket(7.99), "6-7w");
  assert.equal(classifyCureAgeBucket(8), "8+w");
  assert.equal(classifyCureAgeBucket(16), "8+w");
  assert.throws(() => classifyCureAgeBucket(-1), SamplingInputError);
  assert.throws(() => classifyCureAgeBucket(Number.NaN), SamplingInputError);
});

test("summarizeLongevityByGroup computes exact deterministic medians and means across all dimensions", () => {
  assert.deepEqual(summarizeLongevityByGroup([], "wash_method"), []);

  const records: LongevityRecord[] = [
    {
      washMethod: "direct_skin",
      soapLine: "the-true-soap",
      scent: "Vanilla & Tonka",
      cureAgeWeeks: 4,
      daysLasted: 30,
      washesLasted: 45,
      overallScore: 9,
    },
    {
      washMethod: "direct_skin",
      soapLine: "the-true-soap",
      scent: "Peppermint",
      cureAgeWeeks: 8,
      daysLasted: 40,
      washesLasted: 60,
      overallScore: 10,
    },
    {
      washMethod: "direct_skin",
      soapLine: "coconut-milk-soap",
      scent: "Warm Teawood",
      cureAgeWeeks: 6,
      daysLasted: 26,
      washesLasted: 38,
      overallScore: 8,
    },
    {
      washMethod: "washcloth_rag",
      soapLine: "the-true-soap",
      scent: "Vanilla & Tonka",
      cureAgeWeeks: 3,
      daysLasted: 18,
      washesLasted: 25,
      overallScore: 7,
    },
    {
      washMethod: "washcloth_rag",
      soapLine: null,
      scent: null,
      cureAgeWeeks: null,
      daysLasted: 21,
      washesLasted: 30,
      overallScore: null,
    },
  ];

  // By wash_method (canonical WASH_METHODS order)
  const byWash = summarizeLongevityByGroup(records, "wash_method");
  assert.deepEqual(byWash, [
    {
      groupKey: "direct_skin",
      count: 3,
      medianDaysLasted: 30,
      meanDaysLasted: 32,
      medianWashesLasted: 45,
      meanWashesLasted: 47.67,
      meanOverallScore: 9,
    },
    {
      groupKey: "washcloth_rag",
      count: 2,
      medianDaysLasted: 19.5,
      meanDaysLasted: 19.5,
      medianWashesLasted: 27.5,
      meanWashesLasted: 27.5,
      meanOverallScore: 7,
    },
  ]);

  // By soap_line (deterministic ASCII order + unassigned fallback)
  const byLine = summarizeLongevityByGroup(records, "soap_line");
  assert.deepEqual(
    byLine.map((b) => [b.groupKey, b.count, b.medianDaysLasted]),
    [
      ["coconut-milk-soap", 1, 26],
      ["the-true-soap", 3, 30],
      ["unassigned", 1, 21],
    ],
  );
  assert.equal(byLine[2]?.meanOverallScore, null);

  // By scent
  const byScent = summarizeLongevityByGroup(records, "scent");
  assert.deepEqual(
    byScent.map((b) => [b.groupKey, b.count, b.medianWashesLasted]),
    [
      ["Peppermint", 1, 60],
      ["Vanilla & Tonka", 2, 35],
      ["Warm Teawood", 1, 38],
      ["unassigned", 1, 30],
    ],
  );

  // By cure_age_weeks (canonical cure-age bucket order)
  const byCure = summarizeLongevityByGroup(records, "cure_age_weeks");
  assert.deepEqual(
    byCure.map((b) => [b.groupKey, b.count, b.medianDaysLasted]),
    [
      ["0-3w", 1, 18],
      ["4-5w", 1, 30],
      ["6-7w", 1, 26],
      ["8+w", 1, 40],
      ["unknown", 1, 21],
    ],
  );
});
