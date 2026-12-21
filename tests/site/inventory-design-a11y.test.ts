import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Browser, Page } from "@playwright/test";

/*
 * Accessibility gate for the inventory design system (S6, SYS-29). Real pages are
 * rendered with their real stylesheets (collected from the CSS imports of every
 * compiled module) and audited in Chromium at phone and desktop widths:
 * target size, the one focus ring, badge/notice contrast, control outline contrast,
 * overflow, forced-colors, reduced motion and axe. Needs INVENTORY_UI_BROWSER_TESTS=1.
 */

const root = new URL("../../", import.meta.url);
const origin = "https://inventory.example.invalid";
const runDom = process.env["INVENTORY_UI_BROWSER_TESTS"] === "1";
const domTest = runDom ? test : test.skip;

const inline = (code: string) =>
  `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;

async function readCss(file: URL): Promise<string> {
  let css = await readFile(file, "utf8");
  for (const match of [...css.matchAll(/@import\s+"([^"]+)";\n?/g)]) {
    css = css.replace(match[0], await readCss(new URL(match[1] ?? "", file)));
  }
  return css;
}

function createLoader(fakes: Record<string, string>) {
  const cache = new Map<string, Promise<string>>();
  const cssFiles = new Map<string, string>();
  const scoped: string[] = [];

  async function moduleUrl(file: URL): Promise<string> {
    const cached = cache.get(file.href);
    if (cached) return cached;
    const pending = (async () => {
      const fake = Object.entries(fakes).find(([suffix]) =>
        file.pathname.endsWith(suffix),
      );
      if (fake) return inline(fake[1]);
      const source = await readFile(file, "utf8");
      let code: string;
      if (file.pathname.endsWith(".astro")) {
        const compiled = transform(source, {
          filename: file.pathname,
          internalURL: "astro/compiler-runtime",
          resolvePath: (specifier) => specifier,
        });
        scoped.push(...compiled.css);
        code = compiled.code;
      } else {
        code = stripTypeScriptTypes(source, { mode: "transform" });
      }
      const replacements: { start: number; end: number; text: string }[] = [];
      for (const item of parse(code)[0]) {
        if (!item.specifier) continue;
        let text: string;
        if (item.specifier.endsWith(".css")) {
          if (!item.specifier.includes(".astro")) {
            const cssUrl = new URL(item.specifier, file);
            if (!cssFiles.has(cssUrl.href))
              cssFiles.set(cssUrl.href, await readCss(cssUrl));
          }
          text = "data:text/javascript,export default {}";
        } else if (item.specifier.endsWith("?url")) {
          const asset = new URL(item.specifier.slice(0, -4), file);
          text = inline(`export default ${JSON.stringify(asset.pathname)};`);
        } else if (item.specifier.startsWith(".")) {
          text = await moduleUrl(new URL(item.specifier, file));
        } else {
          text = import.meta.resolve(item.specifier);
        }
        replacements.push({ start: item.start, end: item.end, text });
      }
      for (const item of replacements.reverse()) {
        code = code.slice(0, item.start) + item.text + code.slice(item.end);
      }
      return inline(code);
    })();
    cache.set(file.href, pending);
    return pending;
  }

  return {
    async render(
      pagePath: string,
      urlPath: string,
      params: Record<string, string | undefined> = {},
    ) {
      const component = await import(await moduleUrl(new URL(pagePath, root)));
      const container = await AstroContainer.create();
      const response = await container.renderToResponse(component.default, {
        params,
        request: new Request(new URL(urlPath, origin)),
        locals: {
          nonce: "n",
          admin: { uid: "uid", actorId: "a11y-actor" },
          csrfToken: "csrf",
        },
      });
      assert.equal(response.status, 200, `${urlPath} must render`);
      return {
        html: await response.text(),
        css: [...cssFiles.values(), ...scoped].join("\n"),
      };
    },
  };
}

// ---- Synthetic fixtures -------------------------------------------------------

const POOL = "export const getAdminPool = () => ({});";
const ALERTS = "export async function countOrderAlerts(){return 0}";
const CHECKOUT =
  'export const getCheckoutPresentation = () => ({ enabled: true, mode: "stripe-test", locationKey: "fixture-stock" });';
const json = (value: unknown) => JSON.stringify(value);

const ORDER_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab";
const hoursAgo = (hours: number) =>
  new Date(Date.now() - hours * 3_600_000).toISOString();

function orderSummary(index: number, state: string, extra = {}) {
  return {
    id: `a1b2c3d${index}-0000-4000-8000-00000000000${index}`,
    state,
    locationKey: "main",
    locationName: "Main stock",
    subtotalMinor: 2500,
    discountMinor: 0,
    discountReason: null,
    refundedMinor: 0,
    totalMinor: 2500,
    paymentChannel: "stripe",
    disputeState: null,
    currency: "USD",
    revision: 2,
    createdAt: hoursAgo(index),
    paidAt: hoursAgo(index),
    pickedUpAt: null,
    reconciliationReason: null,
    lines: [
      {
        variantKey: "soap-v",
        title: "The True Soap",
        label: "Bar",
        quantity: 2,
        priceMinor: 1000,
      },
    ],
    pickup: null,
    ...extra,
  };
}

const ordersList = [
  orderSummary(1, "paid"),
  orderSummary(2, "open"),
  orderSummary(3, "picked_up", { pickedUpAt: hoursAgo(1) }),
  orderSummary(4, "refunded", { refundedMinor: 2500 }),
  orderSummary(5, "reconciliation_required", {
    reconciliationReason: "mismatch",
    disputeState: "needs_response",
    pickup: {
      siteKey: "s",
      siteLabel: "Site",
      startsAt: "2026-12-20T15:00:00Z",
      endsAt: "2026-12-20T16:00:00Z",
      timezone: "America/New_York",
      status: "needs_review",
    },
  }),
];

const orderDetail = {
  ...orderSummary(1, "paid"),
  id: ORDER_ID,
  taxMinor: 0,
  events: [],
  lines: [
    {
      variantKey: "fixture-soap-4oz",
      title: "Synthetic Soap",
      label: "4 oz bar",
      quantity: 2,
      priceMinor: 1000,
    },
    {
      variantKey: "fixture-honey-8oz",
      title: "Synthetic Honey",
      label: "8 oz jar",
      quantity: 1,
      priceMinor: 1000,
    },
  ],
};

const movements = [
  "adjustment",
  "order_pickup",
  "batch_cure",
  "stand_sale",
].map((movementType, index) => ({
  operationId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  variantKey: "soap-4oz",
  locationKey: "studio-main",
  delta: index % 2 ? 5 : -3,
  actorId: "fb-synthetic-actor",
  reason: index % 2 ? "" : "Counted at the stand",
  movementType,
  beforeOnHand: 18,
  onHand: 16,
  createdAt: hoursAgo(index + 1),
  orderId: movementType === "order_pickup" ? ORDER_ID : null,
  batchId: null,
  saleId: null,
  sampleId: null,
  voucherId: null,
  variantLabel: "4 oz bar",
  productTitle: "The True Soap",
  locationName: "Studio Main",
  actorLabel: "Maker",
}));

const oz = (n: number) => n * 28349.5;
const supply = (
  key: string,
  name: string,
  category: string,
  onHand: number,
) => ({
  key,
  name,
  category,
  preferredUnit: "oz",
  onHandMg: Math.round(oz(onHand)),
  reorderThresholdMg: Math.round(oz(10)),
  notes: "",
  active: true,
  archived: false,
  revision: 3,
});
const makerWorkspace = {
  supplies: [
    supply("avocado-oil", "Avocado Oil", "oil", 160),
    supply("castor-oil", "Castor Oil", "oil", 0),
    supply("coconut-oil", "Coconut Oil", "oil", 5),
    supply("lye", "Sodium Hydroxide", "lye", 40),
  ],
  variants: [
    {
      key: "true-bar",
      productKey: "the-true-soap",
      title: "The True Soap",
      label: "4 oz Bar",
      sku: "TH-1",
      recipeBarEquivalent: 1,
    },
  ],
  products: [{ key: "the-true-soap", title: "The True Soap" }],
  locations: [
    { key: "studio", name: "Madisonville Studio" },
    { key: "cooler", name: "Farmers Market Cooler" },
  ],
  recipes: [],
  batches: [],
  curingBatches: [],
  sales: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      channel: "farmers_market",
      soldAt: "2026-12-18T00:00:00.000Z",
      source: "manual",
      totalUnits: 3,
      lines: [{ title: "The True Soap", label: "4 oz Bar", quantity: 3 }],
    },
  ],
  movements: [],
};
const standSaleStock = {
  "true-bar": {
    priceMinor: 1200,
    levels: { studio: { onHand: 11, sellable: 11 } },
  },
};

const weekly = Object.fromEntries(
  [0, 1, 2, 3, 4, 5, 6].map((day) => [day, [{ start: "09:00", end: "17:00" }]]),
);
const pickupOrder = (id: string, extra = {}) => ({
  id,
  state: "paid",
  revision: 1,
  createdAt: "2026-12-01T10:00:00Z",
  stockLocationKey: "studio",
  booking: null,
  helpRequested: false,
  buyerAccessRevoked: false,
  customerFirstName: "Sam",
  lines: [{ title: "The True Soap", quantity: 2 }],
  sites: [],
  ...extra,
});
const pickupBooking = {
  id: "booking-1",
  orderId: "a1b2c3d4-0000-4000-8000-000000000001",
  siteKey: "porch",
  siteLabel: "Porch pickup",
  timezone: "America/New_York",
  startsAt: "2026-12-30T15:00:00Z",
  endsAt: "2026-12-30T15:30:00Z",
  travelBufferMinutes: 0,
  status: "scheduled",
  rescheduleCutoffHours: 1,
  revision: 2,
};
const pickupDashboard = {
  settings: { enabled: true, revision: 1 },
  sites: [
    {
      key: "porch",
      label: "Porch pickup",
      area: "Madisonville",
      timezone: "America/New_York",
      privateInstructions: "Ring the bell",
      active: true,
      stockLocationKeys: ["studio"],
      slotMinutes: 30,
      capacity: 1,
      noticeHours: 12,
      horizonDays: 14,
      rescheduleCutoffHours: 1,
      travelBufferMinutes: 0,
      weekly,
      exceptions: {},
      revision: 1,
    },
  ],
  stockLocations: [{ key: "studio", label: "Studio" }],
  orders: [
    pickupOrder("a1b2c3d4-0000-4000-8000-000000000001", {
      booking: pickupBooking,
    }),
    pickupOrder("a1b2c3d4-0000-4000-8000-000000000002", {
      helpRequested: true,
    }),
    pickupOrder("a1b2c3d4-0000-4000-8000-000000000003"),
  ],
  truncated: false,
};

const LOCATIONS = [
  {
    key: "fixture-stock",
    name: "Synthetic stock room",
    publicLabel: null,
    active: true,
    pickupEnabled: false,
    revision: 1,
  },
  {
    key: "stripe-sandbox-pickup",
    name: "Stripe Sandbox",
    publicLabel: null,
    active: true,
    pickupEnabled: true,
    revision: 2,
  },
];
const promotion = {
  promoKey: "first-25",
  title: "First Bar 25% Off",
  code: "FIRST25",
  kind: "percent_off",
  percentBps: 2500,
  amountMinor: null,
  bundleQty: null,
  bundlePriceMinor: null,
  maxDiscountMinor: null,
  maxRedemptions: null,
  redemptionCount: 3,
  eligibleCategory: "soap",
  firstOrderOnly: true,
  active: true,
  revision: 18,
};

const growthBucket = (groupKey: string) => ({
  groupKey,
  count: 3,
  medianDaysLasted: 30,
  meanDaysLasted: 31.3,
  medianWashesLasted: 36,
  meanWashesLasted: 37.3,
  meanOverallScore: 9.3,
  meanComfortScore: 9,
  meanLatherScore: 8,
  meanScentScore: 7,
});
const growthAnalytics = {
  asOf: "2026-12-15T12:00:00.000Z",
  sampling: {
    samplesDistributedBars: 9,
    sampleDistributionsCount: 6,
    feedbackSubmissionsCount: 5,
    verifiedSampleFeedbackCount: 4,
    sampleFeedbackConversionRate: 0.6667,
    totalEstimatedSampleCogsMinor: 4050,
    averageSampleUnitCogsMinor: 450,
    longevity: {
      byWashMethod: [growthBucket("direct_skin")],
      byProduct: [growthBucket("The True Soap")],
      byCureAge: [growthBucket("6-7w")],
    },
  },
  referrals: {
    activeAmbassadorsCount: 1,
    qualifiedReferralsCount: 3,
    rewardsIssuedCount: 3,
    voidedRefundCount: 1,
    rejectedFraudCount: 2,
    referredFirstOrderRevenueMinor: 2700,
    referredFirstOrderDiscountMinor: 900,
    referredFirstOrderBarsCount: 3,
    redeemedReferralBarsCount: 1,
    assumedBarCogsMinor: 500,
    barCogsSource: "sample_distributions",
    estimatedNetCogsCacMinor: -700,
    estimatedPromoCacMinor: 800,
    topAmbassadors: [
      {
        customerId: "11111111-1111-4111-8111-111111111111",
        displayName: "Alice",
        displayFirstName: "Alice",
        maskedEmail: "a***@example.com",
        referralCode: "HIVE-ALICE",
        pointsBalance: 650,
        qualifiedReferralsCount: 3,
        issuedFreeBarsCount: 2,
        voidedReferralsCount: 0,
        rejectedReferralsCount: 0,
        activeFreeBarVouchersCount: 1,
        cardPrintUrl:
          "/inventory/growth/cards?template=ambassador&code=HIVE-ALICE",
        createdAt: "2026-10-01T12:00:00.000Z",
      },
    ],
  },
  retention: {
    asOf: "2026-12-15T12:00:00.000Z",
    cohort30Eligible: 4,
    cohort30Retained: 2,
    cohort30RepeatBuyers: 1,
    cohort30ReferralGenerators: 1,
    retention30Rate: 0.5,
    cohort60Eligible: 3,
    cohort60Retained: 2,
    cohort60RepeatBuyers: 1,
    cohort60ReferralGenerators: 1,
    retention60Rate: 0.6667,
  },
  loyalty: {
    enrolledCustomersCount: 5,
    totalPointsIssued: 1750,
    totalPointsRedeemed: 500,
    activePointsLiability: 1250,
    activeFreeBarVouchersCount: 3,
    redeemedFreeBarVouchersCount: 2,
    averagePointsBalance: 250,
    estimatedPointsLiabilityBars: 2.5,
    estimatedPointsLiabilityCogsMinor: 1250,
  },
  customerLookup: { query: null, truncated: false, results: [] },
  settings: {
    loyaltyEnabled: true,
    pointsPerBar: 100,
    pointsForFreeBar: 500,
    signupBonusPoints: 50,
    feedbackBonusPoints: 50,
    referralsEnabled: true,
    referredDiscountBps: 1250,
    minQualifyingReferralMinor: 1550,
    maxReferralRewardsPerMonth: 8,
    freeBarMaxValueMinor: 1200,
    revision: 4,
    updatedAt: "2026-12-15T11:30:00.000Z",
  },
};

const batchWorkspace = {
  ...makerWorkspace,
  recipes: [
    {
      productKey: "the-true-soap",
      yieldBarsPerLoaf: 10,
      standardBarOz: 4,
      revision: 1,
      notes: "",
      ingredients: [],
      capacity: { maxLoaves: 8, maxBars: 80, limitingSupplyKey: null },
    },
  ],
  batches: [
    {
      id: "00000001-0000-4000-8000-000000000000",
      code: "LATER-1",
      productKey: "the-true-soap",
      productTitle: "The True Soap",
      locationKey: "studio",
      loaves: 2,
      totalUnits: 20,
      curingStatus: "curing",
      cureTargetDate: "2027-01-05",
      revision: 1,
      outputs: [
        {
          variantKey: "true-bar",
          label: "4 oz Bar",
          quantity: 20,
          remaining: 20,
        },
      ],
    },
    {
      id: "00000002-0000-4000-8000-000000000000",
      code: "DONE-1",
      productKey: "the-true-soap",
      productTitle: "The True Soap",
      locationKey: "studio",
      loaves: 1,
      totalUnits: 10,
      curingStatus: "released",
      cureTargetDate: null,
      revision: 1,
      outputs: [],
    },
  ],
};

const catalogProduct = {
  key: "fixture-product",
  slug: "fixture-product",
  title: "Coconut Milk Delight",
  summary: "Synthetic fixture product.",
  details: [],
  ingredients: [],
  category: "soap",
  imageKey: "soap",
  kind: "active",
  status: "published",
  revision: 1,
  variants: [
    {
      key: "fixture-variant",
      sku: "TH-FIXTURE",
      label: "Single 4 oz Bar",
      priceMinor: 1200,
      currency: "USD",
      active: true,
      levels: [
        {
          variantKey: "fixture-variant",
          locationKey: "studio",
          onHand: 11,
          held: 0,
          committed: 0,
          unavailable: 0,
          sellable: 11,
          revision: 1,
        },
      ],
    },
  ],
};
const catalogLocations = [
  {
    key: "studio",
    name: "Madisonville Studio",
    publicLabel: null,
    active: true,
    pickupEnabled: false,
    revision: 1,
  },
];

const samplesWorkspace = {
  distributions: [
    {
      sampleId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      sampleCode: "SMP-4K9R",
      variantKey: "true-bar",
      productKey: "the-true-soap",
      productTitle: "The True Soap",
      variantLabel: "4 oz Bar",
      locationKey: "studio",
      locationName: "Madisonville Studio",
      batchId: null,
      batchCode: "TTS-20261101-01",
      quantity: 1,
      unitCogsMinor: 450,
      recipientAlias: "Neighbor Sarah",
      ambassadorCustomerId: null,
      actorId: "operator:maker",
      operationId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
      createdAt: "2026-12-10T12:00:00.000Z",
      feedbackSubmitted: false,
      cardPrintUrl: "/inventory/growth/cards?template=tester&code=SMP-4K9R",
    },
  ],
  recentFeedback: [
    {
      feedbackId: "12345678-1234-4123-8123-123456789abc",
      sampleCode: "SMP-4K9R",
      productKey: "the-true-soap",
      productTitle: "The True Soap",
      variantLabel: "4 oz Bar",
      washMethod: "direct_skin",
      storageMethod: "draining_dish",
      daysLasted: 30,
      washesLasted: 42,
      comfortScore: 9,
      latherScore: 9,
      scentScore: 8,
      overallScore: 9,
      wouldBuy: "yes",
      notes: "Lasted a full month",
      receivedFreeSample: true,
      publicQuoteConsent: true,
      cureAgeWeeks: 6,
      createdAt: "2026-12-15T10:00:00.000Z",
    },
  ],
  longevity: {
    byWashMethod: [growthBucket("direct_skin")],
    byProduct: [growthBucket("The True Soap")],
    byCureAge: [growthBucket("6-7w")],
    totalFeedback: 3,
    totalSamplesDistributed: 1,
    totalBarsDistributed: 1,
    sampleResponseRate: 100,
    respondedSamples: 1,
  },
  variants: [
    {
      variantKey: "true-bar",
      productKey: "the-true-soap",
      productTitle: "The True Soap",
      variantLabel: "4 oz Bar",
      sku: "TH-1",
      levels: [
        {
          locationKey: "studio",
          onHand: 20,
          sellable: 15,
          held: 2,
          committed: 1,
          unavailable: 2,
        },
      ],
    },
  ],
  locations: [{ key: "studio", name: "Madisonville Studio" }],
  batches: [],
};

interface Route {
  name: string;
  page: string;
  url: string;
  params?: Record<string, string>;
  fakes: Record<string, string>;
}

const ROUTES: Route[] = [
  {
    name: "orders list",
    page: "src/pages/inventory/orders/index.astro",
    url: "/inventory/orders",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/commerce/config.ts": CHECKOUT,
      "/server/commerce/orders.ts": `export async function listAdminOrders(){return ${json({ orders: ordersList, total: 48 })}}
export async function countOrdersByState(){return ${json({
        total: 48,
        attention: 5,
        byState: { open: 3, paid: 18, picked_up: 15, refunded: 3 },
      })}}`,
    },
  },
  {
    name: "order detail (paid)",
    page: "src/pages/inventory/orders/[id].astro",
    url: `/inventory/orders/${ORDER_ID}`,
    params: { id: ORDER_ID },
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/commerce/config.ts": CHECKOUT,
      "/server/commerce/orders.ts": `export async function getAdminOrder(){return ${json(orderDetail)}}`,
      "/server/admin/catalog.ts":
        "export async function countOrderMovements(){return 2}",
    },
  },
  {
    name: "history",
    page: "src/pages/inventory/history/index.astro",
    url: "/inventory/history",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/admin/catalog.ts": `export async function listAdminHistory(){return ${json({ movements, total: 45 })}}
export async function listHistoryFilterOptions(){return ${json({
        locations: [{ key: "studio-main", name: "Studio Main" }],
        variants: [
          { key: "soap-4oz", label: "4 oz bar", productTitle: "The True Soap" },
        ],
      })}}`,
    },
  },
  {
    name: "supplies",
    page: "src/pages/inventory/supplies/index.astro",
    url: "/inventory/supplies?supply=coconut-oil",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/inventory/maker.ts": `export async function getMakerWorkspace(){return ${json(makerWorkspace)}}`,
    },
  },
  {
    name: "stand sales",
    page: "src/pages/inventory/sales/index.astro",
    url: "/inventory/sales",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/inventory/maker.ts": `export async function getMakerWorkspace(){return ${json(makerWorkspace)}}`,
      "/server/inventory/stand-sale-stock.ts": `export async function getStandSaleStock(){return ${json(standSaleStock)}}`,
    },
  },
  {
    name: "pickups",
    page: "src/pages/inventory/pickups.astro",
    url: "/inventory/pickups",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/pickup/service.ts": `export async function getAdminPickupDashboard(){return ${json(pickupDashboard)}}`,
    },
  },
  {
    name: "store",
    page: "src/pages/inventory/store.astro",
    url: "/inventory/store",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/commerce/config.ts": CHECKOUT,
      "/server/admin/catalog.ts": `export async function listAdminLocations(){return ${json(LOCATIONS)}}`,
      "/server/admin/store.ts": `export async function getAdminStoreSettings(){return ${json({ purchasesEnabled: true, revision: 7 })}}`,
      "/server/commerce/promotions.ts": `export async function listAdminPromotions(){return ${json([promotion])}}`,
    },
  },
  {
    name: "growth",
    page: "src/pages/inventory/growth/index.astro",
    url: "/inventory/growth",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/growth/analytics.ts": `export async function getGrowthAnalytics(){return ${json(growthAnalytics)}}`,
    },
  },
  {
    name: "products list",
    page: "src/pages/inventory/products/index.astro",
    url: "/inventory/products",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/admin/catalog.ts": `export async function listAdminProducts(){return ${json({ products: [catalogProduct], total: 1, locations: catalogLocations, locationKey: "studio" })}}`,
    },
  },
  {
    name: "batches",
    page: "src/pages/inventory/batches/index.astro",
    url: "/inventory/batches",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/inventory/maker.ts": `export async function getMakerWorkspace(){return ${json(batchWorkspace)}}`,
    },
  },
  {
    name: "samples",
    page: "src/pages/inventory/sales/samples.astro",
    url: "/inventory/sales/samples",
    fakes: {
      "/server/admin/pool.ts": POOL,
      "/server/commerce/reconcile-scheduler.ts": ALERTS,
      "/server/growth/sampling.ts": `export async function getSamplesWorkspace(){return ${json(samplesWorkspace)}}`,
    },
  },
];

// ---- In-page audits -----------------------------------------------------------

interface AuditResult {
  targets: string[];
  focus: string[];
  contrast: string[];
  outlines: string[];
  overflow: string[];
  controlSpec: string[];
}

/* Runs inside the page; must stay self-contained. */
function pageAudit(phoneRules: boolean): Omit<AuditResult, "focus"> & {
  focusColor: string;
} {
  type Rgba = [number, number, number, number];
  const describe = (el: Element) => {
    const cls = typeof el.className === "string" ? el.className.trim() : "";
    const label = (el.textContent ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 24);
    const attrs = ["type", "name", "href", "aria-label", "data-hook"]
      .map((n) => (el.getAttribute(n) ? `[${n}=${el.getAttribute(n)}]` : ""))
      .join("");
    return `${el.tagName.toLowerCase()}${cls ? `.${cls.split(/\s+/).slice(0, 2).join(".")}` : ""}${attrs}${label ? ` "${label}"` : ""}`;
  };
  const parse = (value: string): Rgba | null => {
    const m = /^(?:rgba?|color)\(\s*(?:srgb\s+)?([^)]+)\)$/.exec(value.trim());
    if (!m || !m[1]) return null;
    const parts = m[1]
      .split(/[\s,/]+/)
      .filter(Boolean)
      .map(Number);
    if (parts.length < 3 || parts.some((n) => Number.isNaN(n))) return null;
    const scale = value.startsWith("color(") ? 255 : 1;
    return [
      (parts[0] ?? 0) * scale,
      (parts[1] ?? 0) * scale,
      (parts[2] ?? 0) * scale,
      parts[3] ?? 1,
    ];
  };
  const over = (top: Rgba, under: Rgba): Rgba => {
    const a = top[3] + under[3] * (1 - top[3]);
    if (a === 0) return [0, 0, 0, 0];
    const mix = (i: 0 | 1 | 2) =>
      (top[i] * top[3] + under[i] * under[3] * (1 - top[3])) / a;
    return [mix(0), mix(1), mix(2), a];
  };
  const backdrop = (el: Element | null): Rgba | null => {
    const chain: Element[] = [];
    for (let node = el; node; node = node.parentElement) chain.unshift(node);
    let acc: Rgba = [255, 255, 255, 1];
    for (const node of chain) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") return null;
      const bg = parse(style.backgroundColor);
      if (bg && bg[3] > 0) acc = over(bg, acc);
    }
    return acc;
  };
  const lum = (c: Rgba) => {
    const ch = (v: number) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  };
  const ratio = (a: Rgba, b: Rgba) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  const visible = (el: Element) => {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 2 || rect.height <= 2) return false;
    if (rect.right <= 0 || rect.bottom <= 0) return false;
    return (el as HTMLElement).checkVisibility({ checkVisibilityCSS: true });
  };

  const targets: string[] = [];
  const min = phoneRules ? 44 : 24;
  const controls = document.querySelectorAll(
    'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="tab"]',
  );
  for (const el of controls) {
    if (!visible(el)) continue;
    const style = getComputedStyle(el);
    if (el.tagName === "A" && style.display === "inline") continue;
    let rect = el.getBoundingClientRect();
    const type = (el as HTMLInputElement).type;
    if (el.tagName === "INPUT" && (type === "checkbox" || type === "radio")) {
      const label = (el as HTMLInputElement).labels?.[0];
      if (label) rect = label.getBoundingClientRect();
    }
    if (Math.min(rect.width, rect.height) < min - 0.5) {
      targets.push(
        `${describe(el)} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
      );
    }
  }

  const contrast: string[] = [];
  const toneBoxes = document.querySelectorAll(
    ".inventory-badge, .inventory-delta, .inventory-notice, .admin-notice, .admin-feedback, .admin-errors",
  );
  for (const box of toneBoxes) {
    if (!visible(box)) continue;
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!(node.textContent ?? "").trim() || !node.parentElement) continue;
      const fg = parse(getComputedStyle(node.parentElement).color);
      const bg = backdrop(node.parentElement);
      if (!fg || !bg) continue;
      const solid = over(fg, bg);
      const value = ratio(solid, bg);
      if (value < 4.5) {
        contrast.push(`${describe(box)} ${value.toFixed(2)}:1`);
        break;
      }
    }
  }

  const outlines: string[] = [];
  const fields = document.querySelectorAll(
    'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="submit"]):not([type="button"]):not([type="file"]), select, textarea, .segmented-nav, .inventory-chips > a',
  );
  const outlineOf = (el: Element) => {
    let node: Element | null = el;
    const rect = el.getBoundingClientRect();
    for (let depth = 0; node && depth < 3; depth += 1) {
      const style = getComputedStyle(node);
      const r = node.getBoundingClientRect();
      // A wrapper that contains the control and is as tall as it (a composite field with a $ or % affix) carries the outline.
      const close =
        (Math.abs(r.width - rect.width) < 6 &&
          Math.abs(r.height - rect.height) < 6) ||
        (node !== el &&
          node.contains(el) &&
          Math.abs(r.height - rect.height) < 6);
      for (const side of ["Top", "Bottom", "Left", "Right"] as const) {
        const width = parseFloat(style[`border${side}Width`]);
        const color = parse(style[`border${side}Color`]);
        if (
          close &&
          width > 0 &&
          style[`border${side}Style`] !== "none" &&
          color &&
          color[3] > 0
        )
          return { node, color };
      }
      node = node.parentElement;
    }
    return null;
  };
  for (const el of fields) {
    if (!visible(el)) continue;
    const found = outlineOf(el);
    if (!found) {
      outlines.push(`${describe(el)} has no visible outline`);
      continue;
    }
    const bg = backdrop(found.node.parentElement);
    if (!bg) continue;
    const value = ratio(over(found.color, bg), bg);
    if (value < 3)
      outlines.push(`${describe(el)} outline ${value.toFixed(2)}:1`);
  }

  // One control spec (admin.css): visible single-line inputs and selects are 16px text and at least 44px tall.
  const controlSpec: string[] = [];
  const singleLine = document.querySelectorAll(
    'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="file"]):not([type="range"]):not([type="color"]):not([type="submit"]):not([type="button"]), select',
  );
  for (const el of singleLine) {
    if (!visible(el)) continue;
    const style = getComputedStyle(el);
    const height = el.getBoundingClientRect().height;
    if (style.fontSize !== "16px" || height < 43.5) {
      controlSpec.push(
        `${describe(el)} ${style.fontSize} x ${Math.round(height)}px`,
      );
    }
  }

  const overflow: string[] = [];
  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth) {
    overflow.push(
      `scrollWidth ${doc.scrollWidth} > clientWidth ${doc.clientWidth}`,
    );
  }

  const probe = document.createElement("i");
  probe.style.color = "var(--inv-focus)";
  document.body.append(probe);
  const focusColor = getComputedStyle(probe).color;
  probe.remove();
  return { targets, contrast, outlines, overflow, controlSpec, focusColor };
}

/* Tabs through the page and checks the ring that the focused element actually paints. */
async function focusAudit(page: Page, expectedColor: string, forced: boolean) {
  const problems: string[] = [];
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur(),
  );
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 2 || rect.height <= 2) return null;
      let holder: Element = el;
      let via = "";
      if (getComputedStyle(el).outlineStyle === "none") {
        // A composite control (input inside a bordered wrapper) paints the ring on the wrapper through :focus-within.
        for (
          let node = el.parentElement, depth = 0;
          node && depth < 3;
          node = node.parentElement, depth += 1
        ) {
          const wrapped = node.getBoundingClientRect();
          if (
            node.matches(":focus-within") &&
            Math.abs(wrapped.height - rect.height) < 6 &&
            getComputedStyle(node).outlineStyle !== "none"
          ) {
            const own = getComputedStyle(node);
            const bordered =
              parseFloat(own.borderTopWidth) > 0 &&
              own.borderTopStyle !== "none";
            holder = node;
            via = bordered
              ? ` (ring on wrapper .${String(node.className).split(/\s+/)[0]})`
              : ` (ring on wrapper .${String(node.className).split(/\s+/)[0]} without a border)`;
            break;
          }
        }
      }
      const style = getComputedStyle(holder);
      const cls = typeof el.className === "string" ? el.className.trim() : "";
      return {
        name: `${el.tagName.toLowerCase()}${cls ? `.${cls.split(/\s+/).slice(0, 2).join(".")}` : ""}${["type", "name", "href", "aria-label"].map((n) => (el.getAttribute(n) ? `[${n}=${el.getAttribute(n)}]` : "")).join("")} "${(el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 20)}"${via}`,
        style: style.outlineStyle,
        width: style.outlineWidth,
        offset: style.outlineOffset,
        color: style.outlineColor,
        borderless: via.includes("without a border"),
        focusVisible: el.matches(":focus-visible"),
        rules: [...document.styleSheets]
          .flatMap((sheet) => [...sheet.cssRules])
          .filter(
            (rule): rule is CSSStyleRule =>
              rule instanceof CSSStyleRule &&
              rule.style.getPropertyValue("outline") !== "" &&
              el.matches(rule.selectorText),
          )
          .map((rule) => rule.selectorText.slice(-70))
          .slice(-2),
      };
    });
    if (!info) continue;
    // Chromium moves focus between the sub-fields of date/time inputs without the host matching :focus-visible, so no author rule can paint a ring there.
    if (
      !info.focusVisible &&
      /^input\[type=(date|time|datetime-local|month|week)\]/.test(info.name)
    )
      continue;
    const painted = info.style !== "none" && info.width !== "0px";
    if (info.borderless)
      problems.push(`${info.name} has a ring but its wrapper has no border`);
    if (forced) {
      if (!painted || info.color === "rgba(0, 0, 0, 0)")
        problems.push(`${info.name} loses its focus ring in forced colors`);
      continue;
    }
    if (
      info.style !== "solid" ||
      info.width !== "2px" ||
      info.offset !== "2px" ||
      info.color !== expectedColor
    ) {
      problems.push(
        `${info.name} ring is ${info.style} ${info.width} offset ${info.offset} ${info.color} (focus-visible ${info.focusVisible}; ${info.rules.join(" | ")})`,
      );
    }
  }
  return [...new Set(problems)];
}

async function forcedColorsAudit(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    const sel =
      ".inventory-badge, .inventory-delta, .inventory-notice, .admin-notice, input:not([type='checkbox']):not([type='radio']):not([type='hidden']), select, textarea";
    for (const el of document.querySelectorAll(sel)) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 2 || !(el as HTMLElement).checkVisibility()) continue;
      const style = getComputedStyle(el);
      const border = ["Top", "Bottom", "Left", "Right"].some(
        (side) =>
          parseFloat(style[`border${side}Width` as "borderTopWidth"]) > 0 &&
          style[`border${side}Style` as "borderTopStyle"] !== "none",
      );
      let parentBorder = false;
      // A bordered wrapper as tall as the control (composite field) keeps the boundary in forced colors.
      for (
        let node = el.parentElement, depth = 0;
        node && depth < 3 && !parentBorder;
        node = node.parentElement, depth += 1
      ) {
        const ps = getComputedStyle(node);
        parentBorder =
          Math.abs(node.getBoundingClientRect().height - rect.height) < 6 &&
          parseFloat(ps.borderTopWidth) > 0 &&
          ps.borderTopStyle !== "none";
      }
      if (!border && !parentBorder) {
        const cls = typeof el.className === "string" ? el.className.trim() : "";
        problems.push(
          `${el.tagName.toLowerCase()}.${cls.split(/\s+/)[0] ?? ""} has no border in forced colors`,
        );
      }
    }
    const current = document.querySelector(
      '.segmented-nav [aria-current]:not([aria-current="false"]), .inventory-chips [aria-current]:not([aria-current="false"])',
    );
    if (current) {
      const style = getComputedStyle(current);
      const marked =
        (style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0) ||
        parseFloat(style.borderTopWidth) > 0 ||
        style.textDecorationLine !== "none";
      if (!marked)
        problems.push("current tab/chip has no marker in forced colors");
    }
    return problems;
  });
}

async function motionAudit(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const problems: string[] = [];
    if (
      getComputedStyle(document.documentElement)
        .getPropertyValue("--inv-dur")
        .trim() !== "0ms"
    )
      problems.push("--inv-dur is not 0ms under prefers-reduced-motion");
    const seen = new Set<string>();
    for (const el of document.querySelectorAll("body *")) {
      const style = getComputedStyle(el);
      const seconds = style.transitionDuration
        .split(",")
        .map(
          (part) => parseFloat(part) * (part.trim().endsWith("ms") ? 0.001 : 1),
        );
      const animated =
        style.animationName !== "none" &&
        parseFloat(style.animationDuration) > 0;
      if (seconds.some((s) => s > 0.011) || animated) {
        const cls = typeof el.className === "string" ? el.className.trim() : "";
        const name = `${el.tagName.toLowerCase()}.${cls.split(/\s+/)[0] ?? ""}`;
        if (!seen.has(name)) {
          seen.add(name);
          problems.push(
            `${name} still animates (${style.transitionDuration} / ${style.animationName})`,
          );
        }
      }
    }
    return problems;
  });
}

// ---- Runner -------------------------------------------------------------------

let browser: Browser;
const cacheDir = new URL("node_modules/.cache/", root).pathname;
const originalTmpDir = process.env["TMPDIR"];
test.before(async () => {
  if (!runDom) return;
  mkdirSync(cacheDir, { recursive: true });
  process.env["TMPDIR"] = cacheDir;
  const { chromium } = await import("@playwright/test");
  browser = await chromium.launch({
    env: { ...process.env, TMPDIR: cacheDir },
  });
});
test.after(async () => {
  await browser?.close();
  if (originalTmpDir === undefined) delete process.env["TMPDIR"];
  else process.env["TMPDIR"] = originalTmpDir;
});

function documentFor(html: string, css: string) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, "")
    .replace("</head>", () => `<style>${css}</style></head>`);
}

const summarize = (title: string, items: string[]) =>
  items.length
    ? [
        `${title}: ${items.slice(0, 12).join("; ")}${items.length > 12 ? ` (+${items.length - 12} more)` : ""}`,
      ]
    : [];

/**
 * Layout audit (runs in the page): controls must not overlap each other, sit off-screen or be
 * squeezed far below their container, and words must not break mid-word in buttons and labels.
 * Floating (sticky/fixed) controls and open popovers are excluded: they overlay by design.
 */
function layoutAudit(): string[] {
  const out: string[] = [];
  const visible = (el: Element) => {
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const box = el.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return false;
    if (el.closest("[hidden]")) return false;
    const closed = el.closest("details:not([open])");
    if (closed && el.closest("summary")?.parentElement !== closed) return false;
    return !el.closest(
      ".inventory-sr-only, .pickup-sr-only, .admin-skip, [aria-hidden='true'], .admin-field-help-body, .admin-account-menu",
    );
  };
  const label = (el: Element) =>
    `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.getAttribute("name") ? `[name=${el.getAttribute("name")}]` : ""}`;
  const floating = (el: Element) => {
    for (
      let n: Element | null = el;
      n && n !== document.body;
      n = n.parentElement
    ) {
      const position = getComputedStyle(n).position;
      if (position === "fixed" || position === "sticky") return true;
    }
    return false;
  };
  const controls = [
    ...document.querySelectorAll(
      "input:not([type=hidden]), select, textarea, button, a.inventory-btn, [role=button], [role=tab], summary",
    ),
  ].filter((el) => visible(el) && !floating(el));
  const box = (el: Element) => {
    const r = el.getBoundingClientRect();
    return {
      l: r.left + scrollX,
      t: r.top + scrollY,
      r: r.right + scrollX,
      b: r.bottom + scrollY,
    };
  };
  const boxes = controls.map(box);
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth > width + 1)
    out.push(
      `page overflows: ${document.documentElement.scrollWidth} > ${width}`,
    );
  for (let i = 0; i < controls.length; i++) {
    const a = controls[i]!;
    for (let j = i + 1; j < controls.length; j++) {
      const b = controls[j]!;
      if (a.contains(b) || b.contains(a)) continue;
      const lbl = a.tagName === "LABEL" ? a : b.tagName === "LABEL" ? b : null;
      if (lbl && (lbl.contains(a) || lbl.contains(b))) continue;
      const w =
        Math.min(boxes[i]!.r, boxes[j]!.r) - Math.max(boxes[i]!.l, boxes[j]!.l);
      const h =
        Math.min(boxes[i]!.b, boxes[j]!.b) - Math.max(boxes[i]!.t, boxes[j]!.t);
      if (w > 3 && h > 3)
        out.push(
          `${label(a)} overlaps ${label(b)} (${Math.round(w)}x${Math.round(h)}px)`,
        );
    }
    const rect = a.getBoundingClientRect();
    if (rect.right > width + 1 || rect.left < -1) {
      let scroller = false;
      for (let n = a.parentElement; n; n = n.parentElement) {
        const overflow = getComputedStyle(n).overflowX;
        if (overflow === "auto" || overflow === "scroll") scroller = true;
      }
      if (!scroller)
        out.push(
          `${label(a)} sits off-screen (${Math.round(rect.left)}..${Math.round(rect.right)} of ${width})`,
        );
    }
    const input = a as HTMLInputElement;
    if (
      /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) &&
      !["checkbox", "radio", "range", "color", "file"].includes(input.type)
    ) {
      const host = (a.closest(".inventory-field") ??
        a.parentElement)!.getBoundingClientRect();
      if (host.width > 240 && rect.width < Math.min(0.55 * host.width, 200))
        out.push(
          `${label(a)} is squeezed to ${Math.round(rect.width)}px inside ${Math.round(host.width)}px`,
        );
    }
    if (/^(BUTTON|A|SUMMARY)$/.test(a.tagName)) {
      const walker = document.createTreeWalker(a, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent ?? "";
        for (const word of text.trim().split(/\s+/)) {
          if (word.length < 6) continue;
          const range = document.createRange();
          const at = text.indexOf(word);
          range.setStart(n, at);
          range.setEnd(n, at + word.length);
          const tops = new Set(
            [...range.getClientRects()].map((q) => Math.round(q.top)),
          );
          if (tops.size > 1) out.push(`${label(a)} breaks "${word}" mid-word`);
        }
      }
    }
  }
  return [...new Set(out)];
}

for (const route of ROUTES) {
  domTest(
    `a11y: ${route.name} meets the design-system contract at 390px and 1280px, with a clean layout at 320px`,
    { timeout: 180000 },
    async () => {
      const loader = createLoader(route.fakes);
      const { html, css } = await loader.render(
        route.page,
        route.url,
        route.params,
      );
      const markup = documentFor(html, css);
      const failures: string[] = [];
      for (const width of [320, 390, 1280]) {
        const context = await browser.newContext({
          viewport: { width, height: 900 },
        });
        const page = await context.newPage();
        try {
          await page.setContent(markup, { waitUntil: "load" });
          if (width <= 390)
            failures.push(
              ...summarize(
                `[${route.name} @${width}] layout`,
                await page.evaluate(layoutAudit),
              ),
            );
          if (width === 320) continue;
          const audit = await page.evaluate(pageAudit, width <= 640);
          const focus = await focusAudit(page, audit.focusColor, false);
          const at = `[${route.name} @${width}]`;
          failures.push(
            ...summarize(`${at} targets`, audit.targets),
            ...summarize(`${at} focus ring`, focus),
            ...summarize(`${at} badge/notice contrast`, audit.contrast),
            ...summarize(`${at} control outline`, audit.outlines),
            ...summarize(
              `${at} control spec (16px, >=44px)`,
              audit.controlSpec,
            ),
            ...summarize(`${at} overflow`, audit.overflow),
          );

          const AxeBuilder = (await import("@axe-core/playwright")).default;
          const axe = await new AxeBuilder({ page }).include("main").analyze();
          failures.push(
            ...summarize(
              `${at} axe serious/critical`,
              axe.violations
                .filter(
                  (v) => v.impact === "serious" || v.impact === "critical",
                )
                .map(
                  (v) =>
                    `${v.id} x${v.nodes.length} (${v.nodes[0]?.target.join(" ")})`,
                ),
            ),
          );

          // WCAG 2.5.3: the Menu toggle's accessible name must contain its visible text.
          // Scripts are stripped here, so reveal the toggle that inventory-nav.ts would show.
          if (await page.locator("[data-inventory-navbar]").count()) {
            await page.evaluate(() =>
              document
                .querySelector("[data-inventory-menu-toggle]")
                ?.removeAttribute("hidden"),
            );
            const labelAxe = await new AxeBuilder({ page })
              .include("[data-inventory-navbar]")
              .withRules(["label-content-name-mismatch"])
              .analyze();
            failures.push(
              ...summarize(
                `${at} label-content-name-mismatch`,
                labelAxe.violations.map(
                  (v) =>
                    `${v.id} x${v.nodes.length} (${v.nodes[0]?.target.join(" ")})`,
                ),
              ),
            );
          }

          await page.emulateMedia({ forcedColors: "active" });
          failures.push(
            ...summarize(`${at} forced-colors`, await forcedColorsAudit(page)),
            ...summarize(
              `${at} forced-colors focus`,
              await focusAudit(page, audit.focusColor, true),
            ),
          );
          await page.emulateMedia({
            forcedColors: "none",
            reducedMotion: "reduce",
          });
          failures.push(
            ...summarize(`${at} reduced motion`, await motionAudit(page)),
          );
        } finally {
          await context.close();
        }
      }
      assert.deepEqual(failures, []);
    },
  );
}
