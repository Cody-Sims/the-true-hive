import assert from "node:assert/strict";
import test from "node:test";
import { gateUatRequest, uatOrigin } from "../../src/server/uat-access.ts";
import {
  createAdminBoundary,
  type AdminAuth,
} from "../../src/server/auth/http.ts";
import { AdminAuthError } from "../../src/server/auth/service.ts";

const code = "c".repeat(64);
const now = 1800000000;
const uat = { HIVE_HOSTING_ENV: "uat", UAT_TESTER_GATE: code };

function request(path: string, init?: RequestInit, origin = uatOrigin) {
  const headers = new Headers(init?.headers);
  headers.set("host", new URL(origin).host);
  return new Request(new URL(path, origin), { ...init, headers });
}

function login(body: string, origin = uatOrigin) {
  return request("/uat-access", {
    method: "POST",
    headers: {
      origin,
      "content-type": "application/x-www-form-urlencoded",
    },
    body,
  });
}

test("the UAT gate denies storefront, data, and alias access while preserving exact machine routes", async () => {
  for (const [path, status] of [
    ["/", 303],
    ["/goods", 303],
    ["/api/catalog", 401],
    ["/media/products/fixture", 401],
  ] as const) {
    const response = await gateUatRequest(request(path), uat);
    assert.equal(response?.status, status, path);
    if (status === 303)
      assert.equal(response?.headers.get("location"), "/uat-access");
    assert.equal(
      (await gateUatRequest(request(path), { HIVE_HOSTING_ENV: "uat" }))
        ?.status,
      503,
      path,
    );
  }
  assert.match(
    (await (await gateUatRequest(request("/uat-access"), uat))?.text()) ?? "",
    /method="post" action="\/uat-access"/,
  );
  assert.match(
    (await (await gateUatRequest(request("/uat-access"), uat))?.text()) ?? "",
    /href="\/inventory\/login">Sign in as an administrator/,
  );
  const alias = "https://uat.example.invalid";
  assert.equal(
    (await gateUatRequest(request("/", {}, alias), uat))?.status,
    404,
  );
  assert.equal(
    (await gateUatRequest(request("/sitemap.xml"), uat))?.status,
    404,
  );
  assert.equal(await gateUatRequest(request("/robots.txt"), uat), null);
  assert.equal(await gateUatRequest(request("/api/health/live"), uat), null);
  assert.equal(
    (await gateUatRequest(request("/api/health/live", { method: "POST" }), uat))
      ?.status,
    401,
  );
  const webhook = { ...uat, CHECKOUT_MODE: "stripe-test" };
  assert.equal(
    await gateUatRequest(
      request("/api/webhooks/stripe", { method: "POST" }),
      webhook,
    ),
    null,
  );
  assert.equal(
    (await gateUatRequest(request("/api/webhooks/stripe"), webhook))?.status,
    401,
  );
  assert.equal(
    (
      await gateUatRequest(
        request("/api/webhooks/stripe", { method: "POST" }),
        uat,
      )
    )?.status,
    401,
  );
  assert.equal(
    await gateUatRequest(request("/", {}, "https://thetruehive.com"), {}),
    null,
  );
});

test("the canonical UAT entry exposes only the existing administrator sign-in bootstrap", async () => {
  for (const [path, method] of [
    ["/inventory/login", "GET"],
    ["/inventory/login", "HEAD"],
    ["/api/admin/session", "POST"],
    ["/api/admin/enrollment", "POST"],
  ] as const) {
    assert.equal(await gateUatRequest(request(path, { method }), uat), null);
    assert.equal(
      (
        await gateUatRequest(
          request(path, { method }, "https://other.example.invalid"),
          uat,
        )
      )?.status,
      404,
    );
  }
  for (const [path, method, status] of [
    ["/inventory/products", "GET", 303],
    ["/api/admin/session", "GET", 401],
    ["/api/admin/logout", "POST", 401],
    ["/api/admin/products", "POST", 401],
  ] as const) {
    assert.equal(
      (await gateUatRequest(request(path, { method }), uat))?.status,
      status,
      path,
    );
  }
});

test("verified administrator sessions admit UAT without granting tester sessions inventory access", async () => {
  const identity = { uid: "uat-admin-fixture", actorId: "uat-actor-fixture" };
  const boundary = createAdminBoundary(
    {
      origin: uatOrigin,
      enabled: true,
      secureCookies: true,
      csrfSecret: "z".repeat(32),
      databaseUrl: null,
      projectId: "the-true-hive-uat",
      apiKey: null,
      serviceAccount: null,
    },
    {
      login: async () => assert.fail("test only validates existing sessions"),
      enrollment: async () => assert.fail("test does not enroll operators"),
      logout: async () => assert.fail("test does not revoke sessions"),
      authenticate: async (session: string) => {
        if (session !== "verified-fixture") throw new AdminAuthError();
        return identity;
      },
    } satisfies AdminAuth,
  );
  const admin = request("/goods", {
    headers: { cookie: "__Host-hive-admin=verified-fixture" },
  });
  assert.equal(
    await gateUatRequest(admin, uat, now, () =>
      boundary.hasAuthenticatedSession(admin),
    ),
    null,
  );
  const rejected = request("/goods", {
    headers: { cookie: "__Host-hive-admin=revoked-fixture" },
  });
  assert.equal(
    (
      await gateUatRequest(rejected, uat, now, () =>
        boundary.hasAuthenticatedSession(rejected),
      )
    )?.status,
    303,
  );
  const testerResponse = await gateUatRequest(login(`code=${code}`), uat, now);
  const tester = request("/inventory/products", {
    headers: {
      cookie: testerResponse!.headers.get("set-cookie")!.split(";", 1)[0]!,
    },
  });
  assert.equal(
    await gateUatRequest(tester, uat, now, () =>
      assert.fail("tester access must not depend on administrator auth"),
    ),
    null,
  );
  const result = await boundary.gate(tester, {});
  assert.equal(result.response?.status, 303);
  assert.match(
    result.response?.headers.get("location") ?? "",
    /^\/inventory\/login\?/,
  );
});

test("tester sign-in rejects wrong-origin, malformed, oversized and incorrect requests", async () => {
  for (const [incoming, status] of [
    [login(`code=${code}`, "https://other.example.invalid"), 403],
    [login(`code=${code}&code=${code}`), 401],
    [login(`code=${"a".repeat(64)}`), 401],
    [login(`code=${"a".repeat(300)}`), 413],
  ] as const) {
    const response = await gateUatRequest(incoming, uat, now);
    assert.equal(response?.status, status);
    assert.equal(response?.headers.get("set-cookie"), null);
    assert.doesNotMatch((await response?.text()) ?? "", new RegExp(code));
  }
});

test("a tester cookie admits only UAT access and is revoked by expiry or code rotation", async () => {
  const response = await gateUatRequest(login(`code=${code}`), uat, now);
  assert.ok(response);
  assert.equal(response?.status, 303);
  assert.equal(response.headers.get("location"), "/");
  const cookie = response.headers.get("set-cookie");
  assert.match(
    cookie ?? "",
    /^__Host-hive-uat=\d{10}\.[a-f0-9]{64}; Path=\/; Max-Age=28800; HttpOnly; Secure; SameSite=Lax$/,
  );
  assert.ok(cookie);
  const testCookie = cookie.split(";", 1)[0]!;
  const authorized = request("/goods", { headers: { cookie: testCookie } });
  assert.equal(await gateUatRequest(authorized, uat, now), null);
  assert.equal(
    (await gateUatRequest(request("/api/catalog"), uat, now))?.status,
    401,
  );
  assert.equal(
    (await gateUatRequest(authorized, uat, now + 28800))?.status,
    303,
  );
  assert.equal(
    (
      await gateUatRequest(
        authorized,
        { ...uat, UAT_TESTER_GATE: "d".repeat(64) },
        now,
      )
    )?.status,
    303,
  );
  const duplicated = request("/goods", {
    headers: { cookie: `${testCookie}; ${testCookie}` },
  });
  assert.equal((await gateUatRequest(duplicated, uat, now))?.status, 303);
  assert.doesNotMatch(cookie, /hive-admin|hive-member/);
});
