import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { createRequestFromNodeRequest } from "astro/app/node";
import { parse } from "yaml";
import astroConfig from "../../astro.config.mjs";
import { readAdminConfig } from "../../src/server/admin/config.ts";
import { isInventoryRequest } from "../../src/server/auth/http.ts";
import { normalizeAppHostingRequestHost } from "../../src/server/apphosting.ts";
import { readOrderLookupEnabled } from "../../src/server/config.ts";
import { readTrustedProxyHops } from "../../src/server/pickup/lookup.ts";
import {
  assertPublicFiles,
  assertCheckedDeployment,
} from "../../scripts/site-artifact-policy.mjs";

test("App Hosting launches the server with a single executable command", () => {
  const { scripts } = parse(
    readFileSync(new URL("../../apphosting.yaml", import.meta.url), "utf8"),
  );
  assert.doesNotMatch(scripts.runCommand, /[&|;]/);
});

test("the production Blueprint enables order lookup without trusting an unverified proxy chain", () => {
  const blueprint = parse(
    readFileSync(new URL("../../render.yaml", import.meta.url), "utf8"),
  );
  const environment = Object.fromEntries(
    blueprint.services[0].envVars.map(
      ({ key, value }: { key: string; value: string }) => [key, value],
    ),
  );
  assert.equal(readOrderLookupEnabled(environment), true);
  assert.equal(readTrustedProxyHops(environment), 0);
});

test("the configured App Hosting proxy preserves the exact canonical origin without trusting other upstreams or changing Origin", () => {
  const origin = "https://true-hive-uat--test-project.us-central1.hosted.app";
  const host = new URL(origin).host;
  const upstreamHost = "true-hive-uat-123456.us-central1.run.app";
  const settings = readAdminConfig({ SITE_URL: origin });
  const environment = {
    HIVE_HOSTING_ENV: "uat",
    APP_HOSTING_UPSTREAM_HOST: upstreamHost,
  };
  const headers = {
    host: upstreamHost,
    "x-forwarded-host": host,
    "x-forwarded-proto": "https",
    origin: "https://other.example",
  };
  const request = new Request(`${origin}/inventory/products`, { headers });
  normalizeAppHostingRequestHost(request, origin, environment);
  assert.equal(isInventoryRequest(request, settings), true);
  assert.equal(request.headers.get("origin"), headers.origin);

  for (const [url, changedHeaders, env] of [
    [origin, { host: "other-123456.us-central1.run.app" }, environment],
    [origin, { "x-forwarded-host": `${host}, other.example` }, environment],
    [origin, { "x-forwarded-proto": "http" }, environment],
    ["https://other.example", {}, environment],
    [origin, {}, { APP_HOSTING_UPSTREAM_HOST: upstreamHost }],
  ] as const) {
    const invalid = new Request(`${url}/inventory/products`, {
      headers: { ...headers, ...changedHeaders },
    });
    normalizeAppHostingRequestHost(invalid, origin, env);
    assert.equal(isInventoryRequest(invalid, settings), false);
  }
});

test("App Hosting preflight requires an explicit matching origin and blocks live payments in UAT", () => {
  const check = (phase: string, environment: NodeJS.ProcessEnv) =>
    spawnSync(
      process.execPath,
      [
        fileURLToPath(
          new URL("../../scripts/check-apphosting-env.mjs", import.meta.url),
        ),
        phase,
      ],
      { env: environment, encoding: "utf8" },
    );
  const uat = {
    HIVE_HOSTING_ENV: "uat",
    SITE_URL: "https://uat.thetruehive.com",
    CATALOG_SOURCE: "database",
    APP_HOSTING_UPSTREAM_HOST: "true-hive-uat-123456.us-central1.run.app",
  };
  assert.equal(check("build", uat).status, 0);
  const runtime = { ...uat, UAT_TESTER_GATE: "f".repeat(64) };
  for (const invalid of ["", "not-a-fixture-code"]) {
    const result = check("runtime", {
      ...uat,
      CATALOG_SOURCE: "showcase",
      UAT_TESTER_GATE: invalid,
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /UAT_TESTER_GATE/);
    if (invalid) assert.ok(!result.stderr.includes(invalid));
  }
  assert.equal(
    check("runtime", {
      ...runtime,
      CATALOG_SOURCE: "showcase",
      CHECKOUT_MODE: "disabled",
    }).status,
    0,
  );
  const photoRuntime = {
    ...runtime,
    DATABASE_URL: "postgresql://uat.example/fixture",
    PRODUCT_IMAGES_ENABLED: "true",
    PRODUCT_IMAGES_AUTH: "uat-runtime",
    PRODUCT_IMAGES_PROJECT_ID: "the-true-hive-uat",
    PRODUCT_IMAGES_BUCKET: "the-true-hive-uat-product-photos",
  };
  assert.equal(check("runtime", photoRuntime).status, 0);
  assert.match(
    check("runtime", {
      ...photoRuntime,
      PRODUCT_IMAGES_BUCKET: "production-product-photos",
    }).stderr,
    /Product image storage configuration is invalid/,
  );
  assert.match(
    check("runtime", { ...runtime, APP_HOSTING_UPSTREAM_HOST: "*.run.app" })
      .stderr,
    /APP_HOSTING_UPSTREAM_HOST/,
  );
  assert.match(check("build", { ...uat, SITE_URL: "" }).stderr, /SITE_URL/);
  assert.match(
    check("build", { ...uat, SITE_URL: "https://thetruehive.com" }).stderr,
    /UAT.*origin/,
  );
  assert.match(
    check("runtime", { ...runtime, CHECKOUT_MODE: "stripe-live" }).stderr,
    /UAT.*checkout/i,
  );
  assert.match(
    check("runtime", {
      ...runtime,
      FIREBASE_PROJECT_ID: "the-true-hive",
    }).stderr,
    /UAT.*Firebase/,
  );
  assert.match(
    check("runtime", {
      ...runtime,
      CHECKOUT_RECONCILE_INTERVAL_SECONDS: "300",
    }).stderr,
    /reconcil/i,
  );
  assert.match(
    check("runtime", {
      ...runtime,
      DATABASE_URL: "postgresql://uat.example/fixture",
      DATABASE_TLS: "disable",
    }).stderr,
    /verify TLS/,
  );
  assert.equal(
    check("build", {
      ...uat,
      HIVE_HOSTING_ENV: "production",
      SITE_URL: "https://thetruehive.com",
    }).status,
    0,
  );
  assert.match(
    check("runtime", {
      ...uat,
      HIVE_HOSTING_ENV: "production",
      SITE_URL: "https://thetruehive.com",
    }).stderr,
    /DATABASE_URL/,
  );
});

test("the built adapter preserves exact local app origins instead of substituting an untrusted-host fallback", () => {
  const allowedDomains = astroConfig.security?.allowedDomains;
  assert(allowedDomains);
  for (const port of [4321, 4325, 4326]) {
    const incoming = new IncomingMessage(new Socket());
    incoming.url = "/";
    incoming.method = "GET";
    incoming.headers.host = `127.0.0.1:${port}`;
    const request = createRequestFromNodeRequest(incoming, {
      allowedDomains,
      port,
    });
    const settings = readAdminConfig({ SITE_URL: `http://127.0.0.1:${port}` });
    assert.equal(request.url, `${settings.origin}/`);
    assert.equal(isInventoryRequest(request, settings), true);
    incoming.destroy();
  }
});

test("public output cannot contain planning, server source, environment files or database connection code", () => {
  assert.doesNotThrow(() =>
    assertPublicFiles([
      { path: "_astro/site.css", contents: "body{color:green}" },
    ]),
  );
  for (const file of [
    { path: "docs/business.md", contents: "# Private plan" },
    { path: "prototypes/market.html", contents: "Design review" },
    { path: "server/entry.mjs", contents: "Server code" },
    { path: ".env", contents: "A credential" },
    { path: ".neon/context.json", contents: "Private project context" },
    { path: ".mcp.json", contents: "Private project MCP configuration" },
    { path: "_astro/page.js", contents: 'const url="postgresql://private";' },
    { path: "_astro/db.js", contents: "SELECT * FROM inventory_movements" },
  ])
    assert.throws(
      () => assertPublicFiles([file]),
      /public|private|server|database|artifact/i,
    );
});

test("inventory browser configuration does not permit server identity or payment code in public assets", () => {
  assert.doesNotThrow(() =>
    assertPublicFiles([
      {
        path: "_astro/login.js",
        contents: 'import { getAuth } from "firebase/auth";',
      },
    ]),
  );
  for (const contents of [
    "FIREBASE_SERVICE_ACCOUNT_JSON",
    "ADMIN_CSRF_SECRET",
    "STRIPE_SECRET_KEY",
    "STRIPE_WEBHOOK_SECRET",
    "PRODUCT_IMAGES_SERVICE_ACCOUNT_JSON",
    'import { Storage } from "@google-cloud/storage";',
    'import { getAuth } from "firebase-admin/auth";',
    "SELECT uid FROM admin_memberships",
  ]) {
    assert.throws(
      () => assertPublicFiles([{ path: "_astro/leak.js", contents }]),
      /private|server|artifact/i,
    );
  }
});

test("native app deployment must wait for CI on main rather than deploying unchecked commits", () => {
  const service = {
    type: "web",
    runtime: "node",
    plan: "0.5c-512mb",
    region: "oregon",
    branch: "main",
    autoDeployTrigger: "checksPass",
    startCommand: "npm run start",
    healthCheckPath: "/api/health/live",
  };
  const scripts = {
    start: "node --env-file-if-exists=.env scripts/start-site.mjs",
    preview:
      "npm run build:pages && python3 -m http.server 4173 --bind 127.0.0.1 --directory dist",
  };
  assert.doesNotThrow(() =>
    assertCheckedDeployment({ services: [service] }, scripts),
  );
  for (const change of [
    { runtime: "docker" },
    { branch: "feature" },
    { autoDeployTrigger: "commit" },
  ])
    assert.throws(
      () =>
        assertCheckedDeployment(
          { services: [{ ...service, ...change }] },
          scripts,
        ),
      /deployment|CI|native|main/i,
    );
});

test("deployment cannot bypass startup preflight or continually probe the database", () => {
  const service = {
    type: "web",
    runtime: "node",
    plan: "0.5c-512mb",
    region: "oregon",
    branch: "main",
    autoDeployTrigger: "checksPass",
    startCommand: "npm run start",
    healthCheckPath: "/api/health/live",
  };
  const scripts = {
    start: "node --env-file-if-exists=.env scripts/start-site.mjs",
    preview:
      "npm run build:pages && python3 -m http.server 4173 --bind 127.0.0.1 --directory dist",
  };
  for (const change of [
    { startCommand: "node dist-site/server/entry.mjs" },
    { healthCheckPath: "/api/health/ready" },
  ]) {
    assert.throws(
      () =>
        assertCheckedDeployment(
          { services: [{ ...service, ...change }] },
          scripts,
        ),
      /startup|preflight|liveness/i,
    );
  }
  assert.throws(
    () =>
      assertCheckedDeployment(
        { services: [service] },
        { start: "node dist-site/server/entry.mjs" },
      ),
    /startup|preflight/i,
  );
  for (const configuration of [
    { services: [{ ...service, plan: "1c-2gb" }] },
    { services: [service, service] },
    { services: [service], databases: [{ name: "unapproved-paid-database" }] },
  ]) {
    assert.throws(
      () => assertCheckedDeployment(configuration, scripts),
      /approved|service|database|plan/i,
    );
  }
});

test("local preview must serve the curated artifact, not private repository files", () => {
  const service = {
    type: "web",
    runtime: "node",
    plan: "0.5c-512mb",
    region: "oregon",
    branch: "main",
    autoDeployTrigger: "checksPass",
    startCommand: "npm run start",
    healthCheckPath: "/api/health/live",
  };
  const scripts = {
    start: "node --env-file-if-exists=.env scripts/start-site.mjs",
    preview:
      "npm run build:pages && python3 -m http.server 4173 --bind 127.0.0.1 --directory dist",
  };
  assert.doesNotThrow(() =>
    assertCheckedDeployment({ services: [service] }, scripts),
  );
  for (const directory of [".", "src", "prototypes"]) {
    assert.throws(
      () =>
        assertCheckedDeployment(
          { services: [service] },
          {
            ...scripts,
            preview: `python3 -m http.server 4173 --bind 127.0.0.1 --directory ${directory}`,
          },
        ),
      /preview|curated|private/i,
    );
  }
});
