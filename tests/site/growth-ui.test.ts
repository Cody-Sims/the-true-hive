import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import type { Browser, Page } from "@playwright/test";
import {
  parsePercentInput,
  parseUsdInput,
  percentToText,
  centsToDollarsText,
} from "../../src/domain/money-input.ts";
import { GROWTH_RULE_LIMITS } from "../../src/components/admin/growth-presentation.ts";
import { buildGrowthSettingsPayload } from "../../src/client/growth-admin.ts";
import { AdminError } from "../../src/server/admin/errors.ts";
import { updateGrowthSettings } from "../../src/server/growth/referrals.ts";
import { createAstroLoader, origin, root } from "./helpers/astro-pages.ts";

process.env["SITE_URL"] = "https://thetruehive.com";
process.env["CONTACT_PHONE"] = "(423) 368-2262";

const loader = createAstroLoader({
  "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
  "/server/commerce/reconcile-scheduler.ts":
    "export async function countOrderAlerts() { return 0; }",
  "/server/growth/analytics.ts": `
    export async function getGrowthAnalytics(_pool, options = {}) {
      const fixture = globalThis.__growthFixture;
      const query = options.customerQuery ?? null;
      return {
        ...fixture,
        customerLookup: query
          ? { ...fixture.customerLookup, query }
          : { query: null, truncated: false, results: [] },
      };
    }
  `,
});

const bucket = (groupKey: string) => ({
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

const ambassador = (code: string, name: string) => ({
  customerId: "11111111-1111-4111-8111-111111111111",
  displayName: name,
  displayFirstName: name,
  maskedEmail: "a***@example.com",
  referralCode: code,
  pointsBalance: 650,
  qualifiedReferralsCount: 3,
  issuedFreeBarsCount: 2,
  voidedReferralsCount: 0,
  rejectedReferralsCount: 0,
  activeFreeBarVouchersCount: 1,
  cardPrintUrl: `/inventory/growth/cards?template=ambassador&code=${code}`,
  createdAt: "2026-10-01T12:00:00.000Z",
});

function analyticsFixture(patch: Record<string, unknown> = {}) {
  return {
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
        byWashMethod: [bucket("direct_skin")],
        byProduct: [bucket("The True Soap")],
        byCureAge: [bucket("6-7w")],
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
      estimatedNetCogsCacMinor: -700,
      estimatedPromoCacMinor: 800,
      topAmbassadors: [
        ambassador("HIVE-ALICE", "Alice"),
        ambassador("HIVE-BOB", "Bob"),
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
      query: null,
      truncated: false,
      results: [
        {
          customerId: "22222222-2222-4222-8222-222222222222",
          maskedEmail: "c***@example.com",
          displayFirstName: "Casey",
          referralCode: "HIVE-CASEY",
          isAmbassador: true,
          pointsBalance: 120,
          activeVouchersCount: 1,
          paidOrdersCount: 4,
          cardPrintUrl:
            "/inventory/growth/cards?template=ambassador&code=HIVE-CASEY",
          createdAt: "2026-10-01T12:00:00.000Z",
        },
      ],
    },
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
    ...patch,
  };
}

async function renderGrowth(
  url = "/inventory/growth",
  fixture: unknown = analyticsFixture(),
) {
  (globalThis as Record<string, unknown>)["__growthFixture"] = fixture;
  const page = await loader.load("src/pages/inventory/growth/index.astro");
  const response = await loader.render(page, url);
  const html = await response.text();
  return { status: response.status, html };
}

async function renderCards(url: string) {
  const page = await loader.load("src/pages/inventory/growth/cards.astro");
  const response = await loader.render(page, url);
  return { status: response.status, html: await response.text() };
}

const visibleText = (html: string) =>
  html
    .slice(html.indexOf('<main id="main"'))
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;|&#34;/g, '"')
    .replace(/\s+/g, " ");

test("growth page copy is plain language with a definition on every KPI", async () => {
  const { html } = await renderGrowth();
  const text = visibleText(html);
  for (const jargon of [
    /bps\b/i,
    /basis points?/i,
    /\(cents\)/i,
    /\bcents\b/i,
    /COGS CAC/i,
    /Liability/i,
    /email hash/i,
    /SHA-256/i,
    /PostgreSQL/i,
    /Zero-tracker/i,
    /growth_settings/i,
    /masked PII/i,
  ])
    assert.doesNotMatch(text, jargon);

  for (const label of [
    "Customers who came back",
    "Samples that got feedback",
    "Cost to win a referred customer",
    "Points owed to customers",
  ]) {
    assert.match(html, new RegExp(`<span>${label}</span>`), label);
    assert.match(html, new RegExp(`aria-label="Help: ${label}"`), label);
  }
  assert.match(text, /Paid for itself \(\+\$7\.00\)/);
  assert.match(text, /3 qualified referrals/);
  assert.match(text, /3 free bars issued/);
  assert.match(text, /\$27\.00 first-order sales/);
  assert.doesNotMatch(html, /&middot;[\s\S]{0,40}rev\b/);
  const facts = html.match(/class="growth-kpi-facts"/g) ?? [];
  assert.equal(facts.length, 4, "each KPI breaks its details into a list");
});

test("growth page opens with one plain sentence and three in-page section tabs", async () => {
  const { html } = await renderGrowth();
  assert.equal(html.match(/class="admin-page-intro"/g)?.length, 1);
  const intro = html.match(/class="admin-page-intro">([\s\S]*?)<\/p>/)![1]!;
  assert.ok(
    intro
      .replace(/\s+/g, " ")
      .trim()
      .split(/[.!?]\s/).length <= 2,
  );

  const nav = html.match(
    /<nav[^>]*aria-label="Growth sections"[^>]*>([\s\S]*?)<\/nav>/,
  )![1]!;
  const links = [
    ...nav.matchAll(/href="(#[a-z-]+)"[^>]*>\s*([^<]+?)\s*</g),
  ].map((m) => [m[1], m[2]]);
  assert.deepEqual(links, [
    ["#performance", "Performance"],
    ["#ambassadors", "Ambassadors"],
    ["#rules", "Rules and lookup"],
  ]);
  for (const [href] of links) {
    const id = href!.slice(1);
    assert.match(html, new RegExp(`<section[^>]*id="${id}"`), id);
  }
  // The Store page deep-links to this heading.
  assert.match(html, /id="growth-settings-heading"/);
  assert.match(html, /<details[^>]*data-growth-collapsible[^>]*open/);
});

test("rule settings are entered as percent and dollars while the form keeps stored units", async () => {
  const { html } = await renderGrowth();
  const shown = (name: string) =>
    html.match(new RegExp(`id="money-${name}"[^>]*?value="([^"]*)"`))?.[1];
  const stored = (name: string) =>
    html.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1];
  assert.equal(shown("referredDiscountBps"), "12.5");
  assert.equal(stored("referredDiscountBps"), "1250");
  assert.equal(shown("minQualifyingReferralMinor"), "15.50");
  assert.equal(stored("minQualifyingReferralMinor"), "1550");
  assert.equal(shown("freeBarMaxValueMinor"), "12.00");
  assert.equal(stored("freeBarMaxValueMinor"), "1200");
  assert.match(
    html,
    /data-money-kind="percent"[^>]*data-money-min="100" data-money-max="5000"/,
  );

  const text = visibleText(html);
  assert.match(text, /Referred friend discount/);
  assert.match(text, /Minimum first-order spend/);
  assert.match(text, /Free bar voucher limit/);
});

test("percent and dollar entry round-trips to the stored units without drift", () => {
  const L = GROWTH_RULE_LIMITS;
  for (
    let bps = L.referredDiscountBps.min;
    bps <= L.referredDiscountBps.max;
    bps++
  ) {
    const parsed = parsePercentInput(percentToText(bps), L.referredDiscountBps);
    assert.deepEqual(parsed, { ok: true, value: bps }, `${bps} bps`);
  }
  for (const cents of [0, 1, 7, 99, 100, 115, 199, 1999, 2001, 99_999_999]) {
    const parsed = parseUsdInput(centsToDollarsText(cents), {
      max: L.minQualifyingReferralMinor.max,
    });
    assert.deepEqual(parsed, { ok: true, value: cents }, `${cents} cents`);
  }
  for (
    let cents = L.freeBarMaxValueMinor.min;
    cents <= L.freeBarMaxValueMinor.max;
    cents += 1
  ) {
    const parsed = parseUsdInput(
      centsToDollarsText(cents),
      L.freeBarMaxValueMinor,
    );
    assert.deepEqual(parsed, { ok: true, value: cents }, `${cents} cents`);
  }

  // Binary floats would give 1998.9999999999998 and 28.499999999999996.
  assert.deepEqual(parseUsdInput("19.99"), { ok: true, value: 1999 });
  assert.deepEqual(parseUsdInput("1.15"), { ok: true, value: 115 });
  assert.deepEqual(parsePercentInput("0.29"), { ok: true, value: 29 });
  assert.deepEqual(parsePercentInput("12.5%"), { ok: true, value: 1250 });
  assert.deepEqual(parseUsdInput("$1,200"), { ok: true, value: 120_000 });

  // Rounding edge cases are refused instead of silently rounded.
  for (const text of ["1.005", "19.999", "0.001"])
    assert.equal(parseUsdInput(text).ok, false, text);
  for (const text of ["12.345", "0.285", "25.001"])
    assert.equal(
      parsePercentInput(text, L.referredDiscountBps).ok,
      false,
      text,
    );

  // Bounds of the stored units.
  assert.equal(parsePercentInput("0.99", L.referredDiscountBps).ok, false);
  assert.deepEqual(parsePercentInput("1", L.referredDiscountBps), {
    ok: true,
    value: 100,
  });
  assert.deepEqual(parsePercentInput("50", L.referredDiscountBps), {
    ok: true,
    value: 5000,
  });
  assert.equal(parsePercentInput("50.01", L.referredDiscountBps).ok, false);
  assert.equal(parseUsdInput("0.99", L.freeBarMaxValueMinor).ok, false);
  assert.deepEqual(parseUsdInput("100", L.freeBarMaxValueMinor), {
    ok: true,
    value: 10_000,
  });
  assert.equal(parseUsdInput("100.01", L.freeBarMaxValueMinor).ok, false);

  // What the form submits is what the API payload and the server contract expect.
  assert.deepEqual(
    buildGrowthSettingsPayload(
      {
        expectedRevision: "4",
        loyaltyEnabled: true,
        pointsPerBar: "100",
        pointsForFreeBar: "500",
        feedbackBonusPoints: "50",
        referralsEnabled: true,
        referredDiscountBps: String(
          (parsePercentInput("12.5") as { value: number }).value,
        ),
        minQualifyingReferralMinor: String(
          (parseUsdInput("15.50") as { value: number }).value,
        ),
        maxReferralRewardsPerMonth: "8",
        freeBarMaxValueMinor: String(
          (parseUsdInput("12") as { value: number }).value,
        ),
      },
      "11111111-1111-4111-8111-111111111111",
    ),
    {
      operationId: "11111111-1111-4111-8111-111111111111",
      expectedRevision: 4,
      loyaltyEnabled: true,
      pointsPerBar: 100,
      pointsForFreeBar: 500,
      feedbackBonusPoints: 50,
      referralsEnabled: true,
      referredDiscountBps: 1250,
      minQualifyingReferralMinor: 1550,
      maxReferralRewardsPerMonth: 8,
      freeBarMaxValueMinor: 1200,
    },
  );
  assert.throws(
    () =>
      buildGrowthSettingsPayload(
        {
          expectedRevision: "4",
          loyaltyEnabled: true,
          pointsPerBar: "100",
          pointsForFreeBar: "500",
          feedbackBonusPoints: "50",
          referralsEnabled: true,
          referredDiscountBps: "6000",
          minQualifyingReferralMinor: "0",
          maxReferralRewardsPerMonth: "8",
          freeBarMaxValueMinor: "1200",
        },
        "11111111-1111-4111-8111-111111111111",
      ),
    /Referred friend discount must be between 1% and 50%\./,
  );
});

test("the form limits are the limits the server enforces", async () => {
  const pool = {
    connect: async () => {
      throw new Error("pool reached");
    },
  } as never;
  const base = {
    operationId: "11111111-1111-4111-8111-111111111111",
    expectedRevision: 1,
  };
  const outcome = async (field: string, value: number) => {
    try {
      await updateGrowthSettings(
        pool,
        { ...base, [field]: value },
        "operator:growth-test",
      );
      return "accepted";
    } catch (error) {
      if (error instanceof AdminError) return `rejected ${error.status}`;
      return (error as Error).message === "pool reached" ? "accepted" : "other";
    }
  };
  for (const [field, limit] of Object.entries(GROWTH_RULE_LIMITS)) {
    assert.equal(await outcome(field, limit.min), "accepted", `${field} min`);
    assert.equal(await outcome(field, limit.max), "accepted", `${field} max`);
    assert.equal(
      await outcome(field, limit.min - 1),
      "rejected 400",
      `${field} below`,
    );
    assert.equal(
      await outcome(field, limit.max + 1),
      "rejected 400",
      `${field} above`,
    );
  }
});

test("customer lookup uses plain wording and still accepts hashes without naming them", async () => {
  const empty = await renderGrowth("/inventory/growth");
  const text = visibleText(empty.html);
  assert.match(text, /Referral code or email start/);
  assert.match(text, /Find customer/);
  assert.doesNotMatch(text, /hash/i);
  assert.doesNotMatch(text, /Look Up Customer/i);
  assert.match(text, /Email addresses stay masked/);

  const hashQuery = "a".repeat(64);
  const found = await renderGrowth(`/inventory/growth?q=${hashQuery}`);
  assert.match(
    found.html,
    new RegExp(
      `name="q"[^>]*value="${hashQuery}"|value="${hashQuery}"[^>]*name="q"`,
    ),
  );
  assert.match(found.html, /data-customer-lookup-body/);
  assert.match(found.html, /Print QR cards\s*<span[^>]*>\s*for Casey/);

  const none = await renderGrowth(
    "/inventory/growth?q=zzz",
    analyticsFixture({
      customerLookup: { query: "zzz", truncated: false, results: [] },
    }),
  );
  assert.match(none.html, /data-customer-lookup-empty/);
  assert.match(visibleText(none.html), /No customers match “zzz”\./);
});

test("ambassador and lookup tables use separate labelled columns and unique link names", async () => {
  const { html } = await renderGrowth("/inventory/growth?q=casey");
  const table = html.match(
    /data-table-label="Top ambassadors"[\s\S]*?<\/table>/,
  )![0];
  const headers = [
    ...table.matchAll(/<th scope="col"[^>]*>\s*([^<]+?)\s*<\/th>/g),
  ].map((m) => m[1]);
  assert.deepEqual(headers, [
    "Ambassador",
    "Code",
    "Qualified referrals",
    "Free bars issued",
    "Active vouchers",
    "Points",
    "Actions",
  ]);
  assert.doesNotMatch(table, /qual\.|\bactive\s*&middot;|\bpts\b/);
  const row = table.match(/<tbody>[\s\S]*?<\/tr>/)![0];
  for (const label of [
    "Qualified referrals",
    "Free bars issued",
    "Active vouchers",
    "Points",
  ])
    assert.match(row, new RegExp(`data-label="${label}"`));

  const linkNames = [
    ...html.matchAll(
      /<a[^>]*href="\/inventory\/growth\/cards\?template=ambassador[^"]*"[^>]*>\s*Print QR cards\s*<span[^>]*>\s*for ([^<]+?)\s*<\/span>/g,
    ),
  ].map((m) => m[1]);
  assert.deepEqual(linkNames, ["Alice", "Bob", "Casey"]);
  assert.equal(new Set(linkNames).size, linkNames.length);
});

test("growth header offers one sibling link and QR cards offers the way back", async () => {
  const growth = await renderGrowth();
  const actions =
    growth.html.match(
      /<div class="admin-page-actions[^"]*"[\s\S]*?<\/div>/,
    )?.[0] ?? "";
  assert.match(actions, /href="\/inventory\/growth\/cards"[^>]*>\s*QR cards/);
  assert.doesNotMatch(actions, /Store promos/);
  assert.match(
    visibleText(growth.html),
    /Checkout\s+promotions are managed in\s+Store settings/,
  );

  const cards = await renderCards("/inventory/growth/cards");
  assert.match(
    cards.html,
    /<a[^>]*data-card-page-controls[^>]*>\s*Loyalty and referral rules/,
  );
  assert.match(
    cards.html,
    /href="\/inventory\/growth#growth-settings-heading"/,
  );
});

test("QR cards page has one intro, a heading hierarchy, printing steps first and a field-level code error", async () => {
  const { html } = await renderCards("/inventory/growth/cards");
  const main = html.slice(html.indexOf('<main id="main"'));
  assert.equal(main.match(/class="admin-page-intro/g)?.length, 1);
  assert.doesNotMatch(main, /cards-intro/);
  const headings = [
    ...main.matchAll(/<h([12])[^>]*>\s*([^<]+?)\s*<\/h\1>/g),
  ].map((m) => `${m[1]} ${m[2]}`);
  assert.deepEqual(headings, [
    "1 QR cards",
    "2 Before you print",
    "2 Choose your cards",
    "2 Card preview",
    "2 Print sheet",
  ]);
  assert.ok(
    main.indexOf("Before you print") < main.indexOf("Choose your cards"),
    "printing instructions come first",
  );
  assert.doesNotMatch(main, /<h2[^>]*>[^<]*(3\.5|Avery|US Letter)/);
  assert.match(
    main,
    /inventory-badge-text">\s*3\.5(″|&Prime;) (×|&times;) 2\.0(″|&Prime;)\s*</,
  );

  const print = main.indexOf("data-print-cards");
  const update = main.indexOf("data-card-update");
  assert.ok(print > 0 && update > print, "Print comes before Update");

  const invalid = await renderCards(
    "/inventory/growth/cards?template=ambassador",
  );
  assert.match(
    invalid.html,
    /id="card-code"[^>]*aria-describedby="card-code-help card-code-error"[^>]*aria-invalid="true"/,
  );
  assert.match(
    invalid.html,
    /id="card-code-error"[^>]*>\s*Enter the ambassador/,
  );
});

test("every executable inline script carries the request nonce and bundles are never inlined", async () => {
  const pages = [
    (await renderGrowth()).html,
    (await renderCards("/inventory/growth/cards")).html,
    (await renderCards("/inventory/growth/cards?template=ambassador")).html,
  ];
  for (const html of pages) {
    const inline = [...html.matchAll(/<script\b([^>]*)>/g)]
      .map((match) => match[1] ?? "")
      .filter((attrs) => !/\bsrc=/.test(attrs))
      .filter((attrs) => !/type="application\/json"/.test(attrs));
    for (const attrs of inline)
      assert.match(
        attrs,
        /\bnonce="n"/,
        `inline script without nonce: ${attrs}`,
      );
  }
  // Astro inlines small bundles into the HTML, which the CSP blocks.
  const config = await readFile(new URL("astro.config.mjs", root), "utf8");
  assert.match(config, /assetsInlineLimit:\s*0\b/);
});

test("copy keeps its spaces around inline links and emphasis", async () => {
  const growth = (await renderGrowth()).html;
  assert.match(growth, /managed in\s+<a href="\/inventory\/store">/);
  const cards = (await renderCards("/inventory/growth/cards")).html;
  assert.match(cards, /100% scale<\/strong>\s+in the print window/);
});

let browser: Browser;
const runDom = process.env["INVENTORY_UI_BROWSER_TESTS"] === "1";
const domTest = runDom ? test : test.skip;
const originalTmpDir = process.env["TMPDIR"];
test.before(async () => {
  if (!runDom) return;
  process.env["TMPDIR"] = root.pathname;
  const { chromium } = await import("@playwright/test");
  browser = await chromium.launch({
    env: { ...process.env, TMPDIR: root.pathname },
    timeout: 15000,
  });
});
test.after(async () => {
  await browser?.close();
  if (originalTmpDir === undefined) delete process.env["TMPDIR"];
  else process.env["TMPDIR"] = originalTmpDir;
});

const CSS = [
  "admin",
  "hive-type",
  "inventory-tokens",
  "inventory-theme",
  "inventory-controls",
  "inventory-primitives",
  "inventory-shell",
  "inventory-pages",
  "growth-analytics",
  "growth-cards",
  "cards-print",
  "money-field",
];

// The app's policy: only same-origin scripts and nonce-bearing inline scripts run.
const CSP =
  "default-src 'self'; script-src 'self' 'nonce-n'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'";
const cspViolations: string[] = [];

interface Capture {
  method: string;
  path: string;
  body: string | null;
}

async function openPage(
  page: Page,
  options: {
    width: number;
    scripts: string[];
    render: (url: URL) => Promise<string>;
    start: string;
    api?: (capture: Capture) => { status?: number; body: unknown };
  },
) {
  page.setDefaultTimeout(5000);
  cspViolations.length = 0;
  page.on("console", (message) => {
    if (/Content Security Policy|violates the following/i.test(message.text()))
      cspViolations.push(message.text());
  });
  await page.setViewportSize({ width: options.width, height: 900 });
  const css = (
    await Promise.all(
      CSS.map((name) =>
        readFile(new URL(`src/styles/${name}.css`, root), "utf8"),
      ),
    )
  ).join("\n");
  const captured: Capture[] = [];
  await page.route(`${origin}/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.endsWith(".ts"))
      return route.fulfill({
        contentType: "text/javascript",
        body: stripTypeScriptTypes(
          await readFile(new URL(url.pathname.slice(1), root), "utf8"),
          { mode: "transform" },
        ),
      });
    if (url.pathname.startsWith("/api/")) {
      const capture = {
        method: request.method(),
        path: url.pathname,
        body: request.postData(),
      };
      captured.push(capture);
      const reply = options.api?.(capture) ?? { body: {} };
      return route.fulfill({
        status: reply.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(reply.body),
      });
    }
    let html = await options.render(url);
    html = html
      .replace(/<script type="module"[^>]*><\/script>/g, "")
      .replace(
        "</head>",
        `<style>${css}\n${loader.css.join("\n")}</style></head>`,
      );
    if (
      request.headers()["accept"]?.includes("text/html") &&
      !request.isNavigationRequest()
    )
      return route.fulfill({
        contentType: "text/html",
        headers: { "Content-Security-Policy": CSP },
        body: html,
      });
    html = html.replace(
      "</body>",
      `${options.scripts.map((src) => `<script type="module" src="${src}"></script>`).join("")}</body>`,
    );
    return route.fulfill({
      contentType: "text/html",
      headers: { "Content-Security-Policy": CSP },
      body: html,
    });
  });
  await page.goto(`${origin}${options.start}`);
  await page.waitForLoadState("load");
  await page.waitForTimeout(150);
  return captured;
}

const GROWTH_SCRIPTS = [
  "/src/client/money-field.ts",
  "/src/client/growth-admin.ts",
  "/src/client/growth-sections.ts",
  "/src/client/table-scroll.ts",
];

const renderGrowthRoute = async (url: URL) =>
  (await renderGrowth(`${url.pathname}${url.search}`)).html;

domTest(
  "rule fields take percent and dollars, explain mistakes inline and submit stored units",
  { timeout: 60000 },
  async () => {
    for (const width of [390, 1280]) {
      const page = await browser.newPage();
      try {
        const captured = await openPage(page, {
          width,
          scripts: GROWTH_SCRIPTS,
          render: renderGrowthRoute,
          start: "/inventory/growth",
          api: () => ({ body: { settings: { revision: 5 } } }),
        });
        const discount = page.getByLabel("Referred friend discount");
        const minimum = page.getByLabel("Minimum first-order spend");
        const freeBar = page.getByLabel("Free bar voucher limit");
        assert.equal(await discount.inputValue(), "12.5");
        assert.equal(await minimum.inputValue(), "15.50");
        assert.equal(await freeBar.inputValue(), "12.00");

        // Mistakes are explained next to the field and nothing is sent.
        await discount.fill("0.5");
        await page.getByRole("button", { name: "Save rules" }).click();
        await page.getByText(/must be at least 1%/).waitFor();
        await discount.fill("12.345");
        await discount.blur();
        await page.getByText(/at most 2 decimal places/).waitFor();
        await discount.fill("51");
        await discount.blur();
        await page.getByText(/can't be more than 50%/).waitFor();
        await freeBar.fill("100.01");
        await freeBar.blur();
        await page.getByText(/can't be more than \$100\.00/).waitFor();
        assert.equal(
          await discount.getAttribute("aria-invalid"),
          "true",
          "the invalid field is marked",
        );
        assert.equal(captured.filter((c) => c.method === "PUT").length, 0);

        await discount.fill("15%");
        await freeBar.fill("12");
        await minimum.fill("");
        await page.getByRole("button", { name: "Save rules" }).click();
        await page.getByText(/Enter minimum first-order spend\./).waitFor();
        assert.equal(captured.filter((c) => c.method === "PUT").length, 0);
        await minimum.fill("19.99");
        await page.getByRole("button", { name: "Save rules" }).click();
        await page.waitForFunction(() =>
          document
            .querySelector("[data-settings-status]")
            ?.textContent?.includes("Saved loyalty and referral rules"),
        );
        const put = captured.find((c) => c.method === "PUT")!;
        const payload = JSON.parse(put.body ?? "{}") as Record<string, unknown>;
        assert.equal(payload["referredDiscountBps"], 1500);
        assert.equal(payload["minQualifyingReferralMinor"], 1999);
        assert.equal(payload["freeBarMaxValueMinor"], 1200);
        assert.equal(payload["expectedRevision"], 4);
        assert.equal(await discount.inputValue(), "15");
        assert.equal(
          await page
            .locator("[data-settings-status]")
            .getAttribute("data-tone"),
          "ok",
        );
      } finally {
        await page.close();
      }
    }
  },
);

domTest(
  "section tabs scroll to and focus the matching heading; longevity starts collapsed on a phone",
  { timeout: 60000 },
  async () => {
    for (const width of [390, 1280]) {
      const page = await browser.newPage();
      try {
        await openPage(page, {
          width,
          scripts: GROWTH_SCRIPTS,
          render: renderGrowthRoute,
          start: "/inventory/growth",
        });
        assert.equal(
          await page
            .locator("#longevity")
            .evaluate((el) => (el as HTMLDetailsElement).open),
          width >= 640,
          `longevity open state at ${width}`,
        );
        const tabs = page.getByRole("navigation", { name: "Growth sections" });
        for (const [name, heading] of [
          ["Ambassadors", "ambassadors-section-heading"],
          ["Rules and lookup", "rules-section-heading"],
          ["Performance", "performance-heading"],
        ] as const) {
          await tabs.getByRole("link", { name }).click();
          await page.waitForFunction(
            (id) => document.activeElement?.id === id,
            heading,
          );
          assert.deepEqual(
            await tabs
              .locator("a[aria-current]")
              .evaluateAll((links) => links.map((a) => a.textContent?.trim())),
            [name],
            "the active section tab is marked",
          );
          const top = await page
            .locator(`#${heading}`)
            .evaluate((el) => el.getBoundingClientRect().top);
          assert.ok(
            top >= 0 && top < 400,
            `${heading} is in view (top ${top})`,
          );
        }
        assert.equal(
          await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          true,
          `section tabs are not clipped at ${width}px`,
        );
        // A deep link to a collapsed card opens it.
        await page.goto(
          `${origin}/inventory/growth#growth-longevity-wash-heading`,
        );
        await page.waitForFunction(
          () =>
            (document.getElementById("longevity") as HTMLDetailsElement).open,
        );
        assert.deepEqual(cspViolations, [], "no script was blocked by the CSP");
      } finally {
        await page.close();
      }
    }
  },
);

domTest(
  "growth tables never clip or stack characters at 390px and stay real tables from tablet width",
  { timeout: 90000 },
  async () => {
    const AxeBuilder = (await import("@axe-core/playwright")).default;
    for (const width of [320, 390, 820, 1280]) {
      const context = await browser.newContext();
      const page = await context.newPage();
      try {
        await openPage(page, {
          width,
          scripts: GROWTH_SCRIPTS,
          render: renderGrowthRoute,
          start: "/inventory/growth?q=casey",
        });
        await page.evaluate(() => {
          for (const d of document.querySelectorAll(
            "details[data-growth-collapsible]",
          ))
            (d as HTMLDetailsElement).open = true;
        });
        const shots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
        if (shots)
          await page.screenshot({
            path: `${shots}/growth-${width}.png`,
            fullPage: true,
          });
        assert.equal(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth >
              document.documentElement.clientWidth,
          ),
          false,
          `no horizontal overflow at ${width}px`,
        );
        const phone = width <= 640;
        const report = await page.evaluate(() => {
          const out: string[] = [];
          const cells = document.querySelectorAll<HTMLElement>(
            ".growth-data-table :is(th, td)",
          );
          for (const cell of cells) {
            if (!cell.offsetParent) continue;
            // The header row is visually hidden (still announced) in card layout.
            if (
              (cell.closest("thead")?.getBoundingClientRect().width ?? 2) <= 1
            )
              continue;
            const box = cell.getBoundingClientRect();
            const style = getComputedStyle(cell);
            const lineHeight =
              Number.parseFloat(style.lineHeight) ||
              Number.parseFloat(style.fontSize) * 1.4;
            const text = (cell.textContent ?? "").trim();
            const label = cell.getAttribute("data-label") ?? "";
            if (box.width < 56)
              out.push(`narrow cell (${Math.round(box.width)}px): ${text}`);
            if (cell.scrollWidth > cell.clientWidth + 1)
              out.push(`clipped cell: ${text}`);
            // More lines than twice the words means words are being broken apart.
            const range = document.createRange();
            range.selectNodeContents(cell);
            const lines = range.getBoundingClientRect().height / lineHeight;
            const words = text.split(/\s+/).filter(Boolean).length;
            if (words > 0 && lines > words * 2 + 0.5)
              out.push(
                `vertical text: ${text} (${lines.toFixed(1)} lines for ${words} words)`,
              );
            if (
              label &&
              cell.tagName === "TD" &&
              getComputedStyle(cell, "::before").content === "none" &&
              window.innerWidth <= 640
            )
              out.push(`missing label: ${label}`);
          }
          return out;
        });
        assert.deepEqual(report, [], `cells at ${width}px`);

        if (width === 820)
          assert.equal(
            await page
              .locator(".growth-action-cell .inventory-btn")
              .first()
              .evaluate((el) => el.getBoundingClientRect().height < 60),
            true,
            "Print QR cards stays on one line at tablet width",
          );
        const display = await page
          .locator(".growth-data-table")
          .first()
          .evaluate((el) => getComputedStyle(el).display);
        assert.equal(
          display,
          phone ? "block" : "table",
          `table display at ${width}`,
        );
        if (phone) {
          const label = await page
            .locator('#ambassadors td[data-label="Qualified referrals"]')
            .first()
            .evaluate((el) => getComputedStyle(el, "::before").content);
          assert.equal(label, '"Qualified referrals"');
        }

        const results = await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag22aa"])
          .analyze();
        const serious = results.violations.filter(
          (v) => v.impact === "serious" || v.impact === "critical",
        );
        assert.deepEqual(
          serious.map(
            (v) =>
              `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`,
          ),
          [],
          `axe at ${width}px`,
        );
      } finally {
        await context.close();
      }
    }
  },
);

domTest(
  "growth empty states and the QR cards chrome use the shared radius and notice spec",
  { timeout: 60000 },
  async () => {
    const empty = analyticsFixture({
      sampling: {
        ...analyticsFixture().sampling,
        longevity: { byWashMethod: [], byProduct: [], byCureAge: [] },
      },
      referrals: { ...analyticsFixture().referrals, topAmbassadors: [] },
    });
    const radii = (selectors: string[]) =>
      page.evaluate((list) => {
        const probe = document.createElement("div");
        probe.style.borderRadius = "var(--inv-radius-control)";
        document.body.append(probe);
        const control = getComputedStyle(probe).borderRadius;
        probe.style.borderRadius = "var(--inv-radius-card)";
        const card = getComputedStyle(probe).borderRadius;
        probe.remove();
        return list.map((selector) => {
          const el = document.querySelector(selector);
          const style = el ? getComputedStyle(el) : null;
          return {
            selector,
            radius: style?.borderRadius,
            padding: style?.padding,
            control,
            card,
          };
        });
      }, selectors);
    const page = await browser.newPage();
    try {
      await openPage(page, {
        width: 1280,
        scripts: GROWTH_SCRIPTS,
        render: async (url) =>
          (await renderGrowth(`${url.pathname}${url.search}`, empty)).html,
        start: "/inventory/growth",
      });
      const [state, notice] = await radii([
        ".inventory-empty-state",
        "[data-ambassador-status]",
      ]);
      assert.equal(state?.radius, state?.control, "empty state radius");
      assert.equal(state?.padding, notice?.padding, "empty state padding");
    } finally {
      await page.close();
    }

    const cards = await browser.newPage();
    try {
      await openPage(cards, {
        width: 1280,
        scripts: ["/src/client/growth-cards.ts"],
        render: async (url) =>
          (await renderCards(`${url.pathname}${url.search}`)).html,
        start: "/inventory/growth/cards",
      });
      const probe = (selector: string) =>
        cards.evaluate((sel) => {
          const el = document.querySelector(sel);
          return el ? getComputedStyle(el).borderRadius : null;
        }, selector);
      const control = await cards.evaluate(() => {
        const p = document.createElement("div");
        p.style.borderRadius = "var(--inv-radius-control)";
        document.body.append(p);
        const value = getComputedStyle(p).borderRadius;
        p.remove();
        return value;
      });
      const card = await cards.evaluate(() => {
        const p = document.createElement("div");
        p.style.borderRadius = "var(--inv-radius-card)";
        document.body.append(p);
        const value = getComputedStyle(p).borderRadius;
        p.remove();
        return value;
      });
      assert.equal(await probe(".cards-template-fieldset"), card);
      assert.equal(await probe(".cards-controls-panel"), card);
      assert.equal(await probe(".cards-sheet-frame"), card);
      assert.equal(await probe(".cards-radio-pill"), control);
      assert.equal(await probe(".cards-sheet-grid"), control);
      assert.equal(
        await probe("[data-card-live='notices'] .inventory-notice"),
        control,
      );
      assert.equal(await probe(".cards-target-notice"), null);
    } finally {
      await cards.close();
    }
  },
);

domTest(
  "adding an ambassador refreshes the list in place and announces the result",
  { timeout: 60000 },
  async () => {
    const page = await browser.newPage();
    try {
      let added = false;
      const captured = await openPage(page, {
        width: 390,
        scripts: GROWTH_SCRIPTS,
        render: async (url) => {
          (globalThis as Record<string, unknown>)["__growthFixture"] =
            analyticsFixture(
              added
                ? {
                    referrals: {
                      ...analyticsFixture().referrals,
                      activeAmbassadorsCount: 3,
                      topAmbassadors: [
                        ambassador("HIVE-NEWBIE", "Newbie"),
                        ambassador("HIVE-ALICE", "Alice"),
                      ],
                    },
                  }
                : {},
            );
          return (
            await renderGrowth(
              `${url.pathname}${url.search}`,
              (globalThis as Record<string, unknown>)["__growthFixture"],
            )
          ).html;
        },
        start: "/inventory/growth",
        api: () => {
          added = true;
          return {
            body: {
              created: true,
              promoted: false,
              ambassador: {
                ...ambassador("HIVE-NEWBIE", "Newbie"),
                email: "newbie@example.com",
              },
            },
          };
        },
      });
      await page.getByLabel("Email address").fill("newbie@example.com");
      await page
        .getByRole("button", { name: "Add ambassador" })
        .click({ noWaitAfter: true });
      await page.getByText(/Created ambassador HIVE-NEWBIE/).waitFor();
      await page.locator("#ambassadors").getByText("Newbie").first().waitFor();
      assert.equal(
        (await page.locator("[data-ambassadors-count]").textContent())?.trim(),
        "3 active",
      );
      assert.equal(captured.filter((c) => c.method === "POST").length, 1);
      assert.equal(
        await page.locator("[data-ambassador-status]").getAttribute("role"),
        "status",
      );
    } finally {
      await page.close();
    }
  },
);

test("the card code input keeps a valid code on every template, including general", async () => {
  for (const template of ["general", "tester", "ambassador"]) {
    const { html } = await renderCards(
      `/inventory/growth/cards?template=${template}&code=smp-4k9r`,
    );
    assert.match(html, /<input id="card-code"[^>]*value="SMP-4K9R"/, template);
  }
});

domTest(
  "a code typed on the general template survives the live preview swap",
  { timeout: 60000 },
  async () => {
    const page = await browser.newPage();
    try {
      await openPage(page, {
        width: 1280,
        scripts: ["/src/client/growth-cards.ts"],
        render: async (url) =>
          (await renderCards(`${url.pathname}${url.search}`)).html,
        start: "/inventory/growth/cards?template=general&code=SMP-4K9R",
      });
      const code = page.locator("#card-code");
      assert.equal(await code.inputValue(), "SMP-4K9R");
      await page.getByLabel("Sheet side").selectOption("both");
      await page
        .locator('[data-card-sheet-grid="front"]')
        .first()
        .waitFor({ state: "attached" });
      assert.equal(
        await page.locator("#card-code").inputValue(),
        "SMP-4K9R",
        "the swapped code field keeps the code",
      );
    } finally {
      await page.close();
    }
  },
);

domTest(
  "QR cards preview updates live, keeps focus and marks an invalid code on the field",
  { timeout: 60000 },
  async () => {
    const page = await browser.newPage();
    try {
      const pageLoads: string[] = [];
      page.on("request", (request) => {
        if (request.url().includes("/inventory/growth/cards"))
          pageLoads.push(request.resourceType());
      });
      await openPage(page, {
        width: 390,
        scripts: ["/src/client/growth-cards.ts"],
        render: async (url) =>
          (await renderCards(`${url.pathname}${url.search}`)).html,
        start: "/inventory/growth/cards",
      });
      await page.evaluate(() => {
        (window as unknown as { stayed: boolean }).stayed = true;
      });
      const stayed = () =>
        page.evaluate(
          () => (window as unknown as { stayed?: boolean }).stayed === true,
        );
      assert.equal(
        await page
          .getByRole("button", { name: "Print card sheet" })
          .isVisible(),
        true,
      );

      const shots = process.env["INVENTORY_UI_SCREENSHOT_DIR"];
      if (shots)
        await page.screenshot({
          path: `${shots}/cards-390.png`,
          fullPage: true,
        });
      await page.getByLabel("Tester feedback").check();
      await page.getByText("How did this bar hold up?").first().waitFor();
      assert.equal(await page.getByLabel("Sample code").count(), 1);
      assert.equal(new URL(page.url()).searchParams.get("template"), "tester");
      assert.match(
        (await page.locator("[data-qr-destination]").textContent()) ?? "",
        /\/feedback$/,
      );
      assert.equal(await stayed(), true, "the page was not reloaded");

      await page.getByLabel("Sheet side").selectOption("both");
      await page
        .locator('[data-card-sheet-grid="front"]')
        .first()
        .waitFor({ state: "attached" });

      const code = page.getByLabel("Sample code");
      await code.fill("a!");
      await code.blur();
      await page.waitForFunction(
        () =>
          document
            .querySelector("[data-card-code]")
            ?.getAttribute("aria-invalid") === "true",
      );
      const described = await code.getAttribute("aria-describedby");
      assert.match(described ?? "", /card-code-error/);
      const error = page.locator("#card-code-error");
      assert.equal(await error.isVisible(), true);
      assert.match(
        (await error.textContent()) ?? "",
        /4 to 32 letters, numbers or hyphens/,
      );
      const requestsBefore = pageLoads.length;

      await code.fill("SMP-4K9R");
      await page.waitForFunction(
        () =>
          !document
            .querySelector("[data-card-code]")
            ?.hasAttribute("aria-invalid"),
      );
      await code.blur();
      await page.waitForFunction(() =>
        document
          .querySelector("[data-qr-destination]")
          ?.textContent?.endsWith("s=SMP-4K9R"),
      );
      assert.equal(pageLoads.length, requestsBefore + 1);
      assert.equal(await stayed(), true);
      assert.deepEqual(cspViolations, [], "no script was blocked by the CSP");
    } finally {
      await page.close();
    }
  },
);
