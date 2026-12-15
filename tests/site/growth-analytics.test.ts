import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { transform } from "@astrojs/compiler-rs";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { parse } from "es-module-lexer";
import { adminReturnTo, isPublicPath } from "../../src/server/auth/paths.ts";
import {
  DEFAULT_ESTIMATED_BAR_COGS_MINOR,
  MAX_CUSTOMER_QUERY_LENGTH,
  computeEstimatedNetCogsCacMinor,
  computeRate,
  maskCustomerEmail,
  normalizeCustomerLookupQuery,
  type GrowthAnalytics,
} from "../../src/server/growth/analytics.ts";
import {
  buildAmbassadorPayload,
  buildGrowthSettingsPayload,
  formatBpsPercent,
  formatMinorUsd,
  maskEmailForDisplay,
} from "../../src/client/growth-admin.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://thetruehive.com";

function inlineModule(code: string): string {
  return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
}

async function compileAstroModule(
  file: URL,
  overrides: Record<string, string> = {},
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    for (const [suffix, code] of Object.entries(overrides)) {
      if (file.pathname.endsWith(suffix)) return inlineModule(code);
    }
    const source = await readFile(file, "utf8");
    let code = file.pathname.endsWith(".astro")
      ? transform(source, {
          filename: file.pathname,
          internalURL: "astro/compiler-runtime",
          resolvePath: (specifier) => specifier,
        }).code
      : file.pathname.endsWith(".ts")
        ? stripTypeScriptTypes(source, { mode: "transform" })
        : source;
    const [imports] = parse(code);
    for (const item of [...imports].reverse()) {
      if (!item.specifier) continue;
      const resolved = item.specifier.endsWith(".css")
        ? "data:text/javascript,export default {}"
        : item.specifier.endsWith("?url") || item.specifier.endsWith(".webp")
          ? inlineModule(`export default ${JSON.stringify(item.specifier)}`)
          : item.specifier.startsWith(".")
            ? await compileAstroModule(
                new URL(item.specifier, file),
                overrides,
                cache,
              )
            : import.meta.resolve(item.specifier);
      code = code.slice(0, item.start) + resolved + code.slice(item.end);
    }
    return inlineModule(code);
  })();
  cache.set(file.href, pending);
  return pending;
}

const emptyAnalytics: GrowthAnalytics = {
  asOf: "2026-12-15T12:00:00.000Z",
  sampling: {
    samplesDistributedBars: 0,
    sampleDistributionsCount: 0,
    feedbackSubmissionsCount: 0,
    verifiedSampleFeedbackCount: 0,
    sampleFeedbackConversionRate: null,
    totalEstimatedSampleCogsMinor: 0,
    averageSampleUnitCogsMinor: null,
    longevity: {
      byWashMethod: [],
      bySoapLine: [],
      byProduct: [],
      byCureAge: [],
    },
  },
  referrals: {
    activeAmbassadorsCount: 0,
    qualifiedReferralsCount: 0,
    rewardsIssuedCount: 0,
    voidedRefundCount: 0,
    rejectedFraudCount: 0,
    referredFirstOrderRevenueMinor: 0,
    referredFirstOrderDiscountMinor: 0,
    referredFirstOrderBarsCount: 0,
    redeemedReferralBarsCount: 0,
    assumedBarCogsMinor: DEFAULT_ESTIMATED_BAR_COGS_MINOR,
    barCogsSource: "default_estimate",
    estimatedNetCogsCacMinor: null,
    estimatedPromoCacMinor: null,
    topAmbassadors: [],
  },
  retention: {
    asOf: "2026-12-15T12:00:00.000Z",
    cohort30Eligible: 0,
    cohort30Retained: 0,
    cohort30RepeatBuyers: 0,
    cohort30ReferralGenerators: 0,
    retention30Rate: null,
    cohort60Eligible: 0,
    cohort60Retained: 0,
    cohort60RepeatBuyers: 0,
    cohort60ReferralGenerators: 0,
    retention60Rate: null,
  },
  loyalty: {
    enrolledCustomersCount: 0,
    totalPointsIssued: 0,
    totalPointsRedeemed: 0,
    activePointsLiability: 0,
    activeFreeBarVouchersCount: 0,
    redeemedFreeBarVouchersCount: 0,
    averagePointsBalance: null,
    estimatedPointsLiabilityBars: 0,
    estimatedPointsLiabilityCogsMinor: 0,
  },
  customerLookup: {
    query: null,
    truncated: false,
    results: [],
  },
  settings: {
    loyaltyEnabled: false,
    pointsPerBar: 100,
    pointsForFreeBar: 500,
    feedbackBonusPoints: 50,
    referralsEnabled: false,
    referredDiscountBps: 2500,
    minQualifyingReferralMinor: 0,
    maxReferralRewardsPerMonth: 10,
    freeBarMaxValueMinor: 1200,
    revision: 1,
    updatedAt: "2026-12-15T10:00:00.000Z",
  },
};

const populatedAnalytics: GrowthAnalytics = {
  ...emptyAnalytics,
  sampling: {
    samplesDistributedBars: 9,
    sampleDistributionsCount: 6,
    feedbackSubmissionsCount: 5,
    verifiedSampleFeedbackCount: 4,
    sampleFeedbackConversionRate: 0.6667,
    totalEstimatedSampleCogsMinor: 4050,
    averageSampleUnitCogsMinor: 450,
    longevity: {
      byWashMethod: [
        {
          groupKey: "direct_skin",
          count: 3,
          medianDaysLasted: 30,
          meanDaysLasted: 31.33,
          medianWashesLasted: 36,
          meanWashesLasted: 37.33,
          meanOverallScore: 9.33,
        },
        {
          groupKey: "washcloth_rag",
          count: 2,
          medianDaysLasted: 20,
          meanDaysLasted: 20,
          medianWashesLasted: 24,
          meanWashesLasted: 24,
          meanOverallScore: 8.5,
        },
      ],
      bySoapLine: [
        {
          groupKey: "The True Soap",
          count: 5,
          medianDaysLasted: 28,
          meanDaysLasted: 26.8,
          medianWashesLasted: 32,
          meanWashesLasted: 32,
          meanOverallScore: 9,
        },
      ],
      byProduct: [
        {
          groupKey: "The True Soap — Vanilla & Tonka Bean",
          count: 5,
          medianDaysLasted: 28,
          meanDaysLasted: 26.8,
          medianWashesLasted: 32,
          meanWashesLasted: 32,
          meanOverallScore: 9,
        },
      ],
      byCureAge: [
        {
          groupKey: "6-7w",
          count: 4,
          medianDaysLasted: 29,
          meanDaysLasted: 28.5,
          medianWashesLasted: 34,
          meanWashesLasted: 33.5,
          meanOverallScore: 9.25,
        },
      ],
    },
  },
  referrals: {
    activeAmbassadorsCount: 2,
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
    estimatedNetCogsCacMinor: 100,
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
        issuedFreeBarsCount: 3,
        voidedReferralsCount: 1,
        rejectedReferralsCount: 0,
        activeFreeBarVouchersCount: 2,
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
  customerLookup: {
    query: 'HIVE-ALICE <img src=x onerror="alert(1)">',
    truncated: false,
    results: [
      {
        customerId: "11111111-1111-4111-8111-111111111111",
        maskedEmail: "a***@example.com",
        displayFirstName: 'Alice <script>alert("xss")</script>',
        referralCode: "HIVE-ALICE",
        isAmbassador: true,
        pointsBalance: 650,
        activeVouchersCount: 2,
        paidOrdersCount: 4,
        cardPrintUrl:
          "/inventory/growth/cards?template=ambassador&code=HIVE-ALICE",
        createdAt: "2026-10-01T12:00:00.000Z",
      },
    ],
  },
  settings: {
    loyaltyEnabled: true,
    pointsPerBar: 100,
    pointsForFreeBar: 500,
    feedbackBonusPoints: 50,
    referralsEnabled: true,
    referredDiscountBps: 2500,
    minQualifyingReferralMinor: 1500,
    maxReferralRewardsPerMonth: 8,
    freeBarMaxValueMinor: 1200,
    revision: 4,
    updatedAt: "2026-12-15T11:30:00.000Z",
  },
};

async function renderGrowthPage(options: {
  url?: string;
  authorized?: boolean;
  analytics?: GrowthAnalytics | "unavailable";
  onAnalyticsCalled?: (query: string | null) => void;
}) {
  let poolCalled = false;
  const overrides: Record<string, string> = {
    "/server/admin/pool.ts": `
      export const getAdminPool = () => ({ __stub: true });
    `,
    "/server/commerce/reconcile-scheduler.ts": `
      export async function countOrderAlerts() { return 0; }
    `,
    "/server/growth/analytics.ts":
      options.analytics === "unavailable"
        ? `export async function getGrowthAnalytics() { throw new Error("DB unavailable"); }`
        : `
          const fixture = ${JSON.stringify(options.analytics ?? emptyAnalytics)};
          export async function getGrowthAnalytics(_pool, opts = {}) {
            globalThis.__lastGrowthLookupQuery = opts.customerQuery ?? null;
            globalThis.__growthAnalyticsCalled = true;
            return fixture;
          }
        `,
  };
  (globalThis as Record<string, unknown>).__growthAnalyticsCalled = false;
  (globalThis as Record<string, unknown>).__lastGrowthLookupQuery = null;

  const component = await import(
    await compileAstroModule(
      new URL("src/pages/inventory/growth/index.astro", root),
      overrides,
    )
  );
  const container = await AstroContainer.create();
  const response = await container.renderToResponse(component.default, {
    request: new Request(new URL(options.url ?? "/inventory/growth", origin)),
    locals:
      options.authorized === false
        ? { nonce: "test-nonce" }
        : {
            nonce: "test-nonce",
            admin: { uid: "admin-uid", actorId: "operator:growth-test" },
            csrfToken: "test-csrf-token",
          },
  });
  poolCalled = Boolean(
    (globalThis as Record<string, unknown>).__growthAnalyticsCalled,
  );
  if (options.onAnalyticsCalled && poolCalled) {
    options.onAnalyticsCalled(
      ((globalThis as Record<string, unknown>).__lastGrowthLookupQuery as
        string | null) ?? null,
    );
  }
  return { response, poolCalled };
}

test("route boundary keeps /inventory/growth strictly private and valid for admin return_to", () => {
  assert.equal(isPublicPath("/inventory/growth"), false);
  assert.equal(isPublicPath("/inventory/growth/"), false);
  assert.equal(adminReturnTo("/inventory/growth"), "/inventory/growth");
  assert.equal(
    adminReturnTo("/inventory/growth?q=HIVE-ALICE"),
    "/inventory/growth?q=HIVE-ALICE",
  );
});

test("maskCustomerEmail masks local parts while preserving domain and handles edge cases", () => {
  assert.equal(maskCustomerEmail("alice@example.com"), "a***@example.com");
  assert.equal(maskCustomerEmail("a@example.com"), "a***@example.com");
  assert.equal(
    maskCustomerEmail("  Bob.Tester+vip@Gmail.COM  "),
    "b***@gmail.com",
  );
  assert.equal(maskCustomerEmail(""), "***");
  assert.equal(maskCustomerEmail("not-an-email"), "***");
  assert.equal(maskEmailForDisplay("alice@example.com"), "a***@example.com");
});

test("normalizeCustomerLookupQuery bounds length to 120 chars and rejects control characters", () => {
  assert.deepEqual(normalizeCustomerLookupQuery(undefined), {
    query: null,
    truncated: false,
  });
  assert.deepEqual(normalizeCustomerLookupQuery("   "), {
    query: null,
    truncated: false,
  });
  assert.deepEqual(normalizeCustomerLookupQuery("  HIVE-7K4M  "), {
    query: "HIVE-7K4M",
    truncated: false,
  });
  assert.deepEqual(normalizeCustomerLookupQuery("bad\u0000query"), {
    query: null,
    truncated: false,
  });

  const longQuery = "a".repeat(MAX_CUSTOMER_QUERY_LENGTH + 35);
  const bounded = normalizeCustomerLookupQuery(longQuery);
  assert.equal(bounded.truncated, true);
  assert.equal(bounded.query?.length, MAX_CUSTOMER_QUERY_LENGTH);
});

test("computeRate and computeEstimatedNetCogsCacMinor return truthful nulls on zero denominators", () => {
  assert.equal(computeRate(0, 0), null);
  assert.equal(computeRate(3, 0), null);
  assert.equal(computeRate(0, 5), 0);
  assert.equal(computeRate(1, 2), 0.5);
  assert.equal(computeRate(2, 3), 0.6667);

  assert.equal(
    computeEstimatedNetCogsCacMinor({
      qualifiedReferralsCount: 0,
      referredFirstOrderBarsCount: 0,
      rewardsIssuedCount: 0,
      referredFirstOrderRevenueMinor: 0,
      barCogsMinor: 450,
    }),
    null,
  );
  // 1 bar ($5 COGS) + 1 free reward bar ($5 COGS) - $9 revenue = +$1.00 net COGS CAC
  assert.equal(
    computeEstimatedNetCogsCacMinor({
      qualifiedReferralsCount: 1,
      referredFirstOrderBarsCount: 1,
      rewardsIssuedCount: 1,
      referredFirstOrderRevenueMinor: 900,
      barCogsMinor: 500,
    }),
    100,
  );
  // 3 bars ($13.50 COGS) + 1 free bar ($4.50 COGS) - $25.00 revenue = -$7.00 (self-liquidating)
  assert.equal(
    computeEstimatedNetCogsCacMinor({
      qualifiedReferralsCount: 1,
      referredFirstOrderBarsCount: 3,
      rewardsIssuedCount: 1,
      referredFirstOrderRevenueMinor: 2500,
      barCogsMinor: 450,
    }),
    -700,
  );
});

test("growth-admin client payload builders validate ambassador and growth_settings requests", () => {
  assert.equal(formatBpsPercent(2500), "25%");
  assert.equal(formatBpsPercent(1250), "12.5%");
  assert.equal(formatMinorUsd(1200), "$12.00");

  const opId = "11111111-1111-4111-8111-111111111111";
  const ambPayload = buildAmbassadorPayload(
    {
      email: "  Friend@Example.com ",
      displayFirstName: "  Sarah  ",
      referralCode: " hive-sarah ",
    },
    opId,
  );
  assert.deepEqual(ambPayload, {
    operationId: opId,
    email: "Friend@Example.com",
    displayFirstName: "Sarah",
    referralCode: "HIVE-SARAH",
  });

  const minimalAmb = buildAmbassadorPayload(
    { email: "friend@example.com", displayFirstName: "", referralCode: "" },
    opId,
  );
  assert.deepEqual(minimalAmb, {
    operationId: opId,
    email: "friend@example.com",
  });

  const settingsPayload = buildGrowthSettingsPayload(
    {
      expectedRevision: "4",
      loyaltyEnabled: true,
      pointsPerBar: "100",
      pointsForFreeBar: "500",
      feedbackBonusPoints: "50",
      referralsEnabled: true,
      referredDiscountBps: "2500",
      minQualifyingReferralMinor: "1500",
      maxReferralRewardsPerMonth: "10",
      freeBarMaxValueMinor: "1200",
    },
    opId,
  );
  assert.deepEqual(settingsPayload, {
    operationId: opId,
    expectedRevision: 4,
    loyaltyEnabled: true,
    pointsPerBar: 100,
    pointsForFreeBar: 500,
    feedbackBonusPoints: 50,
    referralsEnabled: true,
    referredDiscountBps: 2500,
    minQualifyingReferralMinor: 1500,
    maxReferralRewardsPerMonth: 10,
    freeBarMaxValueMinor: 1200,
  });

  assert.throws(
    () =>
      buildGrowthSettingsPayload(
        {
          expectedRevision: "0",
          loyaltyEnabled: false,
          pointsPerBar: "100",
          pointsForFreeBar: "500",
          feedbackBonusPoints: "50",
          referralsEnabled: false,
          referredDiscountBps: "2500",
          minQualifyingReferralMinor: "0",
          maxReferralRewardsPerMonth: "10",
          freeBarMaxValueMinor: "1200",
        },
        opId,
      ),
    /revision/i,
  );
});

test("/inventory/growth denies unauthenticated requests with 403, no-store, noindex, and zero DB calls", async () => {
  const { response, poolCalled } = await renderGrowthPage({
    authorized: false,
    analytics: populatedAnalytics,
  });
  assert.equal(response.status, 403);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(poolCalled, false);
  const body = await response.text();
  assert.equal(body, "");
});

test("/inventory/growth renders truthful null empty-DB state without NaN or fake 0%, preserving 8-link navbar and sub-tabs", async () => {
  const { response } = await renderGrowthPage({
    authorized: true,
    analytics: emptyAnalytics,
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  const html = await response.text();

  // Preserve 8-link InventoryNavbar budget
  const navMatch = html.match(
    /<nav[^>]*id="inventory-navigation"[^>]*>([\s\S]*?)<\/nav>/,
  );
  assert.ok(navMatch, "InventoryNavbar must render");
  assert.equal((navMatch[1]!.match(/<a\b/g) ?? []).length, 8);

  // Sub-tab nav under Orders -> Growth & loyalty
  assert.match(html, /class="inventory-stock-filters"/);
  assert.match(html, /href="\/inventory\/orders"[^>]*>Online orders<\/a>/);
  assert.match(html, /href="\/inventory\/sales"[^>]*>Stand sales<\/a>/);
  assert.match(
    html,
    /href="\/inventory\/sales\/samples"[^>]*>Samples &amp; testers<\/a>/,
  );
  assert.match(
    html,
    /href="\/inventory\/growth"[^>]*aria-current="page"[^>]*>\s*Growth &amp; loyalty\s*<\/a>/,
  );

  // Quick links to Printable QR Cards & Store Promos
  assert.match(html, /href="\/inventory\/growth\/cards"/);
  assert.match(html, /href="\/inventory\/store"/);

  // Truthful empty rates (never NaN, never fake 0% on KPI cards)
  assert.doesNotMatch(html, /\bNaN\b/);
  assert.match(html, /data-kpi-retention[^>]*>[\s\S]*?— \/ —/);
  assert.match(html, /data-kpi-sample-rate[^>]*>[\s\S]*?—/);
  assert.match(html, /data-kpi-referral-cac[^>]*>[\s\S]*?—/);

  // Zero third-party scripts
  assert.doesNotMatch(html, /<script[^>]+src="https?:\/\//i);

  // Keyboard-scrollable .table-scroll regions
  const scrollRegions =
    html.match(
      /<div[^>]*class="table-scroll"[^>]*tabindex="0"[^>]*role="region"[^>]*aria-label="[^"]+"/g,
    ) ?? [];
  assert.ok(
    scrollRegions.length >= 4,
    "expected keyboard-accessible .table-scroll regions for longevity and ambassador tables",
  );
});

test("/inventory/growth renders populated metrics, masked emails, print-card links, policy form, and XSS-safe customer lookup", async () => {
  let receivedQuery: string | null = null;
  const { response } = await renderGrowthPage({
    url: "/inventory/growth?q=HIVE-ALICE",
    authorized: true,
    analytics: populatedAnalytics,
    onAnalyticsCalled: (q) => {
      receivedQuery = q;
    },
  });
  assert.equal(response.status, 200);
  assert.equal(receivedQuery, "HIVE-ALICE");
  const html = await response.text();

  // 4 KPI values
  assert.match(html, /50\.0% \/ 66\.7%/);
  assert.match(html, /66\.7%/);
  assert.match(html, /\$1\.00/);
  assert.match(html, /1,250 pts/);

  // Longevity dimensions rendered
  assert.match(html, /Direct on skin/);
  assert.match(html, /Washcloth \/ rag/);
  assert.match(html, /The True Soap — Vanilla &amp; Tonka Bean/);
  assert.match(html, /6–7 weeks/);

  // Top Ambassador masked email + 1-click print card link; raw email absent
  assert.match(html, /a\*\*\*@example\.com/);
  assert.doesNotMatch(html, /alice@example\.com/i);
  assert.match(
    html,
    /href="\/inventory\/growth\/cards\?template=ambassador&amp;code=HIVE-ALICE"/,
  );

  // Ambassador & growth_settings progressive forms with all 9 knobs + expectedRevision
  assert.match(html, /data-ambassador-form/);
  assert.match(html, /data-growth-settings-form/);
  assert.match(html, /name="expectedRevision"[^>]*value="4"/);
  for (const field of [
    "loyaltyEnabled",
    "pointsPerBar",
    "pointsForFreeBar",
    "feedbackBonusPoints",
    "referralsEnabled",
    "referredDiscountBps",
    "minQualifyingReferralMinor",
    "maxReferralRewardsPerMonth",
    "freeBarMaxValueMinor",
  ]) {
    assert.match(
      html,
      new RegExp(`name="${field}"`),
      `expected growth_settings input ${field}`,
    );
  }

  // Customer lookup GET form & escaped output (quotes escaped in attribute, tags escaped in text)
  assert.match(html, /data-customer-lookup-form/);
  assert.match(html, /method="get"/i);
  assert.doesNotMatch(html, /<script>alert\("xss"\)<\/script>/);
  assert.match(html, /&lt;script&gt;alert\(.*xss.*\)&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img src=x onerror="alert\(1\)">/);
});

test("/inventory/growth returns 503 ReadState when database analytics query fails", async () => {
  const { response } = await renderGrowthPage({
    authorized: true,
    analytics: "unavailable",
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const html = await response.text();
  assert.match(html, /Records temporarily unavailable/);
});

test("growth-analytics.css enforces responsive zero-overflow containers and focusable .table-scroll", async () => {
  const css = await readFile(
    new URL("src/styles/growth-analytics.css", root),
    "utf8",
  );
  assert.match(css, /\.table-scroll\s*\{[\s\S]*?overflow-x:\s*auto/);
  assert.match(css, /\.table-scroll:focus-visible/);
  assert.match(css, /@media\s*\(max-width:/);
});
