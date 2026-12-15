export const POINTS_PER_BAR = 100;
export const POINTS_FOR_FREE_BAR = 500;
export const FEEDBACK_BONUS_POINTS = 50;
export const BUNDLE_BAR_COUNT = 3;
export const BUNDLE_PRICE_MINOR = 2500;
export const FREE_BAR_MAX_VALUE_MINOR = 1200;
export const REFERRAL_DISCOUNT_BPS = 2500;
export const FIRST_ORDER_CODE = "FIRST25";
export const LOYALTY_PRESETS = [0, 50, 250, 500];

export const WASH_METHODS = [
  { id: "direct_skin", label: "Direct on skin" },
  { id: "washcloth", label: "Washcloth / rag" },
  { id: "loofah", label: "Loofah" },
  { id: "hand_wash", label: "Hand wash" },
  { id: "mixed", label: "Mixed" },
];

export const STORAGE_METHODS = [
  { id: "draining_dish", label: "Draining dish" },
  { id: "wet_ledge", label: "Wet shower ledge" },
  { id: "sink", label: "Sink side" },
];

export function formatMoney(minor) {
  const value = Math.round(Number(minor) || 0);
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  return `${sign}$${(abs / 100).toFixed(2)}`;
}

function makeVariants(productKey, skuPrefix, barStock, wolfStock, priceMinor = 1200) {
  return [
    {
      variantKey: `${productKey}-4oz-bar`,
      productKey,
      label: "4 oz Bar",
      sku: `TH-${skuPrefix}-4OZ-BAR`,
      priceMinor,
      stock: barStock,
      eligibleForBundle: true,
    },
    {
      variantKey: `${productKey}-4oz-wolf`,
      productKey,
      label: "4 oz Wolf Mold",
      sku: `TH-${skuPrefix}-4OZ-WOLF`,
      priceMinor,
      stock: wolfStock,
      eligibleForBundle: true,
    },
  ];
}

export function createGrowthPrototypeState() {
  return {
    view: "lines",
    selectedLineKey: "all",
    selectedProductKey: "the-true-soap-vanilla",
    selectedVariantKey: "the-true-soap-vanilla-4oz-bar",
    searchQuery: "",
    lines: [
      {
        key: "the-true-soap",
        title: "The True Soap",
        tagline: "Distilled water & local beeswax base",
        story:
          "Our signature everyday bar poured with distilled water, Monroe County beeswax, avocado oil, palm oil, coconut oil, and castor oil for a dense, long-lasting cleanse.",
        highlights: ["Distilled water lye solution", "Local beeswax hardness", "Clean-rinsing lather"],
      },
      {
        key: "coconut-milk-soap",
        title: "Coconut Milk Soap",
        tagline: "Creamy coconut milk, shea & mango butter",
        story:
          "Whole coconut milk paired with unrefined shea and mango butter produces a velvety, cushioning foam designed for soft skin comfort.",
        highlights: ["Full-fat coconut milk", "Shea & mango butter", "Silky dense foam"],
      },
      {
        key: "goat-milk-soap",
        title: "Goat Milk Soap",
        tagline: "Gentle goat milk base",
        story:
          "Small-batch goat milk poured cool to keep bars creamy and mild for sensitive hands and daily shower routines.",
        highlights: ["Cool-process goat milk", "Mild daily cleanse", "Unscented & honey options"],
      },
      {
        key: "tallow-soap",
        title: "Tallow Soap",
        tagline: "Traditional tallow bar",
        story:
          "Old-world grass-fed tallow blended with botanical oils for a remarkably firm bar that holds up even in busy family showers.",
        highlights: ["Traditional firm bar", "Slow wear rate", "Rich creamy lather"],
      },
      {
        key: "design-soaps",
        title: "Design Soaps",
        tagline: "Artisan swirl & sculpted pours",
        story:
          "Visual centerpiece bars crafted with natural clays, mica accents, and layered pours using our proven beeswax-and-butter base.",
        highlights: ["Hand-swirled pours", "Gift-ready presentation", "Natural clay colors"],
      },
      {
        key: "raging-alcoholic",
        title: "Raging Alcoholic",
        tagline: "Craft beer, wine & spirit infusions",
        story:
          "Reduced craft stout, red wine, and Tennessee spirits folded into the lye water so natural malt sugars boost lather fullness.",
        highlights: ["Reduced craft beverages", "Sugar-boosted lather", "Bold pub & cellar scents"],
      },
    ],
    products: [
      {
        productKey: "the-true-soap-vanilla",
        lineKey: "the-true-soap",
        title: "The True Soap — Vanilla & Tonka Bean",
        scentLabel: "Vanilla & Tonka Bean",
        status: "in_stock",
        summary: "Warm vanilla pod and toasted tonka folded into our local beeswax flagship bar.",
        ingredients: [
          "Avocado Oil",
          "Distilled Water",
          "Palm Oil",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Castor Oil",
          "Local Beeswax",
          "Vanilla & Tonka Fragrance",
        ],
        merchandising: {
          badge: "Flagship",
          hook: "Warm hearth vanilla in our hardest everyday beeswax bar.",
          notes: ["Vanilla Bean", "Toasted Tonka", "Warm Beeswax"],
          scores: { lather: 8, comfort: 9, scent: 7 },
        },
        variants: makeVariants("the-true-soap-vanilla", "TRUE-VANILLA", 42, 18),
      },
      {
        productKey: "the-true-soap-peppermint",
        lineKey: "the-true-soap",
        title: "The True Soap — Peppermint",
        scentLabel: "Peppermint",
        status: "in_stock",
        summary: "Crisp steam-distilled peppermint leaf oil for an invigorating morning rinse.",
        ingredients: [
          "Avocado Oil",
          "Distilled Water",
          "Palm Oil",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Castor Oil",
          "Local Beeswax",
          "Peppermint Essential Oil",
        ],
        merchandising: {
          badge: "Fresh Pick",
          hook: "Brisk garden peppermint paired with clean-rinsing beeswax.",
          notes: ["Crushed Mint", "Cool Eucalyptus", "Crisp Finish"],
          scores: { lather: 8, comfort: 8, scent: 9 },
        },
        variants: makeVariants("the-true-soap-peppermint", "TRUE-MINT", 29, 12),
      },
      {
        productKey: "the-true-soap-cinnamon",
        lineKey: "the-true-soap",
        title: "The True Soap — Cinnamon",
        scentLabel: "Cinnamon",
        status: "in_stock",
        summary: "Cozy spiced cinnamon leaf and clove warmth balanced in our distilled-water formula.",
        ingredients: [
          "Avocado Oil",
          "Distilled Water",
          "Palm Oil",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Castor Oil",
          "Local Beeswax",
          "Cinnamon Leaf Oil",
        ],
        merchandising: {
          badge: "Seasonal",
          hook: "Spiced kitchen warmth without heavy perfume linger.",
          notes: ["Cinnamon Bark", "Sweet Clove", "Golden Honey"],
          scores: { lather: 8, comfort: 8, scent: 8 },
        },
        variants: makeVariants("the-true-soap-cinnamon", "TRUE-CINN", 16, 8),
      },
      {
        productKey: "coconut-milk-teawood",
        lineKey: "coconut-milk-soap",
        title: "Coconut Milk Delight — Warm Teawood",
        scentLabel: "Warm Teawood",
        status: "in_stock",
        summary: "Velvety coconut milk, shea butter, and mango butter scented with cedar and smoked tea.",
        ingredients: [
          "Coconut Milk",
          "Shea Butter",
          "Mango Butter",
          "Avocado Oil",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Castor Oil",
          "Teawood Fragrance",
        ],
        merchandising: {
          badge: "Bestseller",
          hook: "Plush butter-rich foam with warm cabin woods.",
          notes: ["Smoked Tea", "Cedarwood", "Creamy Coconut"],
          scores: { lather: 9, comfort: 10, scent: 8 },
        },
        variants: makeVariants("coconut-milk-teawood", "COCO-TEA", 26, 14),
      },
      {
        productKey: "coconut-milk-toasted",
        lineKey: "coconut-milk-soap",
        title: "Coconut Milk Soap — Toasted Coconut",
        scentLabel: "Toasted Coconut",
        status: "in_stock",
        summary: "Lightly browned coconut husk notes over our triple-butter coconut milk base.",
        ingredients: [
          "Coconut Milk",
          "Shea Butter",
          "Mango Butter",
          "Avocado Oil",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Castor Oil",
          "Toasted Coconut Fragrance",
        ],
        merchandising: {
          badge: "Creamy",
          hook: "Soft bakery-free coconut warmth with generous conditioning foam.",
          notes: ["Toasted Husk", "Sweet Cream", "Soft Musk"],
          scores: { lather: 9, comfort: 9, scent: 7 },
        },
        variants: makeVariants("coconut-milk-toasted", "COCO-TOAST", 19, 9),
      },
      {
        productKey: "goat-milk-oat-honey",
        lineKey: "goat-milk-soap",
        title: "Goat Milk Soap — Oat & Raw Honey",
        scentLabel: "Oat & Raw Honey",
        status: "in_stock",
        summary: "Colloidal oats and Madisonville wildflower honey folded into cool-poured goat milk.",
        ingredients: [
          "Goat Milk",
          "Olive Oil",
          "Coconut Oil",
          "Shea Butter",
          "Sodium Hydroxide",
          "Colloidal Oats",
          "Raw Wildflower Honey",
        ],
        merchandising: {
          badge: "Gentle",
          hook: "Comforting oat-and-honey lather built for frequent washing.",
          notes: ["Wildflower Honey", "Warm Oat", "Sweet Milk"],
          scores: { lather: 7, comfort: 10, scent: 5 },
        },
        variants: makeVariants("goat-milk-oat-honey", "GOAT-OAT", 22, 11),
      },
      {
        productKey: "goat-milk-unscented",
        lineKey: "goat-milk-soap",
        title: "Goat Milk Soap — Unscented Gentle",
        scentLabel: "Unscented",
        status: "coming_soon",
        summary: "Zero added fragrance or colorants—curing on the rack for fragrance-free routines.",
        ingredients: [
          "Goat Milk",
          "Olive Oil",
          "Coconut Oil",
          "Shea Butter",
          "Sodium Hydroxide",
        ],
        merchandising: {
          badge: "Curing",
          hook: "Pure fragrance-free goat milk bar releasing next batch.",
          notes: ["Fragrance-Free", "Mild Cream", "Clean Rinse"],
          scores: { lather: 7, comfort: 10, scent: 1 },
        },
        variants: makeVariants("goat-milk-unscented", "GOAT-PURE", 0, 0),
      },
      {
        productKey: "tallow-cedar-pine",
        lineKey: "tallow-soap",
        title: "Tallow Soap — Cedar & Pine",
        scentLabel: "Cedar & Pine",
        status: "in_stock",
        summary: "Traditional rendered tallow bar with Appalachian cedarwood and scotch pine needles.",
        ingredients: [
          "Grass-Fed Tallow",
          "Distilled Water",
          "Olive Oil",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Castor Oil",
          "Cedarwood & Pine Essential Oils",
        ],
        merchandising: {
          badge: "Long-Lasting",
          hook: "Dense traditional tallow bar engineered to outlast humid showers.",
          notes: ["Red Cedar", "Pine Needle", "Crisp Resin"],
          scores: { lather: 8, comfort: 9, scent: 8 },
        },
        variants: makeVariants("tallow-cedar-pine", "TALLOW-CEDAR", 24, 10),
      },
      {
        productKey: "design-honeycomb-swirl",
        lineKey: "design-soaps",
        title: "Design Soaps — Honeycomb Swirl",
        scentLabel: "Honeycomb Swirl",
        status: "in_stock",
        summary: "French yellow clay and activated charcoal ribbon swirls scented with golden amber.",
        ingredients: [
          "Avocado Oil",
          "Distilled Water",
          "Shea Butter",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Local Beeswax",
          "French Yellow Clay",
          "Amber Honey Fragrance",
        ],
        merchandising: {
          badge: "Artisan Pour",
          hook: "Sculpted golden ribbons poured in tiny 10-bar gallery runs.",
          notes: ["Golden Amber", "Clover Blossom", "Warm Wood"],
          scores: { lather: 8, comfort: 8, scent: 8 },
        },
        variants: makeVariants("design-honeycomb-swirl", "DESIGN-SWIRL", 14, 6),
      },
      {
        productKey: "raging-stout-espresso",
        lineKey: "raging-alcoholic",
        title: "Raging Alcoholic — Stout & Espresso",
        scentLabel: "Stout & Espresso",
        status: "in_stock",
        summary: "Reduced dark craft stout and finely ground espresso beans for rich foamy grit.",
        ingredients: [
          "Reduced Craft Stout",
          "Avocado Oil",
          "Palm Oil",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Castor Oil",
          "Espresso Grounds",
          "Roasted Malt Fragrance",
        ],
        merchandising: {
          badge: "Craft Brew",
          hook: "Malt-boosted stout lather with roasted coffee character.",
          notes: ["Dark Stout", "Espresso Roast", "Cacao Nib"],
          scores: { lather: 10, comfort: 8, scent: 9 },
        },
        variants: makeVariants("raging-stout-espresso", "RAGING-STOUT", 21, 11),
      },
      {
        productKey: "raging-merlot-clove",
        lineKey: "raging-alcoholic",
        title: "Raging Alcoholic — Red Wine & Clove",
        scentLabel: "Red Wine & Clove",
        status: "in_stock",
        summary: "Simmered dry red wine reduction with spiced clove bud and dark berry notes.",
        ingredients: [
          "Reduced Red Wine",
          "Avocado Oil",
          "Shea Butter",
          "Coconut Oil",
          "Sodium Hydroxide",
          "Castor Oil",
          "Spiced Berry & Clove Fragrance",
        ],
        merchandising: {
          badge: "Cellar Run",
          hook: "Velvet wine reduction yielding plush, spiced cellar lather.",
          notes: ["Blackberry Wine", "Clove Bud", "Oak Barrel"],
          scores: { lather: 9, comfort: 8, scent: 8 },
        },
        variants: makeVariants("raging-merlot-clove", "RAGING-WINE", 15, 7),
      },
    ],
    samples: [
      {
        sampleCode: "SMP-4K9R",
        productKey: "the-true-soap-vanilla",
        variantKey: "the-true-soap-vanilla-4oz-bar",
        batchCode: "TTS-20261102-01",
        cureAgeWeeks: 6,
        submitted: false,
      },
      {
        sampleCode: "SMP-7M2T",
        productKey: "coconut-milk-teawood",
        variantKey: "coconut-milk-teawood-4oz-bar",
        batchCode: "CMD-20261110-02",
        cureAgeWeeks: 5,
        submitted: false,
      },
      {
        sampleCode: "SMP-9P4W",
        productKey: "tallow-cedar-pine",
        variantKey: "tallow-cedar-pine-4oz-bar",
        batchCode: "TAL-20261018-01",
        cureAgeWeeks: 8,
        submitted: false,
      },
    ],
    feedbackEntries: [
      Object.freeze({
        id: "fb-1",
        sampleCode: "SMP-1A2B",
        productKey: "the-true-soap-vanilla",
        productTitle: "The True Soap — Vanilla & Tonka Bean",
        variantLabel: "4 oz Bar",
        cureAgeWeeks: 6,
        washMethod: "direct_skin",
        daysLasted: 33,
        washesLasted: 36,
        storageMethod: "draining_dish",
        comfortScore: 9,
        latherScore: 9,
        scentScore: 8,
        overallScore: 9,
        wouldBuy: "yes",
        notes: "Held its shape all month on a slatted wood dish without going soft.",
        receivedFreeSample: true,
        publicQuoteConsent: true,
        submittedAt: "2026-12-08",
      }),
      Object.freeze({
        id: "fb-2",
        sampleCode: "SMP-2C3D",
        productKey: "the-true-soap-peppermint",
        productTitle: "The True Soap — Peppermint",
        variantLabel: "4 oz Bar",
        cureAgeWeeks: 4,
        washMethod: "washcloth",
        daysLasted: 21,
        washesLasted: 24,
        storageMethod: "wet_ledge",
        comfortScore: 8,
        latherScore: 8,
        scentScore: 9,
        overallScore: 8,
        wouldBuy: "yes",
        notes: "Great wake-up peppermint scent; wore faster on the wet shower corner.",
        receivedFreeSample: true,
        publicQuoteConsent: false,
        submittedAt: "2026-12-10",
      }),
      Object.freeze({
        id: "fb-3",
        sampleCode: "SMP-3E4F",
        productKey: "tallow-cedar-pine",
        productTitle: "Tallow Soap — Cedar & Pine",
        variantLabel: "4 oz Bar",
        cureAgeWeeks: 8,
        washMethod: "loofah",
        daysLasted: 37,
        washesLasted: 41,
        storageMethod: "draining_dish",
        comfortScore: 9,
        latherScore: 9,
        scentScore: 8,
        overallScore: 10,
        wouldBuy: "yes",
        notes: "Eight-week cure felt rock solid—still lathered thick past five weeks.",
        receivedFreeSample: true,
        publicQuoteConsent: true,
        submittedAt: "2026-12-11",
      }),
      Object.freeze({
        id: "fb-4",
        sampleCode: "SMP-5G6H",
        productKey: "coconut-milk-teawood",
        productTitle: "Coconut Milk Delight — Warm Teawood",
        variantLabel: "4 oz Bar",
        cureAgeWeeks: 6,
        washMethod: "hand_wash",
        daysLasted: 42,
        washesLasted: 68,
        storageMethod: "sink",
        comfortScore: 10,
        latherScore: 9,
        scentScore: 8,
        overallScore: 9,
        wouldBuy: "yes",
        notes: "Gentle enough for kitchen hand washing all day without dry knuckles.",
        receivedFreeSample: true,
        publicQuoteConsent: true,
        submittedAt: "2026-12-12",
      }),
    ],
    lastFeedbackReceipt: null,
    loyalty: {
      customerName: "Avery (Demo Member)",
      referralCode: "HIVE-7K4M",
      points: 50,
      ledger: [
        {
          id: "ll-1",
          type: "feedback_bonus",
          pointsDelta: 50,
          balanceAfter: 50,
          reason: "Tester feedback endowed progress (Sample SMP-DEMO)",
          time: "2026-12-12",
        },
      ],
      vouchers: [],
    },
    cart: {
      items: [{ variantKey: "the-true-soap-vanilla-4oz-bar", qty: 2 }],
      promoCode: "",
      referralApplied: false,
      freeBarVoucherCode: "",
      standaloneFreeBarMode: false,
      lastConfirmedPickup: null,
    },
    referralBanner: {
      active: true,
      code: "HIVE-7K4M",
      dismissed: false,
    },
    cohorts: {
      retention30DayPct: 44,
      retention60DayPct: 31,
      sampleToFeedbackPct: 68,
      referralConversionPct: 29,
      activeAmbassadors: 14,
      freeBarsRedeemed: 9,
      netOrder1ContributionMinor: 597,
    },
    cards: {
      template: "general",
      sampleCode: "SMP-4K9R",
      referralCode: "HIVE-7K4M",
      side: "back",
    },
  };
}

export function findVariant(state, variantKey) {
  for (const product of state.products) {
    const variant = product.variants.find((entry) => entry.variantKey === variantKey);
    if (variant) {
      const line = state.lines.find((entry) => entry.key === product.lineKey) ?? null;
      return { product, variant, line };
    }
  }
  return null;
}

export function getLineProducts(state, lineKey) {
  return state.products.filter((product) => product.lineKey === lineKey);
}

export function getSiblingScents(state, productKey) {
  const current = state.products.find((product) => product.productKey === productKey);
  if (!current) return [];
  return state.products.filter((product) => product.lineKey === current.lineKey);
}

export function filterCatalogProducts(state, { lineKey = "all", query = "" } = {}) {
  const needle = String(query ?? "").trim().toLowerCase();
  return state.products.filter((product) => {
    if (lineKey && lineKey !== "all" && product.lineKey !== lineKey) return false;
    if (!needle) return true;
    const line = state.lines.find((entry) => entry.key === product.lineKey);
    const haystack = [
      line?.title ?? "",
      line?.tagline ?? "",
      product.title,
      product.scentLabel,
      product.summary,
      ...product.ingredients,
      ...product.merchandising.notes,
      ...product.variants.map((variant) => `${variant.label} ${variant.sku}`),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(needle);
  });
}

function validScore(value) {
  const num = Number(value);
  return Number.isInteger(num) && num >= 1 && num <= 10 ? num : null;
}

export function submitTesterFeedback(state, payload) {
  const sampleCode = String(payload.sampleCode ?? "").trim().toUpperCase();
  if (sampleCode) {
    const sample = state.samples.find((item) => item.sampleCode === sampleCode);
    const alreadySubmitted =
      Boolean(sample?.submitted) ||
      state.feedbackEntries.some((entry) => entry.sampleCode === sampleCode);
    if (alreadySubmitted) {
      return {
        ok: false,
        code: "DUPLICATE_SAMPLE",
        error: `Sample ${sampleCode} already received a feedback submission and its +50 Hive Points bonus.`,
      };
    }
  }

  const product = state.products.find((item) => item.productKey === payload.productKey);
  if (!product) {
    return { ok: false, code: "INVALID_PRODUCT", error: "Choose the soap scent you tested." };
  }
  const variant =
    product.variants.find((item) => item.variantKey === payload.variantKey) ?? product.variants[0];

  const washMethod = String(payload.washMethod ?? "");
  if (!WASH_METHODS.some((method) => method.id === washMethod)) {
    return { ok: false, code: "INVALID_WASH_METHOD", error: "Select how you used the bar." };
  }

  const storageMethod = String(payload.storageMethod ?? "");
  if (!STORAGE_METHODS.some((method) => method.id === storageMethod)) {
    return { ok: false, code: "INVALID_STORAGE", error: "Select where the bar rested between uses." };
  }

  const daysLasted = Math.round(Number(payload.daysLasted));
  const washesLasted = Math.round(Number(payload.washesLasted));
  if (!Number.isFinite(daysLasted) || daysLasted < 1 || daysLasted > 365) {
    return { ok: false, code: "INVALID_DAYS", error: "Enter how many days the bar lasted (1–365)." };
  }
  if (!Number.isFinite(washesLasted) || washesLasted < 1 || washesLasted > 500) {
    return { ok: false, code: "INVALID_WASHES", error: "Enter estimated washes (1–500)." };
  }

  const comfortScore = validScore(payload.comfortScore);
  const latherScore = validScore(payload.latherScore);
  const scentScore = validScore(payload.scentScore);
  const overallScore = validScore(payload.overallScore);
  if (!comfortScore || !latherScore || !scentScore || !overallScore) {
    return { ok: false, code: "INVALID_SCORES", error: "Rate all four categories from 1 to 10." };
  }

  const wouldBuy = String(payload.wouldBuy ?? "");
  if (!["yes", "maybe", "no"].includes(wouldBuy)) {
    return { ok: false, code: "INVALID_WOULD_BUY", error: "Choose whether you would buy or recommend this bar." };
  }

  const notes = String(payload.notes ?? "").trim().slice(0, 500);
  const sampleRecord = sampleCode
    ? state.samples.find((item) => item.sampleCode === sampleCode) ?? null
    : null;
  if (sampleRecord) {
    sampleRecord.submitted = true;
  }

  // Immutable FTC 16 CFR Part 255 disclosure flag: never allow caller to override receivedFreeSample.
  const entry = Object.freeze({
    id: `fb-${state.feedbackEntries.length + 1}`,
    sampleCode: sampleCode || `DIRECT-${state.feedbackEntries.length + 1}`,
    productKey: product.productKey,
    productTitle: product.title,
    variantLabel: variant.label,
    cureAgeWeeks: sampleRecord?.cureAgeWeeks ?? 6,
    washMethod,
    daysLasted,
    washesLasted,
    storageMethod,
    comfortScore,
    latherScore,
    scentScore,
    overallScore,
    wouldBuy,
    notes,
    receivedFreeSample: true,
    publicQuoteConsent: payload.publicQuoteConsent === true,
    submittedAt: "2026-12-15",
  });

  state.feedbackEntries.unshift(entry);

  // Zero review-gating: every valid submission awards +50 Hive Points endowed progress.
  state.loyalty.points += FEEDBACK_BONUS_POINTS;
  state.loyalty.ledger.unshift({
    id: `ll-${state.loyalty.ledger.length + 1}`,
    type: "feedback_bonus",
    pointsDelta: FEEDBACK_BONUS_POINTS,
    balanceAfter: state.loyalty.points,
    reason: `Tester feedback submitted (${entry.sampleCode}, rated ${overallScore}/10 — zero review-gating)`,
    time: "2026-12-15",
  });

  const receipt = {
    entry,
    pointsAwarded: FEEDBACK_BONUS_POINTS,
    balanceAfter: state.loyalty.points,
    promoCode: FIRST_ORDER_CODE,
    referralCode: state.loyalty.referralCode,
    referralUrl: `https://thetruehive.com/r/${state.loyalty.referralCode}`,
  };
  state.lastFeedbackReceipt = receipt;
  return { ok: true, ...receipt };
}

export function getHoneycombCells(points) {
  const safePoints = Math.max(0, Math.round(Number(points) || 0));
  const capped = Math.min(POINTS_FOR_FREE_BAR, safePoints);
  const cells = [];
  for (let i = 0; i < 5; i += 1) {
    const start = i * POINTS_PER_BAR;
    const pointsInCell = Math.max(0, Math.min(POINTS_PER_BAR, capped - start));
    const percent = Math.round((pointsInCell / POINTS_PER_BAR) * 100);
    let fill = "empty";
    if (pointsInCell >= POINTS_PER_BAR) fill = "full";
    else if (pointsInCell === POINTS_PER_BAR / 2) fill = "half";
    else if (pointsInCell > 0) fill = "partial";
    cells.push({ index: i + 1, pointsInCell, percent, fill });
  }
  return cells;
}

export function setLoyaltyPreset(state, points) {
  const target = Math.max(0, Math.round(Number(points) || 0));
  state.loyalty.points = target;
  const presetNotes = {
    0: "Fresh account — 0 of 5 honeycomb cells",
    50: "Endowed progress after 60-second tester feedback (+50 pts)",
    250: "2 paid bars (+200) + tester feedback (+50) — halfway there",
    500: "All 5 honeycomb cells full — Free 4 oz Bar unlocked",
  };
  state.loyalty.ledger =
    target === 0
      ? []
      : [
          {
            id: `ll-preset-${target}`,
            type: target === 50 ? "feedback_bonus" : "order_earn",
            pointsDelta: target,
            balanceAfter: target,
            reason: presetNotes[target] ?? `Demo balance switched to ${target} pts`,
            time: "2026-12-15",
          },
        ];
  return state.loyalty.points;
}

export function claimFreeBarVoucher(state) {
  if (state.loyalty.points < POINTS_FOR_FREE_BAR) {
    const remaining = POINTS_FOR_FREE_BAR - state.loyalty.points;
    return {
      ok: false,
      code: "INSUFFICIENT_POINTS",
      error: `Need ${remaining} more Hive Points to unlock a Free 4 oz Bar (${POINTS_FOR_FREE_BAR} pts required).`,
    };
  }
  state.loyalty.points -= POINTS_FOR_FREE_BAR;
  const voucherNumber = String(state.loyalty.vouchers.length + 1).padStart(2, "0");
  const voucher = {
    code: `FREE-HIVE-${voucherNumber}`,
    kind: "free_bar",
    source: "loyalty_500",
    maxValueMinor: FREE_BAR_MAX_VALUE_MINOR,
    state: "active",
    createdAt: "2026-12-15",
  };
  state.loyalty.vouchers.unshift(voucher);
  state.loyalty.ledger.unshift({
    id: `ll-${state.loyalty.ledger.length + 1}`,
    type: "voucher_redeem",
    pointsDelta: -POINTS_FOR_FREE_BAR,
    balanceAfter: state.loyalty.points,
    reason: `Claimed Free 4 oz Bar Voucher (${voucher.code})`,
    time: "2026-12-15",
  });
  return { ok: true, voucher, balanceAfter: state.loyalty.points };
}

export function setCartItemQty(state, variantKey, qty) {
  const safeQty = Math.max(0, Math.min(24, Math.round(Number(qty) || 0)));
  const existing = state.cart.items.find((item) => item.variantKey === variantKey);
  if (safeQty === 0) {
    state.cart.items = state.cart.items.filter((item) => item.variantKey !== variantKey);
    return;
  }
  if (!findVariant(state, variantKey)) return;
  if (existing) {
    existing.qty = safeQty;
  } else {
    state.cart.items.push({ variantKey, qty: safeQty });
  }
}

export function addCartBar(state, variantKey, delta = 1) {
  const existing = state.cart.items.find((item) => item.variantKey === variantKey);
  const nextQty = (existing ? existing.qty : 0) + Math.round(Number(delta) || 0);
  setCartItemQty(state, variantKey, nextQty);
}

export function toggleStandaloneFreeBar(state, enabled) {
  const next = Boolean(enabled);
  state.cart.standaloneFreeBarMode = next;
  if (next) {
    state.cart.promoCode = "";
    state.cart.referralApplied = false;
    const activeVoucher = state.loyalty.vouchers.find((voucher) => voucher.state === "active");
    let voucherCode = activeVoucher?.code ?? "";
    if (!voucherCode) {
      const demoVoucher = {
        code: `FREE-HIVE-${String(state.loyalty.vouchers.length + 1).padStart(2, "0")}`,
        kind: "free_bar",
        source: "loyalty_500",
        maxValueMinor: FREE_BAR_MAX_VALUE_MINOR,
        state: "active",
        createdAt: "2026-12-15",
      };
      state.loyalty.vouchers.unshift(demoVoucher);
      voucherCode = demoVoucher.code;
    }
    state.cart.freeBarVoucherCode = voucherCode;
    const primaryVariantKey =
      state.cart.items.find((item) => item.qty > 0)?.variantKey ??
      "the-true-soap-vanilla-4oz-bar";
    state.cart.items = [{ variantKey: primaryVariantKey, qty: 1 }];
    state.cart.lastConfirmedPickup = null;
  } else {
    state.cart.freeBarVoucherCode = "";
  }
}

export function quoteCart(state, overrides = {}) {
  const itemsInput = overrides.items ?? state.cart.items;
  const rawPromoCode = overrides.promoCode ?? state.cart.promoCode ?? "";
  const referralApplied = Boolean(overrides.referralApplied ?? state.cart.referralApplied);
  const standaloneFreeBarMode = Boolean(
    overrides.standaloneFreeBarMode ?? state.cart.standaloneFreeBarMode,
  );
  const explicitVoucherCode = String(
    overrides.freeBarVoucherCode ?? state.cart.freeBarVoucherCode ?? "",
  )
    .trim()
    .toUpperCase();

  const lines = [];
  let subtotalMinor = 0;
  let eligibleBarCount = 0;
  const eligibleUnitPrices = [];

  for (const item of itemsInput) {
    const qty = Math.max(0, Math.round(Number(item.qty) || 0));
    if (qty <= 0) continue;
    const found = findVariant(state, item.variantKey);
    if (!found) continue;
    const lineTotalMinor = found.variant.priceMinor * qty;
    subtotalMinor += lineTotalMinor;
    if (found.variant.eligibleForBundle) {
      eligibleBarCount += qty;
      for (let i = 0; i < qty; i += 1) eligibleUnitPrices.push(found.variant.priceMinor);
    }
    lines.push({
      variantKey: found.variant.variantKey,
      productKey: found.product.productKey,
      title: found.product.title,
      scentLabel: found.product.scentLabel,
      label: found.variant.label,
      qty,
      unitPriceMinor: found.variant.priceMinor,
      lineTotalMinor,
      eligibleForBundle: found.variant.eligibleForBundle,
    });
  }

  const normalizedPromo = String(rawPromoCode).trim().toUpperCase();
  let invalidPromoCode = null;
  let invalidPromoMessage = "";
  const candidates = [];

  // 1. Automatic 3-for-$25 soap bundle
  if (eligibleBarCount >= BUNDLE_BAR_COUNT) {
    const bundleSets = Math.floor(eligibleBarCount / BUNDLE_BAR_COUNT);
    const bundledUnitTotal = eligibleUnitPrices
      .slice(0, bundleSets * BUNDLE_BAR_COUNT)
      .reduce((sum, price) => sum + price, 0);
    const bundleSavings = Math.max(0, bundledUnitTotal - bundleSets * BUNDLE_PRICE_MINOR);
    if (bundleSavings > 0) {
      candidates.push({
        kind: "bundle",
        code: "3-FOR-25",
        label:
          bundleSets === 1
            ? "3-for-$25 Soap Bundle"
            : `3-for-$25 Soap Bundle (${bundleSets}×)`,
        amountMinor: bundleSavings,
      });
    }
  }

  // 2. Entered promo / referral / voucher code
  let promoHandledAsVoucher = false;
  let promoHandledAsReferral = false;
  if (normalizedPromo) {
    const matchingActiveVoucher = state.loyalty.vouchers.find(
      (voucher) => voucher.code === normalizedPromo && voucher.state === "active",
    );
    if (matchingActiveVoucher) {
      promoHandledAsVoucher = true;
      if (eligibleBarCount >= 1) {
        const coveredMinor = Math.min(
          Math.max(...eligibleUnitPrices),
          matchingActiveVoucher.maxValueMinor,
        );
        candidates.push({
          kind: "free_bar",
          code: matchingActiveVoucher.code,
          label: `Free Bar Reward Voucher (${matchingActiveVoucher.code})`,
          amountMinor: coveredMinor,
        });
      }
    } else if (normalizedPromo === FIRST_ORDER_CODE || /^TRY25-[A-Z0-9]{4,}$/.test(normalizedPromo)) {
      const amountMinor = Math.round((subtotalMinor * REFERRAL_DISCOUNT_BPS) / 10000);
      if (amountMinor > 0) {
        candidates.push({
          kind: "percent_off",
          code: normalizedPromo,
          label: `First-Bar 25% Off (${normalizedPromo})`,
          amountMinor,
        });
      }
    } else if (/^HIVE-[A-Z0-9]{4,}$/.test(normalizedPromo)) {
      promoHandledAsReferral = true;
      const amountMinor = Math.round((subtotalMinor * REFERRAL_DISCOUNT_BPS) / 10000);
      if (amountMinor > 0) {
        candidates.push({
          kind: "referral_percent_off",
          code: normalizedPromo,
          label: `Friend Referral 25% Off (${normalizedPromo})`,
          amountMinor,
        });
      }
    } else {
      invalidPromoCode = normalizedPromo;
      invalidPromoMessage = `Code "${normalizedPromo}" is not recognized. Try FIRST25, HIVE-7K4M, or a claimed FREE-HIVE voucher.`;
    }
  }

  // 3. Referral cookie / ribbon toggle
  if (referralApplied && !promoHandledAsReferral) {
    const amountMinor = Math.round((subtotalMinor * REFERRAL_DISCOUNT_BPS) / 10000);
    if (amountMinor > 0) {
      candidates.push({
        kind: "referral_percent_off",
        code: state.loyalty.referralCode,
        label: `Friend Referral 25% Off (${state.loyalty.referralCode})`,
        amountMinor,
      });
    }
  }

  // 4. Standalone Free Bar mode or explicitly attached voucher
  if (!promoHandledAsVoucher && (standaloneFreeBarMode || explicitVoucherCode)) {
    const activeVoucher = state.loyalty.vouchers.find(
      (voucher) =>
        voucher.state === "active" &&
        (!explicitVoucherCode || voucher.code === explicitVoucherCode),
    );
    const voucherCode = activeVoucher?.code ?? (standaloneFreeBarMode ? "FREE-HIVE-DEMO" : "");
    if (voucherCode && eligibleBarCount >= 1) {
      const maxValue = activeVoucher?.maxValueMinor ?? FREE_BAR_MAX_VALUE_MINOR;
      const coveredMinor = Math.min(Math.max(...eligibleUnitPrices), maxValue);
      candidates.push({
        kind: "free_bar",
        code: voucherCode,
        label: `Free Bar Reward Voucher (${voucherCode})`,
        amountMinor: coveredMinor,
      });
    }
  }

  // Anti-stacking guardrail: strictly at most ONE promotional discount per cart
  const priority = {
    free_bar: 4,
    bundle: 3,
    percent_off: 2,
    referral_percent_off: 1,
  };

  let appliedDiscount = null;
  let stackingBlocked = false;
  let stackingMessage = "";
  const blockedPromotions = [];

  if (candidates.length === 1) {
    appliedDiscount = candidates[0];
  } else if (candidates.length > 1) {
    stackingBlocked = true;
    const sorted = [...candidates].sort((a, b) => {
      if (standaloneFreeBarMode && a.kind === "free_bar") return -1;
      if (standaloneFreeBarMode && b.kind === "free_bar") return 1;
      if (b.amountMinor !== a.amountMinor) return b.amountMinor - a.amountMinor;
      return (priority[b.kind] ?? 0) - (priority[a.kind] ?? 0);
    });
    appliedDiscount = sorted[0];
    blockedPromotions.push(...sorted.slice(1));
    const blockedList = blockedPromotions.map((item) => item.code).join(", ");
    stackingMessage = `Only 1 promotion applies per cart (anti-stacking active). Applied ${appliedDiscount.label} (${formatMoney(-appliedDiscount.amountMinor)}); ${blockedList} not stacked.`;
  }

  const discountMinor = appliedDiscount ? appliedDiscount.amountMinor : 0;
  const totalMinor = Math.max(0, subtotalMinor - discountMinor);

  const bundleNudge =
    !standaloneFreeBarMode &&
    eligibleBarCount > 0 &&
    eligibleBarCount % BUNDLE_BAR_COUNT === BUNDLE_BAR_COUNT - 1
      ? {
          barsNeeded: 1,
          message: "Add 1 more 4 oz bar to unlock the 3-for-$25 bundle!",
        }
      : null;

  const isStandaloneFreePickup = Boolean(
    appliedDiscount?.kind === "free_bar" && subtotalMinor > 0 && totalMinor === 0,
  );
  const checkoutActionLabel = isStandaloneFreePickup
    ? "Confirm Free Reward Pickup ($0.00)"
    : `Proceed to Checkout (${formatMoney(totalMinor)})`;

  return {
    lines,
    eligibleBarCount,
    subtotalMinor,
    discountMinor,
    totalMinor,
    appliedDiscount,
    stackingBlocked,
    stackingMessage,
    blockedPromotions,
    invalidPromoCode,
    invalidPromoMessage,
    bundleNudge,
    isStandaloneFreePickup,
    checkoutActionLabel,
  };
}

export function confirmStandaloneFreeBarPickup(state) {
  const quote = quoteCart(state);
  if (!quote.isStandaloneFreePickup) {
    return {
      ok: false,
      code: "NOT_ZERO_DOLLAR_REWARD",
      error: "Standalone $0 pickup requires 1 eligible bar and an active Free Bar voucher.",
    };
  }
  const voucherCode = quote.appliedDiscount.code;
  const voucher = state.loyalty.vouchers.find((entry) => entry.code === voucherCode);
  if (voucher) voucher.state = "redeemed";

  const receipt = {
    orderCode: `TH-FREE-${String(state.cohorts.freeBarsRedeemed + 1).padStart(3, "0")}`,
    voucherCode,
    itemLabel: `${quote.lines[0].title} · ${quote.lines[0].label}`,
    totalMinor: 0,
    pickupLocation: "Madisonville Studio Pickup Desk",
    confirmedAt: "2026-12-15",
  };
  state.cohorts.freeBarsRedeemed += 1;
  state.cart.lastConfirmedPickup = receipt;
  state.cart.standaloneFreeBarMode = false;
  state.cart.freeBarVoucherCode = "";
  return { ok: true, receipt };
}

function average(values) {
  if (!values.length) return 0;
  return Math.round((values.reduce((sum, n) => sum + n, 0) / values.length) * 10) / 10;
}

export function summarizeLongevity(state) {
  const washLabels = Object.fromEntries(WASH_METHODS.map((item) => [item.id, item.label]));
  const storageLabels = Object.fromEntries(STORAGE_METHODS.map((item) => [item.id, item.label]));

  const washGroups = new Map();
  const cureGroups = new Map();

  for (const entry of state.feedbackEntries) {
    const washList = washGroups.get(entry.washMethod) ?? [];
    washList.push(entry);
    washGroups.set(entry.washMethod, washList);

    const cureList = cureGroups.get(entry.cureAgeWeeks) ?? [];
    cureList.push(entry);
    cureGroups.set(entry.cureAgeWeeks, cureList);
  }

  const byWashMethod = [...washGroups.entries()]
    .map(([washMethod, list]) => ({
      washMethod,
      label: washLabels[washMethod] ?? washMethod,
      samples: list.length,
      avgDays: average(list.map((item) => item.daysLasted)),
      avgWashes: average(list.map((item) => item.washesLasted)),
      avgOverall: average(list.map((item) => item.overallScore)),
    }))
    .sort((a, b) => b.avgDays - a.avgDays);

  const byCureAge = [...cureGroups.entries()]
    .map(([cureAgeWeeks, list]) => ({
      cureAgeWeeks,
      label: `${cureAgeWeeks}-week cure`,
      samples: list.length,
      avgDays: average(list.map((item) => item.daysLasted)),
      avgWashes: average(list.map((item) => item.washesLasted)),
      avgOverall: average(list.map((item) => item.overallScore)),
    }))
    .sort((a, b) => a.cureAgeWeeks - b.cureAgeWeeks);

  const rows = state.feedbackEntries.map((entry) => ({
    ...entry,
    washLabel: washLabels[entry.washMethod] ?? entry.washMethod,
    storageLabel: storageLabels[entry.storageMethod] ?? entry.storageMethod,
  }));

  const consentedQuotes = state.feedbackEntries
    .filter((entry) => entry.publicQuoteConsent === true && entry.notes.length > 0)
    .map((entry) => ({
      id: entry.id,
      productTitle: entry.productTitle,
      overallScore: entry.overallScore,
      daysLasted: entry.daysLasted,
      notes: entry.notes,
      disclosureLabel: "Gifted evaluation bar",
    }));

  return { byWashMethod, byCureAge, rows, consentedQuotes };
}

export function getGrowthMetrics(state) {
  return {
    ...state.cohorts,
    totalFeedbackCount: state.feedbackEntries.length,
    consentedQuoteCount: state.feedbackEntries.filter((entry) => entry.publicQuoteConsent).length,
    activeVoucherCount: state.loyalty.vouchers.filter((voucher) => voucher.state === "active").length,
  };
}

export function getCardTemplateSpec(templateId, options = {}) {
  const sampleCode = String(options.sampleCode ?? "SMP-4K9R").trim().toUpperCase() || "SMP-4K9R";
  const referralCode =
    String(options.referralCode ?? "HIVE-7K4M").trim().toUpperCase() || "HIVE-7K4M";

  const sharedFront = {
    frontTitle: "THE TRUE HIVE",
    frontSubtitle: "Small-Batch Soaps & Local Apiary · Madisonville, TN",
    frontFooter: "thetruehive.com · Local Pickup & Farm Stand",
    dimensions: { widthIn: 3.5, heightIn: 2.0 },
    sheetCards: 10,
  };

  if (templateId === "tester") {
    return {
      ...sharedFront,
      id: "tester",
      label: "Tester Evaluation Insert Card",
      backHeadline: "How did this bar hold up?",
      backBody:
        "Thanks for testing this small-batch bar! Scan when finished (60 sec) to tell us how long it lasted and unlock +50 Hive Points plus your friend referral link.",
      disclosure: "Gifted evaluation bar · Honest feedback earns +50 Hive Points at any rating.",
      url: `https://thetruehive.com/feedback?s=${sampleCode}`,
      codeLabel: "Sample QR Token",
      codeValue: sampleCode,
    };
  }

  if (templateId === "ambassador") {
    return {
      ...sharedFront,
      id: "ambassador",
      label: "Ambassador Referral Card",
      backHeadline: "Gifted by a True Hive friend",
      backBody:
        "Scan for 25% off your first True Hive soap bar — and your friend earns a free bar when you order.",
      disclosure: "FTC Disclosure: Both you (25% off) and your referring friend (free bar) receive a reward.",
      url: `https://thetruehive.com/r/${referralCode}`,
      codeLabel: "Referral Code",
      codeValue: referralCode,
    };
  }

  return {
    ...sharedFront,
    id: "general",
    label: "General Brand & First-Bar Card",
    backHeadline: "25% off your first bar",
    backBody:
      "Scan to browse our six small-batch soap lines. Use code FIRST25 at checkout — and earn a free bar every 5 bars with Hive Points!",
    disclosure: "1 promotion per order · Mix & match any 3 full-size 4 oz bars for $25.",
    url: "https://thetruehive.com/goods",
    codeLabel: "First-Order Code",
    codeValue: FIRST_ORDER_CODE,
  };
}

function hashSeed(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function generateQrMatrix(text, size = 21) {
  const input = String(text ?? "");
  const grid = Array.from({ length: size }, () => Array(size).fill(false));
  const reserved = Array.from({ length: size }, () => Array(size).fill(false));

  function placeFinder(top, left) {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        reserved[rr][cc] = true;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const onBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const inCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        grid[rr][cc] = inOuter && (onBorder || inCenter);
      }
    }
  }

  placeFinder(0, 0);
  placeFinder(0, size - 7);
  placeFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i += 1) {
    reserved[6][i] = true;
    reserved[i][6] = true;
    grid[6][i] = i % 2 === 0;
    grid[i][6] = i % 2 === 0;
  }

  // Dark anchor module
  reserved[size - 8][8] = true;
  grid[size - 8][8] = true;

  let seed = hashSeed(input) || 1337;
  function nextBit() {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) % 2 === 0;
  }

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (!reserved[r][c]) {
        grid[r][c] = nextBit();
      }
    }
  }
  return grid;
}

function escapeAttr(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function generateQrSvg(text, ariaLabel = "Local QR code") {
  const size = 21;
  const pad = 2;
  const total = size + pad * 2;
  const matrix = generateQrMatrix(text, size);
  const rects = [];
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (matrix[r][c]) {
        rects.push(`<rect x="${c + pad}" y="${r + pad}" width="1" height="1" />`);
      }
    }
  }
  return `<svg viewBox="0 0 ${total} ${total}" role="img" aria-label="${escapeAttr(ariaLabel)}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff" /><g fill="#1f1711">${rects.join("")}</g></svg>`;
}

