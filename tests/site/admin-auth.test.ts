import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  readAdminConfig,
  AdminConfigurationError,
  assertSameDatabaseTarget,
  type AdminConfig,
} from "../../src/server/admin/config.ts";
import {
  createAdminAuth,
  AdminAuthError,
  type AuthDependencies,
  type VerifiedIdentity,
} from "../../src/server/auth/service.ts";
import {
  createAdminBoundary,
  cookieNames,
  type AdminLocals,
} from "../../src/server/auth/http.ts";
import { issueCsrf, verifyCsrf } from "../../src/server/auth/csrf.ts";
import { createAttemptLimiter } from "../../src/server/auth/limiter.ts";

const now = 1800000000000;
const config: AdminConfig = {
  enabled: true,
  origin: "https://inventory.example",
  secureCookies: true,
  databaseUrl: "postgres://writer:private@database.example/hive",
  csrfSecret: randomBytes(32).toString("base64"),
  projectId: "hive-test",
  apiKey: "public-test-key",
  serviceAccount: null,
};

function fixture(
  overrides: Partial<VerifiedIdentity> = {},
  clock: () => number = () => now,
) {
  let member = true;
  let active = true;
  let rejected = false;
  let writes = 0;
  const identity: VerifiedIdentity = {
    uid: "test-user",
    aud: "hive-test",
    iss: "https://securetoken.google.com/hive-test",
    email_verified: true,
    auth_time: now / 1000,
    firebase: {
      sign_in_provider: "google.com",
      sign_in_second_factor: "totp",
    },
    ...overrides,
  };
  const deps: AuthDependencies = {
    async verifyIdToken() {
      if (rejected) throw new Error("provider rejected");
      return identity;
    },
    async verifySessionCookie() {
      if (rejected) throw new Error("provider revoked");
      return {
        ...identity,
        iss: `https://session.firebase.google.com/${identity.aud}`,
      };
    },
    async createSessionCookie() {
      writes++;
      return "signed-provider-session";
    },
    async isMember() {
      return member;
    },
    async isSessionActive() {
      return active;
    },
    async saveSession() {
      writes++;
    },
    async revokeSession() {
      active = false;
      writes++;
    },
  };
  return {
    auth: createAdminAuth(config, deps, clock),
    setMember: (value: boolean) => {
      member = value;
    },
    setActive: (value: boolean) => {
      active = value;
    },
    rejectProvider: () => {
      rejected = true;
    },
    writes: () => writes,
    dependencies: deps,
  };
}

test("only the explicit buyer endpoints bypass administrator auth while retaining the default-private boundary", async () => {
  const f = fixture();
  const boundary = createAdminBoundary(config, f.auth);
  for (const [path, method] of [
    ["/api/checkout/access", "POST"],
    ["/api/pickup/context", "GET"],
    ["/api/pickup/availability", "GET"],
    ["/api/pickup/booking", "POST"],
    ["/api/pickup/help", "POST"],
    ["/api/pickup/lookup", "POST"],
    ["/api/pickup/lookup/clear", "POST"],
    ["/orders", "GET"],
  ] as const) {
    const result = await boundary.gate(
      new Request(`${config.origin}${path}`, { method }),
      {},
    );
    assert.equal(result.response, null, path);
  }
  for (const path of [
    "/api/pickup/internal",
    "/api/pickup/context/extra",
    "/api/pickup/lookup/extra",
    "/api/checkout/access/extra",
    "/api/admin/pickup",
  ]) {
    const result = await boundary.gate(
      new Request(`${config.origin}${path}`),
      {},
    );
    assert.equal(result.response?.status, 401, path);
  }
  const nested = await boundary.gate(
    new Request(`${config.origin}/orders/extra`),
    {},
  );
  assert.equal(nested.response?.status, 303);
  assert.equal(f.writes(), 0);
});

test("login rejects first factor, wrong project, unverified email, stale and future auth without writes", async () => {
  for (const override of [
    { firebase: { sign_in_provider: "google.com" } },
    {
      firebase: {
        sign_in_provider: "google.com",
        sign_in_second_factor: "phone",
      },
    },
    { aud: "personal-project" },
    { iss: "https://securetoken.google.com/personal-project" },
    { email_verified: false },
    { auth_time: now / 1000 - 301 },
    { auth_time: now / 1000 + 1 },
  ]) {
    const f = fixture(override);
    await assert.rejects(f.auth.login("id-token"), AdminAuthError);
    assert.equal(f.writes(), 0);
  }
});

test("MFA sessions persist for seven days without silently renewing their expiry", async () => {
  let time = now;
  const f = fixture({}, () => time);
  let providerLifetime = 0;
  let issued = 0;
  let savedExpiry: Date | undefined;
  f.dependencies.createSessionCookie = async (_token, expiresIn) => {
    providerLifetime = expiresIn;
    issued += 1;
    return "signed-provider-session";
  };
  f.dependencies.saveSession = async (_hash, _uid, expiry) => {
    savedExpiry = expiry;
  };
  f.dependencies.isSessionActive = async (_hash, _uid, at) =>
    savedExpiry !== undefined && at.getTime() < savedExpiry.getTime();
  const session = await f.auth.login("id-token");
  assert.equal(providerLifetime, 604800000);
  assert.equal(session.expiresAt.getTime(), now + 604800000);
  assert.equal(savedExpiry?.getTime(), session.expiresAt.getTime());
  time = now + 604800000 - 1;
  assert.equal((await f.auth.authenticate(session.cookie)).uid, session.uid);
  assert.equal(issued, 1);
  assert.equal(savedExpiry?.getTime(), now + 604800000);
  time += 1;
  await assert.rejects(f.auth.authenticate(session.cookie), AdminAuthError);
});

test("current membership, SDK revocation, and local revocation all deny independently after six days", async () => {
  let time = now;
  const f = fixture({}, () => time);
  f.setMember(false);
  await assert.rejects(f.auth.login("id-token"), AdminAuthError);
  assert.equal(f.writes(), 0);
  f.setMember(true);
  const session = await f.auth.login("id-token");
  assert.match(session.actorId, /^fb-[a-f0-9]{64}$/);
  time += 6 * 24 * 60 * 60 * 1000;
  const first = await f.auth.authenticate(session.cookie);
  assert.equal(first.actorId, session.actorId);
  f.setMember(false);
  await assert.rejects(f.auth.authenticate(session.cookie), AdminAuthError);
  f.setMember(true);
  f.setActive(false);
  await assert.rejects(f.auth.authenticate(session.cookie), AdminAuthError);
  f.setActive(true);
  f.rejectProvider();
  await assert.rejects(f.auth.authenticate(session.cookie), AdminAuthError);
});

test("enrollment permits only fresh verified Google members and never creates a session", async () => {
  const f = fixture({ firebase: { sign_in_provider: "google.com" } });
  assert.deepEqual(await f.auth.enrollment("first-factor"), { allowed: true });
  assert.equal(f.writes(), 0);
  f.setMember(false);
  await assert.rejects(f.auth.enrollment("first-factor"), AdminAuthError);
  assert.equal(f.writes(), 0);
  await assert.rejects(
    fixture({ auth_time: now / 1000 - 301 }).auth.enrollment("stale"),
    AdminAuthError,
  );
});

test("logout invalidates the local session without user-wide edits", async () => {
  const f = fixture();
  const session = await f.auth.login("id-token");
  await f.auth.logout(session.cookie);
  await assert.rejects(f.auth.authenticate(session.cookie), AdminAuthError);
  assert.equal(f.writes(), 3);
});

test("disabled startup config needs no credentials, unsafe enabled configuration is rejected", () => {
  assert.equal(readAdminConfig({}).enabled, false);
  assert.throws(
    () => readAdminConfig({ INVENTORY_ENABLED: "true" }),
    AdminConfigurationError,
  );
  assert.throws(
    () => readAdminConfig({ INVENTORY_ENABLED: "yes" }),
    AdminConfigurationError,
  );
});

function enabledEnvironment() {
  return {
    INVENTORY_ENABLED: "true",
    SITE_URL: "https://inventory.example",
    INVENTORY_ORIGIN: "https://inventory.example",
    ADMIN_DATABASE_URL: config.databaseUrl!,
    ADMIN_CSRF_SECRET: randomBytes(32).toString("base64"),
    FIREBASE_PROJECT_ID: config.projectId!,
    FIREBASE_WEB_API_KEY: config.apiKey!,
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
      type: "service_account",
      project_id: "hive-test",
      client_email: "inventory@hive-test.iam.gserviceaccount.com",
      private_key:
        "-----BEGIN PRIVATE KEY-----\noperator-only-test-placeholder",
    }),
  };
}

test("enabled configuration needs at least 32 decoded secret bytes and rejects emulator or wrong project credentials", () => {
  const env = enabledEnvironment();
  assert.equal(readAdminConfig(env).enabled, true);
  assert.throws(
    () =>
      readAdminConfig({
        ...env,
        ADMIN_CSRF_SECRET: randomBytes(24).toString("base64"),
      }),
    AdminConfigurationError,
  );
  assert.throws(
    () =>
      readAdminConfig({
        ...env,
        FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
      }),
    AdminConfigurationError,
  );
  assert.throws(
    () =>
      readAdminConfig({
        ...env,
        FIREBASE_PROJECT_ID: "personal-project",
      }),
    AdminConfigurationError,
  );
});

test("legacy deployed origin setting boots with canonical-only authorization and fixed read redirects", async () => {
  const migrated = readAdminConfig({
    ...enabledEnvironment(),
    SITE_URL: "https://thetruehive.com",
    INVENTORY_ORIGIN: "https://inventory.thetruehive.com",
  });
  assert.equal(migrated.origin, "https://thetruehive.com");
  assert.equal(migrated.secureCookies, true);
  const f = fixture();
  const login = await f.auth.login("id-token");
  const boundary = createAdminBoundary(migrated, f.auth);
  const cookie = `${cookieNames(migrated).session}=${login.cookie}`;
  const locals: AdminLocals = {};
  assert.equal(
    (
      await boundary.gate(
        new Request("https://thetruehive.com/prototypes/", {
          headers: { cookie },
        }),
        locals,
      )
    ).response,
    null,
  );
  assert.equal(locals.admin?.uid, login.uid);
  for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE"]) {
    const legacyLocals: AdminLocals = {};
    const response = (
      await boundary.gate(
        new Request("https://inventory.thetruehive.com/inventory/products", {
          method,
          headers: { cookie },
        }),
        legacyLocals,
      )
    ).response!;
    assert.equal(response.status, ["GET", "HEAD"].includes(method) ? 308 : 404);
    assert.equal(
      response.headers.get("location"),
      ["GET", "HEAD"].includes(method)
        ? "https://thetruehive.com/inventory/products"
        : null,
    );
    assert.equal(legacyLocals.admin, undefined);
  }
  for (const retained of [
    "https://inventory.thetruehive.com/",
    "https://preview.thetruehive.com",
    "https://evil.example",
  ]) {
    assert.throws(
      () =>
        readAdminConfig({
          ...enabledEnvironment(),
          SITE_URL: "https://thetruehive.com",
          INVENTORY_ORIGIN: retained,
        }),
      AdminConfigurationError,
    );
  }
  assert.throws(
    () =>
      readAdminConfig({
        ...enabledEnvironment(),
        SITE_URL: "https://shop.example",
        INVENTORY_ORIGIN: "https://inventory.thetruehive.com",
      }),
    AdminConfigurationError,
  );
});

test("HTTP inventory cookies are loopback-development-only, never a production relaxation", () => {
  const env = {
    ...enabledEnvironment(),
    SITE_URL: "http://127.0.0.1:4321",
    INVENTORY_ORIGIN: "http://127.0.0.1:4321",
  };
  assert.throws(
    () => readAdminConfig({ ...env, NODE_ENV: "production" }),
    AdminConfigurationError,
  );
  const dev = readAdminConfig({ ...env, NODE_ENV: "development" });
  assert.equal(dev.secureCookies, false);
  assert.match(cookieNames(dev).session, /^dev-/);
  assert.throws(
    () =>
      readAdminConfig({
        ...env,
        INVENTORY_ORIGIN: "http://inventory.example",
        NODE_ENV: "development",
      }),
    AdminConfigurationError,
  );
});

test("exact inventory origin rejects replayed cookies and forwarded host spoofing before data access", async () => {
  const f = fixture();
  const boundary = createAdminBoundary(config, f.auth);
  for (const [url, headers] of [
    [
      "https://shop.example/inventory/products",
      { "x-forwarded-host": "inventory.example" },
    ],
    ["https://shop.example/api/admin/products", { host: "inventory.example" }],
    ["https://inventory.example/api/admin/products", { host: "shop.example" }],
  ] as const) {
    const locals = {};
    const result = await boundary.gate(
      new Request(url, {
        headers: {
          ...headers,
          cookie: "__Host-hive-admin=signed-provider-session",
        },
      }),
      locals,
    );
    assert.equal(result.response?.status, 404);
    assert.deepEqual(locals, {});
  }
  const publicShop = await boundary.gate(
    new Request("https://inventory.example/shop"),
    {},
  );
  assert.equal(publicShop.response?.status, 303);
  const root = await boundary.gate(
    new Request("https://inventory.example/"),
    {},
  );
  assert.equal(root.response, null);
  const anonymous = await boundary.gate(
    new Request("https://inventory.example/inventory/products"),
    {},
  );
  assert.equal(
    anonymous.response?.headers.get("location"),
    "/inventory/login?returnTo=%2Finventory%2Fproducts",
  );
  assert.equal(
    (
      await boundary.gate(
        new Request("https://inventory.example/api/admin/products"),
        {},
      )
    ).response?.status,
    401,
  );
});

async function loginShell(boundary: ReturnType<typeof createAdminBoundary>) {
  const locals: { csrfToken?: string } = {};
  const result = await boundary.gate(
    new Request("https://inventory.example/inventory/login"),
    locals,
  );
  assert.ok(locals.csrfToken);
  return {
    csrf: locals.csrfToken,
    cookie: result.cookies.map((value) => value.split(";")[0]).join("; "),
  };
}

test("inventory root and private HEAD requests receive authenticated CSRF shell locals", async () => {
  const f = fixture();
  const login = await f.auth.login("id-token");
  const boundary = createAdminBoundary(config, f.auth);
  for (const path of ["/inventory", "/inventory/products"]) {
    for (const method of ["GET", "HEAD"]) {
      const locals: AdminLocals = {};
      const result = await boundary.gate(
        new Request(`${config.origin}${path}`, {
          method,
          headers: { cookie: `${cookieNames(config).session}=${login.cookie}` },
        }),
        locals,
      );
      assert.equal(result.response, null);
      assert.equal(locals.admin?.uid, login.uid);
      assert(locals.csrfToken);
      assert.equal(result.cookies.length, 1);
    }
  }
});

test("one administrator session unlocks the storefront, studio and raw planning files; revocation applies everywhere", async () => {
  const f = fixture();
  const login = await f.auth.login("id-token");
  const boundary = createAdminBoundary(config, f.auth);
  for (const path of [
    "/",
    "/goods",
    "/cart",
    "/contact",
    "/team-sprint",
    "/prototypes/editor/index.html",
    "/prototypes/next/assets/soap-true-bar.webp",
    "/prototypes/plan.html",
    "/docs/09-local-business-launch-plan.md",
    "/README.md",
  ]) {
    const locals: AdminLocals = {};
    const result = await boundary.gate(
      new Request(`${config.origin}${path}`, {
        headers: { cookie: `${cookieNames(config).session}=${login.cookie}` },
      }),
      locals,
    );
    assert.equal(result.response, null, path);
    assert.equal(locals.admin?.uid, login.uid, path);
  }
  f.setMember(false);
  for (const path of ["/", "/prototypes/plan.html", "/README.md"]) {
    const locals: AdminLocals = {};
    const result = await boundary.gate(
      new Request(`${config.origin}${path}`, {
        headers: { cookie: `${cookieNames(config).session}=${login.cookie}` },
      }),
      locals,
    );
    assert.equal(locals.admin, undefined);
    assert.equal(result.response?.status ?? 200, path === "/" ? 200 : 303);
  }
});

test("anonymous storefront stays public while every private page, source and encoded alias is gated", async () => {
  const boundary = createAdminBoundary(config, fixture().auth);
  for (const path of [
    "/",
    "/goods",
    "/goods/soap",
    "/about",
    "/services",
    "/cart",
    "/cart/",
    "/contact",
    "/api/catalog",
    "/api/health/live",
    "/_image",
  ]) {
    assert.equal(
      (await boundary.gate(new Request(`${config.origin}${path}`), {}))
        .response,
      null,
      path,
    );
  }
  for (const path of [
    "/prototypes/",
    "/team-sprint",
    "/prototypes/editor/",
    "/prototypes/guided-scroll/",
    "/prototypes/pickup/app.mjs",
    "/prototypes/next/assets/soap-true-bar.webp",
    "/prototypes/inventory.html",
    "/prototypes/scripts/documents.mjs",
    "/docs/00-project-brief.md",
    "/README.md",
    "/CHANGELOG.md",
    "/business",
    "/api/health/ready",
  ]) {
    const result = await boundary.gate(
      new Request(`${config.origin}${path}`),
      {},
    );
    assert.equal(
      result.response?.status,
      path.startsWith("/api/") ? 401 : 303,
      path,
    );
    if (!path.startsWith("/api/")) {
      const location = new URL(
        result.response!.headers.get("location")!,
        config.origin,
      );
      assert.equal(location.pathname, "/inventory/login");
      assert.equal(location.searchParams.get("returnTo"), path);
    }
  }
  for (const path of [
    "/%70rototypes/plan.html",
    "/docs%252f00-project-brief.md",
    "//docs/00-project-brief.md",
    "/prototypes%5cplan.html",
  ]) {
    assert.equal(
      (await boundary.gate(new Request(`${config.origin}${path}`), {})).response
        ?.status,
      400,
      path,
    );
  }
});

test("anonymous login HEAD receives the public CSRF shell without a private session", async () => {
  const f = fixture();
  const locals: AdminLocals = {};
  const result = await createAdminBoundary(config, f.auth).gate(
    new Request(`${config.origin}/inventory/login`, { method: "HEAD" }),
    locals,
  );
  assert.equal(result.response, null);
  assert(locals.csrfToken);
  assert.equal(locals.admin, undefined);
  assert.equal(f.writes(), 0);
});

test("returning to sign in reuses an active MFA session without issuing another session", async () => {
  const f = fixture();
  const login = await f.auth.login("id-token");
  const boundary = createAdminBoundary(config, f.auth);
  for (const [returnTo, destination] of [
    ["/inventory/orders?offset=20", "/inventory/orders?offset=20"],
    ["https://untrusted.example/", "/inventory/products"],
  ] as const) {
    const url = new URL("/inventory/login", config.origin);
    url.searchParams.set("returnTo", returnTo);
    const result = await boundary.gate(
      new Request(url, {
        headers: { cookie: `${cookieNames(config).session}=${login.cookie}` },
      }),
      {},
    );
    assert.equal(result.response?.status, 303);
    assert.equal(result.response.headers.get("location"), destination);
    assert.equal(result.response.headers.get("cache-control"), "no-store");
    assert.equal(result.cookies.length, 0);
  }
  assert.equal(f.writes(), 2);
});

test("revoked sessions can still reach sign in but do not gain authenticated locals", async () => {
  for (const revoke of [
    (f: ReturnType<typeof fixture>) => f.setActive(false),
    (f: ReturnType<typeof fixture>) => f.setMember(false),
    (f: ReturnType<typeof fixture>) => f.rejectProvider(),
  ]) {
    const f = fixture();
    const login = await f.auth.login("id-token");
    revoke(f);
    const locals: AdminLocals = {};
    const result = await createAdminBoundary(config, f.auth).gate(
      new Request(`${config.origin}/inventory/login`, {
        headers: { cookie: `${cookieNames(config).session}=${login.cookie}` },
      }),
      locals,
    );
    assert.equal(result.response, null);
    assert.equal(locals.admin, undefined);
    assert.ok(locals.csrfToken);
    assert.equal(f.writes(), 2);
  }
});

function mutation(
  path: string,
  cookie: string,
  csrf: string,
  origin = config.origin,
) {
  return new Request(`${config.origin}/api/admin/${path}`, {
    method: "POST",
    headers: {
      cookie,
      origin,
      "x-csrf-token": csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify({ idToken: "id-token" }),
  });
}

test("signed preauth CSRF and exact Origin reject forgeries and sibling domain without mutations", async () => {
  const f = fixture();
  const boundary = createAdminBoundary(config, f.auth);
  const shell = await loginShell(boundary);
  const other = await loginShell(boundary);
  for (const request of [
    mutation("session", shell.cookie, shell.csrf, "https://shop.example"),
    mutation("session", shell.cookie, "unsigned-token"),
    mutation("session", other.cookie, shell.csrf),
    mutation("enrollment", shell.cookie, shell.csrf, "null"),
  ]) {
    assert.equal(
      (
        await boundary.endpoint(
          request,
          request.url.endsWith("enrollment") ? "enrollment" : "session",
        )
      ).status,
      403,
    );
    assert.equal(f.writes(), 0);
  }
});

test("session cookie is host-only, secure and HttpOnly; CSRF rotates and binds to session; logout revokes before clearing", async () => {
  const f = fixture();
  const boundary = createAdminBoundary(config, f.auth);
  const shell = await loginShell(boundary);
  const response = await boundary.endpoint(
    mutation("session", shell.cookie, shell.csrf),
    "session",
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { redirect: "/inventory/products" });
  const cookies = response.headers.getSetCookie();
  const sessionCookie = cookies.find((value) =>
    value.startsWith(`${cookieNames(config).session}=`),
  );
  assert.ok(sessionCookie);
  assert.match(sessionCookie, /; Secure/);
  assert.match(sessionCookie, /; HttpOnly/);
  assert.match(sessionCookie, /; SameSite=Strict/);
  assert.match(sessionCookie, /; Max-Age=604800(?:;|$)/);
  assert.doesNotMatch(sessionCookie, /Domain=/i);
  const cookie = cookies.map((value) => value.split(";")[0]).join("; ");
  const locals: AdminLocals = {};
  const result = await boundary.gate(
    new Request("https://inventory.example/inventory/products", {
      headers: { cookie },
    }),
    locals,
  );
  assert.equal(result.response, null);
  assert.ok(locals.admin);
  assert.ok(locals.csrfToken);
  const currentCookie = [
    sessionCookie.split(";")[0],
    ...result.cookies.map((value) => value.split(";")[0]),
  ].join("; ");
  assert.equal(
    (
      await boundary.endpoint(
        mutation("logout", currentCookie, shell.csrf),
        "logout",
      )
    ).status,
    403,
  );
  const logout = await boundary.endpoint(
    mutation("logout", currentCookie, locals.csrfToken),
    "logout",
  );
  assert.equal(logout.status, 200);
  assert.ok(
    logout.headers.getSetCookie().every((value) => value.includes("Max-Age=0")),
  );
  await assert.rejects(
    f.auth.authenticate("signed-provider-session"),
    AdminAuthError,
  );
});

test("all private mutation methods require signed session CSRF before continuation", async () => {
  const f = fixture();
  await f.auth.login("id-token");
  const boundary = createAdminBoundary(config, f.auth);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const locals = {};
    const result = await boundary.gate(
      new Request("https://inventory.example/api/admin/products", {
        method,
        headers: {
          cookie: "__Host-hive-admin=signed-provider-session",
          origin: config.origin,
        },
      }),
      locals,
    );
    assert.equal(result.response?.status, 403);
    assert.deepEqual(locals, {});
  }
});

test("disabled boundary never needs auth or persistence and does not expose login", async () => {
  const boundary = createAdminBoundary(
    { ...config, enabled: false },
    fixture().auth,
  );
  assert.equal(
    (
      await boundary.gate(
        new Request("https://inventory.example/inventory/login"),
        {},
      )
    ).response?.status,
    503,
  );
  assert.equal(
    (await boundary.endpoint(mutation("session", "", ""), "session")).status,
    503,
  );
});

test("shared-service liveness remains available on the inventory host without opening private routes", async () => {
  for (const enabled of [false, true]) {
    const f = fixture();
    const boundary = createAdminBoundary({ ...config, enabled }, f.auth);
    for (const method of ["GET", "HEAD"]) {
      const locals: AdminLocals = {};
      const result = await boundary.gate(
        new Request(`${config.origin}/api/health/live`, {
          method,
          headers: { cookie: "__Host-hive-admin=not-an-admin-session" },
        }),
        locals,
      );
      assert.equal(result.response, null);
      assert.deepEqual(result.cookies, []);
      assert.deepEqual(locals, {});
    }
    for (const [path, method, status] of [
      ["/api/health/live", "POST", null],
      ["/api/health/ready", "GET", enabled ? 401 : 503],
      ["/api/admin/products", "GET", enabled ? 401 : 503],
    ] as const) {
      const result = await boundary.gate(
        new Request(`${config.origin}${path}`, { method }),
        {},
      );
      assert.equal(
        result.response?.status ?? null,
        status,
        `${enabled} ${method} ${path}`,
      );
    }
    assert.equal(f.writes(), 0);
  }
});

test("configured administrator origin is the public site origin, never a sibling cookie scope", () => {
  const env = enabledEnvironment();
  assert.equal(
    readAdminConfig({
      ...env,
      SITE_URL: "https://thetruehive.com",
      INVENTORY_ORIGIN: undefined,
    }).origin,
    "https://thetruehive.com",
  );
  assert.throws(
    () =>
      readAdminConfig({
        ...env,
        SITE_URL: "https://thetruehive.com",
        INVENTORY_ORIGIN: "https://preview.thetruehive.com",
      }),
    AdminConfigurationError,
  );
});

test("legacy inventory and preview hosts redirect only safe reads to the canonical app without trusting forwarded hosts", async () => {
  const boundary = createAdminBoundary(
    { ...config, origin: "https://thetruehive.com" },
    fixture().auth,
  );
  for (const [source, target] of [
    ["https://inventory.thetruehive.com/", "/inventory/products"],
    ["https://inventory.thetruehive.com/inventory/orders", "/inventory/orders"],
    ["https://preview.thetruehive.com/", "/prototypes/"],
    [
      "https://preview.thetruehive.com/prototypes/plan.html?doc=business",
      "/prototypes/plan.html?doc=business",
    ],
  ]) {
    const result = await boundary.gate(new Request(source!), {});
    assert.equal(result.response?.status, 308);
    assert.equal(
      result.response?.headers.get("location"),
      `https://thetruehive.com${target}`,
    );
    assert.deepEqual(result.cookies, []);
  }
  for (const request of [
    new Request("https://inventory.thetruehive.com/api/admin/logout", {
      method: "POST",
    }),
    new Request("https://preview.thetruehive.com/%70rototypes/plan.html"),
    new Request("https://preview.thetruehive.com/", {
      headers: { host: "evil.example" },
    }),
    new Request("https://evil.example/", {
      headers: { "x-forwarded-host": "preview.thetruehive.com" },
    }),
  ]) {
    assert.equal((await boundary.gate(request, {})).response?.status, 404);
  }
});

test("successful login honors only validated same-origin private return paths", async () => {
  for (const [returnTo, expected] of [
    [
      "/prototypes/plan.html?doc=business",
      "/prototypes/plan.html?doc=business",
    ],
    ["/docs/00-project-brief.md", "/docs/00-project-brief.md"],
    ["/inventory/orders", "/inventory/orders"],
    ["https://evil.example/inventory/orders", "/inventory/products"],
    ["//evil.example/inventory/orders", "/inventory/products"],
    ["/\\evil.example/inventory/orders", "/inventory/products"],
    ["/%2f%2fevil.example", "/inventory/products"],
    ["/inventory/../about", "/inventory/products"],
    ["/inventory/orders/.", "/inventory/products"],
    ["/inventory/orders/./", "/inventory/products"],
    ["/inventory/orders//", "/inventory/products"],
    ["/inventory/%252e%252e/about", "/inventory/products"],
    ["/api/admin/logout", "/inventory/products"],
    ["/api", "/inventory/products"],
    ["/api?next=/inventory/orders", "/inventory/products"],
    ["/inventory/login", "/inventory/products"],
    ["/goods", "/inventory/products"],
    ["/inventory/orders%0d%0aLocation:evil", "/inventory/products"],
  ]) {
    const boundary = createAdminBoundary(config, fixture().auth);
    const shell = await loginShell(boundary);
    const base = mutation("session", shell.cookie, shell.csrf);
    const request = new Request(
      `${base.url}?${new URLSearchParams({ returnTo: returnTo! })}`,
      base,
    );
    const response = await boundary.endpoint(request, "session");
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { redirect: expected }, returnTo);
  }
});

test("CSRF expiry and session binding reject a correctly signed token from a different session", () => {
  const signed = issueCsrf(config.csrfSecret!, "first-session", now);
  const request = mutation("logout", "", signed.token);
  assert.throws(
    () =>
      verifyCsrf(
        request,
        config.origin,
        config.csrfSecret!,
        "second-session",
        signed.nonce,
        now,
      ),
    AdminAuthError,
  );
  assert.throws(
    () =>
      verifyCsrf(
        request,
        config.origin,
        config.csrfSecret!,
        "first-session",
        signed.nonce,
        now + 3600001,
      ),
    AdminAuthError,
  );
});

test("logout failure keeps cookies intact instead of claiming local revocation", async () => {
  const f = fixture();
  const login = await f.auth.login("id-token");
  f.dependencies.revokeSession = async () => {
    throw new Error("database unavailable");
  };
  const boundary = createAdminBoundary(config, f.auth);
  const signed = issueCsrf(config.csrfSecret!, login.cookie);
  const names = cookieNames(config);
  const cookie = `${names.session}=${login.cookie}; ${names.csrf}=${signed.nonce}`;
  const response = await boundary.endpoint(
    mutation("logout", cookie, signed.token),
    "logout",
  );
  assert.equal(response.status, 503);
  assert.equal(response.headers.getSetCookie().length, 0);
  assert.equal(f.writes(), 2);
  assert.equal((await f.auth.authenticate(login.cookie)).uid, login.uid);
  assert.doesNotMatch(await response.text(), /database unavailable/);
});

test("unauthenticated quota remains bounded even when attackers rotate proxy headers", async () => {
  let time = now;
  const f = fixture();
  const boundary = createAdminBoundary(
    config,
    f.auth,
    createAttemptLimiter(2, 60000, () => time),
  );
  const shell = await loginShell(boundary);
  const request = mutation(
    "enrollment",
    shell.cookie,
    shell.csrf,
    "https://wrong.example",
  );
  request.headers.set("x-forwarded-for", "198.51.100.1");
  assert.equal((await boundary.endpoint(request, "enrollment")).status, 403);
  const rotated = mutation("enrollment", shell.cookie, shell.csrf);
  rotated.headers.set("x-forwarded-for", "198.51.100.2");
  assert.equal((await boundary.endpoint(rotated, "enrollment")).status, 429);
  assert.equal(f.writes(), 0);
  time += 60000;
  assert.equal(
    (
      await boundary.endpoint(
        mutation("enrollment", shell.cookie, shell.csrf),
        "enrollment",
      )
    ).status,
    200,
  );
});

test("database authority matches credentials-independent Neon pooler aliases, default ports and encoded database names", () => {
  assert.doesNotThrow(() =>
    assertSameDatabaseTarget(
      "postgres://public_reader@EP-STAGING-pooler.us-east-2.aws.neon.tech/hive%2Dstaging?sslmode=require",
      "postgresql://private_writer@ep-staging.us-east-2.aws.neon.tech:5432/hive-staging?sslmode=verify-full",
    ),
  );
  assert.doesNotThrow(() =>
    assertSameDatabaseTarget(
      "postgres://reader@127.0.0.1/hive?sslmode=disable",
      "postgres://writer@127.0.0.1:5432/hive",
      "disable",
    ),
  );
});

test("database authority rejects other branches, ports, databases, arbitrary pooler aliases and schema overrides safely", () => {
  const publicUrl =
    "postgres://reader@ep-staging-pooler.us-east-2.aws.neon.tech/hive-staging";
  for (const adminUrl of [
    "postgres://writer@ep-operational.us-east-2.aws.neon.tech/hive-staging",
    "postgres://writer@ep-staging.us-west-2.aws.neon.tech/hive-staging",
    "postgres://writer@ep-staging.us-east-2.aws.neon.tech:6432/hive-staging",
    "postgres://writer@ep-staging.us-east-2.aws.neon.tech/operational",
    "postgres://writer@ep-staging.us-east-2.aws.neon.tech/Hive-staging",
    "postgres://writer@ep-staging.us-east-2.aws.neon.tech/hive-staging?schema=private",
    "postgres://writer@ep-staging.us-east-2.aws.neon.tech/hive-staging?options=-c%20search_path%3Dprivate",
    "postgres://writer@ep-staging.us-east-2.aws.neon.tech/hive-staging#private",
  ]) {
    assert.throws(
      () => assertSameDatabaseTarget(publicUrl, adminUrl),
      (error: unknown) =>
        error instanceof AdminConfigurationError &&
        !error.message.includes("postgres") &&
        !error.message.includes("ep-staging"),
    );
  }
  for (const [reader, writer] of [
    ["db-pooler.example", "db.example"],
    ["ep-staging-pooler.neon.tech.example", "ep-staging.neon.tech.example"],
    ["ep-staging.region-pooler.neon.tech", "ep-staging.region.neon.tech"],
  ]) {
    assert.throws(
      () =>
        assertSameDatabaseTarget(
          `postgres://reader@${reader}/hive`,
          `postgres://writer@${writer}/hive`,
        ),
      AdminConfigurationError,
    );
  }
});

test("enabled database catalog cannot drift from the private writer, while showcase staging and disabled mode remain offline", () => {
  const env = enabledEnvironment();
  assert.throws(
    () =>
      readAdminConfig({
        ...env,
        CATALOG_SOURCE: "database",
        DATABASE_URL: "postgres://reader@other-database.example/hive",
      }),
    AdminConfigurationError,
  );
  assert.throws(
    () =>
      readAdminConfig({
        ...env,
        CATALOG_SOURCE: "database",
      }),
    AdminConfigurationError,
  );
  assert.doesNotThrow(() =>
    readAdminConfig({
      ...env,
      CATALOG_SOURCE: "database",
      DATABASE_URL: "postgres://reader@database.example:5432/hive",
    }),
  );
  assert.doesNotThrow(() =>
    readAdminConfig({
      ...env,
      CATALOG_SOURCE: "showcase",
      DATABASE_URL: "postgres://reader@other-database.example/hive",
    }),
  );
  assert.equal(
    readAdminConfig({
      INVENTORY_ENABLED: "false",
      CATALOG_SOURCE: "database",
      DATABASE_URL: "not-configured",
      ADMIN_DATABASE_URL: "not-configured",
    }).enabled,
    false,
  );
});

test("stripe-test activation cannot skip enabled inventory authentication or database-mode startup", () => {
  assert.throws(
    () =>
      readAdminConfig({
        INVENTORY_ENABLED: "false",
        CHECKOUT_MODE: "stripe-test",
        CATALOG_SOURCE: "database",
      }),
    AdminConfigurationError,
  );
  const env = { ...enabledEnvironment(), CHECKOUT_MODE: "stripe-test" };
  assert.throws(
    () => readAdminConfig({ ...env, CATALOG_SOURCE: "showcase" }),
    AdminConfigurationError,
  );
  assert.doesNotThrow(() =>
    readAdminConfig({
      ...env,
      CATALOG_SOURCE: "database",
      DATABASE_URL: "postgres://reader@database.example/hive",
    }),
  );
});

test("wrong-host encoded and noncanonical private prefixes never continue to Astro routing", async () => {
  const f = fixture();
  let verifications = 0;
  const verify = f.dependencies.verifySessionCookie;
  f.dependencies.verifySessionCookie = async (cookie) => {
    verifications++;
    return verify(cookie);
  };
  const boundary = createAdminBoundary(config, f.auth);
  for (const path of [
    "/%69nventory/products",
    "/%2569nventory/products",
    "/inventory//products",
    "//inventory/products",
    "/%61pi/admin/products",
    "/api/%61dmin/products",
    "/api//admin/products",
    "/api%2Fadmin/products",
    "/shop/%252e%252e/inventory/products",
  ]) {
    const locals: AdminLocals = {};
    const result = await boundary.gate(
      new Request(`https://shop.example${path}`, {
        headers: {
          cookie: "__Host-hive-admin=signed-provider-session",
          "x-forwarded-host": "inventory.example",
        },
      }),
      locals,
    );
    assert.equal(result.response?.status, 404, path);
    assert.deepEqual(locals, {});
  }
  assert.equal(verifications, 0);
  assert.equal(f.writes(), 0);
});

test("noncanonical inventory login and auth endpoint aliases are rejected rather than exempted", async () => {
  const f = fixture();
  const boundary = createAdminBoundary(config, f.auth);
  for (const [path, method] of [
    ["/%69nventory/login", "GET"],
    ["/api/%61dmin/session", "POST"],
    ["/api//admin/enrollment", "POST"],
  ] as const) {
    const locals: AdminLocals = {};
    const result = await boundary.gate(
      new Request(`${config.origin}${path}`, {
        method,
        headers: { origin: config.origin },
      }),
      locals,
    );
    assert.equal(result.response?.status, 400, path);
    assert.deepEqual(locals, {});
    assert.equal(result.cookies.length, 0);
  }
  assert.equal(f.writes(), 0);
});
