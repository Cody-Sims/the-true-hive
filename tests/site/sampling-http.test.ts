import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { transform } from "@astrojs/compiler-rs";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { parse } from "es-module-lexer";
import type { Pool, PoolClient, QueryResult } from "pg";
import { adminReturnTo, isPublicPath } from "../../src/server/auth/paths.ts";
import {
  createAdminBoundary,
  cookieNames,
} from "../../src/server/auth/http.ts";
import { issueCsrf } from "../../src/server/auth/csrf.ts";
import type { AdminConfig } from "../../src/server/admin/config.ts";
import { AdminError } from "../../src/server/admin/errors.ts";
import type { AdminMovement } from "../../src/domain/admin.ts";
import { readJsonBody } from "../../src/server/http-input.ts";
import {
  FEEDBACK_JSON_LIMIT,
  createFeedbackAttemptLimiter,
  createFeedbackHandler,
  type FeedbackHttpDependencies,
} from "../../src/pages/api/feedback.ts";
import {
  GET as adminSamplesGet,
  POST as adminSamplesPost,
} from "../../src/pages/api/admin/samples/index.ts";
import {
  FeedbackBoundaryError,
  recordSampleDistribution,
  submitSampleFeedback,
  type PublicSampleMetadata,
  type SamplesWorkspace,
} from "../../src/server/growth/sampling.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://thetruehive.com";

function inlineModule(code: string): string {
  return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
}

interface RenderOverrides {
  modules?: Record<string, string>;
}

async function compileAstroModule(
  file: URL,
  overrides: RenderOverrides = {},
  cache = new Map<string, Promise<string>>(),
): Promise<string> {
  const cached = cache.get(file.href);
  if (cached) return cached;
  const pending = (async () => {
    for (const [suffix, code] of Object.entries(overrides.modules ?? {})) {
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
          : item.specifier === "astro:assets"
            ? inlineModule(`
                import { createComponent, render, spreadAttributes } from ${JSON.stringify(import.meta.resolve("astro/compiler-runtime"))};
                export const Image = createComponent((_result, props) =>
                  render\`<img\${spreadAttributes(props)}>\`);
              `)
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

async function renderAstro(
  relativePath: string,
  options: {
    props?: Record<string, unknown>;
    url?: string;
    authorized?: boolean;
    overrides?: RenderOverrides;
  } = {},
) {
  const component = await import(
    await compileAstroModule(
      new URL(relativePath, root),
      options.overrides ?? {},
    )
  );
  const container = await AstroContainer.create();
  return container.renderToResponse(component.default, {
    props: options.props ?? {},
    request: new Request(new URL(options.url ?? "/", origin)),
    locals: options.authorized
      ? {
          nonce: "test-nonce",
          admin: { uid: "admin-uid", actorId: "operator:test" },
          csrfToken: "test-csrf",
        }
      : { nonce: "test-nonce" },
  });
}

test("paths whitelist public /feedback and /api/feedback while keeping sample admin routes private", () => {
  for (const publicRoute of [
    "/feedback",
    "/feedback/",
    "/api/feedback",
    "/api/feedback/",
  ]) {
    assert.equal(isPublicPath(publicRoute), true, publicRoute);
  }
  for (const privateRoute of [
    "/api/admin/samples",
    "/api/admin/samples/",
    "/inventory/sales/samples",
    "/inventory/sales/samples/",
  ]) {
    assert.equal(isPublicPath(privateRoute), false, privateRoute);
  }
  assert.equal(
    adminReturnTo("/inventory/sales/samples"),
    "/inventory/sales/samples",
  );
  assert.equal(adminReturnTo("/feedback"), "/inventory/products");
});

test("MovementHistory shows structured movement_type badges and falls back to Adjustment for records without a type", async () => {
  const base: AdminMovement = {
    operationId: "11111111-1111-4111-8111-111111111111",
    variantKey: "the-true-soap-4oz-bar",
    locationKey: "studio-main",
    delta: -1,
    actorId: "operator:maker",
    reason: '<img src=x onerror="alert(1)"> Gifted sample bar',
    beforeOnHand: 20,
    onHand: 19,
    createdAt: "2026-12-15T12:00:00.000Z",
    orderId: null,
    batchId: null,
    saleId: null,
    sampleId: null,
    voucherId: null,
    variantLabel: null,
    productTitle: null,
    locationName: null,
    actorLabel: "Maker",
  };
  const typedCases = [
    ["gifted_sample", "Gifted sample"],
    ["loyalty_redemption", "Loyalty reward"],
    ["referral_redemption", "Referral reward"],
    ["order_pickup", "Order pickup"],
    ["stand_sale", "Stand sale"],
    ["batch_output", "Batch output"],
    ["curing_discard", "Curing discard"],
    ["adjustment", "Adjustment"],
  ] as const;

  const movements = [
    base,
    ...typedCases.map(([movementType], index) => ({
      ...base,
      operationId: `22222222-2222-4222-8222-22222222220${index}`,
      movementType,
    })),
  ];

  const response = await renderAstro(
    "src/components/admin/MovementHistory.astro",
    { props: { movements } },
  );
  const html = await response.text();

  for (const [typeKey, label] of typedCases) {
    assert.match(
      html,
      new RegExp(`data-movement-type="${typeKey}"[^>]*>\\s*${label}\\s*<`),
      `expected badge for ${typeKey} -> ${label}`,
    );
  }
  // A row without a movement type falls back to Adjustment
  const adjustmentMatches = html.match(/data-movement-type="adjustment"/g);
  assert.equal(adjustmentMatches?.length, 2);
  // XSS safety preserved
  assert.match(html, /&lt;img/);
  assert.doesNotMatch(html, /<img/);
});

test("/inventory/sales renders Samples & testers sub-tab link inside the shared segmented tabs and denies unauthenticated requests", async () => {
  const overrides: RenderOverrides = {
    modules: {
      "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
      "/server/commerce/reconcile-scheduler.ts":
        "export async function countOrderAlerts() { return 0; }",
      "/server/inventory/maker.ts": `export async function getMakerWorkspace() {
        return {
          supplies: [],
          variants: [{ key: "true-bar", productKey: "the-true-soap", title: "The True Soap", label: "4 oz Bar", sku: "TH-1", recipeBarEquivalent: 1 }],
          products: [{ key: "the-true-soap", title: "The True Soap" }],
          locations: [{ key: "studio", name: "Madisonville Studio" }],
          recipes: [],
          batches: [],
          curingBatches: [],
          sales: [],
          movements: []
        };
      }`,
    },
  };

  const denied = await renderAstro("src/pages/inventory/sales/index.astro", {
    url: "/inventory/sales",
    authorized: false,
    overrides,
  });
  assert.equal(denied.status, 403);

  const allowed = await renderAstro("src/pages/inventory/sales/index.astro", {
    url: "/inventory/sales",
    authorized: true,
    overrides,
  });
  assert.equal(allowed.status, 200);
  const html = await allowed.text();
  assert.match(
    html,
    /<nav[^>]*class="segmented-nav"[^>]*>[\s\S]*?href="\/inventory\/sales\/samples"[^>]*>[\s\S]*?Samples[\s\S]*?<\/nav>/,
  );
  assert.match(html, /href="\/inventory\/sales"[^>]*aria-current="page"/);
});

function validFeedbackPayload(overrides: Record<string, unknown> = {}) {
  return {
    sampleCode: "SMP-4K9R",
    productKey: "the-true-soap",
    variantKey: "the-true-soap-4oz-bar",
    washMethod: "direct_skin",
    storageMethod: "draining_dish",
    daysLasted: 28,
    washesLasted: 40,
    comfortScore: 9,
    latherScore: 8,
    scentScore: 9,
    overallScore: 9,
    wouldBuy: "yes",
    notes: "Held its shape well on a slatted dish.",
    receivedFreeSample: true,
    publicQuoteConsent: false,
    email: "tester@example.com",
    ...overrides,
  };
}

function feedbackRequest(
  body: unknown,
  options: {
    method?: string;
    origin?: string | null;
    contentType?: string;
  } = {},
) {
  const headers = new Headers();
  if (options.origin !== null) {
    headers.set("Origin", options.origin ?? origin);
  }
  if (options.contentType !== undefined) {
    if (options.contentType) headers.set("Content-Type", options.contentType);
  } else {
    headers.set("Content-Type", "application/json");
  }
  return new Request(`${origin}/api/feedback`, {
    method: options.method ?? "POST",
    headers,
    ...(body === undefined
      ? {}
      : { body: typeof body === "string" ? body : JSON.stringify(body) }),
  });
}

test("createFeedbackAttemptLimiter enforces process-wide budget, resets on window rollover, and denies backwards clocks", () => {
  let now = 10_000;
  const allow = createFeedbackAttemptLimiter(() => now, 2, 1_000);
  assert.equal(allow(), true);
  assert.equal(allow(), true);
  assert.equal(allow(), false);
  now = 9_500;
  assert.equal(allow(), false);
  now = 11_000;
  assert.equal(allow(), true);
  assert.throws(() => createFeedbackAttemptLimiter(() => now, 0, 1_000));
  assert.throws(() => createFeedbackAttemptLimiter(() => now, 5, 10));
});

test("POST /api/feedback validates origin, content-type, 8192-byte limit, fields, and rate limit before persistence", async () => {
  const calls: unknown[] = [];
  const deps: FeedbackHttpDependencies = {
    getOrigin: () => origin,
    allowAttempt: () => true,
    readJsonBody,
    submit: async (input) => {
      calls.push(input);
      return {
        feedbackId: randomUUID(),
        bonusPointsAwarded: 50,
        pointsBalance: 50,
        referralCode: "HIVE-7K4M",
        referralUrl: `${origin}/r/HIVE-7K4M`,
      };
    },
  };
  const handler = createFeedbackHandler(deps);

  // Method check
  assert.equal(
    (await handler(feedbackRequest(undefined, { method: "GET" }))).status,
    405,
  );
  // Origin check
  assert.equal(
    (
      await handler(
        feedbackRequest(validFeedbackPayload(), {
          origin: "https://evil.example",
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (await handler(feedbackRequest(validFeedbackPayload(), { origin: null })))
      .status,
    403,
  );
  // Content-Type check
  assert.equal(
    (
      await handler(
        feedbackRequest(validFeedbackPayload(), { contentType: "text/plain" }),
      )
    ).status,
    415,
  );
  // Oversized payload (> 8192 bytes)
  const oversized = JSON.stringify(
    validFeedbackPayload({ notes: "a".repeat(FEEDBACK_JSON_LIMIT + 100) }),
  );
  assert.equal((await handler(feedbackRequest(oversized))).status, 413);
  // Invalid JSON
  assert.equal((await handler(feedbackRequest("{not-json"))).status, 400);
  // Invalid sampling domain input (overallScore out of 1..10)
  assert.equal(
    (await handler(feedbackRequest(validFeedbackPayload({ overallScore: 11 }))))
      .status,
    400,
  );
  // Unknown/forged fields rejected
  assert.equal(
    (
      await handler(
        feedbackRequest(validFeedbackPayload({ bonusPointsAwarded: 9999 })),
      )
    ).status,
    400,
  );
  assert.equal(calls.length, 0);

  // Rate limit returns 429 + Retry-After: 60 before body read or persistence
  const limitedHandler = createFeedbackHandler({
    ...deps,
    allowAttempt: () => false,
  });
  const limited = await limitedHandler(feedbackRequest(validFeedbackPayload()));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "60");
  assert.equal(calls.length, 0);
});

test("POST /api/feedback applies zero review-gating (score 2/10 gets same bonus as 10/10), maps 409 duplicate sample, and leaks no PII", async () => {
  const receivedScores: number[] = [];
  const handler = createFeedbackHandler({
    getOrigin: () => origin,
    allowAttempt: () => true,
    readJsonBody,
    submit: async (input, siteOrigin) => {
      const payload = input as { overallScore: number; sampleCode?: string };
      receivedScores.push(payload.overallScore);
      return {
        feedbackId: randomUUID(),
        bonusPointsAwarded: 50,
        pointsBalance: 50,
        referralCode: "HIVE-7K4M",
        referralUrl: `${siteOrigin}/r/HIVE-7K4M`,
      };
    },
  });

  const lowRes = await handler(
    feedbackRequest(
      validFeedbackPayload({
        comfortScore: 2,
        latherScore: 2,
        scentScore: 2,
        overallScore: 2,
        wouldBuy: "no",
        email: "critic@example.com",
      }),
    ),
  );
  assert.equal(lowRes.status, 201);
  assert.equal(lowRes.headers.get("cache-control"), "no-store");
  assert.equal(lowRes.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(lowRes.headers.get("referrer-policy"), "no-referrer");
  const lowBody = await lowRes.json();
  assert.equal(lowBody.bonusPointsAwarded, 50);
  assert.equal(lowBody.pointsBalance, 50);
  assert.equal(lowBody.referralCode, "HIVE-7K4M");
  assert.equal(lowBody.referralUrl, `${origin}/r/HIVE-7K4M`);
  assert.equal(JSON.stringify(lowBody).includes("critic@example.com"), false);

  const highRes = await handler(
    feedbackRequest(
      validFeedbackPayload({
        comfortScore: 10,
        latherScore: 10,
        scentScore: 10,
        overallScore: 10,
        wouldBuy: "yes",
        email: "fan@example.com",
      }),
    ),
  );
  assert.equal(highRes.status, 201);
  const highBody = await highRes.json();
  assert.equal(highBody.bonusPointsAwarded, lowBody.bonusPointsAwarded);
  assert.deepEqual(receivedScores, [2, 10]);

  // Duplicate sample rejection -> 409 friendly message
  const duplicateHandler = createFeedbackHandler({
    getOrigin: () => origin,
    allowAttempt: () => true,
    readJsonBody,
    submit: async () => {
      throw new FeedbackBoundaryError(
        409,
        "DUPLICATE_SAMPLE_FEEDBACK",
        "Feedback for this sample bar has already been submitted.",
      );
    },
  });
  const dupRes = await duplicateHandler(
    feedbackRequest(validFeedbackPayload()),
  );
  assert.equal(dupRes.status, 409);
  const dupBody = await dupRes.json();
  assert.equal(dupBody.error.code, "DUPLICATE_SAMPLE_FEEDBACK");

  // Unexpected DB error masked as 503 without leaking secrets
  const outageHandler = createFeedbackHandler({
    getOrigin: () => origin,
    allowAttempt: () => true,
    readJsonBody,
    submit: async () => {
      throw new Error("SECRET_POSTGRES_DSN_LEAK");
    },
  });
  const outageRes = await outageHandler(
    feedbackRequest(validFeedbackPayload()),
  );
  assert.equal(outageRes.status, 503);
  assert.equal(
    (await outageRes.text()).includes("SECRET_POSTGRES_DSN_LEAK"),
    false,
  );
});

test("/api/admin/samples enforces admin auth and CSRF boundary before acquiring DB pool", async () => {
  // Unauthenticated route invocations fail 401 before touching DB pool
  for (const route of [adminSamplesGet, adminSamplesPost]) {
    const isGet = route === adminSamplesGet;
    const init: RequestInit = isGet
      ? { method: "GET" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            operationId: randomUUID(),
            variantKey: "true-bar",
            locationKey: "studio",
            quantity: 1,
          }),
        };
    const response = await route({
      locals: {},
      params: {},
      url: new URL(`${origin}/api/admin/samples`),
      request: new Request(`${origin}/api/admin/samples`, init),
    } as unknown as Parameters<typeof route>[0]);
    assert.equal(response.status, 401);
  }

  // Full middleware boundary verifies session + Origin + signed CSRF for POST /api/admin/samples
  const adminConfig: AdminConfig = {
    enabled: true,
    origin,
    secureCookies: true,
    databaseUrl: null,
    csrfSecret: "a".repeat(64),
    projectId: "test-proj",
    apiKey: null,
    serviceAccount: null,
  };
  const sessionCookieValue = "valid-session-token";
  const boundary = createAdminBoundary(adminConfig, {
    authenticate: async (cookie) => {
      if (cookie !== sessionCookieValue) throw new Error("unauthorized");
      return { uid: "admin-uid", actorId: "operator:admin" };
    },
    login: async () => {
      throw new Error("unused");
    },
    enrollment: async () => {
      throw new Error("unused");
    },
    logout: async () => {},
  });
  const names = cookieNames(adminConfig);
  const csrf = issueCsrf(
    adminConfig.csrfSecret!,
    sessionCookieValue,
    Date.now(),
  );
  const validCookies = `${names.session}=${sessionCookieValue}; ${names.csrf}=${csrf.nonce}`;

  // Missing session -> 401
  const noSession = await boundary.gate(
    new Request(`${origin}/api/admin/samples`, { method: "POST" }),
    {},
  );
  assert.equal(noSession.response?.status, 401);

  // Missing CSRF token -> 403
  const missingCsrf = await boundary.gate(
    new Request(`${origin}/api/admin/samples`, {
      method: "POST",
      headers: { Cookie: validCookies, Origin: origin },
    }),
    {},
  );
  assert.equal(missingCsrf.response?.status, 403);

  // Wrong Origin -> 403
  const badOrigin = await boundary.gate(
    new Request(`${origin}/api/admin/samples`, {
      method: "POST",
      headers: {
        Cookie: validCookies,
        Origin: "https://attacker.example",
        "X-CSRF-Token": csrf.token,
      },
    }),
    {},
  );
  assert.equal(badOrigin.response?.status, 403);

  // Valid session + Origin + signed CSRF -> passes boundary
  const locals: { admin?: { uid: string; actorId: string } } = {};
  const ok = await boundary.gate(
    new Request(`${origin}/api/admin/samples`, {
      method: "POST",
      headers: {
        Cookie: validCookies,
        Origin: origin,
        "X-CSRF-Token": csrf.token,
      },
    }),
    locals,
  );
  assert.equal(ok.response, null);
  assert.equal(locals.admin?.actorId, "operator:admin");
});

function createMockPool(
  handler: (sql: string, params?: unknown[]) => Promise<Partial<QueryResult>>,
): { pool: Pool; log: { sql: string; params: unknown[] | undefined }[] } {
  const log: { sql: string; params: unknown[] | undefined }[] = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      log.push({ sql, params });
      if (
        /^(?:BEGIN|COMMIT|ROLLBACK|SELECT pg_advisory_xact_lock)/i.test(
          sql.trim(),
        )
      ) {
        return { rows: [], rowCount: 0 } as unknown as QueryResult;
      }
      const res = await handler(sql, params);
      return {
        rows: res.rows ?? [],
        rowCount: res.rowCount ?? res.rows?.length ?? 0,
      } as QueryResult;
    },
    release: () => {},
  } as unknown as PoolClient;
  const pool = {
    connect: async () => client,
    query: (sql: string, params?: unknown[]) => client.query(sql, params),
  } as unknown as Pool;
  return { pool, log };
}

test("recordSampleDistribution protects held/committed/curing stock, retries sample_code collisions, and writes gifted_sample movement", async () => {
  // Shortage when sellable = 10 - 3 - 4 - 2 = 1, requesting 2 -> 409 INSUFFICIENT_STOCK
  const shortage = createMockPool(async (sql) => {
    if (sql.includes("FROM admin_operations")) return { rows: [] };
    if (sql.includes("FROM inventory_locations"))
      return {
        rows: [{ location_key: "studio", name: "Studio", active: true }],
      };
    if (sql.includes("FROM inventory_levels"))
      return {
        rows: [
          {
            variant_key: "true-bar",
            location_key: "studio",
            on_hand: 10,
            held: 3,
            committed: 4,
            unavailable: 2,
            revision: 5,
            product_key: "the-true-soap",
            sku: "TH-1",
            label: "4 oz Bar",
            variant_active: true,
            product_title: "The True Soap",
            scent_label: "Vanilla & Tonka",
            product_archived: false,
          },
        ],
      };
    return { rows: [] };
  });

  await assert.rejects(
    () =>
      recordSampleDistribution(
        shortage.pool,
        {
          operationId: randomUUID(),
          variantKey: "true-bar",
          locationKey: "studio",
          quantity: 2,
        },
        "operator:maker",
      ),
    (error: unknown) =>
      error instanceof AdminError &&
      error.status === 409 &&
      error.code === "INSUFFICIENT_STOCK",
  );
  assert.equal(
    shortage.log.some((entry) => entry.sql.trim().startsWith("ROLLBACK")),
    true,
  );

  // Success path with sample_code collision retry + gifted_sample movement
  let insertAttempts = 0;
  const success = createMockPool(async (sql) => {
    if (sql.includes("FROM admin_operations")) return { rows: [] };
    if (sql.includes("FROM inventory_locations"))
      return {
        rows: [{ location_key: "studio", name: "Studio", active: true }],
      };
    if (sql.includes("FROM inventory_levels"))
      return {
        rows: [
          {
            variant_key: "true-bar",
            location_key: "studio",
            on_hand: 10,
            held: 1,
            committed: 1,
            unavailable: 2,
            revision: 5,
            product_key: "the-true-soap",
            sku: "TH-1",
            label: "4 oz Bar",
            variant_active: true,
            product_title: "The True Soap",
            scent_label: "Vanilla & Tonka",
            product_archived: false,
          },
        ],
      };
    if (sql.includes("INSERT INTO sample_distributions")) {
      insertAttempts++;
      if (insertAttempts === 1) return { rows: [], rowCount: 0 };
      return {
        rows: [
          {
            sample_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            created_at: new Date("2026-12-15T12:00:00.000Z"),
          },
        ],
      };
    }
    return { rows: [], rowCount: 1 };
  });

  let rngCalls = 0;
  const result = await recordSampleDistribution(
    success.pool,
    {
      operationId: randomUUID(),
      variantKey: "true-bar",
      locationKey: "studio",
      quantity: 2,
      recipientAlias: "Neighbor Sarah",
    },
    "operator:maker",
    {
      randomBytesFn: () => {
        rngCalls++;
        return rngCalls === 1
          ? new Uint8Array([0, 0, 0, 0])
          : new Uint8Array([1, 2, 3, 4]);
      },
    },
  );
  assert.equal(result.replayed, false);
  assert.equal(insertAttempts, 2);
  assert.equal(result.sample.sampleCode, "SMP-3456");
  assert.equal(
    result.sample.cardPrintUrl,
    "/inventory/growth/cards?template=tester&code=SMP-3456",
  );
  assert.equal(result.level.onHand, 8);
  assert.equal(result.level.sellable, 4);

  const movementInsert = success.log.find((entry) =>
    entry.sql.includes("INSERT INTO inventory_movements"),
  );
  assert(movementInsert, "should insert append-only inventory_movements row");
  assert.match(movementInsert.sql, /gifted_sample/);
  assert.equal(movementInsert.params?.includes(-2), true);
  assert.equal(movementInsert.params?.includes(result.sample.sampleId), true);
});

test("submitSampleFeedback awards identical +50 bonus for score 2/10 and 10/10, rejects duplicate sample 409, and skips bonus when unverified", async () => {
  for (const [score, wouldBuy] of [
    [2, "no"],
    [10, "yes"],
  ] as const) {
    const ledgerInserts: unknown[][] = [];
    const { pool } = createMockPool(async (sql, params) => {
      if (sql.includes("FROM sample_distributions"))
        return {
          rows: [
            {
              sample_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
              variant_key: "true-bar",
              product_key: "the-true-soap",
            },
          ],
        };
      if (sql.includes("FROM customer_accounts")) return { rows: [] };
      if (sql.includes("INSERT INTO customer_accounts"))
        return {
          rows: [
            {
              customer_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
              referral_code: "HIVE-7K4M",
              points_balance: 0,
            },
          ],
        };
      if (sql.includes("FROM growth_settings"))
        return { rows: [{ loyalty_enabled: true, feedback_bonus_points: 50 }] };
      if (sql.includes("UPDATE customer_accounts"))
        return { rows: [{ points_balance: 50 }] };
      if (sql.includes("INSERT INTO loyalty_ledger")) {
        ledgerInserts.push(params ?? []);
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 1 };
    });

    const receipt = await submitSampleFeedback(
      pool,
      validFeedbackPayload({
        comfortScore: score,
        latherScore: score,
        scentScore: score,
        overallScore: score,
        wouldBuy,
      }),
      origin,
    );
    assert.equal(receipt.bonusPointsAwarded, 50);
    assert.equal(receipt.pointsBalance, 50);
    assert.equal(receipt.referralCode, "HIVE-7K4M");
    assert.equal(receipt.referralUrl, `${origin}/r/HIVE-7K4M`);
    assert.equal(ledgerInserts.length, 1);
  }

  // Duplicate sample bar (23505 on sample_feedback_sample_unique) -> 409 DUPLICATE_SAMPLE_FEEDBACK
  const dup = createMockPool(async (sql) => {
    if (sql.includes("FROM sample_distributions"))
      return {
        rows: [
          {
            sample_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            variant_key: "true-bar",
            product_key: "the-true-soap",
          },
        ],
      };
    if (sql.includes("INSERT INTO sample_feedback")) {
      const err = new Error("duplicate key") as Error & {
        code: string;
        constraint: string;
      };
      err.code = "23505";
      err.constraint = "sample_feedback_sample_unique";
      throw err;
    }
    return { rows: [] };
  });
  await assert.rejects(
    () =>
      submitSampleFeedback(
        dup.pool,
        validFeedbackPayload({ email: null }),
        origin,
      ),
    (error: unknown) =>
      error instanceof FeedbackBoundaryError &&
      error.status === 409 &&
      error.code === "DUPLICATE_SAMPLE_FEEDBACK",
  );
  assert.equal(
    dup.log.some((entry) => entry.sql.trim().startsWith("ROLLBACK")),
    true,
  );

  // Direct feedback (no sampleCode) does NOT insert feedback_bonus or disclose existing accounts
  const direct = createMockPool(async (sql) => {
    if (sql.includes("FROM products"))
      return { rows: [{ product_key: "the-true-soap" }] };
    if (sql.includes("FROM product_variants"))
      return { rows: [{ variant_key: "the-true-soap-4oz-bar" }] };
    if (sql.includes("FROM customer_accounts"))
      return {
        rows: [
          {
            customer_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
            referral_code: "HIVE-7K4M",
            points_balance: 100,
          },
        ],
      };
    return { rows: [], rowCount: 1 };
  });
  const directReceipt = await submitSampleFeedback(
    direct.pool,
    validFeedbackPayload({ sampleCode: null, receivedFreeSample: false }),
    origin,
  );
  assert.equal(directReceipt.bonusPointsAwarded, 0);
  assert.equal(directReceipt.pointsBalance, null);
  assert.equal(directReceipt.referralCode, null);
  assert.equal(directReceipt.referralUrl, null);
  assert.equal(
    direct.log.some((entry) =>
      entry.sql.includes("INSERT INTO loyalty_ledger"),
    ),
    false,
  );
});

test("/feedback renders ?s= prefilled sample pill, FTC unchecked quote consent, numeric inputs, 1-10 radios, and zero recipient PII", async () => {
  const sampleMeta: PublicSampleMetadata = {
    sampleCode: "SMP-4K9R",
    productKey: "the-true-soap",
    productTitle: "The True Soap",
    variantKey: "the-true-soap-4oz-bar",
    variantLabel: "4 oz Bar",
    alreadySubmitted: false,
  };
  const overrides: RenderOverrides = {
    modules: {
      "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
      "/server/growth/sampling.ts": `
        export async function lookupPublicSampleByCode(_pool, code) {
          if (code === "SMP-4K9R") return ${JSON.stringify(sampleMeta)};
          return null;
        }
      `,
    },
  };

  const prefilledRes = await renderAstro("src/pages/feedback.astro", {
    url: "/feedback?s=smp-4k9r",
    overrides,
  });
  assert.equal(prefilledRes.status, 200);
  const prefilledHtml = await prefilledRes.text();
  assert.match(prefilledHtml, /SMP-4K9R/);
  assert.match(prefilledHtml, /The True Soap/);
  assert.match(prefilledHtml, /4 oz Bar/);
  assert.match(
    prefilledHtml,
    /<input[^>]*name="receivedFreeSample"[^>]*value="true"/,
  );
  assert.match(prefilledHtml, /inputmode="numeric"/);
  assert.match(prefilledHtml, /name="comfortScore"[^>]*value="10"/);
  assert.match(prefilledHtml, /name="overallScore"[^>]*value="1"/);
  // FTC 16 CFR Part 255: unchecked by default + explicit gifted sample label wording
  assert.match(
    prefilledHtml,
    /name="publicQuoteConsent"[^>]*type="checkbox"|type="checkbox"[^>]*name="publicQuoteConsent"/,
  );
  assert.doesNotMatch(
    prefilledHtml,
    /<input[^>]*name="publicQuoteConsent"[^>]*checked/,
  );
  assert.match(prefilledHtml, /labeled as a gifted sample/i);
  // Honest non-review-gated copy tucked inside collapsed Terms & Conditions
  assert.match(prefilledHtml, /<details[^>]*data-feedback-terms/);
  assert.doesNotMatch(
    prefilledHtml,
    /<details[^>]*data-feedback-terms[^>]*open/,
  );
  assert.match(prefilledHtml, /1\/10 or 10\/10|every honest rating/i);
  // Never leaks recipient alias or internal IDs
  assert.doesNotMatch(
    prefilledHtml,
    /recipient_alias|recipientAlias|Neighbor Sarah/,
  );

  // Direct /feedback without ?s= shows published active soaps selector from catalog
  const directRes = await renderAstro("src/pages/feedback.astro", {
    url: "/feedback",
    overrides,
  });
  assert.equal(directRes.status, 200);
  const directHtml = await directRes.text();
  assert.match(directHtml, /<select[^>]*name="productKey"/);
  assert.match(directHtml, /The True Soap/);
  assert.match(directHtml, /Coconut Milk Delight/);

  // Unknown ?s= renders 200 gracefully with neutral notice + soap selector
  const unknownRes = await renderAstro("src/pages/feedback.astro", {
    url: "/feedback?s=SMP-ZZZZ",
    overrides,
  });
  assert.equal(unknownRes.status, 200);
  const unknownHtml = await unknownRes.text();
  assert.match(unknownHtml, /<select[^>]*name="productKey"/);
  assert.match(unknownHtml, /sample/i);
});

test("/inventory/sales/samples requires admin auth, renders log form, Print QR tester insert links, longevity tables, and 503 fallback", async () => {
  const workspaceFixture: SamplesWorkspace = {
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
        batchId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        batchCode: "TTS-20261101-01",
        quantity: 1,
        unitCogsMinor: 450,
        recipientAlias: "Neighbor Sarah",
        ambassadorCustomerId: null,
        actorId: "operator:maker",
        operationId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
        createdAt: "2026-12-10T12:00:00.000Z",
        feedbackSubmitted: true,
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
        notes: "Lasted a full month!",
        receivedFreeSample: true,
        publicQuoteConsent: true,
        cureAgeWeeks: 6,
        createdAt: "2026-12-15T10:00:00.000Z",
      },
    ],
    longevity: {
      byWashMethod: [
        {
          groupKey: "direct_skin",
          count: 3,
          medianDaysLasted: 30,
          meanDaysLasted: 31,
          medianWashesLasted: 42,
          meanWashesLasted: 43,
          meanOverallScore: 9,
        },
      ],
      byProduct: [
        {
          groupKey: "The True Soap — Vanilla & Tonka",
          count: 3,
          medianDaysLasted: 30,
          meanDaysLasted: 31,
          medianWashesLasted: 42,
          meanWashesLasted: 43,
          meanOverallScore: 9,
        },
      ],
      byCureAge: [
        {
          groupKey: "6-7w",
          count: 3,
          medianDaysLasted: 30,
          meanDaysLasted: 31,
          medianWashesLasted: 42,
          meanWashesLasted: 43,
          meanOverallScore: 9,
        },
      ],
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
    batches: [
      {
        id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        code: "TTS-20261101-01",
        productKey: "the-true-soap",
        productTitle: "The True Soap",
        locationKey: "studio",
        curingStatus: "released",
        createdAt: "2026-11-01T12:00:00.000Z",
      },
    ],
  };

  const overrides: RenderOverrides = {
    modules: {
      "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
      "/server/commerce/reconcile-scheduler.ts":
        "export async function countOrderAlerts() { return 0; }",
      "/server/growth/sampling.ts": `export async function getSamplesWorkspace() { return ${JSON.stringify(workspaceFixture)}; }`,
    },
  };

  const denied = await renderAstro("src/pages/inventory/sales/samples.astro", {
    url: "/inventory/sales/samples",
    authorized: false,
    overrides,
  });
  assert.equal(denied.status, 403);

  const ok = await renderAstro("src/pages/inventory/sales/samples.astro", {
    url: "/inventory/sales/samples",
    authorized: true,
    overrides,
  });
  assert.equal(ok.status, 200);
  const html = await ok.text();
  assert.match(
    html,
    /href="\/inventory\/sales\/samples"[^>]*aria-current="page"/,
  );
  assert.match(html, /data-sample-form/);
  assert.match(
    html,
    /href="\/inventory\/growth\/cards\?template=tester&amp;code=SMP-4K9R"[^>]*>[\s\S]*?Print QR tester insert/,
  );
  assert.match(html, /By Wash Method/i);
  assert.match(html, /By Soap Product/i);
  assert.match(html, /By Batch Cure Age/i);
  assert.match(html, /The True Soap — Vanilla &amp; Tonka/);
  assert.match(html, /6–7 weeks|6-7w/);

  // DB outage returns 503 unavailable state
  const outage = await renderAstro("src/pages/inventory/sales/samples.astro", {
    url: "/inventory/sales/samples",
    authorized: true,
    overrides: {
      modules: {
        "/server/admin/pool.ts": "export const getAdminPool = () => ({});",
        "/server/commerce/reconcile-scheduler.ts":
          "export async function countOrderAlerts() { return 0; }",
        "/server/growth/sampling.ts":
          'export async function getSamplesWorkspace() { throw new Error("DB down"); }',
      },
    },
  });
  assert.equal(outage.status, 503);
  const outageHtml = await outage.text();
  assert.match(outageHtml, /temporarily unavailable/i);
  assert.match(
    outageHtml,
    /<a[^>]*href="\/inventory\/sales\/samples"[^>]*>[\s\S]*?Try again/,
  );
});
