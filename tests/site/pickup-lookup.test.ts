import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import {
  assertPickupOrigin,
  issueLookupGrant,
  lookupCookieName,
  memberPickupCsrfToken,
  prepareBuyerAccess,
  readLookupAccess,
  readPickupSecret,
} from "../../src/server/pickup/access.ts";
import {
  createCustomerPickupHandler,
  type CustomerPickupDependencies,
} from "../../src/server/pickup/customer-http.ts";
import {
  createLookupClearHandler,
  createLookupHandler,
  createLookupLimiter,
  lookupAddress,
  LOOKUP_NOT_FOUND_MESSAGE,
  readTrustedProxyHops,
  LOOKUP_WINDOW_MS,
  type LookupCandidate,
  type LookupDependencies,
} from "../../src/server/pickup/lookup.ts";
import {
  normalizeOrderReference,
  orderReference,
} from "../../src/domain/order-reference.ts";
import { computeEmailHash } from "../../src/domain/referrals.ts";
import { createDatabaseLookupLimiter } from "../../src/server/pickup/lookup-limiter-db.ts";
import {
  createMemberReadBudget,
  createMemberReadGuard,
} from "../../src/server/pickup/member-read-budget.ts";
import { memberCookieName } from "../../src/server/auth/member.ts";
import { PickupError } from "../../src/server/pickup/rules.ts";
import { readJsonBody } from "../../src/server/http-input.ts";

const origin = "https://shop.example";
const secretText = Buffer.from(
  Array.from({ length: 48 }, (_, index) => (index * 7 + 3) % 251),
).toString("base64");
const secret = readPickupSecret({ ADMIN_CSRF_SECRET: secretText });
const otherSecret = readPickupSecret({
  ADMIN_CSRF_SECRET: Buffer.from(
    Array.from({ length: 48 }, (_, index) => (index * 11 + 5) % 251),
  ).toString("base64"),
});
const orderKey = "a6f95e95-1234-4abc-8def-0123456789ab";
const otherKey = "b7e06f06-1234-4abc-8def-0123456789ab";
const email = "Buyer@Example.com";
const orderHash = computeEmailHash(email);

function grant(now = Date.now(), key = orderKey, using = secret) {
  const issued = issueLookupGrant(using, origin, key, now);
  return { ...issued, value: issued.cookie.split(";")[0]!.split("=")[1]! };
}
const cookieName = lookupCookieName(origin);
function withCookie(value: string, method = "GET", headers: HeadersInit = {}) {
  return new Request(`${origin}/api/pickup/context`, {
    method,
    headers: { Cookie: `${cookieName}=${value}`, ...headers },
  });
}

test("order references: 8-character upper-case form and strict normalisation", () => {
  assert.equal(orderReference(orderKey), "A6F95E95");
  assert.equal(orderReference(null), "");
  assert.equal(normalizeOrderReference("#a6f9-5e95"), "a6f95e95");
  assert.equal(normalizeOrderReference(orderKey), orderKey.replaceAll("-", ""));
  for (const bad of [
    "a6f95e9",
    "a6f95e9g",
    "",
    " ",
    "a6f95e95%",
    "a".repeat(37),
    `${orderKey}0`,
    42,
    null,
  ])
    assert.equal(normalizeOrderReference(bad), null, String(bad));
});

test("lookup grants are HttpOnly, host-only, order-scoped and short lived", () => {
  const now = Date.parse("2027-01-01T12:00:00Z");
  const issued = grant(now);
  assert.match(issued.cookie, /^__Host-hive-lookup=v1\./);
  for (const attribute of [
    "HttpOnly",
    "Secure",
    "SameSite=Lax",
    "Path=/",
    "Max-Age=3600",
  ])
    assert.match(issued.cookie, new RegExp(`; ${attribute}`));
  assert.doesNotMatch(issued.cookie, /Domain=/i);
  assert.doesNotMatch(issued.cookie, new RegExp(email, "i"));
  assert.doesNotMatch(issued.cookie, new RegExp(orderHash));
  const access = readLookupAccess(
    withCookie(issued.value),
    origin,
    secret,
    now,
  );
  assert.equal(access?.orderKey, orderKey);
  assert.equal(access?.csrfToken, issued.csrfToken);
  assert.equal(access?.expiresAt, now + 3600_000);
  assert.ok(
    readLookupAccess(withCookie(issued.value), origin, secret, now + 3599_000),
  );
  assert.equal(
    readLookupAccess(withCookie(issued.value), origin, secret, now + 3600_000),
    null,
  );
});

test("tampered, re-targeted, foreign-key, future and ambiguous grants are rejected", () => {
  const now = Date.parse("2027-01-01T12:00:00Z");
  const issued = grant(now);
  const [version, key, expires, mac] = issued.value.split(".") as [
    string,
    string,
    string,
    string,
  ];
  const attempts = [
    `${version}.${otherKey}.${expires}.${mac}`,
    `${version}.${key}.${Number(expires) + 3600}.${mac}`,
    `${version}.${key}.${expires}.${mac.slice(0, -1)}${mac.endsWith("A") ? "B" : "A"}`,
    `v2.${key}.${expires}.${mac}`,
    `${version}.${key}.${expires}`,
    `${issued.value}.extra`,
    grant(now, orderKey, otherSecret).value,
    grant(now + 7200_000).value,
    "",
  ];
  for (const value of attempts)
    assert.equal(
      readLookupAccess(withCookie(value), origin, secret, now),
      null,
      value,
    );
  const doubled = new Request(`${origin}/api/pickup/context`, {
    headers: {
      Cookie: `${cookieName}=${issued.value}; ${cookieName}=${grant(now, otherKey).value}`,
    },
  });
  assert.equal(readLookupAccess(doubled, origin, secret, now), null);
  assert.equal(
    readLookupAccess(
      new Request(`${origin}/`, { headers: { Cookie: "a=b" } }),
      origin,
      secret,
      now,
    ),
    null,
  );
});

test("the grant secret reuses ADMIN_CSRF_SECRET and fails closed when missing or weak", () => {
  for (const value of [
    undefined,
    "",
    "short",
    "A".repeat(44),
    `${secretText}!`,
  ])
    assert.throws(
      () => readPickupSecret({ ADMIN_CSRF_SECRET: value }),
      (error) =>
        error instanceof PickupError &&
        error.status === 503 &&
        !error.message.includes(String(value || "x")),
    );
  assert.throws(() => issueLookupGrant(Buffer.alloc(4), origin, orderKey));
});

test("CSRF tokens differ per credential type and per grant", () => {
  const buyer = prepareBuyerAccess(
    new Request(`${origin}/api/checkout/access`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
    }),
    origin,
    () => "a".repeat(43),
  );
  const first = grant(1_800_000_000_000);
  const second = grant(1_800_000_000_000, otherKey);
  const member = memberPickupCsrfToken("m".repeat(43), randomUUID());
  assert.equal(
    new Set([buyer.csrfToken, first.csrfToken, second.csrfToken, member]).size,
    4,
  );
  for (const token of [first.csrfToken, member])
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
});

test("clearing the lookup cookie is same-origin POST only", async () => {
  const clear = createLookupClearHandler(() => origin);
  const ok = await clear(
    new Request(`${origin}/api/pickup/lookup/clear`, {
      method: "POST",
      headers: { Origin: origin, "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  assert.equal(ok.status, 200);
  assert.match(
    ok.headers.get("set-cookie")!,
    /^__Host-hive-lookup=;.*Max-Age=0/,
  );
  for (const headers of [
    { "Content-Type": "application/json" },
    { Origin: "https://evil.example", "Content-Type": "application/json" },
  ])
    assert.equal(
      (
        await clear(
          new Request(`${origin}/api/pickup/lookup/clear`, {
            method: "POST",
            headers,
            body: "{}",
          }),
        )
      ).status,
      403,
    );
  assert.throws(
    () =>
      assertPickupOrigin(
        new Request(`${origin}/x`, {
          method: "GET",
          headers: { Origin: origin, "Content-Type": "application/json" },
        }),
        origin,
        true,
      ),
    (error) => error instanceof PickupError && error.status === 405,
  );
});

interface LookupFixture {
  dependencies: LookupDependencies;
  queries: { emailHash: string; reference: string }[];
  sleeps: number[];
}
function lookupFixture(
  candidates: (query: {
    emailHash: string;
    reference: string;
  }) => LookupCandidate[],
  overrides: Partial<LookupDependencies> = {},
): LookupFixture {
  const queries: LookupFixture["queries"] = [];
  const sleeps: number[] = [];
  let clock = 1_800_000_000_000;
  return {
    queries,
    sleeps,
    dependencies: {
      getOrigin: () => origin,
      getSecret: () => secret,
      readJsonBody,
      findCandidates: async (query) => {
        queries.push(query);
        return candidates(query);
      },
      limiter: { allow: () => true },
      now: () => clock,
      sleep: async (milliseconds) => {
        sleeps.push(milliseconds);
        clock += milliseconds;
      },
      ...overrides,
    },
  };
}
function lookupRequest(body: unknown, headers: HeadersInit = {}, raw?: string) {
  return new Request(`${origin}/api/pickup/lookup`, {
    method: "POST",
    headers: {
      Origin: origin,
      "Content-Type": "application/json",
      ...headers,
    },
    body: raw ?? JSON.stringify(body),
  });
}
const match = (
  query: { emailHash: string; reference: string },
  eligible = true,
): LookupCandidate[] =>
  query.emailHash === orderHash &&
  orderKey.replaceAll("-", "").startsWith(query.reference)
    ? [{ orderKey, emailHash: orderHash, eligible }]
    : [];

test("lookup success sets only an order-scoped grant and echoes nothing private", async () => {
  const { dependencies, queries } = lookupFixture((query) => match(query));
  const handler = createLookupHandler(dependencies);
  const response = await handler(
    lookupRequest({ reference: "a6f95e95", email: `  ${email} ` }),
    "203.0.113.9",
  );
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.deepEqual(JSON.parse(text), { found: true, orderCount: 1 });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow");
  const cookie = response.headers.get("set-cookie")!;
  const value = cookie.split(";")[0]!.split("=")[1]!;
  assert.equal(
    readLookupAccess(withCookie(value), origin, secret, 1_800_000_000_000)
      ?.orderKey,
    orderKey,
  );
  for (const secretValue of [email, email.toLowerCase(), orderHash, orderKey])
    assert.equal(text.includes(secretValue), false);
  assert.deepEqual(queries, [{ emailHash: orderHash, reference: "a6f95e95" }]);
});

test("unknown order, wrong email, ineligible, revoked, ambiguous and unusable email share one 404 and timing floor", async () => {
  const scenarios: [string, LookupCandidate[] | "wrong-email", unknown][] = [
    ["unknown", [], { reference: "deadbeef", email }],
    [
      "wrong email",
      "wrong-email",
      { reference: "a6f95e95", email: "x@y.example" },
    ],
    [
      "ineligible",
      [{ orderKey, emailHash: orderHash, eligible: false }],
      { reference: "a6f95e95", email },
    ],
    [
      "ambiguous",
      [
        { orderKey, emailHash: orderHash, eligible: true },
        { orderKey: otherKey, emailHash: orderHash, eligible: true },
      ],
      { reference: "a6f95e95", email },
    ],
    [
      "row hash drift",
      [{ orderKey, emailHash: "f".repeat(64), eligible: true }],
      { reference: "a6f95e95", email },
    ],
    ["unusable email", [], { reference: "a6f95e95", email: "not an email" }],
  ];
  const seen = new Set<string>();
  for (const [name, candidates, body] of scenarios) {
    const fixture = lookupFixture((query) =>
      candidates === "wrong-email" ? match(query) : candidates,
    );
    const response = await createLookupHandler(fixture.dependencies)(
      lookupRequest(body),
    );
    assert.equal(response.status, 404, name);
    assert.equal(response.headers.get("set-cookie"), null, name);
    assert.equal(fixture.queries.length, 1, `${name} still queries`);
    assert.deepEqual(fixture.sleeps, [250], `${name} pads to the floor`);
    seen.add(
      JSON.stringify([
        response.status,
        [...response.headers.keys()].sort(),
        await response.json(),
      ]),
    );
  }
  assert.equal(seen.size, 1);
  assert.match(
    [...seen][0]!,
    new RegExp(LOOKUP_NOT_FOUND_MESSAGE.slice(0, 20)),
  );
  assert.match([...seen][0]!, /ORDER_NOT_FOUND/);
});

test("lookup validates input, origin, content type and size before any query", async () => {
  const fixture = lookupFixture(() => []);
  const handler = createLookupHandler(fixture.dependencies);
  const cases: [Request, number][] = [
    [lookupRequest({ reference: "abc", email }), 400],
    [lookupRequest({ reference: "zzzzzzzz", email }), 400],
    [lookupRequest({ reference: "a6f95e95" }), 400],
    [lookupRequest({ reference: "a6f95e95", email: "" }), 400],
    [
      lookupRequest({
        reference: "a6f95e95",
        email: `${"a".repeat(250)}@b.co`,
      }),
      400,
    ],
    [lookupRequest({ reference: "a6f95e95", email, extra: 1 }), 400],
    [lookupRequest(["a6f95e95", email]), 400],
    [lookupRequest({ reference: 12345678, email }), 400],
    [lookupRequest(null, {}, "{not json"), 400],
    [lookupRequest({ reference: "a6f95e95", email: "a".repeat(2000) }), 413],
    [
      lookupRequest(
        { reference: "a6f95e95", email },
        { Origin: "https://evil.example" },
      ),
      403,
    ],
    [
      lookupRequest(
        { reference: "a6f95e95", email },
        { "Sec-Fetch-Site": "cross-site" },
      ),
      403,
    ],
    [
      lookupRequest(
        { reference: "a6f95e95", email },
        { "Content-Type": "text/plain" },
      ),
      415,
    ],
    [
      new Request(`${origin}/api/pickup/lookup`, {
        method: "GET",
        headers: { Origin: origin },
      }),
      405,
    ],
  ];
  for (const [index, [request, status]] of cases.entries()) {
    const response = await handler(request);
    assert.equal(response.status, status, `case ${index}`);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.equal(fixture.queries.length, 0);
});

test("lookup limits per address, email, reference and globally with one generic 429", async () => {
  const roomy = { address: 100, email: 100, reference: 100, global: 100 };
  // Each budget alone must trip while the other identifiers keep changing.
  const scenarios: [
    string,
    Partial<typeof roomy>,
    (n: number) => [string, string, string],
  ][] = [
    [
      "address",
      { address: 2 },
      (n) => [`1111111${n}`, `a${n}@example.com`, "198.51.100.9"],
    ],
    [
      "email",
      { email: 2 },
      (n) => [`2222222${n}`, "same@example.com", `198.51.100.${n}`],
    ],
    [
      "reference",
      { reference: 2 },
      (n) => ["33333333", `c${n}@example.com`, `198.51.100.${n}`],
    ],
    [
      "global",
      { global: 2 },
      (n) => [`4444444${n}`, `d${n}@example.com`, `198.51.100.${n}`],
    ],
  ];
  for (const [name, limits, parts] of scenarios) {
    let clock = 1_800_000_000_000;
    const fixture = lookupFixture(() => [], {
      limiter: createLookupLimiter(() => clock, { ...roomy, ...limits }),
    });
    const handler = createLookupHandler(fixture.dependencies);
    const send = (n: number) => {
      const [reference, who, from] = parts(n);
      return handler(lookupRequest({ reference, email: who }), from);
    };
    const statuses: number[] = [];
    let limited: Response | undefined;
    for (const n of [1, 2, 3]) {
      const response = await send(n);
      statuses.push(response.status);
      if (response.status === 429) limited = response;
    }
    assert.deepEqual(statuses, [404, 404, 429], name);
    assert.equal(
      fixture.queries.length,
      2,
      `${name}: limited requests never query`,
    );
    assert.equal(limited!.headers.get("retry-after"), "600");
    const body = await limited!.json();
    assert.equal(body.error.code, "PICKUP_RATE_LIMITED");
    assert.equal(JSON.stringify(body).includes("example.com"), false);
    clock += 600_000;
    assert.equal((await send(4)).status, 404, `${name}: budget resets`);
  }
});

test("lookup fails closed without a usable secret and hides storage failures", async () => {
  const missing = lookupFixture(() => [], {
    getSecret: () => readPickupSecret({}),
  });
  assert.equal(
    (
      await createLookupHandler(missing.dependencies)(
        lookupRequest({ reference: "a6f95e95", email }),
      )
    ).status,
    503,
  );
  assert.equal(missing.queries.length, 0);
  const broken = lookupFixture(() => [], {
    findCandidates: async () => {
      throw new Error(`PRIVATE_DB ${orderHash}`);
    },
  });
  const response = await createLookupHandler(broken.dependencies)(
    lookupRequest({ reference: "a6f95e95", email }),
  );
  assert.equal(response.status, 503);
  const text = await response.text();
  assert.equal(text.includes("PRIVATE_DB"), false);
  assert.equal(text.includes(orderHash), false);
});

// Customer HTTP with lookup + member credentials
const buyer = prepareBuyerAccess(
  new Request(`${origin}/api/checkout/access`, {
    method: "POST",
    headers: { Origin: origin, "Content-Type": "application/json" },
  }),
  origin,
  () => "a".repeat(43),
);
const buyerCookie = buyer.cookie.split(";")[0]!;
const customerId = "c0ffee00-1234-4abc-8def-0123456789ab";
const memberKeys = [orderKey, otherKey];
const memberCsrf = memberPickupCsrfToken("m".repeat(43), customerId);

function customerFixture(overrides: Partial<CustomerPickupDependencies> = {}) {
  const calls: { action: string; input: unknown; actor?: unknown }[] = [];
  const now = Date.now();
  const lookup = grant(now);
  const dependencies: CustomerPickupDependencies = {
    getOrigin: () => origin,
    allowAttempt: () => true,
    readJsonBody: async (request) => request.json(),
    readLookup: (request) => readLookupAccess(request, origin, secret, now),
    readMember: async (request) =>
      (request.headers.get("Cookie") ?? "").includes("dev-member=1") ||
      (request.headers.get("Cookie") ?? "").includes("__Host-hive-member=1")
        ? { customerId, csrfToken: memberCsrf, orderKeys: memberKeys }
        : null,
    context: async (access) => {
      calls.push({ action: "context", input: access });
      return { enabled: true, settingsRevision: 1, orders: [] };
    },
    availability: async (input, actor) => {
      calls.push({ action: "availability", input, actor });
      if (
        actor.kind === "buyer" ||
        (actor.kind === "scoped" &&
          !actor.orderKeys.includes((input as { orderId: string }).orderId))
      )
        throw new PickupError(404, "PICKUP_ORDER_NOT_FOUND", "unavailable");
      return {
        site: { key: "p", label: "P", area: "", timezone: "UTC", revision: 1 },
        settingsRevision: 1,
        orderRevision: 1,
        bookingRevision: null,
        slots: [],
      };
    },
    booking: async (input, actor) => {
      calls.push({ action: "booking", input, actor });
      const value = input as { operationId: string; orderId: string };
      return {
        operationId: value.operationId,
        resourceKey: value.orderId,
        revision: 1,
        replayed: false,
      };
    },
    help: async (input, actor) => {
      calls.push({ action: "help", input, actor });
      const value = input as { operationId: string; orderId: string };
      return {
        operationId: value.operationId,
        resourceKey: value.orderId,
        revision: 1,
        replayed: false,
      };
    },
    ...overrides,
  };
  return { calls, dependencies, lookup, now };
}
const intent = (orderId = orderKey) => ({
  operationId: randomUUID(),
  orderId,
  siteKey: "p",
  date: "2027-01-03",
  slotId: "a".repeat(64),
  expectedOrderRevision: 3,
  expectedSiteRevision: 1,
  expectedSettingsRevision: 2,
  expectedBookingRevision: null,
});
function customerRequest(
  action: string,
  cookies: string[],
  options: { query?: string; body?: unknown; csrf?: string | undefined } = {},
) {
  const mutation = options.body !== undefined;
  return new Request(`${origin}/api/pickup/${action}${options.query ?? ""}`, {
    method: mutation ? "POST" : "GET",
    headers: {
      ...(cookies.length ? { Cookie: cookies.join("; ") } : {}),
      ...(mutation
        ? {
            Origin: origin,
            "Content-Type": "application/json",
            ...(options.csrf ? { "X-Pickup-CSRF": options.csrf } : {}),
          }
        : {}),
    },
    ...(mutation ? { body: JSON.stringify(options.body) } : {}),
  });
}
const memberCookie = "__Host-hive-member=1";

test("context serves a lookup grant as an order-scoped actor with its own CSRF token", async () => {
  const { calls, dependencies, lookup } = customerFixture();
  const handler = createCustomerPickupHandler("context", dependencies);
  const response = await handler(
    customerRequest("context", [`${cookieName}=${lookup.value}`]),
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.csrfToken, lookup.csrfToken);
  assert.equal(body.source, "lookup");
  assert.deepEqual(calls, [
    {
      action: "context",
      input: {
        kind: "scoped",
        orderKeys: [orderKey],
        via: "lookup",
        subject: orderKey,
      },
    },
  ]);
  assert.equal(JSON.stringify(body).includes(secretText), false);
});

test("credential precedence is buyer, lookup, member and ?source overrides it", async () => {
  const { calls, dependencies, lookup } = customerFixture();
  const handler = createCustomerPickupHandler("context", dependencies);
  const cookies = [buyerCookie, `${cookieName}=${lookup.value}`, memberCookie];
  const sources: string[] = [];
  for (const query of [
    "",
    "?source=lookup",
    "?source=member",
    "?source=buyer",
  ]) {
    const response = await handler(
      customerRequest("context", cookies, { query }),
    );
    assert.equal(response.status, 200, query);
    sources.push((await response.json()).source);
  }
  assert.deepEqual(sources, ["buyer", "lookup", "member", "buyer"]);
  assert.equal(calls[0]!.input, buyer.hash);
  assert.deepEqual(calls[2]!.input, {
    kind: "scoped",
    orderKeys: memberKeys,
    via: "member",
    subject: customerId,
  });
  for (const query of ["?source=admin", "?source=buyer&source=lookup", "?x=1"])
    assert.equal(
      (await handler(customerRequest("context", cookies, { query }))).status,
      400,
      query,
    );
  // a requested source that is not held never falls back to another credential
  const missing = await handler(
    customerRequest("context", [buyerCookie], { query: "?source=lookup" }),
  );
  assert.equal(missing.status, 401);
  assert.equal(calls.length, 4);
});

test("invalid or expired grants and anonymous members are ignored, never upgraded", async () => {
  const { dependencies, lookup, now } = customerFixture();
  const handler = createCustomerPickupHandler("context", dependencies);
  const expired = customerFixture({
    readLookup: (request) =>
      readLookupAccess(request, origin, secret, now + 3600_000),
  });
  assert.equal(
    (
      await createCustomerPickupHandler(
        "context",
        expired.dependencies,
      )(customerRequest("context", [`${cookieName}=${lookup.value}`]))
    ).status,
    401,
  );
  const tampered = `${lookup.value.slice(0, -2)}AA`;
  assert.equal(
    (await handler(customerRequest("context", [`${cookieName}=${tampered}`])))
      .status,
    401,
  );
  assert.equal((await handler(customerRequest("context", []))).status, 401);
  // a malformed buyer cookie still fails as before when nothing else authorises
  assert.equal(
    (await handler(customerRequest("context", [`__Host-hive-buyer=short`])))
      .status,
    401,
  );
  // but does not block a valid grant
  const response = await handler(
    customerRequest("context", [
      `__Host-hive-buyer=short`,
      `${cookieName}=${lookup.value}`,
    ]),
  );
  assert.equal(response.status, 200);
});

test("mutations bind to the credential whose CSRF token is presented", async () => {
  const { calls, dependencies, lookup } = customerFixture();
  const booking = createCustomerPickupHandler("booking", dependencies);
  const cookies = [buyerCookie, `${cookieName}=${lookup.value}`, memberCookie];
  const body = intent();
  const byLookup = await booking(
    customerRequest("booking", cookies, { body, csrf: lookup.csrfToken }),
  );
  assert.equal(byLookup.status, 200);
  assert.deepEqual(calls[0]!.actor, {
    kind: "scoped",
    orderKeys: [orderKey],
    via: "lookup",
    subject: orderKey,
  });
  const byMember = await booking(
    customerRequest("booking", cookies, { body, csrf: memberCsrf }),
  );
  assert.equal(byMember.status, 200);
  assert.equal((calls[1]!.actor as { via: string }).via, "member");
  const byBuyer = await booking(
    customerRequest("booking", cookies, { body, csrf: buyer.csrfToken }),
  );
  assert.equal(byBuyer.status, 200);
  assert.deepEqual(calls[2]!.actor, { kind: "buyer", hash: buyer.hash });
  for (const csrf of [
    undefined,
    "z".repeat(43),
    "short",
    memberCsrf.replace(/.$/, "A"),
  ]) {
    const rejected = await booking(
      customerRequest("booking", cookies, { body, csrf }),
    );
    assert.equal(rejected.status, 403, String(csrf));
    assert.equal((await rejected.json()).error.code, "INVALID_PICKUP_CSRF");
  }
  // a CSRF token never validates for a credential that was not presented
  assert.equal(
    (
      await booking(
        customerRequest("booking", [`${cookieName}=${lookup.value}`], {
          body,
          csrf: memberCsrf,
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await booking(
        customerRequest("booking", [`${cookieName}=${lookup.value}`], {
          body,
          csrf: buyer.csrfToken,
        }),
      )
    ).status,
    403,
  );
  assert.equal(calls.length, 3);
  assert.equal(
    (
      await booking(
        customerRequest("booking", [], { body, csrf: lookup.csrfToken }),
      )
    ).status,
    428,
  );
});

test("an explicit ?source selects exactly that credential for availability, booking and help", async () => {
  const { calls, dependencies, lookup } = customerFixture();
  const cookies = [buyerCookie, `${cookieName}=${lookup.value}`, memberCookie];
  const handlers = {
    availability: createCustomerPickupHandler("availability", dependencies),
    booking: createCustomerPickupHandler("booking", dependencies),
    help: createCustomerPickupHandler("help", dependencies),
  };
  const body = intent();
  const help = { operationId: randomUUID(), orderId: orderKey };
  const helpBody = {
    ...help,
    expectedOrderRevision: 3,
    expectedBookingRevision: null,
  };
  const read = `?orderId=${orderKey}&siteKey=p&from=2027-01-03&days=7`;

  // a stale buyer cookie never answers for an explicit lookup or member source
  assert.equal(
    (
      await handlers.availability(
        customerRequest("availability", cookies, {
          query: `${read}&source=lookup`,
        }),
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handlers.booking(
        customerRequest("booking", cookies, {
          query: "?source=lookup",
          body,
          csrf: lookup.csrfToken,
        }),
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await handlers.help(
        customerRequest("help", cookies, {
          query: "?source=member",
          body: helpBody,
          csrf: memberCsrf,
        }),
      )
    ).status,
    200,
  );
  assert.deepEqual(
    calls.map((call) => [
      call.action,
      (call.actor as { kind: string; via?: string }).kind,
      (call.actor as { via?: string }).via,
    ]),
    [
      ["availability", "scoped", "lookup"],
      ["booking", "scoped", "lookup"],
      ["help", "scoped", "member"],
    ],
  );

  // the token of another held credential is refused, never silently accepted
  for (const [query, csrf] of [
    ["?source=lookup", buyer.csrfToken],
    ["?source=lookup", memberCsrf],
    ["?source=buyer", lookup.csrfToken],
    ["?source=member", lookup.csrfToken],
  ] as const) {
    const refused = await handlers.booking(
      customerRequest("booking", cookies, { query, body, csrf }),
    );
    assert.equal(refused.status, 403, query);
  }
  // a source that is not held is not replaced by one that is
  assert.equal(
    (
      await handlers.booking(
        customerRequest("booking", [buyerCookie], {
          query: "?source=lookup",
          body,
          csrf: buyer.csrfToken,
        }),
      )
    ).status,
    428,
  );
  assert.equal(
    (
      await handlers.availability(
        customerRequest("availability", [`${cookieName}=${lookup.value}`], {
          query: `${read}&source=buyer`,
        }),
      )
    ).status,
    401,
  );
  // the allow-list is strict on every action, and other query fields stay rejected
  for (const query of [
    "?source=admin",
    "?source=",
    "?source=lookup&source=lookup",
    "?source=lookup&x=1",
  ]) {
    for (const action of ["booking", "help"] as const)
      assert.equal(
        (
          await handlers[action](
            customerRequest(action, cookies, {
              query,
              body: action === "help" ? helpBody : body,
              csrf: lookup.csrfToken,
            }),
          )
        ).status,
        400,
        `${action}${query}`,
      );
    assert.equal(
      (
        await handlers.availability(
          customerRequest("availability", cookies, {
            query: `${read}${query.replace("?", "&")}`,
          }),
        )
      ).status,
      400,
      `availability${query}`,
    );
  }
  assert.equal(calls.length, 3);
});

test("a grant cannot reach another order and availability falls through only on not-found", async () => {
  const { calls, dependencies, lookup } = customerFixture();
  const availability = createCustomerPickupHandler(
    "availability",
    dependencies,
  );
  const query = (id: string, extra = "") =>
    `?orderId=${id}&siteKey=p&from=2027-01-03&days=1${extra}`;
  const cookies = [buyerCookie, `${cookieName}=${lookup.value}`];
  assert.equal(
    (
      await availability(
        customerRequest("availability", cookies, { query: query(orderKey) }),
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await availability(
        customerRequest("availability", cookies, { query: query(otherKey) }),
      )
    ).status,
    404,
  );
  assert.equal(
    (
      await availability(
        customerRequest("availability", cookies, {
          query: query(otherKey, "&source=lookup"),
        }),
      )
    ).status,
    404,
  );
  // buyer failed with not-found first for the lookup order, then the grant answered
  assert.deepEqual(
    calls.map((call) => (call.actor as { kind: string }).kind),
    ["buyer", "scoped", "buyer", "scoped", "scoped"],
  );
  const strict = customerFixture({
    availability: async () => {
      throw new PickupError(409, "PICKUP_SITE_UNAVAILABLE", "no");
    },
  });
  const handler = createCustomerPickupHandler(
    "availability",
    strict.dependencies,
  );
  assert.equal(
    (
      await handler(
        customerRequest(
          "availability",
          [buyerCookie, `${cookieName}=${strict.lookup.value}`],
          {
            query: query(orderKey),
          },
        ),
      )
    ).status,
    409,
  );
  assert.equal(strict.calls.length, 0);
});

test("scoped requests are rate limited before the service and never leak failures", async () => {
  const limited = customerFixture({ allowAttempt: () => false });
  const response = await createCustomerPickupHandler(
    "context",
    limited.dependencies,
  )(customerRequest("context", [`${cookieName}=${limited.lookup.value}`]));
  assert.equal(response.status, 429);
  assert.equal(limited.calls.length, 0);
  const broken = customerFixture({
    readMember: async () => {
      throw new Error("PRIVATE_MEMBER_DB");
    },
  });
  const failed = await createCustomerPickupHandler(
    "context",
    broken.dependencies,
  )(customerRequest("context", [memberCookie]));
  assert.equal(failed.status, 503);
  assert.equal((await failed.text()).includes("PRIVATE_MEMBER_DB"), false);
});

test("the address budget is best effort and never the authoritative control", () => {
  let clock = 1_800_000_000_000;
  const attempt = (index: number, address?: string) => ({
    address,
    emailKey: `e${index}`,
    referenceKey: `r${index}`,
  });
  const roomy = { address: 2, email: 5, reference: 10, global: 3 };
  // no readable address: never falls into a shared bucket
  const unknown = createLookupLimiter(() => clock, { ...roomy, global: 100 });
  for (let index = 0; index < 20; index++)
    assert.equal(unknown.allow(attempt(index)), true);
  // a limited address stops before spending the global, email or reference budgets
  const limiter = createLookupLimiter(() => clock, roomy);
  const results = Array.from({ length: 6 }, (_, index) =>
    limiter.allow(attempt(index, "198.51.100.1")),
  );
  assert.deepEqual(results, [true, true, false, false, false, false]);
  assert.equal(limiter.allow(attempt(1, "198.51.100.2")), true, "global left");
  assert.equal(limiter.allow(attempt(7, "198.51.100.3")), false, "global used");
  clock += 600_000;
  assert.equal(limiter.allow(attempt(1, "198.51.100.1")), true);
  // the default address budget is coarse
  const defaults = createLookupLimiter(() => clock);
  let allowed = 0;
  for (let index = 0; index < 400; index++)
    if (defaults.allow(attempt(index, "198.51.100.9"))) allowed++;
  assert.equal(allowed, 300);
});

test("live security buckets are never evicted: a full table fails closed and expiry frees it", () => {
  let clock = 1_800_000_000_000;
  const limiter = createLookupLimiter(() => clock, {
    address: 100000,
    email: 2,
    reference: 100000,
    global: 100000,
  });
  const attempt = (index: number) => ({
    emailKey: `email-${index}`,
    referenceKey: `ref-${index}`,
  });
  assert.equal(limiter.allow(attempt(0)), true);
  let admitted = 1;
  let index = 1;
  for (; index < 6000; index++) {
    clock += 1;
    if (limiter.allow(attempt(index))) admitted++;
    else break;
  }
  assert.ok(admitted >= 2000 && admitted < 6000, `admitted ${admitted}`);
  assert.equal(limiter.allow(attempt(7000)), false, "fails closed when full");
  // the oldest live bucket still remembers its count instead of being dropped
  assert.equal(limiter.allow(attempt(0)), true);
  assert.equal(limiter.allow(attempt(0)), false);
  clock += 600_000;
  assert.equal(limiter.allow(attempt(7000)), true);
});

test("the lookup address comes from the right-most forwarded entry, never the client-controlled first", () => {
  const request = (forwarded?: string) =>
    new Request(`${origin}/api/pickup/lookup`, {
      method: "POST",
      headers: forwarded === undefined ? {} : { "X-Forwarded-For": forwarded },
    });
  const adapter = () => "192.0.2.50";
  assert.equal(
    lookupAddress(request("6.6.6.6, 203.0.113.7"), adapter),
    "203.0.113.7",
  );
  assert.equal(lookupAddress(request("203.0.113.7"), adapter), "203.0.113.7");
  assert.equal(lookupAddress(request(), adapter), "192.0.2.50");
  assert.equal(
    lookupAddress(request("6.6.6.6, not-an-ip"), adapter),
    "192.0.2.50",
  );
  assert.equal(lookupAddress(request("2001:db8::1"), adapter), "2001:db8::1");
  assert.equal(
    lookupAddress(request(), () => {
      throw new Error("no address");
    }),
    undefined,
  );
  assert.equal(
    lookupAddress(request(), () => "unknown"),
    undefined,
  );
});

test("the trusted proxy hop count picks the Nth entry from the right, clamped, and falls back safely", () => {
  const request = (forwarded: string) =>
    new Request(`${origin}/api/pickup/lookup`, {
      method: "POST",
      headers: { "X-Forwarded-For": forwarded },
    });
  const adapter = () => "192.0.2.50";
  const chain = "6.6.6.6, 203.0.113.7, 198.51.100.1";
  assert.equal(lookupAddress(request(chain), adapter, 1), "198.51.100.1");
  assert.equal(lookupAddress(request(chain), adapter, 2), "203.0.113.7");
  assert.equal(lookupAddress(request(chain), adapter, 3), "6.6.6.6");
  assert.equal(lookupAddress(request(chain), adapter, 5), "6.6.6.6", "clamped");
  assert.equal(
    lookupAddress(request("junk, 203.0.113.7"), adapter, 2),
    "192.0.2.50",
  );
  for (const [value, hops] of [
    [undefined, 1],
    ["", 1],
    ["0", 0],
    ["2", 2],
    [" 5 ", 5],
    ["6", 1],
    ["-1", 1],
    ["1.5", 1],
    ["two", 1],
  ] as const)
    assert.equal(
      readTrustedProxyHops({ PICKUP_TRUSTED_PROXY_HOPS: value }),
      hops,
      String(value),
    );
});

test("zero-hop lookup uses one coarse bucket without consulting a proxy-derived adapter address", () => {
  const request = new Request(`${origin}/api/pickup/lookup`, {
    method: "POST",
  });
  const readAdapter = () => assert.fail("zero-hop mode consulted the adapter");
  const bucket = lookupAddress(request, readAdapter, 0);
  assert.ok(bucket);
  assert.equal(
    lookupAddress(request, () => "192.0.2.50", 0),
    bucket,
  );
});

test("a disabled lookup answers the unknown-action 404 before any database, limiter or body work", async () => {
  const touched: string[] = [];
  const fixture = lookupFixture(() => [], {
    enabled: () => false,
    getSecret: () => {
      touched.push("secret");
      return secret;
    },
    readJsonBody: async () => {
      touched.push("body");
      return {};
    },
    limiter: {
      allow: () => {
        touched.push("limiter");
        return true;
      },
    },
  });
  const lookup = await createLookupHandler(fixture.dependencies)(
    lookupRequest({ reference: "a6f95e95", email }),
  );
  const clear = await createLookupClearHandler(
    () => origin,
    () => false,
  )(lookupRequest({}));
  const unknown = await createCustomerPickupHandler(
    "nope",
    {} as never,
  )(new Request(`${origin}/api/pickup/nope`));
  for (const response of [lookup, clear]) {
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.deepEqual(
      await response.clone().json(),
      await unknown.clone().json(),
    );
  }
  assert.deepEqual(touched, []);
  assert.equal(fixture.queries.length, 0);
});

interface FakeAttempts {
  rows: Map<string, number>;
  queries: { sql: string; params: unknown[] }[];
  fail?: { code: string } | undefined;
  query(
    sql: string,
    params: unknown[],
  ): Promise<{ rows: { bucket: string; attempts: number }[] }>;
}
// Mimics the limiter's CONSUME and PRUNE statements, which the real-database tests run for real.
function fakeAttemptsDatabase(): FakeAttempts {
  const rows = new Map<string, number>();
  const queries: FakeAttempts["queries"] = [];
  const database: FakeAttempts = {
    rows,
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      if (database.fail) throw Object.assign(new Error("db"), database.fail);
      if (/^\s*DELETE/.test(sql)) {
        const cutoff = (params[0] as Date).getTime();
        for (const key of [...rows.keys()])
          if (Number(key.split("|")[1]) < cutoff) rows.delete(key);
        return { rows: [] };
      }
      const [globalBucket, start, keys, limit] = params as [
        string,
        Date,
        string[],
        number,
      ];
      const spend = (bucket: string) => {
        const key = `${bucket}|${start.getTime()}`;
        rows.set(key, (rows.get(key) ?? 0) + 1);
        return { bucket, attempts: rows.get(key)! };
      };
      const result = [spend(globalBucket)];
      if (result[0]!.attempts <= limit)
        for (const key of keys) result.push(spend(key));
      return { rows: result };
    },
  };
  return database;
}

test("the shared limiter keeps budgets across instances, stores only digests and prunes on a window roll", async () => {
  const database = fakeAttemptsDatabase();
  let clock = 1_800_000_000_000;
  const make = () =>
    createDatabaseLookupLimiter(() => database, {
      now: () => clock,
      random: () => 0.5,
      warn: () => assert.fail("no degrade expected"),
    });
  const instances = [make(), make()];
  const attempt = (n: number) => ({
    address: "203.0.113.5",
    emailKey: orderHash,
    referenceKey: `a${n}000000`,
  });
  const results: boolean[] = [];
  for (let n = 0; n < 7; n++)
    results.push(await instances[n % 2]!.allow(attempt(n)));
  assert.deepEqual(results, [true, true, true, true, true, false, false]);
  for (const { params } of database.queries.filter(
    ({ sql }) => !/DELETE/.test(sql),
  )) {
    const buckets = [params[0] as string, ...(params[2] as string[])];
    for (const bucket of buckets) assert.match(bucket, /^[0-9a-f]{64}$/);
    assert.ok(
      !buckets.includes(orderHash),
      "domain separated from the stored email hash",
    );
  }
  assert.equal(
    database.queries.filter(({ sql }) => /DELETE/.test(sql)).length,
    2,
    "once per instance per window",
  );
  clock += LOOKUP_WINDOW_MS;
  assert.equal(await instances[0]!.allow(attempt(9)), true, "fresh window");
  const stale = [...database.rows.keys()].filter(
    (key) => Number(key.split("|")[1]) < clock - (clock % LOOKUP_WINDOW_MS),
  );
  assert.deepEqual(stale, [], "expired windows were pruned");
});

test("the shared limiter degrades to the in-process limiter on any database error and warns once", async () => {
  const database = fakeAttemptsDatabase();
  database.fail = { code: "42501" };
  let clock = 1_800_000_000_000;
  const warnings: string[] = [];
  const limiter = createDatabaseLookupLimiter(() => database, {
    now: () => clock,
    warn: (message) => warnings.push(message),
  });
  const attempt = (n: number) => ({
    address: "203.0.113.5",
    emailKey: orderHash,
    referenceKey: `b${n}000000`,
  });
  const results: boolean[] = [];
  for (let n = 0; n < 7; n++) results.push(await limiter.allow(attempt(n)));
  assert.deepEqual(results, [true, true, true, true, true, false, false]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /SQLSTATE 42501/);
  assert.equal(warnings[0]!.includes(orderHash), false);
  // A database that is unreachable altogether (no pool) degrades the same way.
  const unreachable = createDatabaseLookupLimiter(
    () => {
      throw new Error("no pool");
    },
    { now: () => clock, warn: (message) => warnings.push(message) },
  );
  assert.equal(await unreachable.allow(attempt(1)), true);
  assert.match(warnings[1]!, /per-instance limits\.$/);
  clock += LOOKUP_WINDOW_MS;
  database.fail = undefined;
  assert.equal(
    await limiter.allow(attempt(1)),
    true,
    "recovered database is used again",
  );
  assert.ok(database.rows.size > 0);
});

test("the shared limiter keeps the coarse address budget in process, ahead of the database", async () => {
  const database = fakeAttemptsDatabase();
  const limiter = createDatabaseLookupLimiter(() => database, {
    limits: { address: 2, email: 5, reference: 10, global: 600 },
  });
  const attempt = (n: number) => ({
    address: "198.51.100.9",
    emailKey: `e${n}`,
    referenceKey: `c${n}000000`,
  });
  assert.deepEqual(
    [
      await limiter.allow(attempt(1)),
      await limiter.allow(attempt(2)),
      await limiter.allow(attempt(3)),
    ],
    [true, true, false],
  );
  assert.equal(
    database.queries.filter(({ sql }) => !/DELETE/.test(sql)).length,
    2,
    "a limited address costs no database write",
  );
});

test("member reads spend a per-address, per-cookie budget only for well-formed member cookies", () => {
  let clock = 1_800_000_000_000;
  const guard = createMemberReadGuard(createMemberReadBudget(() => clock, 3));
  const name = memberCookieName(origin);
  const token = (letter: string) => letter.repeat(43);
  const request = (cookie?: string) =>
    new Request(`${origin}/api/pickup/context`, {
      headers: cookie === undefined ? {} : { Cookie: cookie },
    });
  // Cookie name alone, malformed values and other cookies never spend a budget.
  for (let index = 0; index < 50; index++)
    for (const cookie of [
      undefined,
      `${name}=`,
      `${name}=short`,
      `${name}=${"!".repeat(43)}`,
      `other=${token("a")}`,
    ])
      assert.equal(guard(request(cookie), origin, "203.0.113.5"), false);
  // One noisy client is limited, others (another cookie or another address) are not.
  const mine = request(`${name}=${token("a")}`);
  assert.deepEqual(
    [1, 2, 3].map(() => guard(mine, origin, "203.0.113.5")),
    [true, true, true],
  );
  assert.throws(
    () => guard(mine, origin, "203.0.113.5"),
    (error: unknown) =>
      error instanceof PickupError &&
      error.status === 429 &&
      error.code === "PICKUP_RATE_LIMITED",
  );
  assert.equal(
    guard(request(`${name}=${token("b")}`), origin, "203.0.113.5"),
    true,
  );
  assert.equal(guard(mine, origin, "203.0.113.6"), true);
  assert.equal(guard(mine, origin, undefined), true);
  clock += 60_000;
  assert.equal(guard(mine, origin, "203.0.113.5"), true);
});
