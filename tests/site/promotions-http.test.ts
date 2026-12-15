import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { quoteCart, type PromotionRule } from "../../src/domain/promotions.ts";
import {
  requestCartQuote,
  requestFreeBarRedemption,
} from "../../src/client/checkout-request.ts";
import type { AdminOrder } from "../../src/domain/admin.ts";
import type { StripeCheckoutConfig } from "../../src/server/commerce/config.ts";
import {
  OrderConflictError,
  StoreClosedError,
} from "../../src/server/commerce/rules.ts";
import {
  readVerifiedReferralCookie,
  signReferralCookieValue,
  type AdminPromotion,
  type CartQuoteRequest,
} from "../../src/server/commerce/promotions.ts";
import { AdminError } from "../../src/server/admin/errors.ts";
import { createCartQuoteHandler } from "../../src/pages/api/cart/quote.ts";
import { createRewardRedeemHandler } from "../../src/pages/api/rewards/redeem.ts";
import { createCheckoutHandler } from "../../src/pages/api/checkout.ts";
import {
  createAdminPromotionsIndexHandlers,
  GET as adminPromotionsGet,
  POST as adminPromotionsPost,
} from "../../src/pages/api/admin/promotions/index.ts";
import {
  createAdminPromotionItemHandlers,
  GET as adminPromotionGet,
  PUT as adminPromotionPut,
} from "../../src/pages/api/admin/promotions/[key].ts";
import { readJsonBody } from "../../src/server/http-input.ts";
import {
  createAdminAuth,
  type VerifiedIdentity,
} from "../../src/server/auth/service.ts";
import {
  createAdminBoundary,
  cookieNames,
} from "../../src/server/auth/http.ts";
import { issueCsrf } from "../../src/server/auth/csrf.ts";
import type { AdminConfig } from "../../src/server/admin/config.ts";
import { buyerHeaders } from "../fixtures/buyer.ts";

const SITE_ORIGIN = "https://shop.example";
const ADMIN_ORIGIN = "https://inventory.example";
const REF_SECRET = randomBytes(32).toString("base64");

const CHECKOUT_CONFIG: StripeCheckoutConfig = {
  mode: "stripe-test",
  locationKey: "pickup-main",
  siteOrigin: SITE_ORIGIN,
  secretKey: "sk_test_offlineFixture",
  webhookSecret: "whsec_offlineFixture",
  taxEnabled: false,
};

const BUNDLE_3_FOR_25: PromotionRule = {
  promoKey: "bundle-3-for-25",
  code: null,
  label: "3-for-$25 Soap Bundle",
  kind: "bundle_fixed_price",
  autoApply: true,
  bundleQty: 3,
  bundlePriceMinor: 2500,
  eligibleCategory: "soap",
  active: true,
};

const FIRST25_PROMO: PromotionRule = {
  promoKey: "first-25",
  code: "FIRST25",
  label: "First Bar 25% Off",
  kind: "percent_off",
  percentBps: 2500,
  eligibleCategory: "soap",
  firstOrderOnly: true,
  active: true,
};

function sampleAdminPromotion(
  overrides: Partial<AdminPromotion> = {},
): AdminPromotion {
  return {
    promoKey: "first-25",
    code: "FIRST25",
    title: "First Bar 25% Off",
    kind: "percent_off",
    percentBps: 2500,
    amountMinor: null,
    bundleQty: null,
    bundlePriceMinor: null,
    eligibleCategory: "soap",
    eligibleLineKey: null,
    maxDiscountMinor: null,
    firstOrderOnly: true,
    maxRedemptions: 100,
    redemptionCount: 0,
    startsAt: null,
    endsAt: null,
    active: true,
    revision: 1,
    createdAt: "2026-12-15T12:00:00.000Z",
    updatedAt: "2026-12-15T12:00:00.000Z",
    ...overrides,
  };
}

function sampleFreeOrder(orderId: string): AdminOrder {
  return {
    id: orderId,
    state: "paid",
    locationKey: "pickup-main",
    subtotalMinor: 1200,
    discountMinor: 1200,
    taxMinor: 0,
    refundedMinor: 0,
    totalMinor: 0,
    paymentChannel: "reward_voucher",
    disputeState: null,
    currency: "USD",
    revision: 1,
    createdAt: "2026-12-15T12:00:00.000Z",
    paidAt: "2026-12-15T12:00:00.000Z",
    pickedUpAt: null,
    reconciliationReason: null,
    lines: [
      {
        variantKey: "true-soap-4oz",
        title: "The True Soap",
        label: "4 oz Bar",
        quantity: 1,
        priceMinor: 1200,
      },
    ],
  };
}

test("signed hive_ref referral cookie verifies authentic unexpired codes and rejects tampered or expired values", () => {
  const nowMs = 1_900_000_000_000;
  const validValue = signReferralCookieValue(
    "hive-7k4m",
    REF_SECRET,
    Math.floor(nowMs / 1000) + 3600,
  );
  assert.ok(validValue.length > 0);
  const okReq = new Request(`${SITE_ORIGIN}/api/cart/quote`, {
    headers: { Cookie: `__Host-hive_ref=${validValue}` },
  });
  assert.equal(
    readVerifiedReferralCookie(okReq, { secret: REF_SECRET, now: nowMs }),
    "HIVE-7K4M",
  );

  // Tampered code, wrong secret, expired token, and plain unsigned value must all fail closed.
  const tampered = validValue.replace("HIVE-7K4M", "HIVE-9999");
  const expired = signReferralCookieValue(
    "HIVE-7K4M",
    REF_SECRET,
    Math.floor(nowMs / 1000) - 10,
  );
  for (const cookie of [
    `__Host-hive_ref=${tampered}`,
    `hive_ref=${expired}`,
    "hive_ref=HIVE-7K4M",
    "__Host-hive_ref=v1.HIVE-7K4M.invalid.sig",
  ]) {
    const badReq = new Request(`${SITE_ORIGIN}/api/cart/quote`, {
      headers: { Cookie: cookie },
    });
    assert.equal(
      readVerifiedReferralCookie(badReq, { secret: REF_SECRET, now: nowMs }),
      null,
    );
  }
  assert.equal(
    readVerifiedReferralCookie(okReq, {
      secret: randomBytes(32).toString("base64"),
      now: nowMs,
    }),
    null,
  );
});

test("POST /api/cart/quote returns authoritative bundle & anti-stacking quotes and enforces origin, bounds, and rate limit", async () => {
  const received: CartQuoteRequest[] = [];
  const handler = createCartQuoteHandler({
    getConfig: () => ({
      siteOrigin: SITE_ORIGIN,
      catalogSource: "database",
    }),
    readJsonBody,
    allowAttempt: () => true,
    readReferralCode: (req) =>
      readVerifiedReferralCookie(req, {
        secret: REF_SECRET,
        now: 1_900_000_000_000,
      }),
    async quoteCart(input) {
      received.push(input);
      return quoteCart({
        lines: input.lines.map((line) => ({
          variantKey: line.variantKey,
          productKey: "the-true-soap",
          category: "soap",
          lineKey: "the-true-soap",
          label: "4 oz Bar",
          quantity: line.quantity,
          priceMinor: 1200,
          barEquivalent: 1,
        })),
        promotions: [BUNDLE_3_FOR_25, FIRST25_PROMO],
        enteredCode: input.code ?? null,
        referral: input.referralCode
          ? { code: input.referralCode, percentBps: 2500 }
          : null,
        isFirstOrder: true,
        now: "2026-12-15T12:00:00.000Z",
      });
    },
  });

  // 1. 2-of-3 bundle nudge
  const twoBars = await handler(
    new Request(`${SITE_ORIGIN}/api/cart/quote`, {
      method: "POST",
      headers: {
        Origin: SITE_ORIGIN,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        lines: [{ variantKey: "true-soap-4oz", quantity: 2 }],
      }),
    }),
  );
  assert.equal(twoBars.status, 200);
  assert.equal(twoBars.headers.get("Cache-Control"), "no-store");
  const twoBarsQuote = await twoBars.json();
  assert.equal(twoBarsQuote.subtotalMinor, 2400);
  assert.equal(twoBarsQuote.discountMinor, 0);
  assert.equal(twoBarsQuote.totalMinor, 2400);
  assert.match(twoBarsQuote.bundleNudge, /3-for-\$25/i);

  // 2. 3 bars + FIRST25 + signed hive_ref -> anti-stacking selects 3-for-$25 bundle ($11 off) and explains stacking block
  const refCookie = signReferralCookieValue(
    "HIVE-7K4M",
    REF_SECRET,
    Math.floor(1_900_000_000_000 / 1000) + 3600,
  );
  const stacked = await handler(
    new Request(`${SITE_ORIGIN}/api/cart/quote`, {
      method: "POST",
      headers: {
        Origin: SITE_ORIGIN,
        "Content-Type": "application/json",
        Cookie: `__Host-hive_ref=${refCookie}`,
      },
      body: JSON.stringify({
        lines: [{ variantKey: "true-soap-4oz", quantity: 3 }],
        code: "  first25 ",
      }),
    }),
  );
  assert.equal(stacked.status, 200);
  const stackedQuote = await stacked.json();
  assert.equal(stackedQuote.subtotalMinor, 3600);
  assert.equal(stackedQuote.discountMinor, 1100);
  assert.equal(stackedQuote.totalMinor, 2500);
  assert.equal(stackedQuote.appliedKind, "promotion");
  assert.equal(stackedQuote.appliedKey, "bundle-3-for-25");
  assert.match(stackedQuote.stackingBlockedReason, /one discount/i);
  assert.equal(received[1]!.code, "FIRST25");
  assert.equal(received[1]!.referralCode, "HIVE-7K4M");

  // 3. Rejects cross-origin, untrusted client fields, invalid promo code, and rate-limited requests before DB quote.
  const callsBefore = received.length;
  assert.equal(
    (
      await handler(
        new Request(`${SITE_ORIGIN}/api/cart/quote`, {
          method: "POST",
          headers: {
            Origin: "https://evil.example",
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ lines: [] }),
        }),
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handler(
        new Request(`${SITE_ORIGIN}/api/cart/quote`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            lines: [{ variantKey: "true-soap-4oz", quantity: 1 }],
            isFirstOrder: true,
          }),
        }),
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await handler(
        new Request(`${SITE_ORIGIN}/api/cart/quote`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            lines: [{ variantKey: "true-soap-4oz", quantity: 1 }],
            code: "BAD CODE!",
          }),
        }),
      )
    ).status,
    400,
  );
  assert.equal(received.length, callsBefore);

  const limited = createCartQuoteHandler({
    getConfig: () => ({ siteOrigin: SITE_ORIGIN, catalogSource: "database" }),
    readJsonBody,
    allowAttempt: () => false,
    async quoteCart() {
      assert.fail("Rate-limited quote must not hit database");
    },
  });
  const limitedResponse = await limited(
    new Request(`${SITE_ORIGIN}/api/cart/quote`, {
      method: "POST",
      headers: { Origin: SITE_ORIGIN, "Content-Type": "application/json" },
      body: JSON.stringify({ lines: [] }),
    }),
  );
  assert.equal(limitedResponse.status, 429);
  assert.equal(limitedResponse.headers.get("Retry-After"), "60");
});

test("POST /api/checkout forwards optional promoCode, voucherCode, and verified hive_ref cookie into createCheckout", async () => {
  const received: unknown[] = [];
  const handler = createCheckoutHandler({
    getConfig: () => CHECKOUT_CONFIG,
    readJsonBody,
    allowAttempt: () => true,
    readReferralCode: (req) =>
      readVerifiedReferralCookie(req, {
        secret: REF_SECRET,
        now: 1_900_000_000_000,
      }),
    getServices: async () => ({
      async createCheckout(input) {
        received.push(input);
        return {
          checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test_discounted",
        };
      },
    }),
  });

  const opId = randomUUID();
  const refCookie = signReferralCookieValue(
    "HIVE-7K4M",
    REF_SECRET,
    Math.floor(1_900_000_000_000 / 1000) + 3600,
  );
  const buyer = buyerHeaders(SITE_ORIGIN);
  const response = await handler(
    new Request(`${SITE_ORIGIN}/api/checkout`, {
      method: "POST",
      headers: {
        Origin: SITE_ORIGIN,
        "Content-Type": "application/json",
        ...buyer,
        Cookie: `${buyer["Cookie"]}; __Host-hive_ref=${refCookie}`,
      },
      body: JSON.stringify({
        operationId: opId,
        lines: [{ variantKey: "true-soap-4oz", quantity: 1 }],
        promoCode: " first25 ",
      }),
    }),
  );
  assert.equal(response.status, 200);
  assert.deepEqual(received[0], {
    operationId: opId,
    lines: [{ variantKey: "true-soap-4oz", quantity: 1 }],
    promoCode: "FIRST25",
    referralCode: "HIVE-7K4M",
  });
});

test("POST /api/rewards/redeem enforces buyer cookie + CSRF and executes atomic $0 Free Bar local-pickup redemption", async () => {
  const calls: unknown[] = [];
  const orderId = randomUUID();
  let mode: "ok" | "closed" | "conflict" = "ok";
  const handler = createRewardRedeemHandler({
    getConfig: () => CHECKOUT_CONFIG,
    readJsonBody,
    allowAttempt: () => true,
    async redeemFreeBar(input) {
      calls.push(input);
      if (mode === "closed") throw new StoreClosedError();
      if (mode === "conflict")
        throw new OrderConflictError("Voucher already redeemed.");
      return { order: sampleFreeOrder(input.operationId), replayed: false };
    },
  });

  const payload = {
    operationId: orderId,
    variantKey: "true-soap-4oz",
    voucherCode: " free-8n2p ",
  };

  // 1. Missing buyer cookie fails closed with 428 before touching persistence.
  assert.equal(
    (
      await handler(
        new Request(`${SITE_ORIGIN}/api/rewards/redeem`, {
          method: "POST",
          headers: { Origin: SITE_ORIGIN, "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }),
      )
    ).status,
    428,
  );
  assert.equal(calls.length, 0);

  // 2. Missing/wrong CSRF token fails closed with 403.
  const buyer = buyerHeaders(SITE_ORIGIN);
  assert.equal(
    (
      await handler(
        new Request(`${SITE_ORIGIN}/api/rewards/redeem`, {
          method: "POST",
          headers: {
            Origin: SITE_ORIGIN,
            "Content-Type": "application/json",
            Cookie: buyer["Cookie"]!,
            "X-Pickup-CSRF": "B".repeat(43),
          },
          body: JSON.stringify(payload),
        }),
      )
    ).status,
    403,
  );
  assert.equal(calls.length, 0);

  // 3. Valid buyer cookie + CSRF redeems standalone $0 order and returns /checkout/return redirect.
  const ok = await handler(
    new Request(`${SITE_ORIGIN}/api/rewards/redeem`, {
      method: "POST",
      headers: {
        Origin: SITE_ORIGIN,
        "Content-Type": "application/json",
        ...buyer,
      },
      body: JSON.stringify(payload),
    }),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("Cache-Control"), "no-store");
  assert.equal(ok.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal(ok.headers.get("Referrer-Policy"), "no-referrer");
  assert.deepEqual(await ok.json(), {
    orderId,
    state: "paid",
    totalMinor: 0,
    paymentChannel: "reward_voucher",
    redirectUrl: "/checkout/return",
    replayed: false,
  });
  assert.equal(calls.length, 1);
  assert.equal((calls[0] as { voucherCode: string }).voucherCode, "FREE-8N2P");
  assert.equal(
    (calls[0] as { locationKey: string }).locationKey,
    "pickup-main",
  );

  // 4. Store closed -> 403 STORE_CLOSED; already redeemed / ineligible -> 409; extra untrusted fields -> 400.
  mode = "closed";
  const closed = await handler(
    new Request(`${SITE_ORIGIN}/api/rewards/redeem`, {
      method: "POST",
      headers: {
        Origin: SITE_ORIGIN,
        "Content-Type": "application/json",
        ...buyer,
      },
      body: JSON.stringify(payload),
    }),
  );
  assert.equal(closed.status, 403);
  assert.equal((await closed.json()).error.code, "STORE_CLOSED");

  mode = "conflict";
  const conflict = await handler(
    new Request(`${SITE_ORIGIN}/api/rewards/redeem`, {
      method: "POST",
      headers: {
        Origin: SITE_ORIGIN,
        "Content-Type": "application/json",
        ...buyer,
      },
      body: JSON.stringify(payload),
    }),
  );
  assert.equal(conflict.status, 409);

  mode = "ok";
  const extraFields = await handler(
    new Request(`${SITE_ORIGIN}/api/rewards/redeem`, {
      method: "POST",
      headers: {
        Origin: SITE_ORIGIN,
        "Content-Type": "application/json",
        ...buyer,
      },
      body: JSON.stringify({ ...payload, priceMinor: 0 }),
    }),
  );
  assert.equal(extraFields.status, 400);
});

test("admin promotion endpoints enforce authentication, CSRF middleware boundary, and full CRUD lifecycle", async () => {
  // 1. Direct route exports reject unauthenticated calls with 401 before touching DB pool.
  for (const call of [
    () =>
      adminPromotionsGet({
        locals: {},
        request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions`),
        params: {},
      } as never),
    () =>
      adminPromotionsPost({
        locals: {},
        request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }),
        params: {},
      } as never),
    () =>
      adminPromotionGet({
        locals: {},
        request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions/first-25`),
        params: { key: "first-25" },
      } as never),
    () =>
      adminPromotionPut({
        locals: {},
        request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions/first-25`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }),
        params: { key: "first-25" },
      } as never),
  ]) {
    const response = await call();
    assert.equal(response.status, 401);
  }

  // 2. Admin middleware boundary enforces session + X-CSRF-Token on POST/PUT /api/admin/promotions*.
  const csrfSecret = randomBytes(32).toString("base64");
  const adminConfig: AdminConfig = {
    enabled: true,
    origin: ADMIN_ORIGIN,
    secureCookies: true,
    databaseUrl: "postgresql://writer:secret@db.example/hive",
    csrfSecret,
    projectId: "true-hive-test",
    apiKey: "test-api-key",
    serviceAccount: null,
  };
  const activeSessions = new Set<string>();
  const nowSec = Math.floor(Date.now() / 1000);
  const auth = createAdminAuth(adminConfig, {
    verifyIdToken: async () =>
      ({
        uid: "admin-1",
        aud: adminConfig.projectId!,
        iss: `https://securetoken.google.com/${adminConfig.projectId}`,
        email_verified: true,
        auth_time: nowSec,
        firebase: {
          sign_in_provider: "google.com",
          sign_in_second_factor: "totp",
        },
      }) as VerifiedIdentity,
    verifySessionCookie: async () =>
      ({
        uid: "admin-1",
        aud: adminConfig.projectId!,
        iss: `https://session.firebase.google.com/${adminConfig.projectId}`,
        email_verified: true,
        auth_time: nowSec,
        firebase: {
          sign_in_provider: "google.com",
          sign_in_second_factor: "totp",
        },
      }) as VerifiedIdentity,
    createSessionCookie: async () => "session-cookie-fixture-token",
    isMember: async (uid) => uid === "admin-1",
    isSessionActive: async (hash) => activeSessions.has(hash),
    saveSession: async (hash) => {
      activeSessions.add(hash);
    },
    revokeSession: async (hash) => {
      activeSessions.delete(hash);
    },
  });
  const boundary = createAdminBoundary(adminConfig, auth);
  const { cookie: sessionToken } = await auth.login("valid-token");
  const names = cookieNames(adminConfig);
  const csrf = issueCsrf(csrfSecret, sessionToken);

  // Unauthenticated request blocked at boundary (401).
  const unauthGate = await boundary.gate(
    new Request(`${ADMIN_ORIGIN}/api/admin/promotions`, {
      method: "POST",
      headers: { Origin: ADMIN_ORIGIN, "Content-Type": "application/json" },
      body: "{}",
    }),
    {},
  );
  assert.equal(unauthGate.response?.status, 401);

  // Authenticated POST without X-CSRF-Token blocked at boundary (403).
  const missingCsrfGate = await boundary.gate(
    new Request(`${ADMIN_ORIGIN}/api/admin/promotions`, {
      method: "POST",
      headers: {
        Origin: ADMIN_ORIGIN,
        "Content-Type": "application/json",
        Cookie: `${names.session}=${sessionToken}; ${names.csrf}=${csrf.nonce}`,
      },
      body: "{}",
    }),
    {},
  );
  assert.equal(missingCsrfGate.response?.status, 403);

  // Authenticated PUT with valid X-CSRF-Token passes boundary with locals.admin set.
  const locals: Record<string, unknown> = {};
  const validGate = await boundary.gate(
    new Request(`${ADMIN_ORIGIN}/api/admin/promotions/first-25`, {
      method: "PUT",
      headers: {
        Origin: ADMIN_ORIGIN,
        "Content-Type": "application/json",
        Cookie: `${names.session}=${sessionToken}; ${names.csrf}=${csrf.nonce}`,
        "X-CSRF-Token": csrf.token,
      },
      body: "{}",
    }),
    locals,
  );
  assert.equal(validGate.response, null);
  assert.ok(locals["admin"]);

  // 3. Handler CRUD behavior: GET list, POST create (201 + 200 replay), GET item (200/404), PUT toggle (200/409).
  const store = new Map<string, AdminPromotion>();
  const indexHandlers = createAdminPromotionsIndexHandlers({
    listPromotions: async () => [...store.values()],
    createPromotion: async (input, actorId) => {
      assert.equal(actorId, "operator:owner");
      const raw = input as { promoKey: string; replayed?: boolean };
      const existing = store.get(raw.promoKey);
      if (existing) return { promotion: existing, replayed: true };
      const created = sampleAdminPromotion({ promoKey: raw.promoKey });
      store.set(created.promoKey, created);
      return { promotion: created, replayed: false };
    },
    readJsonBody,
  });
  const itemHandlers = createAdminPromotionItemHandlers({
    getPromotion: async (key) => store.get(key) ?? null,
    updatePromotion: async (key, input, actorId) => {
      assert.equal(actorId, "operator:owner");
      const existing = store.get(key);
      if (!existing)
        throw new AdminError(404, "NOT_FOUND", "Promotion not found.");
      const raw = input as { expectedRevision: number; active: boolean };
      if (raw.expectedRevision !== existing.revision)
        throw new AdminError(409, "REVISION_CONFLICT", "Revision changed.");
      const updated = {
        ...existing,
        active: raw.active,
        revision: existing.revision + 1,
      };
      store.set(key, updated);
      return { promotion: updated, replayed: false };
    },
    readJsonBody,
  });
  const adminLocals = {
    admin: { uid: "admin-1", actorId: "operator:owner" },
  };

  const created = await indexHandlers.POST({
    locals: adminLocals,
    request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operationId: randomUUID(),
        promoKey: "first-25",
        code: "FIRST25",
        title: "First Bar 25% Off",
        kind: "percent_off",
        percentBps: 2500,
      }),
    }),
  });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("Cache-Control"), "no-store");
  assert.equal(created.headers.get("X-Robots-Tag"), "noindex, nofollow");
  assert.equal((await created.json()).promotion.promoKey, "first-25");

  const listed = await indexHandlers.GET({
    locals: adminLocals,
    request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions`),
  });
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).promotions.length, 1);

  const missing = await itemHandlers.GET({
    locals: adminLocals,
    params: { key: "does-not-exist" },
    request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions/does-not-exist`),
  });
  assert.equal(missing.status, 404);

  const toggled = await itemHandlers.PUT({
    locals: adminLocals,
    params: { key: "first-25" },
    request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions/first-25`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operationId: randomUUID(),
        expectedRevision: 1,
        active: false,
      }),
    }),
  });
  assert.equal(toggled.status, 200);
  const toggledBody = await toggled.json();
  assert.equal(toggledBody.promotion.active, false);
  assert.equal(toggledBody.promotion.revision, 2);

  const stale = await itemHandlers.PUT({
    locals: adminLocals,
    params: { key: "first-25" },
    request: new Request(`${ADMIN_ORIGIN}/api/admin/promotions/first-25`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        operationId: randomUUID(),
        expectedRevision: 1,
        active: true,
      }),
    }),
  });
  assert.equal(stale.status, 409);
});

test("checkout client helpers call /api/cart/quote and buyer-CSRF-protected /api/rewards/redeem", async () => {
  const quoteCalls: { url: string; body: string }[] = [];
  const quoteRes = await requestCartQuote(
    { lines: [{ variantKey: "true-soap-4oz", quantity: 3 }], code: "FIRST25" },
    {
      fetch: async (url, init) => {
        quoteCalls.push({ url: String(url), body: String(init?.body ?? "") });
        return new Response(
          JSON.stringify({
            subtotalMinor: 3600,
            discountMinor: 1100,
            totalMinor: 2500,
          }),
          { status: 200 },
        );
      },
    },
  );
  assert.equal(quoteRes.status, 200);
  assert.equal(quoteCalls.length, 1);
  assert.equal(quoteCalls[0]!.url, "/api/cart/quote");
  assert.deepEqual(JSON.parse(quoteCalls[0]!.body), {
    lines: [{ variantKey: "true-soap-4oz", quantity: 3 }],
    code: "FIRST25",
  });

  const csrf = "Z".repeat(43);
  const redeemCalls: { url: string; csrf: string | null; body: string }[] = [];
  const redeemBody = JSON.stringify({
    operationId: randomUUID(),
    variantKey: "true-soap-4oz",
    voucherCode: "FREE-8N2P",
  });
  const redeemRes = await requestFreeBarRedemption(redeemBody, {
    fetch: async (url, init) => {
      redeemCalls.push({
        url: String(url),
        csrf: new Headers(init?.headers).get("X-Pickup-CSRF"),
        body: String(init?.body ?? ""),
      });
      return new Response(
        JSON.stringify(
          redeemCalls.length === 1
            ? { ready: true, csrfToken: csrf }
            : { redirectUrl: "/checkout/return", totalMinor: 0 },
        ),
        { status: 200 },
      );
    },
  });
  assert.equal(redeemRes.status, 200);
  assert.deepEqual(
    redeemCalls.map((call) => call.url),
    ["/api/checkout/access", "/api/rewards/redeem"],
  );
  assert.equal(redeemCalls[1]!.csrf, csrf);
  assert.equal(redeemCalls[1]!.body, redeemBody);
});

test("PromotionsPanel renders saved promotions, toggle buttons, and FIRST25 / 3-for-$25 presets", async () => {
  const root = new URL("../../", import.meta.url);
  const cache = new Map<string, Promise<string>>();
  const inline = (code: string) =>
    `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
  async function compile(file: URL): Promise<string> {
    const existing = cache.get(file.href);
    if (existing) return existing;
    const pending = (async () => {
      const source = await readFile(file, "utf8");
      let code = file.pathname.endsWith(".astro")
        ? transform(source, {
            filename: file.pathname,
            internalURL: "astro/compiler-runtime",
            resolvePath: (specifier) => specifier,
          }).code
        : stripTypeScriptTypes(source, { mode: "transform" });
      const [imports] = parse(code);
      for (const item of [...imports].reverse()) {
        if (!item.specifier) continue;
        const resolved = item.specifier.endsWith(".css")
          ? "data:text/javascript,export default {}"
          : item.specifier.startsWith(".")
            ? await compile(new URL(item.specifier, file))
            : import.meta.resolve(item.specifier);
        code = code.slice(0, item.start) + resolved + code.slice(item.end);
      }
      return inline(code);
    })();
    cache.set(file.href, pending);
    return pending;
  }

  const panelMod = await import(
    await compile(new URL("src/components/admin/PromotionsPanel.astro", root))
  );
  const container = await AstroContainer.create();
  const html = await container.renderToString(panelMod.default, {
    props: {
      promotions: [
        sampleAdminPromotion(),
        sampleAdminPromotion({
          promoKey: "bundle-3-for-25",
          code: null,
          title: "3-for-$25 Soap Bundle",
          kind: "bundle_fixed_price",
          percentBps: null,
          bundleQty: 3,
          bundlePriceMinor: 2500,
          firstOrderOnly: false,
        }),
      ],
    },
  });
  assert.match(html, /data-promotions-panel/);
  assert.match(html, /2 active/);
  assert.match(html, /Code: FIRST25/);
  assert.match(html, /Auto-applied/);
  assert.match(html, /3 for \$25\.00/);
  assert.match(html, /data-promo-preset="first25"/);
  assert.match(html, /data-promo-preset="bundle3for25"/);
  assert.match(html, /data-promo-toggle/);
  assert.match(html, /data-promotions-create-form/);
});
