import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import { transform } from "@astrojs/compiler-rs";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { parse } from "es-module-lexer";
import {
  createAdminBoundary,
  cookieNames,
  type AdminLocals,
} from "../../src/server/auth/http.ts";
import { issueCsrf } from "../../src/server/auth/csrf.ts";
import type { AdminConfig } from "../../src/server/admin/config.ts";
import type { Catalog } from "../../src/domain/catalog.ts";
import {
  REFERRAL_COOKIE_MAX_AGE_SECONDS,
  createAdminAmbassador,
  createReferralCookie,
  readVerifiedReferralCode,
  updateGrowthSettings,
} from "../../src/server/growth/referrals.ts";
import { AdminError } from "../../src/server/admin/errors.ts";
import type { Pool } from "pg";
import { createReferralRedirectHandler } from "../../src/pages/r/[code].ts";
import {
  GET as adminAmbassadorsGet,
  PATCH as adminAmbassadorsPatch,
  POST as adminAmbassadorsPost,
  PUT as adminAmbassadorsPut,
} from "../../src/pages/api/admin/ambassadors/index.ts";

const root = new URL("../../", import.meta.url);
const origin = "https://thetruehive.com";
const localOrigin = "http://127.0.0.1:4321";
const testSecret = Buffer.from(
  "0123456789abcdef0123456789abcdef0123456789ab",
).toString("base64");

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
        : item.specifier.endsWith("?url") ||
            item.specifier.endsWith(".webp") ||
            item.specifier.endsWith(".png")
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

const sampleCatalog: Catalog = {
  source: "database",
  lines: [
    {
      key: "the-true-soap",
      slug: "the-true-soap",
      title: "The True Soap",
      baseSummary: "Distilled water and local beeswax base.",
      baseDescription: "Flagship small-batch soap line.",
      category: "soap",
      displayOrder: 0,
    },
  ],
  products: [
    {
      key: "the-true-soap",
      slug: "the-true-soap",
      title: "The True Soap",
      summary: "Warm vanilla and tonka bean with local beeswax.",
      details: ["Local pickup only"],
      category: "soap",
      imageKey: "soap",
      kind: "active",
      lineKey: "the-true-soap",
      lineSlug: "the-true-soap",
      lineTitle: "The True Soap",
      scentLabel: "Vanilla & Tonka Bean",
      variants: [
        {
          key: "true-4oz-bar",
          label: "4 oz Bar",
          currency: "USD",
          priceMinor: 1200,
          stock: { state: "available" },
        },
      ],
    },
  ],
};

async function renderGoodsPage(
  url: string,
  options: { cookie?: string; secret?: string | null } = {},
) {
  const prevSecret = process.env["ADMIN_CSRF_SECRET"];
  const prevSiteUrl = process.env["SITE_URL"];
  try {
    if (options.secret === null) {
      delete process.env["ADMIN_CSRF_SECRET"];
    } else {
      process.env["ADMIN_CSRF_SECRET"] = options.secret ?? testSecret;
    }
    process.env["SITE_URL"] = new URL(url).origin;

    const component = await import(
      await compileAstroModule(new URL("src/pages/goods/index.astro", root), {
        "/server/catalog.ts": `
          const catalog = ${JSON.stringify(sampleCatalog)};
          export class CatalogUnavailableError extends Error {}
          export async function getCatalog() { return catalog; }
        `,
      })
    );
    const headers = new Headers();
    if (options.cookie) headers.set("Cookie", options.cookie);
    const container = await AstroContainer.create();
    return await container.renderToResponse(component.default, {
      request: new Request(url, { headers }),
      locals: { nonce: "test-nonce-123" },
    });
  } finally {
    if (prevSecret === undefined) delete process.env["ADMIN_CSRF_SECRET"];
    else process.env["ADMIN_CSRF_SECRET"] = prevSecret;
    if (prevSiteUrl === undefined) delete process.env["SITE_URL"];
    else process.env["SITE_URL"] = prevSiteUrl;
  }
}

test("createReferralCookie & readVerifiedReferralCode sign 30-day host-only cookies and reject tampering, expiry, wrong secret, and duplicates", () => {
  const now = 1_765_000_000_000;
  const httpsCookie = createReferralCookie("hive-7k4m", origin, {
    secret: testSecret,
    now,
  });

  // HTTPS uses __Host-hive-ref with Secure, HttpOnly, SameSite=Lax, Path=/, Max-Age=2592000
  assert.match(
    httpsCookie,
    /^__Host-hive-ref=HIVE-7K4M\.\d+\.[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/,
  );
  assert.equal(REFERRAL_COOKIE_MAX_AGE_SECONDS, 2_592_000);

  const pair = httpsCookie.split(";")[0]!;
  const verified = readVerifiedReferralCode(
    new Request(`${origin}/goods`, {
      headers: { Cookie: `__Host-hive-buyer=abc123; ${pair}; theme=dark` },
    }),
    origin,
    { secret: testSecret, now: now + 60_000 },
  );
  assert.equal(verified, "HIVE-7K4M");

  // Loopback HTTP uses dev-hive-ref without Secure
  const devCookie = createReferralCookie("HIVE-7K4M", localOrigin, {
    secret: testSecret,
    now,
  });
  assert.match(
    devCookie,
    /^dev-hive-ref=HIVE-7K4M\.\d+\.[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/,
  );
  assert.equal(devCookie.includes("Secure"), false);
  const devPair = devCookie.split(";")[0]!;
  assert.equal(
    readVerifiedReferralCode(
      new Request(`${localOrigin}/goods`, { headers: { Cookie: devPair } }),
      localOrigin,
      { secret: testSecret, now },
    ),
    "HIVE-7K4M",
  );
  // HTTPS origin never accepts dev-hive-ref
  assert.equal(
    readVerifiedReferralCode(
      new Request(`${origin}/goods`, { headers: { Cookie: devPair } }),
      origin,
      { secret: testSecret, now },
    ),
    null,
  );

  // Tampered code, expiry, or MAC -> null
  const [nameAndCode, expires, mac] = pair.split(".");
  assert(nameAndCode && expires && mac);
  const tamperedCode = `__Host-hive-ref=HIVE-EVIL.${expires}.${mac}`;
  const tamperedExpiry = `${nameAndCode}.${Number(expires) + 10}.${mac}`;
  const tamperedMac = `${nameAndCode}.${expires}.${mac.slice(0, -1)}${mac.endsWith("A") ? "B" : "A"}`;
  for (const badCookie of [
    tamperedCode,
    tamperedExpiry,
    tamperedMac,
    "__Host-hive-ref=HIVE-7K4M",
    "__Host-hive-ref=bad.notanumber.mac",
    "__Host-hive-ref=HIVE-7K4M.12345.short",
    `${pair}; ${pair}`, // duplicate cookie tossing rejected
  ]) {
    assert.equal(
      readVerifiedReferralCode(
        new Request(`${origin}/goods`, { headers: { Cookie: badCookie } }),
        origin,
        { secret: testSecret, now },
      ),
      null,
      badCookie,
    );
  }

  // Expired cookie -> null
  const afterExpiry = now + (REFERRAL_COOKIE_MAX_AGE_SECONDS + 1) * 1000;
  assert.equal(
    readVerifiedReferralCode(
      new Request(`${origin}/goods`, { headers: { Cookie: pair } }),
      origin,
      { secret: testSecret, now: afterExpiry },
    ),
    null,
  );

  // Wrong secret or missing secret -> null (fails closed)
  assert.equal(
    readVerifiedReferralCode(
      new Request(`${origin}/goods`, { headers: { Cookie: pair } }),
      origin,
      { secret: "different-secret-value-000000000000000000000000000000" },
    ),
    null,
  );
  assert.equal(
    readVerifiedReferralCode(
      new Request(`${origin}/goods`, { headers: { Cookie: pair } }),
      origin,
      { secret: "" },
    ),
    null,
  );

  // Invalid origin or missing secret fails closed on signing
  assert.throws(() =>
    createReferralCookie("HIVE-7K4M", "http://example.com", {
      secret: testSecret,
    }),
  );
  assert.throws(() =>
    createReferralCookie("HIVE-7K4M", origin, { secret: "" }),
  );
});

test("GET /r/[code] sets signed 30-day cookie & redirects to /goods?ref=applied on active codes, and fails closed to 302 /goods with zero enumeration or 500", async () => {
  let dbCalls = 0;
  const now = 1_765_000_000_000;
  const activeHandler = createReferralRedirectHandler({
    getOrigin: () => origin,
    lookupActiveCode: async (code) => {
      dbCalls++;
      return code === "HIVE-7K4M" ? "HIVE-7K4M" : null;
    },
    createCookie: (code, siteOrigin) =>
      createReferralCookie(code, siteOrigin, { secret: testSecret, now }),
  });

  // Valid lowercase code -> normalized, sets signed cookie, strips raw code from Location
  const ok = await activeHandler("hive-7k4m");
  assert.equal(ok.status, 302);
  assert.equal(ok.headers.get("location"), "/goods?ref=applied");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  assert.equal(ok.headers.get("referrer-policy"), "no-referrer");
  assert.equal(ok.headers.get("x-robots-tag"), "noindex, nofollow");
  const setCookie = ok.headers.get("set-cookie");
  assert(setCookie);
  assert.equal(
    readVerifiedReferralCode(
      new Request(`${origin}/goods?ref=applied`, {
        headers: { Cookie: setCookie.split(";")[0]! },
      }),
      origin,
      { secret: testSecret, now },
    ),
    "HIVE-7K4M",
  );
  assert.equal(dbCalls, 1);

  // Invalid syntax does NOT touch DB and returns neutral 302 /goods without cookie
  const badSyntax = await activeHandler("x!");
  assert.equal(badSyntax.status, 302);
  assert.equal(badSyntax.headers.get("location"), "/goods");
  assert.equal(badSyntax.headers.get("set-cookie"), null);
  assert.equal(badSyntax.headers.get("cache-control"), "no-store");
  assert.equal(badSyntax.headers.get("referrer-policy"), "no-referrer");
  assert.equal(dbCalls, 1);

  // Unknown code (valid syntax) -> identical neutral 302 /goods without cookie (zero enumeration oracle)
  const unknown = await activeHandler("HIVE-9999");
  assert.equal(unknown.status, 302);
  assert.equal(unknown.headers.get("location"), "/goods");
  assert.equal(unknown.headers.get("set-cookie"), null);
  assert.equal(unknown.headers.get("cache-control"), "no-store");
  assert.equal(unknown.headers.get("referrer-policy"), "no-referrer");
  assert.equal(dbCalls, 2);

  // DB outage / disabled admin DB -> graceful 302 /goods (zero 500!)
  const dbDownHandler = createReferralRedirectHandler({
    getOrigin: () => origin,
    lookupActiveCode: async () => {
      throw new Error("ECONNREFUSED");
    },
    createCookie: (code, siteOrigin) =>
      createReferralCookie(code, siteOrigin, { secret: testSecret, now }),
  });
  const dbDown = await dbDownHandler("HIVE-7K4M");
  assert.equal(dbDown.status, 302);
  assert.equal(dbDown.headers.get("location"), "/goods");
  assert.equal(dbDown.headers.get("set-cookie"), null);

  // Missing signing secret -> graceful 302 /goods (zero 500!)
  const noSecretHandler = createReferralRedirectHandler({
    getOrigin: () => origin,
    lookupActiveCode: async () => "HIVE-7K4M",
    createCookie: (code, siteOrigin) =>
      createReferralCookie(code, siteOrigin, { secret: "" }),
  });
  const noSecret = await noSecretHandler("HIVE-7K4M");
  assert.equal(noSecret.status, 302);
  assert.equal(noSecret.headers.get("location"), "/goods");
  assert.equal(noSecret.headers.get("set-cookie"), null);
});

test("/goods renders dismissible FTC 16 CFR Part 255 referral ribbon ONLY when ?ref=applied AND verified signed cookie are present, while preserving filters", async () => {
  const validCookie = createReferralCookie("HIVE-7K4M", origin, {
    secret: testSecret,
  }).split(";")[0]!;

  // 1. Valid cookie + ?ref=applied -> renders FTC welcome banner with dismiss control
  const withValid = await renderGoodsPage(`${origin}/goods?ref=applied`, {
    cookie: validCookie,
  });
  assert.equal(withValid.status, 200);
  const validHtml = await withValid.text();
  assert.match(validHtml, /data-referral-welcome/);
  assert.match(validHtml, /data-dismiss-referral/);
  assert.match(
    validHtml.replace(/\s+/g, " "),
    /Welcome from a True Hive friend! 25% off your first bar is ready in your cart — and your friend earns a free bar when you order\./,
  );
  // Never leaks raw referral code into public HTML
  assert.equal(validHtml.includes("HIVE-7K4M"), false);

  // 2. Raw forged ?ref=applied WITHOUT cookie -> banner NOT rendered!
  const forgedQuery = await renderGoodsPage(`${origin}/goods?ref=applied`);
  assert.equal(forgedQuery.status, 200);
  assert.doesNotMatch(await forgedQuery.text(), /data-referral-welcome/);

  // 3. Tampered cookie + ?ref=applied -> banner NOT rendered!
  const tamperedCookie = `${validCookie.slice(0, -1)}${validCookie.endsWith("A") ? "B" : "A"}`;
  const withTampered = await renderGoodsPage(`${origin}/goods?ref=applied`, {
    cookie: tamperedCookie,
  });
  assert.equal(withTampered.status, 200);
  assert.doesNotMatch(await withTampered.text(), /data-referral-welcome/);

  // 4. Expired cookie + ?ref=applied -> banner NOT rendered!
  const expiredCookie = createReferralCookie("HIVE-7K4M", origin, {
    secret: testSecret,
    now: Date.now() - (REFERRAL_COOKIE_MAX_AGE_SECONDS + 3600) * 1000,
  }).split(";")[0]!;
  const withExpired = await renderGoodsPage(`${origin}/goods?ref=applied`, {
    cookie: expiredCookie,
  });
  assert.equal(withExpired.status, 200);
  assert.doesNotMatch(await withExpired.text(), /data-referral-welcome/);

  // 5. Valid cookie WITHOUT ?ref=applied -> banner NOT rendered!
  const withoutParam = await renderGoodsPage(`${origin}/goods`, {
    cookie: validCookie,
  });
  assert.equal(withoutParam.status, 200);
  assert.doesNotMatch(await withoutParam.text(), /data-referral-welcome/);

  // 6. Preserves existing ?view=, ?category=, ?line=, ?q= filters alongside ?ref=applied
  const withFilters = await renderGoodsPage(
    `${origin}/goods?ref=applied&view=in-stock&category=soap&line=the-true-soap&q=vanilla`,
    { cookie: validCookie },
  );
  assert.equal(withFilters.status, 200);
  const filteredHtml = await withFilters.text();
  assert.match(filteredHtml, /data-referral-welcome/);
  assert.match(filteredHtml, /The True Soap/);
  assert.doesNotMatch(filteredHtml, /id="filter-error"/);
});

test("/api/admin/ambassadors enforces admin auth on GET/POST/PUT/PATCH and CSRF protection via createAdminBoundary", async () => {
  // Unauthenticated calls fail 401 before acquiring any pool
  for (const handler of [
    adminAmbassadorsGet,
    adminAmbassadorsPost,
    adminAmbassadorsPut,
    adminAmbassadorsPatch,
  ]) {
    const response = await handler({
      locals: {},
      url: new URL(`${origin}/api/admin/ambassadors`),
      request: new Request(`${origin}/api/admin/ambassadors`),
    } as Parameters<typeof handler>[0]);
    assert(response);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  }

  // Middleware CSRF enforcement on POST/PUT/PATCH
  const adminConfig: AdminConfig = {
    enabled: true,
    origin,
    secureCookies: true,
    databaseUrl: "postgresql://127.0.0.1/true_hive_test",
    csrfSecret: testSecret,
    projectId: "true-hive-test",
    apiKey: "test-key",
    serviceAccount: null,
  };
  const sessionToken = "session-token-ambassador-test-1234567890";
  const boundary = createAdminBoundary(adminConfig, {
    authenticate: async () => ({
      uid: "admin-1",
      actorId: "operator:admin-1",
    }),
    createSession: async () => {
      throw new Error("unused");
    },
    logout: async () => {},
  } as unknown as Parameters<typeof createAdminBoundary>[1]);

  const names = cookieNames(adminConfig);
  const csrf = issueCsrf(testSecret, sessionToken);
  const cookieHeader = `${names.session}=${sessionToken}; ${names.csrf}=${csrf.nonce}`;

  for (const method of ["POST", "PUT", "PATCH"] as const) {
    // Missing CSRF header -> blocked
    const noCsrf = await boundary.gate(
      new Request(`${origin}/api/admin/ambassadors`, {
        method,
        headers: { Origin: origin, Cookie: cookieHeader },
      }),
      {},
    );
    assert(noCsrf.response);
    assert.equal(noCsrf.response.status, 403);

    // Valid CSRF + session -> admitted
    const locals: AdminLocals = {};
    const okCsrf = await boundary.gate(
      new Request(`${origin}/api/admin/ambassadors`, {
        method,
        headers: {
          Origin: origin,
          Cookie: cookieHeader,
          "X-CSRF-Token": csrf.token,
        },
      }),
      locals,
    );
    assert.equal(okCsrf.response, null);
    assert(locals.admin);
  }
});

test("createAdminAmbassador and updateGrowthSettings reject malformed, out-of-range, and unsupported fields before touching PostgreSQL", async () => {
  const untouchedPool = {
    connect() {
      assert.fail("Validation errors must fail before acquiring a DB client.");
    },
    query() {
      assert.fail("Validation errors must fail before querying DB.");
    },
  } as unknown as Pool;

  const opId = "11111111-1111-4111-8111-111111111111";
  for (const badAmbassador of [
    null,
    { operationId: "not-a-uuid", email: "friend@example.com" },
    { operationId: opId, email: "not-an-email" },
    { operationId: opId, email: "friend@example.com", referralCode: "bad!" },
    { operationId: opId, email: "friend@example.com", extraField: true },
    {
      operationId: opId,
      email: "friend@example.com",
      displayFirstName: "a".repeat(61),
    },
  ]) {
    await assert.rejects(
      () => createAdminAmbassador(untouchedPool, badAmbassador, "operator:1"),
      (err: unknown) =>
        err instanceof AdminError &&
        err.status === 400 &&
        err.code === "INVALID_INPUT",
      JSON.stringify(badAmbassador),
    );
  }

  for (const badSettings of [
    null,
    { operationId: opId, expectedRevision: 1 }, // no knobs provided
    { operationId: opId, expectedRevision: 0, referralsEnabled: true },
    { operationId: opId, expectedRevision: 1, referralsEnabled: "yes" },
    { operationId: opId, expectedRevision: 1, referredDiscountBps: 99 },
    { operationId: opId, expectedRevision: 1, referredDiscountBps: 5001 },
    {
      operationId: opId,
      expectedRevision: 1,
      minQualifyingReferralMinor: -1,
    },
    {
      operationId: opId,
      expectedRevision: 1,
      maxReferralRewardsPerMonth: 0,
    },
    { operationId: opId, expectedRevision: 1, freeBarMaxValueMinor: 50 },
    { operationId: opId, expectedRevision: 1, unknownKnob: true },
  ]) {
    await assert.rejects(
      () => updateGrowthSettings(untouchedPool, badSettings, "operator:1"),
      (err: unknown) =>
        err instanceof AdminError &&
        err.status === 400 &&
        err.code === "INVALID_INPUT",
      JSON.stringify(badSettings),
    );
  }
});
