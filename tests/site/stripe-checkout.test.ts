import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import Stripe from "stripe";
import type { Pool } from "pg";
import type {
  CheckoutReservation,
  CheckoutPayment,
  CheckoutExpiry,
  OrderRefundReceipt,
  OrderDisputeReceipt,
} from "../../src/domain/commerce.ts";
import {
  createCheckoutServices,
  type CheckoutPersistence,
  type CheckoutProvider,
} from "../../src/server/commerce/stripe.ts";
import type {
  StripeCheckoutConfig,
  StripeCheckoutMode,
} from "../../src/server/commerce/config.ts";
import { OrderConflictError } from "../../src/server/commerce/rules.ts";
import {
  createCheckoutAttemptLimiter,
  createCheckoutHandler,
} from "../../src/pages/api/checkout.ts";
import { createStripeWebhookHandler } from "../../src/pages/api/webhooks/stripe.ts";
import { runCheckoutReconciliation } from "../../scripts/reconcile-checkout.mjs";
import { buyerHeaders } from "../fixtures/buyer.ts";

const clock = 1_900_000_000_000;
const orderId = "c995d058-17dc-46b6-9c63-0984c9dc3f17";
const sessionId = "cs_test_offlineFixture";
const liveSessionId = "cs_live_offlineFixture";
const config: StripeCheckoutConfig = {
  mode: "stripe-test",
  locationKey: "pickup-main",
  siteOrigin: "https://shop.example",
  secretKey: "sk_test_offlineFixture",
  webhookSecret: "whsec_offlineFixture",
  taxEnabled: false,
};
const liveConfig: StripeCheckoutConfig = {
  mode: "stripe-live",
  locationKey: "madisonville-main",
  siteOrigin: "https://shop.example",
  secretKey: "rk_live_offlineFixture",
  webhookSecret: "whsec_liveOfflineFixture",
  taxEnabled: false,
};
const taxConfig: StripeCheckoutConfig = {
  ...config,
  taxEnabled: true,
};
const sdk = new Stripe(config.secretKey, {
  timeout: 5_000,
  maxNetworkRetries: 1,
});
const intent = {
  operationId: orderId,
  lines: [{ variantKey: "soap-bar", quantity: 2 }],
};

function reservation(
  activeConfig: StripeCheckoutConfig = config,
): CheckoutReservation {
  return {
    id: orderId,
    state: "creating",
    locationKey: activeConfig.locationKey,
    currency: "USD",
    subtotalMinor: 1500,
    discountMinor: 0,
    taxMinor: 0,
    refundedMinor: 0,
    totalMinor: 1500,
    paymentChannel: "stripe",
    disputeState: null,
    lines: [
      {
        variantKey: "soap-bar",
        title: "Soap",
        label: "Unscented",
        quantity: 2,
        priceMinor: 750,
      },
    ],
    checkoutSessionId: null,
    checkoutExpiresAt: new Date(clock + 3_600_000).toISOString(),
    requestHash: "immutable-request-hash",
    createdAt: new Date(clock).toISOString(),
  };
}

function session(
  mode: StripeCheckoutMode = "stripe-test",
): Stripe.Checkout.Session {
  const livemode = mode === "stripe-live";
  const id = livemode ? liveSessionId : sessionId;
  return {
    id,
    object: "checkout.session",
    livemode,
    mode: "payment",
    status: "open",
    payment_status: "unpaid",
    allowed_payment_method_types: ["card"],
    payment_method_types: ["card"],
    payment_intent: "pi_offlineFixture",
    currency: "usd",
    amount_subtotal: 1500,
    amount_total: 1500,
    total_details: { amount_tax: 0, amount_discount: 0, amount_shipping: 0 },
    metadata: { app: "the-true-hive", orderId },
    client_reference_id: orderId,
    expires_at: Math.floor((clock + 3_600_000) / 1000),
    url: `https://checkout.stripe.com/c/pay/${id}`,
    line_items: {
      object: "list",
      has_more: false,
      url: "/v1/checkout/sessions/offline/line_items",
      data: [
        {
          id: "li_offline",
          object: "item",
          currency: "usd",
          quantity: 2,
          amount_subtotal: 1500,
          amount_total: 1500,
          amount_tax: 0,
          amount_discount: 0,
          price: {
            id: "price_offline",
            object: "price",
            livemode,
            currency: "usd",
            unit_amount: 750,
            type: "one_time",
            billing_scheme: "per_unit",
            product: {
              id: "prod_offline",
              object: "product",
              livemode,
              name: "Soap — Unscented",
              metadata: { app: "the-true-hive", variantKey: "soap-bar" },
            },
          },
        },
      ],
    },
  } as unknown as Stripe.Checkout.Session;
}

function harness(activeConfig: StripeCheckoutConfig = config) {
  const expectedLivemode = activeConfig.mode === "stripe-live";
  const expectedSessionId = expectedLivemode ? liveSessionId : sessionId;
  const stored = reservation(activeConfig);
  const current = session(activeConfig.mode);
  const effects: string[] = [];
  const payments: CheckoutPayment[] = [];
  const expiries: CheckoutExpiry[] = [];
  const refunds: OrderRefundReceipt[] = [];
  const disputes: OrderDisputeReceipt[] = [];
  const seenEvents = new Set<string>();
  const creations: {
    input: Stripe.Checkout.SessionCreateParams;
    options: Stripe.RequestOptions;
  }[] = [];
  const persistence: CheckoutPersistence = {
    async reserveCheckout(_pool, input, location) {
      assert.deepEqual(input, intent);
      assert.equal(location, activeConfig.locationKey);
      effects.push("reserve");
      return structuredClone(stored);
    },
    async attachCheckoutSession(_pool, id, sid, expiry) {
      effects.push("attach");
      assert.equal(id, orderId);
      assert.equal(sid, expectedSessionId);
      assert.equal(expiry, stored.checkoutExpiresAt);
      stored.checkoutSessionId = sid;
      stored.state = "open";
      return structuredClone(stored);
    },
    async recoverCheckoutSession(pool, id, sid, expiry) {
      return persistence.attachCheckoutSession(pool, id, sid, expiry);
    },
    async getCheckoutReservation(_pool, id) {
      effects.push("get");
      assert.equal(id, orderId);
      return structuredClone(stored);
    },
    async applyCheckoutPayment(_pool, input) {
      effects.push("paid");
      payments.push(input);
      return stored.state === "expired" ? "reconciliation_required" : "paid";
    },
    async releaseExpiredCheckout(_pool, input) {
      effects.push("expired");
      expiries.push(input);
      return "expired";
    },
    async applyOrderRefund(_pool, input) {
      effects.push("refund");
      refunds.push(input);
      if (seenEvents.has(input.eventId)) return "already_processed";
      seenEvents.add(input.eventId);
      if (input.paymentIntentId === "pi_unknownDashboardCharge")
        return "ignored";
      if (input.refundedMinor > stored.totalMinor)
        return "reconciliation_required";
      stored.refundedMinor = Math.max(
        stored.refundedMinor,
        input.refundedMinor,
      );
      stored.state =
        stored.refundedMinor === stored.totalMinor
          ? "refunded"
          : "partially_refunded";
      return stored.state;
    },
    async applyOrderDispute(_pool, input) {
      effects.push("dispute");
      disputes.push(input);
      if (seenEvents.has(input.eventId)) return "already_processed";
      seenEvents.add(input.eventId);
      if (input.paymentIntentId === "pi_unknownDashboardCharge")
        return "ignored";
      stored.disputeState = input.disputeState;
      return "dispute_updated";
    },
    async markCheckoutReconciliation(_pool, id, reason) {
      assert.equal(id, orderId);
      assert.match(reason, /^[a-z_]+$/);
      effects.push("quarantine");
      stored.state = "reconciliation_required";
    },
    async listPendingCheckoutReservations(_pool, limit) {
      assert(limit >= 1 && limit <= 100);
      effects.push("list");
      return [structuredClone(stored)];
    },
  };
  const provider: CheckoutProvider = {
    webhooks: sdk.webhooks,
    checkout: {
      sessions: {
        async create(input, options) {
          effects.push("create");
          creations.push({ input, options });
          return structuredClone(current);
        },
        async retrieve(id, input) {
          effects.push("retrieve");
          assert.equal(id, expectedSessionId);
          assert.deepEqual(input.expand, ["line_items.data.price.product"]);
          return structuredClone(current);
        },
        async listLineItems(id, input) {
          effects.push("lines");
          assert.equal(id, expectedSessionId);
          assert.equal(input.limit, 100);
          return structuredClone(session(activeConfig.mode).line_items!);
        },
        async expire(id) {
          effects.push("provider-expire");
          assert.equal(id, expectedSessionId);
          current.status = "expired";
          return structuredClone(current);
        },
      },
    },
  };
  const services = createCheckoutServices({
    config: activeConfig,
    pool: {} as Pool,
    provider,
    persistence,
    now: () => clock,
  });
  function webhook(
    type = "checkout.session.completed",
    changes: Record<string, unknown> = {},
    secret = activeConfig.webhookSecret,
    timestamp = clock / 1000,
  ) {
    const payload = JSON.stringify({
      id: "evt_offlineFixture",
      object: "event",
      api_version: sdk.getApiField("version"),
      type,
      livemode: expectedLivemode,
      data: { object: session(activeConfig.mode) },
      ...changes,
    });
    const signature = sdk.webhooks.generateTestHeaderString({
      payload,
      secret,
      timestamp,
    });
    return services.handleWebhook(Buffer.from(payload), signature);
  }
  return {
    stored,
    current,
    effects,
    payments,
    expiries,
    refunds,
    disputes,
    creations,
    persistence,
    provider,
    services,
    webhook,
  };
}

test("real SDK rejects wrong/stale signatures before any persistence/provider effects", async () => {
  for (const options of [
    { secret: "whsec_wrong" },
    { timestamp: clock / 1000 - 301 },
  ]) {
    const h = harness();
    await assert.rejects(
      h.webhook(undefined, {}, options.secret, options.timestamp),
      /signature/i,
    );
    assert.deepEqual(h.effects, []);
  }
});

test("reserve precedes card-only creation using immutable prices, stable identity and stored expiry", async () => {
  const h = harness();
  assert.deepEqual(await h.services.createCheckout(intent), {
    checkoutUrl: h.current.url,
  });
  assert.deepEqual(h.effects.slice(0, 3), ["reserve", "create", "attach"]);
  const { input, options } = h.creations[0]!;
  assert.equal(options.idempotencyKey, orderId);
  assert.deepEqual(input.allowed_payment_method_types, ["card"]);
  assert.equal(
    input.expires_at,
    Math.floor(Date.parse(h.stored.checkoutExpiresAt) / 1000),
  );
  assert.deepEqual(input.metadata, { app: "the-true-hive", orderId });
  assert.equal(input.success_url, "https://shop.example/checkout/return");
  assert.equal(input.cancel_url, "https://shop.example/checkout/cancel");
  assert.equal(input.line_items![0]!.price_data!.unit_amount, 750);
  assert.equal(input.line_items![0]!.quantity, 2);
  await h.services.createCheckout(intent);
  assert.equal(h.creations.length, 1);
});

test("Stripe's g/pay hosted URL attaches and replays the same test session", async () => {
  const h = harness();
  h.current.url = `https://checkout.stripe.com/g/pay/${sessionId}#provider-fragment`;
  assert.deepEqual(await h.services.createCheckout(intent), {
    checkoutUrl: h.current.url,
  });
  assert.equal(h.stored.checkoutSessionId, sessionId);
  assert.deepEqual(await h.services.createCheckout(intent), {
    checkoutUrl: h.current.url,
  });
  assert.equal(h.creations.length, 1);
  assert.equal(h.effects.filter((effect) => effect === "attach").length, 1);
  assert.equal(h.effects.includes("quarantine"), false);
});

test("invalid intents cannot reserve inventory", async () => {
  for (const input of [
    { ...intent, operationId: "not-uuid" },
    { ...intent, totalMinor: 1 },
    { ...intent, lines: [] },
    { ...intent, lines: [...intent.lines, ...intent.lines] },
    { ...intent, lines: [{ variantKey: "../private", quantity: 1 }] },
    { ...intent, lines: [{ variantKey: "soap-bar", quantity: 0 }] },
    { ...intent, lines: [{ variantKey: "soap-bar", quantity: 101 }] },
    { ...intent, lines: [{ variantKey: "soap-bar", quantity: 1.5 }] },
    {
      ...intent,
      lines: [{ variantKey: "soap-bar", quantity: 1, priceMinor: 1 }],
    },
    {
      ...intent,
      lines: Array.from({ length: 21 }, (_, n) => ({
        variantKey: `soap-${n}`,
        quantity: 1,
      })),
    },
  ]) {
    const h = harness();
    await assert.rejects(h.services.createCheckout(input));
    assert.deepEqual(h.effects, []);
  }
});

test("uncertain create retries the identical provider intent without inventing an order or releasing stock", async () => {
  const h = harness();
  h.provider.checkout.sessions.create = async (input, options) => {
    h.effects.push("create");
    h.creations.push({ input, options });
    throw new Error("private-provider-timeout");
  };
  await assert.rejects(h.services.createCheckout(intent), /unavailable/i);
  assert.deepEqual(h.effects, ["reserve", "create", "quarantine"]);
  assert.equal(h.creations[0]!.options.idempotencyKey, orderId);
  await assert.rejects(h.services.createCheckout(intent));
  assert.equal(h.creations.length, 2);
  assert.deepEqual(h.creations[1], h.creations[0]);
  assert.equal(h.expiries.length, 0);
});

test("uncertain attach retains the hold; a failed quarantine still retries the original provider key", async () => {
  const h = harness();
  h.persistence.attachCheckoutSession = async () => {
    h.effects.push("attach");
    throw new Error("private-db-timeout");
  };
  h.persistence.markCheckoutReconciliation = async () => {
    h.effects.push("quarantine");
    throw new Error("private-db-outage");
  };
  await assert.rejects(h.services.createCheckout(intent));
  await assert.rejects(h.services.createCheckout(intent));
  assert.equal(h.creations.length, 2);
  assert(
    h.creations.every(({ options }) => options.idempotencyKey === orderId),
  );
  assert(
    h.creations.every(({ input }) => input.expires_at === h.current.expires_at),
  );
  assert.equal(h.expiries.length, 0);
});

test("stored expiry inside provider minimum is quarantined, never extended or locally released", async () => {
  const h = harness();
  h.stored.checkoutExpiresAt = new Date(clock + 1_800_000).toISOString();
  await assert.rejects(h.services.createCheckout(intent));
  assert.deepEqual(h.effects, ["reserve", "quarantine"]);
  assert.equal(h.expiries.length, 0);
});

test("matching terminal replay acknowledges settled or released state without provider calls", async () => {
  for (const state of ["paid", "picked_up", "expired"] as const) {
    const h = harness();
    h.stored.state = state;
    h.stored.checkoutSessionId = sessionId;
    h.stored.checkoutExpiresAt = new Date(clock - 86_400_000).toISOString();
    assert.deepEqual(await h.services.createCheckout(intent), {
      terminal: {
        outcome: state === "expired" ? "released" : "settled",
        operationId: orderId,
        lines: intent.lines,
      },
    });
    assert.deepEqual(h.effects, ["reserve"]);
    assert.equal(h.creations.length, 0);
    assert.equal(h.payments.length, 0);
    assert.equal(h.expiries.length, 0);
  }
});

test("mismatched persisted terminal identities or line payloads never acknowledge another intent", async () => {
  for (const mismatch of ["identity", "quantity", "variant"]) {
    const h = harness();
    h.stored.state = "paid";
    if (mismatch === "identity")
      h.stored.id = "10000000-0000-4000-8000-000000000001";
    if (mismatch === "variant") h.stored.lines[0]!.variantKey = "other-variant";
    if (mismatch === "quantity") {
      h.stored.lines[0]!.quantity = 3;
      h.stored.subtotalMinor = 2250;
      h.stored.totalMinor = 2250;
    }
    await assert.rejects(h.services.createCheckout(intent));
    assert.deepEqual(h.effects, ["reserve"]);
    assert.equal(h.creations.length, 0);
  }
});

test("completed/expired provider sessions without terminal persisted state remain quarantined", async () => {
  for (const status of ["complete", "expired"] as const) {
    const h = harness();
    h.stored.checkoutSessionId = sessionId;
    h.stored.state = "reconciliation_required";
    h.current.status = status;
    await assert.rejects(h.services.createCheckout(intent));
    assert.equal(h.creations.length, 0);
  }
});

test("unsafe or live hosted session responses never escape as checkout redirects", async () => {
  for (const change of [
    { url: "https://checkout.stripe.com.attacker.example/c/pay/foo" },
    { url: "http://checkout.stripe.com/c/pay/foo" },
    { url: "https://name:password@checkout.stripe.com/c/pay/foo" },
    { url: "javascript:alert(1)" },
    { url: `https://checkout.stripe.com/g/pay/${sessionId}-other` },
    { url: `https://checkout.stripe.com/g/pay/${sessionId}/extra` },
    {
      url: `https://checkout.stripe.com/g/pay/${sessionId}?redirect=elsewhere`,
    },
    { url: `https://checkout.stripe.com/other/pay/${sessionId}` },
    { livemode: true },
    { expires_at: Math.floor(clock / 1000 + 7200) },
  ]) {
    const h = harness();
    Object.assign(h.current, change);
    await assert.rejects(h.services.createCheckout(intent));
    assert(h.effects.includes("quarantine"));
    assert.equal(h.expiries.length, 0);
  }
});

test("verified completed event freshly retrieves associated session before durable payment", async () => {
  const h = harness();
  h.stored.checkoutSessionId = sessionId;
  h.stored.state = "open";
  h.current.status = "complete";
  h.current.payment_status = "paid";
  assert.deepEqual(await h.webhook(), { result: "paid" });
  assert.deepEqual(h.effects, ["get", "retrieve", "paid"]);
  assert.deepEqual(h.payments, [
    {
      eventId: "evt_offlineFixture",
      orderId,
      sessionId,
      paymentIntentId: "pi_offlineFixture",
      subtotalMinor: 1500,
      discountMinor: 0,
      taxMinor: 0,
      totalMinor: 1500,
      currency: "USD",
      customerEmailHash: null,
      receiptReference: "pi_offlineFixture",
    },
  ]);
  await h.webhook(undefined, { id: "evt_distinctSuccess" });
  assert.equal(h.payments.length, 2);
  assert.equal(h.payments[1]!.eventId, "evt_distinctSuccess");
});

test("mode/account/version/object association mismatches are durably quarantined, not paid", async () => {
  for (const change of [
    { livemode: true },
    { account: "acct_unexpected" },
    { context: "acct_unexpected" },
    { api_version: "2020-08-27" },
    { data: { object: { ...session(), id: "cs_test_unrelated" } } },
    { data: { object: { ...session(), object: "payment_intent" } } },
  ]) {
    const h = harness();
    h.stored.checkoutSessionId = sessionId;
    h.current.status = "complete";
    h.current.payment_status = "paid";
    assert.deepEqual(await h.webhook(undefined, change), {
      result: "reconciliation_required",
    });
    assert(h.effects.includes("quarantine"));
    assert.equal(h.payments.length, 0);
    assert.equal(h.expiries.length, 0);
  }
});

test("fresh session/amount/currency/line snapshots must agree exactly with the persisted order", async () => {
  for (const change of [
    (s: Stripe.Checkout.Session) => {
      s.livemode = true;
    },
    (s: Stripe.Checkout.Session) => {
      s.id = "cs_test_unrelated";
    },
    (s: Stripe.Checkout.Session) => {
      s.metadata = { app: "other", orderId };
    },
    (s: Stripe.Checkout.Session) => {
      s.client_reference_id = "unrelated";
    },
    (s: Stripe.Checkout.Session) => {
      s.amount_total = 1499;
    },
    (s: Stripe.Checkout.Session) => {
      s.currency = "eur";
    },
    (s: Stripe.Checkout.Session) => {
      s.line_items!.data[0]!.quantity = 1;
    },
    (s: Stripe.Checkout.Session) => {
      s.line_items!.data[0]!.price!.unit_amount = 749;
    },
    (s: Stripe.Checkout.Session) => {
      s.payment_method_types = ["us_bank_account"];
    },
    (s: Stripe.Checkout.Session) => {
      s.line_items!.data[0]!.price!.product = "prod_not_expanded";
    },
  ]) {
    const h = harness();
    h.stored.checkoutSessionId = sessionId;
    h.current.status = "complete";
    h.current.payment_status = "paid";
    change(h.current);
    assert.deepEqual(await h.webhook(), { result: "reconciliation_required" });
    assert.equal(h.payments.length, 0);
    assert.equal(h.expiries.length, 0);
  }
});

test("completed but unpaid and open-overdue sessions are not payment or expiry proof", async () => {
  for (const status of ["complete", "open"] as const) {
    const h = harness();
    h.stored.checkoutSessionId = sessionId;
    h.current.status = status;
    await h.webhook("checkout.session.expired");
    assert.equal(h.payments.length, 0);
    assert.equal(h.expiries.length, 0);
    assert(h.effects.includes("quarantine"));
  }
});

test("only freshly confirmed expired AND unpaid sessions release through the core", async () => {
  const h = harness();
  h.stored.checkoutSessionId = sessionId;
  h.current.status = "expired";
  assert.deepEqual(await h.webhook("checkout.session.expired"), {
    result: "expired",
  });
  assert.deepEqual(h.effects, ["get", "retrieve", "expired"]);
  assert.equal(h.expiries[0]!.sessionId, sessionId);
  const paidExpired = harness();
  paidExpired.stored.checkoutSessionId = sessionId;
  paidExpired.current.status = "expired";
  paidExpired.current.payment_status = "paid";
  assert.deepEqual(await paidExpired.webhook("checkout.session.expired"), {
    result: "reconciliation_required",
  });
  assert.equal(paidExpired.expiries.length, 0);
});

test("late paid sessions after release defer to core reconciliation, never allocate again", async () => {
  const h = harness();
  h.stored.checkoutSessionId = sessionId;
  h.stored.state = "expired";
  h.current.status = "complete";
  h.current.payment_status = "paid";
  assert.deepEqual(await h.webhook(), { result: "reconciliation_required" });
  assert.equal(h.creations.length, 0);
  assert.equal(h.expiries.length, 0);
  assert.equal(h.payments.length, 1);
});

test("unsupported asynchronous events never change payment or stock", async () => {
  for (const type of [
    "checkout.session.async_payment_succeeded",
    "checkout.session.async_payment_failed",
    "payment_intent.created",
  ]) {
    const h = harness();
    assert.deepEqual(await h.webhook(type), { result: "ignored" });
    assert.deepEqual(h.effects, []);
  }
});

test("provider/DB failures are retryable and cannot be acknowledged as durable processing", async () => {
  for (const failure of ["retrieve", "payment", "quarantine"] as const) {
    const h = harness();
    h.stored.checkoutSessionId = sessionId;
    h.current.status = "complete";
    h.current.payment_status = "paid";
    if (failure === "retrieve") {
      h.provider.checkout.sessions.retrieve = async () => {
        throw new Error("private-provider-error");
      };
    } else if (failure === "payment") {
      h.persistence.applyCheckoutPayment = async () => {
        throw new Error("private-db-error");
      };
    } else {
      h.current.amount_total = 1;
      h.persistence.markCheckoutReconciliation = async () => {
        throw new Error("private-db-error");
      };
    }
    await assert.rejects(h.webhook(), /unavailable/i);
  }
});

test("fresh retrieval paginates bounded line items instead of trusting a truncated list", async () => {
  const h = harness();
  h.stored.checkoutSessionId = sessionId;
  h.current.status = "complete";
  h.current.payment_status = "paid";
  h.current.line_items!.has_more = true;
  h.current.line_items!.data = [];
  assert.deepEqual(await h.webhook(), { result: "paid" });
  assert(h.effects.includes("lines"));
});

test("malformed authoritative merchandise associations are durably quarantined", async () => {
  for (const change of [
    (s: Stripe.Checkout.Session) => {
      delete (s.line_items!.data[0]!.price!.product as Partial<Stripe.Product>)
        .metadata;
    },
    (s: Stripe.Checkout.Session) => {
      delete (s.line_items as Partial<Stripe.ApiList<Stripe.LineItem>>).data;
    },
  ]) {
    const h = harness();
    h.stored.checkoutSessionId = sessionId;
    h.current.status = "complete";
    h.current.payment_status = "paid";
    change(h.current);
    assert.deepEqual(await h.webhook(), { result: "reconciliation_required" });
    assert.equal(h.payments.length, 0);
    assert.equal(h.expiries.length, 0);
  }
});

test("live unsupported events are rejected rather than accepted as a test-mode delivery", async () => {
  const h = harness();
  await assert.rejects(h.webhook("charge.refunded", { livemode: true }));
  assert.deepEqual(h.effects, []);
});

test("reconciliation keeps unknown sessions flagged without guessing release", async () => {
  const h = harness();
  const summary = await h.services.reconcilePending(10);
  assert.equal(summary.quarantined, 1);
  assert.deepEqual(h.effects, ["list", "quarantine"]);
  assert.equal(h.expiries.length, 0);
});

test("reconciliation expires overdue open sessions then re-fetches before releasing", async () => {
  const h = harness();
  h.stored.checkoutSessionId = sessionId;
  h.stored.checkoutExpiresAt = new Date(clock - 1000).toISOString();
  h.current.expires_at = Math.floor(
    Date.parse(h.stored.checkoutExpiresAt) / 1000,
  );
  const summary = await h.services.reconcilePending(10);
  assert.equal(summary.settled, 1);
  assert.deepEqual(h.effects, [
    "list",
    "retrieve",
    "provider-expire",
    "retrieve",
    "expired",
  ]);
});

test("payment racing provider expiry is settled, not released", async () => {
  const h = harness();
  h.stored.checkoutSessionId = sessionId;
  h.stored.checkoutExpiresAt = new Date(clock - 1000).toISOString();
  h.current.expires_at = Math.floor(
    Date.parse(h.stored.checkoutExpiresAt) / 1000,
  );
  h.provider.checkout.sessions.expire = async () => {
    h.effects.push("provider-expire");
    h.current.status = "complete";
    h.current.payment_status = "paid";
    throw new Error("already complete");
  };
  const summary = await h.services.reconcilePending(10);
  assert.equal(summary.settled, 1);
  assert.equal(h.payments.length, 1);
  assert.equal(h.expiries.length, 0);
  assert.match(h.payments[0]!.eventId, /^reconcile_[a-f0-9]{64}$/);
});

test("public checkout enforces exact storefront/Origin and attempt budget before reading/reserving", async () => {
  const effects: string[] = [];
  const handler = createCheckoutHandler({
    getConfig: () => config,
    readJsonBody: async () => {
      effects.push("body");
      return intent;
    },
    getServices: async () => {
      effects.push("services");
      return harness().services;
    },
    allowAttempt: () => true,
  });
  for (const [url, origin] of [
    ["https://shop.example/api/checkout", ""],
    [
      "https://shop.example/api/checkout",
      "https://shop.example.attacker.example",
    ],
    ["https://inventory.example/api/checkout", config.siteOrigin],
  ] as const) {
    const response = await handler(
      new Request(url, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify(intent),
      }),
    );
    assert.equal(response.status, 403);
    assert.deepEqual(effects, []);
  }
  const blocked = createCheckoutHandler({
    getConfig: () => config,
    readJsonBody: async () => {
      effects.push("body");
      return intent;
    },
    getServices: async () => harness().services,
    allowAttempt: () => false,
  });
  assert.equal(
    (
      await blocked(
        new Request("https://shop.example/api/checkout", {
          method: "POST",
          headers: { Origin: config.siteOrigin },
          body: "{}",
        }),
      )
    ).status,
    429,
  );
  assert.deepEqual(effects, []);
});

test("attempt limiter is bounded without trusting forwarded identity and resets on its clock", () => {
  let now = clock;
  const allow = createCheckoutAttemptLimiter(() => now, 2, 1000);
  assert.equal(allow(), true);
  assert.equal(allow(), true);
  assert.equal(allow(), false);
  now += 1001;
  assert.equal(allow(), true);
});

test("checkout route uses bounded JSON and returns only checkoutUrl; errors cannot leak secrets", async () => {
  const h = harness();
  const handler = createCheckoutHandler({
    getConfig: () => config,
    allowAttempt: () => true,
    readJsonBody: async (request, max) => {
      assert.equal(max, 8192);
      return request.json();
    },
    getServices: async () => h.services,
  });
  const request = () =>
    new Request("https://shop.example/api/checkout", {
      method: "POST",
      headers: {
        Origin: config.siteOrigin,
        "Content-Type": "application/json",
        ...buyerHeaders(config.siteOrigin),
      },
      body: JSON.stringify(intent),
    });
  const response = await handler(request());
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { checkoutUrl: h.current.url });
  h.persistence.reserveCheckout = async () => {
    throw new Error("sk_test_privateSentinel");
  };
  const failed = await handler(request());
  assert.equal(failed.status, 503);
  assert(!(await failed.text()).includes("privateSentinel"));
});

test("checkout route returns only the same-intent terminal acknowledgment after trusted replay", async () => {
  for (const state of ["paid", "picked_up", "expired"] as const) {
    const h = harness();
    h.stored.state = state;
    const handler = createCheckoutHandler({
      getConfig: () => config,
      allowAttempt: () => true,
      readJsonBody: async (request) => request.json(),
      getServices: async () => h.services,
    });
    const response = await handler(
      new Request("https://shop.example/api/checkout", {
        method: "POST",
        headers: {
          Origin: config.siteOrigin,
          "Content-Type": "application/json",
          ...buyerHeaders(config.siteOrigin),
        },
        body: JSON.stringify(intent),
      }),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), {
      terminal: {
        outcome: state === "expired" ? "released" : "settled",
        operationId: orderId,
        lines: intent.lines,
      },
    });
    assert.deepEqual(h.effects, ["reserve"]);
    assert.equal(h.creations.length, 0);
  }
});

test("terminal replay cannot bypass a canonical payload conflict from reservation authority", async () => {
  const h = harness();
  h.stored.state = "expired";
  h.persistence.reserveCheckout = async (_pool, input) => {
    h.effects.push("reserve");
    assert.equal(input.operationId, intent.operationId);
    assert.notDeepEqual(input.lines, intent.lines);
    throw new OrderConflictError(
      "This operation ID was used for a different checkout.",
    );
  };
  const handler = createCheckoutHandler({
    getConfig: () => config,
    allowAttempt: () => true,
    readJsonBody: async (request) => request.json(),
    getServices: async () => h.services,
  });
  const response = await handler(
    new Request("https://shop.example/api/checkout", {
      method: "POST",
      headers: {
        Origin: config.siteOrigin,
        "Content-Type": "application/json",
        ...buyerHeaders(config.siteOrigin),
      },
      body: JSON.stringify({
        ...intent,
        lines: [{ variantKey: "soap-bar", quantity: 3 }],
      }),
    }),
  );
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), {
    error: {
      code: "CHECKOUT_UNAVAILABLE",
      message: "Checkout cannot be completed.",
    },
  });
  assert.deepEqual(h.effects, ["reserve"]);
  assert.equal(h.creations.length, 0);
});

test("webhook route passes unparsed raw bytes with the stream bound and awaits durable handling", async () => {
  const h = harness();
  h.stored.checkoutSessionId = sessionId;
  h.current.status = "complete";
  h.current.payment_status = "paid";
  const payload = JSON.stringify({
    id: "evt_routeFixture",
    object: "event",
    api_version: sdk.getApiField("version"),
    type: "checkout.session.completed",
    livemode: false,
    data: { object: session() },
  });
  const signature = sdk.webhooks.generateTestHeaderString({
    payload,
    secret: config.webhookSecret,
    timestamp: clock / 1000,
  });
  const effects: string[] = [];
  const handler = createStripeWebhookHandler({
    getConfig: () => config,
    readRawBody: async (request, max) => {
      assert.equal(max, 262144);
      effects.push("raw");
      return new Uint8Array(await request.arrayBuffer());
    },
    getServices: async () => h.services,
  });
  const request = (sig: string) =>
    new Request("https://shop.example/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": sig, "Content-Type": "application/json" },
      body: payload,
    });
  const bad = await handler(request("invalid-signature"));
  assert.equal(bad.status, 400);
  assert.deepEqual(h.effects, []);
  h.persistence.applyCheckoutPayment = async () => {
    throw new Error("private-db-outage");
  };
  const outage = await handler(request(signature));
  assert.equal(outage.status, 503);
  assert.equal(h.expiries.length, 0);
  assert.deepEqual(effects, ["raw", "raw"]);
});

test("streamed oversized webhook bytes are rejected before SDK/persistence effects, not by JSON length", async () => {
  const h = harness();
  const bytes = new TextEncoder().encode("é".repeat(131073));
  const handler = createStripeWebhookHandler({
    getConfig: () => config,
    readRawBody: async (request) => new Uint8Array(await request.arrayBuffer()),
    getServices: async () => h.services,
  });
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes.subarray(0, 130000));
      controller.enqueue(bytes.subarray(130000));
      controller.close();
    },
  });
  const request = new Request("https://shop.example/api/webhooks/stripe", {
    method: "POST",
    headers: {
      "stripe-signature": "unused",
      "Content-Type": "application/json",
    },
    body,
    duplex: "half",
  } as RequestInit);
  assert.equal((await handler(request)).status, 413);
  assert.deepEqual(h.effects, []);
});

test("CLI bounds private-environment batches and closes resources without IDs/keys in arguments", async () => {
  const environment = {
    CHECKOUT_MODE: "stripe-test",
    INVENTORY_ENABLED: "true",
    CATALOG_SOURCE: "database",
    DATABASE_URL: "postgresql://offline:offline@db.example/hive",
    ADMIN_DATABASE_URL: "postgresql://offline_writer:offline@db.example/hive",
    CHECKOUT_LOCATION_KEY: config.locationKey,
    SITE_URL: config.siteOrigin,
    STRIPE_SECRET_KEY: config.secretKey,
    STRIPE_WEBHOOK_SECRET: config.webhookSecret,
    RECONCILE_CHECKOUT_LIMIT: "10",
  };
  const effects: string[] = [];
  const summary = await runCheckoutReconciliation({
    environment,
    openRuntime: async () => ({
      services: {
        async reconcilePending(limit) {
          assert.equal(limit, 10);
          effects.push("batch");
          return {
            checked: 1,
            settled: 0,
            pending: 0,
            quarantined: 1,
            failed: 0,
          };
        },
      },
      async close() {
        effects.push("close");
      },
    }),
  });
  assert.equal(summary.quarantined, 1);
  assert.deepEqual(effects, ["batch", "close"]);
  await assert.rejects(
    runCheckoutReconciliation({
      environment: { ...environment, RECONCILE_CHECKOUT_LIMIT: "101" },
      openRuntime: async () => {
        assert.fail("invalid batch must not open dependencies");
      },
    }),
  );
});

test("stripe-live creates, replays, and settles cs_live_ livemode sessions across checkout and webhooks", async () => {
  const h = harness(liveConfig);
  assert.deepEqual(await h.services.createCheckout(intent), {
    checkoutUrl: `https://checkout.stripe.com/c/pay/${liveSessionId}`,
  });
  assert.equal(h.stored.checkoutSessionId, liveSessionId);
  assert.deepEqual(await h.services.createCheckout(intent), {
    checkoutUrl: `https://checkout.stripe.com/c/pay/${liveSessionId}`,
  });
  assert.equal(h.creations.length, 1);

  h.current.url = `https://checkout.stripe.com/g/pay/${liveSessionId}#live-fragment`;
  assert.deepEqual(await h.services.createCheckout(intent), {
    checkoutUrl: h.current.url,
  });

  h.current.status = "complete";
  h.current.payment_status = "paid";
  h.current.payment_intent = {
    id: "pi_liveFixture",
    object: "payment_intent",
    livemode: true,
  } as unknown as Stripe.PaymentIntent;
  assert.deepEqual(await h.webhook("checkout.session.completed"), {
    result: "paid",
  });
  assert.deepEqual(h.payments, [
    {
      eventId: "evt_offlineFixture",
      orderId,
      sessionId: liveSessionId,
      paymentIntentId: "pi_liveFixture",
      subtotalMinor: 1500,
      discountMinor: 0,
      taxMinor: 0,
      totalMinor: 1500,
      currency: "USD",
      customerEmailHash: null,
      receiptReference: "pi_liveFixture",
    },
  ]);

  const recovering = harness(liveConfig);
  recovering.current.status = "complete";
  recovering.current.payment_status = "paid";
  assert.deepEqual(await recovering.webhook("checkout.session.completed"), {
    result: "paid",
  });
  assert.equal(recovering.stored.checkoutSessionId, liveSessionId);
  assert.equal(recovering.payments.length, 1);

  const expiring = harness(liveConfig);
  expiring.stored.checkoutSessionId = liveSessionId;
  expiring.current.status = "expired";
  expiring.current.payment_status = "unpaid";
  assert.deepEqual(await expiring.webhook("checkout.session.expired"), {
    result: "expired",
  });
  assert.equal(expiring.expiries[0]!.sessionId, liveSessionId);

  const ignored = harness(liveConfig);
  assert.deepEqual(await ignored.webhook("payment_intent.created"), {
    result: "ignored",
  });
  assert.deepEqual(ignored.effects, []);
});

test("stripe-live strictly quarantines test sessions, cross-mode objects, and rejects test-mode webhooks", async () => {
  for (const change of [
    { id: sessionId, url: `https://checkout.stripe.com/c/pay/${sessionId}` },
    { livemode: false },
  ]) {
    const h = harness(liveConfig);
    Object.assign(h.current, change);
    await assert.rejects(h.services.createCheckout(intent), (err: unknown) => {
      assert(err instanceof Error);
      assert.match(err.message, /unavailable/i);
      assert.doesNotMatch(err.message, /test checkout/i);
      return true;
    });
    assert(h.effects.includes("quarantine"));
    assert.equal(h.payments.length, 0);
  }

  const storedTest = harness(liveConfig);
  storedTest.stored.checkoutSessionId = sessionId;
  storedTest.stored.state = "open";
  await assert.rejects(storedTest.services.createCheckout(intent));
  assert(storedTest.effects.includes("quarantine"));
  assert.equal(storedTest.effects.includes("retrieve"), false);

  const testUnsupported = harness(liveConfig);
  await assert.rejects(
    testUnsupported.webhook("charge.refunded", { livemode: false }),
    (err: unknown) => {
      assert(err instanceof Error);
      assert.match(err.message, /live-mode/i);
      assert.doesNotMatch(err.message, /test-mode/i);
      return true;
    },
  );
  assert.deepEqual(testUnsupported.effects, []);

  for (const change of [
    { livemode: false },
    { data: { object: session("stripe-test") } },
    {
      data: {
        object: { ...session("stripe-live"), id: sessionId },
      },
    },
  ]) {
    const h = harness(liveConfig);
    h.stored.checkoutSessionId = liveSessionId;
    h.current.status = "complete";
    h.current.payment_status = "paid";
    assert.deepEqual(await h.webhook("checkout.session.completed", change), {
      result: "reconciliation_required",
    });
    assert(h.effects.includes("quarantine"));
    assert.equal(h.payments.length, 0);
  }

  for (const mutate of [
    (s: Stripe.Checkout.Session) => {
      s.livemode = false;
    },
    (s: Stripe.Checkout.Session) => {
      s.id = sessionId;
    },
    (s: Stripe.Checkout.Session) => {
      (s.line_items!.data[0]!.price!.product as Stripe.Product).livemode =
        false;
    },
    (s: Stripe.Checkout.Session) => {
      s.line_items!.data[0]!.price!.livemode = false;
    },
    (s: Stripe.Checkout.Session) => {
      s.payment_intent = {
        id: "pi_crossMode",
        object: "payment_intent",
        livemode: false,
      } as unknown as Stripe.PaymentIntent;
    },
  ]) {
    const h = harness(liveConfig);
    h.stored.checkoutSessionId = liveSessionId;
    h.current.status = "complete";
    h.current.payment_status = "paid";
    mutate(h.current);
    assert.deepEqual(await h.webhook("checkout.session.completed"), {
      result: "reconciliation_required",
    });
    assert(h.effects.includes("quarantine"));
    assert.equal(h.payments.length, 0);
  }

  const testModeLiveSessionId = harness(config);
  testModeLiveSessionId.current.id = liveSessionId;
  testModeLiveSessionId.current.url = `https://checkout.stripe.com/c/pay/${liveSessionId}`;
  await assert.rejects(testModeLiveSessionId.services.createCheckout(intent));
  assert(testModeLiveSessionId.effects.includes("quarantine"));

  const testModeLiveIntent = harness(config);
  testModeLiveIntent.stored.checkoutSessionId = sessionId;
  testModeLiveIntent.current.status = "complete";
  testModeLiveIntent.current.payment_status = "paid";
  testModeLiveIntent.current.payment_intent = {
    id: "pi_liveInTest",
    object: "payment_intent",
    livemode: true,
  } as unknown as Stripe.PaymentIntent;
  assert.deepEqual(
    await testModeLiveIntent.webhook("checkout.session.completed"),
    { result: "reconciliation_required" },
  );
  assert.equal(testModeLiveIntent.payments.length, 0);
});

test("HTTP checkout and webhook routes support stripe-live, fail closed when disabled, and omit test-checkout copy", async () => {
  const h = harness(liveConfig);
  const checkoutHandler = createCheckoutHandler({
    getConfig: () => liveConfig,
    allowAttempt: () => true,
    readJsonBody: async (request) => request.json(),
    getServices: async () => h.services,
  });
  const liveRequest = () =>
    new Request("https://shop.example/api/checkout", {
      method: "POST",
      headers: {
        Origin: liveConfig.siteOrigin,
        "Content-Type": "application/json",
        ...buyerHeaders(liveConfig.siteOrigin),
      },
      body: JSON.stringify(intent),
    });
  const created = await checkoutHandler(liveRequest());
  assert.equal(created.status, 200);
  assert.deepEqual(await created.json(), {
    checkoutUrl: `https://checkout.stripe.com/c/pay/${liveSessionId}`,
  });

  h.persistence.reserveCheckout = async () => {
    throw new OrderConflictError("conflict");
  };
  const conflict = await checkoutHandler(liveRequest());
  assert.equal(conflict.status, 409);
  const conflictBody = await conflict.json();
  assert.equal(conflictBody.error.code, "CHECKOUT_UNAVAILABLE");
  assert.doesNotMatch(conflictBody.error.message, /test checkout/i);

  h.persistence.reserveCheckout = async () => {
    throw new Error("unexpected");
  };
  const failed = await checkoutHandler(liveRequest());
  assert.equal(failed.status, 503);
  assert.doesNotMatch((await failed.json()).error.message, /test checkout/i);

  const disabledCheckout = createCheckoutHandler({
    getConfig: () => ({ mode: "disabled" }),
    allowAttempt: () => true,
    readJsonBody: async () => intent,
    getServices: async () => h.services,
  });
  const disabledCheckoutResponse = await disabledCheckout(liveRequest());
  assert.equal(disabledCheckoutResponse.status, 503);
  const disabledCheckoutBody = await disabledCheckoutResponse.json();
  assert.equal(disabledCheckoutBody.error.code, "CHECKOUT_DISABLED");
  assert.doesNotMatch(disabledCheckoutBody.error.message, /test checkout/i);

  const wh = harness(liveConfig);
  wh.stored.checkoutSessionId = liveSessionId;
  wh.current.status = "complete";
  wh.current.payment_status = "paid";
  const payload = JSON.stringify({
    id: "evt_liveRouteFixture",
    object: "event",
    api_version: sdk.getApiField("version"),
    type: "checkout.session.completed",
    livemode: true,
    data: { object: session("stripe-live") },
  });
  const signature = sdk.webhooks.generateTestHeaderString({
    payload,
    secret: liveConfig.webhookSecret,
    timestamp: clock / 1000,
  });
  const webhookHandler = createStripeWebhookHandler({
    getConfig: () => liveConfig,
    readRawBody: async (request) => new Uint8Array(await request.arrayBuffer()),
    getServices: async () => wh.services,
  });
  const webhookResponse = await webhookHandler(
    new Request("https://shop.example/api/webhooks/stripe", {
      method: "POST",
      headers: {
        "stripe-signature": signature,
        "Content-Type": "application/json",
      },
      body: payload,
    }),
  );
  assert.equal(webhookResponse.status, 200);
  assert.deepEqual(await webhookResponse.json(), {
    received: true,
    result: "paid",
  });

  const wrongModePayload = JSON.stringify({
    id: "evt_wrongModeRouteFixture",
    object: "event",
    api_version: sdk.getApiField("version"),
    type: "charge.refunded",
    livemode: false,
    data: { object: {} },
  });
  const wrongModeSignature = sdk.webhooks.generateTestHeaderString({
    payload: wrongModePayload,
    secret: liveConfig.webhookSecret,
    timestamp: clock / 1000,
  });
  const wrongModeResponse = await webhookHandler(
    new Request("https://shop.example/api/webhooks/stripe", {
      method: "POST",
      headers: {
        "stripe-signature": wrongModeSignature,
        "Content-Type": "application/json",
      },
      body: wrongModePayload,
    }),
  );
  assert.equal(wrongModeResponse.status, 400);
  const wrongModeBody = await wrongModeResponse.json();
  assert.equal(wrongModeBody.error.code, "INVALID_MODE");
  assert.doesNotMatch(wrongModeBody.error.message, /test-mode/i);

  const disabledWebhook = createStripeWebhookHandler({
    getConfig: () => ({ mode: "disabled" }),
    readRawBody: async (request) => new Uint8Array(await request.arrayBuffer()),
    getServices: async () => wh.services,
  });
  const disabledWebhookResponse = await disabledWebhook(
    new Request("https://shop.example/api/webhooks/stripe", {
      method: "POST",
      headers: { "stripe-signature": signature },
      body: payload,
    }),
  );
  assert.equal(disabledWebhookResponse.status, 503);
  const disabledWebhookBody = await disabledWebhookResponse.json();
  assert.equal(disabledWebhookBody.error.code, "CHECKOUT_DISABLED");
  assert.doesNotMatch(disabledWebhookBody.error.message, /test checkout/i);
});

test("reconciliation supports stripe-live CLI runs and quarantines cross-mode sessions", async () => {
  const crossMode = harness(liveConfig);
  crossMode.stored.checkoutSessionId = sessionId;
  const crossSummary = await crossMode.services.reconcilePending(10);
  assert.equal(crossSummary.quarantined, 1);
  assert.deepEqual(crossMode.effects, ["list", "quarantine"]);
  assert.equal(crossMode.expiries.length, 0);

  const liveReconcile = harness(liveConfig);
  liveReconcile.stored.checkoutSessionId = liveSessionId;
  liveReconcile.stored.checkoutExpiresAt = new Date(clock - 1000).toISOString();
  liveReconcile.current.expires_at = Math.floor(
    Date.parse(liveReconcile.stored.checkoutExpiresAt) / 1000,
  );
  const settledSummary = await liveReconcile.services.reconcilePending(10);
  assert.equal(settledSummary.settled, 1);
  assert.equal(liveReconcile.expiries[0]!.sessionId, liveSessionId);

  const liveEnvironment = {
    CHECKOUT_MODE: "stripe-live",
    INVENTORY_ENABLED: "true",
    CATALOG_SOURCE: "database",
    DATABASE_URL: "postgresql://offline:offline@db.example/hive",
    ADMIN_DATABASE_URL: "postgresql://offline_writer:offline@db.example/hive",
    CHECKOUT_LOCATION_KEY: liveConfig.locationKey,
    SITE_URL: liveConfig.siteOrigin,
    STRIPE_SECRET_KEY: liveConfig.secretKey,
    STRIPE_WEBHOOK_SECRET: liveConfig.webhookSecret,
    RECONCILE_CHECKOUT_LIMIT: "15",
  };
  const effects: string[] = [];
  const summary = await runCheckoutReconciliation({
    environment: liveEnvironment,
    openRuntime: async (resolved) => {
      assert.equal(resolved.mode, "stripe-live");
      assert.equal(resolved.locationKey, liveConfig.locationKey);
      return {
        services: {
          async reconcilePending(limit) {
            assert.equal(limit, 15);
            effects.push("live-batch");
            return {
              checked: 2,
              settled: 2,
              pending: 0,
              quarantined: 0,
              failed: 0,
            };
          },
        },
        async close() {
          effects.push("close");
        },
      };
    },
  });
  assert.equal(summary.settled, 2);
  assert.deepEqual(effects, ["live-batch", "close"]);

  await assert.rejects(
    runCheckoutReconciliation({
      environment: { ...liveEnvironment, CHECKOUT_MODE: "disabled" },
      openRuntime: async () => {
        assert.fail("disabled mode must not open reconciliation runtime");
      },
    }),
  );
});

test("tax-enabled checkout passes automatic_tax, billing_address_collection, explicit tax_behavior and optional tax_code without guessing", async () => {
  const h = harness(taxConfig);
  h.stored.lines[0]!.stripeTaxCode = "txcd_35010000";
  h.stored.lines[0]!.taxBehavior = "inclusive";
  h.current.automatic_tax = {
    enabled: true,
    liability: null,
    provider: null,
    status: "requires_location_inputs",
  };
  assert.deepEqual(await h.services.createCheckout(intent), {
    checkoutUrl: h.current.url,
  });
  const params = h.creations[0]!.input;
  assert.deepEqual(params.automatic_tax, { enabled: true });
  assert.equal(params.billing_address_collection, "auto");
  assert.equal(params.line_items![0]!.price_data!.tax_behavior, "inclusive");
  assert.equal(
    params.line_items![0]!.price_data!.product_data!.tax_code,
    "txcd_35010000",
  );

  // Without product tax metadata: defaults tax_behavior to exclusive and omits tax_code (never guesses).
  const uncoded = harness(taxConfig);
  uncoded.current.automatic_tax = {
    enabled: true,
    liability: null,
    provider: null,
    status: null,
  };
  assert.deepEqual(await uncoded.services.createCheckout(intent), {
    checkoutUrl: uncoded.current.url,
  });
  const uncodedParams = uncoded.creations[0]!.input;
  assert.equal(
    uncodedParams.line_items![0]!.price_data!.tax_behavior,
    "exclusive",
  );
  assert.equal(
    "tax_code" in uncodedParams.line_items![0]!.price_data!.product_data!,
    false,
  );
});

test("tax-enabled checkout settles taxable and zero-tax exempt payments with normalized email hash and receipt reference", async () => {
  // Taxable order: subtotal 1500 + tax 146 = total 1646
  const taxable = harness(taxConfig);
  taxable.stored.checkoutSessionId = sessionId;
  taxable.stored.state = "open";
  taxable.current.status = "complete";
  taxable.current.payment_status = "paid";
  taxable.current.automatic_tax = {
    enabled: true,
    liability: null,
    provider: null,
    status: "complete",
  };
  taxable.current.amount_subtotal = 1500;
  taxable.current.amount_total = 1646;
  taxable.current.total_details = {
    amount_discount: 0,
    amount_shipping: 0,
    amount_tax: 146,
  };
  taxable.current.line_items!.data[0]!.amount_subtotal = 1500;
  taxable.current.line_items!.data[0]!.amount_tax = 146;
  taxable.current.line_items!.data[0]!.amount_total = 1646;
  taxable.current.customer_details = {
    email: "  Buyer@Example.COM  ",
  } as Stripe.Checkout.Session.CustomerDetails;

  assert.deepEqual(
    await taxable.webhook("checkout.session.completed", {
      data: { object: taxable.current },
    }),
    { result: "paid" },
  );
  assert.deepEqual(taxable.payments, [
    {
      eventId: "evt_offlineFixture",
      orderId,
      sessionId,
      paymentIntentId: "pi_offlineFixture",
      subtotalMinor: 1500,
      discountMinor: 0,
      taxMinor: 146,
      totalMinor: 1646,
      currency: "USD",
      customerEmailHash: createHash("sha256")
        .update("true-hive:customer-email:v1:buyer@example.com")
        .digest("hex"),
      receiptReference: "pi_offlineFixture",
    },
  ]);

  // Valid zero-tax exempt settlement when automatic_tax.status === "complete"
  const exempt = harness(taxConfig);
  exempt.stored.checkoutSessionId = sessionId;
  exempt.stored.state = "open";
  exempt.current.status = "complete";
  exempt.current.payment_status = "paid";
  exempt.current.automatic_tax = {
    enabled: true,
    liability: null,
    provider: null,
    status: "complete",
  };
  assert.deepEqual(
    await exempt.webhook("checkout.session.completed", {
      data: { object: exempt.current },
    }),
    { result: "paid" },
  );
  assert.equal(exempt.payments.length, 1);
  assert.equal(exempt.payments[0]!.taxMinor, 0);
  assert.equal(exempt.payments[0]!.totalMinor, 1500);

  // Abandoned open session with requires_location_inputs still expires cleanly
  const abandoned = harness(taxConfig);
  abandoned.stored.checkoutSessionId = sessionId;
  abandoned.current.status = "expired";
  abandoned.current.payment_status = "unpaid";
  abandoned.current.automatic_tax = {
    enabled: true,
    liability: null,
    provider: null,
    status: "requires_location_inputs",
  };
  assert.deepEqual(
    await abandoned.webhook("checkout.session.expired", {
      data: { object: abandoned.current },
    }),
    { result: "expired" },
  );
  assert.equal(abandoned.expiries.length, 1);
});

test("tax-enabled checkout quarantines failed, incomplete, or missing automatic_tax status on settlement", async () => {
  for (const automaticTax of [
    undefined,
    { enabled: false, liability: null, provider: null, status: "complete" },
    { enabled: true, liability: null, provider: null, status: null },
    {
      enabled: true,
      liability: null,
      provider: null,
      status: "requires_location_inputs",
    },
    { enabled: true, liability: null, provider: null, status: "failed" },
  ]) {
    const h = harness(taxConfig);
    h.stored.checkoutSessionId = sessionId;
    h.stored.state = "open";
    h.current.status = "complete";
    h.current.payment_status = "paid";
    if (automaticTax === undefined) {
      delete (h.current as Partial<Stripe.Checkout.Session>).automatic_tax;
    } else {
      h.current.automatic_tax =
        automaticTax as Stripe.Checkout.Session.AutomaticTax;
    }
    assert.deepEqual(
      await h.webhook("checkout.session.completed", {
        data: { object: h.current },
      }),
      { result: "reconciliation_required" },
    );
    assert(h.effects.includes("quarantine"));
    assert.equal(h.payments.length, 0);
  }
});

test("strict component-wise verifier quarantines tampered tax, subtotal, discount, shipping, and line-sum mismatches", async () => {
  // When tax is disabled, non-zero tax or automatic_tax.enabled must quarantine.
  for (const mutate of [
    (s: Stripe.Checkout.Session) => {
      s.total_details!.amount_tax = 100;
      s.amount_total = 1600;
      s.line_items!.data[0]!.amount_tax = 100;
      s.line_items!.data[0]!.amount_total = 1600;
    },
    (s: Stripe.Checkout.Session) => {
      s.automatic_tax = {
        enabled: true,
        liability: null,
        provider: null,
        status: "complete",
      };
    },
  ]) {
    const h = harness(config);
    h.stored.checkoutSessionId = sessionId;
    h.current.status = "complete";
    h.current.payment_status = "paid";
    mutate(h.current);
    assert.deepEqual(
      await h.webhook("checkout.session.completed", {
        data: { object: h.current },
      }),
      { result: "reconciliation_required" },
    );
    assert.equal(h.payments.length, 0);
  }

  // When tax is enabled, every component equation must hold strictly.
  for (const mutate of [
    (s: Stripe.Checkout.Session) => {
      // Total disagrees with subtotal - discount + tax
      s.total_details!.amount_tax = 146;
      s.line_items!.data[0]!.amount_tax = 146;
      s.line_items!.data[0]!.amount_total = 1646;
      s.amount_total = 1645;
    },
    (s: Stripe.Checkout.Session) => {
      // Sum of line tax disagrees with session total_details.amount_tax
      s.total_details!.amount_tax = 146;
      s.amount_total = 1646;
      s.line_items!.data[0]!.amount_tax = 140;
      s.line_items!.data[0]!.amount_total = 1640;
    },
    (s: Stripe.Checkout.Session) => {
      // Subtotal tampered even though equation balances
      s.amount_subtotal = 1400;
      s.total_details!.amount_tax = 100;
      s.amount_total = 1500;
      s.line_items!.data[0]!.amount_subtotal = 1400;
      s.line_items!.data[0]!.amount_tax = 100;
      s.line_items!.data[0]!.amount_total = 1500;
    },
    (s: Stripe.Checkout.Session) => {
      // Unexpected discount applied
      s.total_details!.amount_discount = 100;
      s.total_details!.amount_tax = 100;
      s.amount_total = 1500;
      s.line_items!.data[0]!.amount_discount = 100;
      s.line_items!.data[0]!.amount_tax = 100;
      s.line_items!.data[0]!.amount_total = 1500;
    },
    (s: Stripe.Checkout.Session) => {
      // Unexpected shipping added
      s.total_details!.amount_shipping = 500;
      s.amount_total = 2000;
    },
    (s: Stripe.Checkout.Session) => {
      // Negative tax
      s.total_details!.amount_tax = -50;
      s.amount_total = 1450;
      s.line_items!.data[0]!.amount_tax = -50;
      s.line_items!.data[0]!.amount_total = 1450;
    },
  ]) {
    const h = harness(taxConfig);
    h.stored.checkoutSessionId = sessionId;
    h.current.status = "complete";
    h.current.payment_status = "paid";
    h.current.automatic_tax = {
      enabled: true,
      liability: null,
      provider: null,
      status: "complete",
    };
    mutate(h.current);
    assert.deepEqual(
      await h.webhook("checkout.session.completed", {
        data: { object: h.current },
      }),
      { result: "reconciliation_required" },
    );
    assert.equal(h.payments.length, 0);
  }
});

test("charge.refunded settles partial and full refunds idempotently without payment or stock release side effects", async () => {
  const h = harness();
  h.stored.state = "paid";

  const partialCharge = {
    id: "ch_offlinePartial",
    object: "charge",
    livemode: false,
    currency: "usd",
    amount: 1500,
    amount_refunded: 500,
    payment_intent: "pi_offlineFixture",
  };
  assert.deepEqual(
    await h.webhook("charge.refunded", {
      id: "evt_refundPartial",
      data: { object: partialCharge },
    }),
    { result: "partially_refunded" },
  );
  assert.deepEqual(h.refunds, [
    {
      eventId: "evt_refundPartial",
      paymentIntentId: "pi_offlineFixture",
      refundedMinor: 500,
      currency: "USD",
    },
  ]);
  assert.equal(h.payments.length, 0);
  assert.equal(h.expiries.length, 0);

  // Duplicate event replay returns already_processed
  assert.deepEqual(
    await h.webhook("charge.refunded", {
      id: "evt_refundPartial",
      data: { object: partialCharge },
    }),
    { result: "already_processed" },
  );

  // Expanded payment_intent object with full refund
  const fullCharge = {
    ...partialCharge,
    amount_refunded: 1500,
    payment_intent: {
      id: "pi_offlineFixture",
      object: "payment_intent",
      livemode: false,
    },
  };
  assert.deepEqual(
    await h.webhook("charge.refunded", {
      id: "evt_refundFull",
      data: { object: fullCharge },
    }),
    { result: "refunded" },
  );
  assert.equal(h.stored.state, "refunded");
  assert.equal(h.stored.refundedMinor, 1500);

  // Non-checkout Dashboard charge (payment_intent: null) is ignored without failing
  assert.deepEqual(
    await h.webhook("charge.refunded", {
      id: "evt_dashboardCharge",
      data: { object: { ...partialCharge, payment_intent: null } },
    }),
    { result: "ignored" },
  );

  // Unmatched payment_intent is ignored cleanly
  assert.deepEqual(
    await h.webhook("charge.refunded", {
      id: "evt_unknownPi",
      data: {
        object: {
          ...partialCharge,
          payment_intent: "pi_unknownDashboardCharge",
        },
      },
    }),
    { result: "ignored" },
  );

  // Live mode full refund
  const live = harness(liveConfig);
  live.stored.state = "paid";
  assert.deepEqual(
    await live.webhook("charge.refunded", {
      id: "evt_liveRefund",
      data: {
        object: {
          id: "ch_liveRefund",
          object: "charge",
          livemode: true,
          currency: "usd",
          amount: 1500,
          amount_refunded: 1500,
          payment_intent: "pi_liveFixture",
        },
      },
    }),
    { result: "refunded" },
  );
  assert.equal(live.refunds[0]!.paymentIntentId, "pi_liveFixture");
});

test("charge.refunded rejects cross-mode livemode, account/context/api_version, currency, and invalid amount_refunded", async () => {
  const validCharge = {
    id: "ch_offline",
    object: "charge",
    livemode: false,
    currency: "usd",
    amount: 1500,
    amount_refunded: 500,
    payment_intent: "pi_offlineFixture",
  };
  for (const change of [
    { livemode: true, data: { object: validCharge } },
    { data: { object: { ...validCharge, livemode: true } } },
    {
      data: {
        object: {
          ...validCharge,
          payment_intent: {
            id: "pi_offlineFixture",
            object: "payment_intent",
            livemode: true,
          },
        },
      },
    },
    { account: "acct_unexpected", data: { object: validCharge } },
    { context: "acct_unexpected", data: { object: validCharge } },
    { api_version: "2020-08-27", data: { object: validCharge } },
    { data: { object: { ...validCharge, object: "refund" } } },
    { data: { object: { ...validCharge, currency: "eur" } } },
    { data: { object: { ...validCharge, amount_refunded: -1 } } },
    { data: { object: { ...validCharge, amount_refunded: 12.5 } } },
    { data: { object: { ...validCharge, amount_refunded: "500" } } },
    { data: { object: { ...validCharge, payment_intent: "not_a_pi" } } },
  ]) {
    const h = harness();
    await assert.rejects(h.webhook("charge.refunded", change));
    assert.deepEqual(h.effects, []);
    assert.equal(h.refunds.length, 0);
  }
});

test("charge.dispute.created and charge.dispute.closed map all Stripe statuses and reject mismatched envelopes", async () => {
  const mappings: [
    "charge.dispute.created" | "charge.dispute.closed",
    string,
    string,
  ][] = [
    ["charge.dispute.created", "warning_needs_response", "needs_response"],
    ["charge.dispute.created", "needs_response", "needs_response"],
    ["charge.dispute.created", "warning_under_review", "under_review"],
    ["charge.dispute.created", "under_review", "under_review"],
    ["charge.dispute.closed", "won", "won"],
    ["charge.dispute.closed", "warning_closed", "won"],
    ["charge.dispute.closed", "lost", "lost"],
  ];

  for (const [
    index,
    [type, stripeStatus, expectedState],
  ] of mappings.entries()) {
    const h = harness();
    const eventId = `evt_dispute_${index}`;
    const disputeObject = {
      id: `dp_${index}`,
      object: "dispute",
      livemode: false,
      currency: "usd",
      amount: 1500,
      status: stripeStatus,
      ...(index === 0 ? { evidence_details: { due_by: 1_798_156_740 } } : {}),
      payment_intent:
        index % 2 === 0
          ? "pi_offlineFixture"
          : {
              id: "pi_offlineFixture",
              object: "payment_intent",
              livemode: false,
            },
    };
    assert.deepEqual(
      await h.webhook(type, { id: eventId, data: { object: disputeObject } }),
      { result: "dispute_updated" },
    );
    assert.deepEqual(h.disputes, [
      {
        eventId,
        eventType: type,
        paymentIntentId: "pi_offlineFixture",
        disputeState: expectedState,
        disputeId: `dp_${index}`,
        evidenceDueAt: index === 0 ? "2026-12-24T23:59:00.000Z" : null,
      },
    ]);
    assert.deepEqual(
      await h.webhook(type, { id: eventId, data: { object: disputeObject } }),
      { result: "already_processed" },
    );
  }

  // Non-checkout dispute without payment_intent is ignored safely
  const nonCheckout = harness();
  assert.deepEqual(
    await nonCheckout.webhook("charge.dispute.created", {
      id: "evt_dispute_nonCheckout",
      data: {
        object: {
          id: "dp_nonCheckout",
          object: "dispute",
          livemode: false,
          status: "needs_response",
          payment_intent: null,
        },
      },
    }),
    { result: "ignored" },
  );
  assert.deepEqual(nonCheckout.effects, []);

  // Cross-mode / invalid envelopes rejected before touching persistence
  const validDispute = {
    id: "dp_valid",
    object: "dispute",
    livemode: false,
    status: "needs_response",
    payment_intent: "pi_offlineFixture",
  };
  for (const change of [
    { livemode: true, data: { object: validDispute } },
    { data: { object: { ...validDispute, livemode: true } } },
    {
      data: {
        object: {
          ...validDispute,
          payment_intent: {
            id: "pi_offlineFixture",
            object: "payment_intent",
            livemode: true,
          },
        },
      },
    },
    { account: "acct_unexpected", data: { object: validDispute } },
    { context: "acct_unexpected", data: { object: validDispute } },
    { api_version: "2020-08-27", data: { object: validDispute } },
    { data: { object: { ...validDispute, object: "charge" } } },
    { data: { object: { ...validDispute, status: "unsupported_status" } } },
    { data: { object: { ...validDispute, payment_intent: "bad_pi" } } },
  ]) {
    const h = harness();
    await assert.rejects(h.webhook("charge.dispute.created", change));
    assert.deepEqual(h.effects, []);
    assert.equal(h.disputes.length, 0);
  }

  // Live mode rejects test-mode dispute
  const live = harness(liveConfig);
  await assert.rejects(
    live.webhook("charge.dispute.closed", {
      livemode: false,
      data: { object: validDispute },
    }),
    /live-mode/i,
  );
  assert.deepEqual(live.effects, []);
});

test("checkout.session.completed falls back to session.customer_email when customer_details.email is absent", async () => {
  const h = harness();
  h.stored.checkoutSessionId = sessionId;
  h.stored.state = "open";
  h.current.status = "complete";
  h.current.payment_status = "paid";
  h.current.customer_email = "Fallback@Example.COM ";
  assert.deepEqual(await h.webhook("checkout.session.completed"), {
    result: "paid",
  });
  assert.equal(
    h.payments[0]!.customerEmailHash,
    createHash("sha256")
      .update("true-hive:customer-email:v1:fallback@example.com")
      .digest("hex"),
  );
  assert.equal(h.payments[0]!.receiptReference, "pi_offlineFixture");
});

test("discounted checkout creates deterministic single-use amount_off Stripe Coupon and passes discounts while keeping allow_promotion_codes false", async () => {
  const h = harness();
  h.stored.subtotalMinor = 3600;
  h.stored.discountMinor = 1100;
  h.stored.totalMinor = 2500;
  h.stored.lines = [
    {
      variantKey: "soap-bar",
      title: "Soap",
      label: "Unscented",
      quantity: 3,
      priceMinor: 1200,
    },
  ];
  h.current.amount_subtotal = 3600;
  h.current.amount_total = 2500;
  h.current.total_details = {
    amount_discount: 1100,
    amount_tax: 0,
    amount_shipping: 0,
  };
  h.current.line_items!.data[0]!.quantity = 3;
  h.current.line_items!.data[0]!.amount_subtotal = 3600;
  h.current.line_items!.data[0]!.amount_discount = 1100;
  h.current.line_items!.data[0]!.amount_total = 2500;
  h.current.line_items!.data[0]!.price!.unit_amount = 1200;

  const couponCreations: {
    input: Stripe.CouponCreateParams;
    options?: Stripe.RequestOptions | undefined;
  }[] = [];
  h.provider.coupons = {
    async create(input, options) {
      h.effects.push("coupon");
      couponCreations.push({ input, options });
      return {
        id: "cpn_bundle_3for25",
        object: "coupon",
        livemode: false,
        amount_off: input.amount_off ?? null,
        currency: input.currency ?? null,
        duration: input.duration ?? "once",
        name: input.name ?? null,
        valid: true,
        metadata: input.metadata ?? {},
      } as unknown as Stripe.Coupon;
    },
  };
  h.persistence.reserveCheckout = async (_pool, input) => {
    assert.equal(input.promoCode, "FIRST25");
    h.effects.push("reserve");
    return structuredClone(h.stored);
  };

  const discountedIntent = {
    operationId: orderId,
    lines: [{ variantKey: "soap-bar", quantity: 3 }],
    promoCode: "  first25 ",
  };
  assert.deepEqual(await h.services.createCheckout(discountedIntent), {
    checkoutUrl: h.current.url,
  });
  assert.deepEqual(h.effects.slice(0, 4), [
    "reserve",
    "coupon",
    "create",
    "attach",
  ]);
  assert.equal(couponCreations.length, 1);
  assert.equal(
    couponCreations[0]!.options?.idempotencyKey,
    `${orderId}:coupon`,
  );
  assert.equal(couponCreations[0]!.input.amount_off, 1100);
  assert.equal(couponCreations[0]!.input.currency, "usd");
  assert.equal(couponCreations[0]!.input.duration, "once");
  assert.deepEqual(couponCreations[0]!.input.metadata, {
    app: "the-true-hive",
    orderId,
  });
  assert.equal(h.creations[0]!.input.allow_promotion_codes, false);
  assert.deepEqual(h.creations[0]!.input.discounts, [
    { coupon: "cpn_bundle_3for25" },
  ]);

  // Webhook settles discounted session when session and line item discounts match order.discountMinor exactly.
  h.current.status = "complete";
  h.current.payment_status = "paid";
  assert.deepEqual(
    await h.webhook("checkout.session.completed", {
      data: { object: h.current },
    }),
    { result: "paid" },
  );
  assert.equal(h.payments.length, 1);
  assert.equal(h.payments[0]!.subtotalMinor, 3600);
  assert.equal(h.payments[0]!.discountMinor, 1100);
  assert.equal(h.payments[0]!.totalMinor, 2500);
});

test("discounted checkout with Stripe Tax verifies subtotal - discount + tax across multi-line prorated discounts", async () => {
  const h = harness(taxConfig);
  h.stored.subtotalMinor = 3400;
  h.stored.discountMinor = 900;
  h.stored.totalMinor = 2500;
  h.stored.checkoutSessionId = sessionId;
  h.stored.state = "open";
  h.stored.lines = [
    {
      variantKey: "soap-a",
      title: "True Soap",
      label: "4 oz Bar",
      quantity: 2,
      priceMinor: 1200,
    },
    {
      variantKey: "soap-b",
      title: "Coconut Milk",
      label: "4 oz Bar",
      quantity: 1,
      priceMinor: 1000,
    },
  ];
  h.current.status = "complete";
  h.current.payment_status = "paid";
  h.current.automatic_tax = {
    enabled: true,
    liability: null,
    provider: null,
    status: "complete",
  };
  h.current.amount_subtotal = 3400;
  h.current.amount_total = 2744;
  h.current.total_details = {
    amount_discount: 900,
    amount_tax: 244,
    amount_shipping: 0,
  };
  h.current.line_items!.data = [
    {
      id: "li_a",
      object: "item",
      currency: "usd",
      quantity: 2,
      amount_subtotal: 2400,
      amount_discount: 635,
      amount_tax: 172,
      amount_total: 1937,
      price: {
        id: "price_a",
        object: "price",
        livemode: false,
        currency: "usd",
        unit_amount: 1200,
        type: "one_time",
        billing_scheme: "per_unit",
        product: {
          id: "prod_a",
          object: "product",
          livemode: false,
          name: "True Soap — 4 oz Bar",
          metadata: { app: "the-true-hive", variantKey: "soap-a" },
        },
      },
    },
    {
      id: "li_b",
      object: "item",
      currency: "usd",
      quantity: 1,
      amount_subtotal: 1000,
      amount_discount: 265,
      amount_tax: 72,
      amount_total: 807,
      price: {
        id: "price_b",
        object: "price",
        livemode: false,
        currency: "usd",
        unit_amount: 1000,
        type: "one_time",
        billing_scheme: "per_unit",
        product: {
          id: "prod_b",
          object: "product",
          livemode: false,
          name: "Coconut Milk — 4 oz Bar",
          metadata: { app: "the-true-hive", variantKey: "soap-b" },
        },
      },
    },
  ] as unknown as Stripe.LineItem[];

  assert.deepEqual(
    await h.webhook("checkout.session.completed", {
      data: { object: h.current },
    }),
    { result: "paid" },
  );
  assert.equal(h.payments.length, 1);
  assert.equal(h.payments[0]!.subtotalMinor, 3400);
  assert.equal(h.payments[0]!.discountMinor, 900);
  assert.equal(h.payments[0]!.taxMinor, 244);
  assert.equal(h.payments[0]!.totalMinor, 2744);
});

test("tampered coupon, mismatched amount_discount, or unexpected line discount quarantines without payment", async () => {
  // 1. Missing coupons provider when order has discountMinor > 0 quarantines instead of charging full price.
  const noCoupons = harness();
  noCoupons.stored.subtotalMinor = 1500;
  noCoupons.stored.discountMinor = 300;
  noCoupons.stored.totalMinor = 1200;
  await assert.rejects(noCoupons.services.createCheckout(intent));
  assert(noCoupons.effects.includes("quarantine"));
  assert.equal(noCoupons.creations.length, 0);

  // 2. Provider returns tampered coupon amount_off or wrong livemode -> quarantines before session create.
  for (const badCoupon of [
    { amount_off: 500 },
    { livemode: true },
    { currency: "eur" },
    { duration: "forever" },
    { valid: false },
  ]) {
    const bad = harness();
    bad.stored.subtotalMinor = 1500;
    bad.stored.discountMinor = 300;
    bad.stored.totalMinor = 1200;
    bad.provider.coupons = {
      async create(input) {
        return {
          id: "cpn_bad",
          object: "coupon",
          livemode: false,
          amount_off: input.amount_off ?? null,
          currency: "usd",
          duration: "once",
          valid: true,
          ...badCoupon,
        } as unknown as Stripe.Coupon;
      },
    };
    await assert.rejects(bad.services.createCheckout(intent));
    assert(bad.effects.includes("quarantine"));
    assert.equal(bad.creations.length, 0);
  }

  // 3. Webhook reports tampered session/line discount amounts -> quarantines strictly.
  for (const mutate of [
    // Session discount does not match reserved discountMinor (300 vs 400)
    (s: Stripe.Checkout.Session) => {
      s.total_details!.amount_discount = 400;
      s.amount_total = 1100;
      s.line_items!.data[0]!.amount_discount = 400;
      s.line_items!.data[0]!.amount_total = 1100;
    },
    // Line discount sum disagrees with session amount_discount
    (s: Stripe.Checkout.Session) => {
      s.total_details!.amount_discount = 300;
      s.amount_total = 1200;
      s.line_items!.data[0]!.amount_discount = 250;
      s.line_items!.data[0]!.amount_total = 1250;
    },
    // Line total disagrees with line subtotal - discount
    (s: Stripe.Checkout.Session) => {
      s.total_details!.amount_discount = 300;
      s.amount_total = 1200;
      s.line_items!.data[0]!.amount_discount = 300;
      s.line_items!.data[0]!.amount_total = 1201;
    },
  ]) {
    const tampered = harness();
    tampered.stored.subtotalMinor = 1500;
    tampered.stored.discountMinor = 300;
    tampered.stored.totalMinor = 1200;
    tampered.stored.checkoutSessionId = sessionId;
    tampered.stored.state = "open";
    tampered.current.status = "complete";
    tampered.current.payment_status = "paid";
    mutate(tampered.current);
    assert.deepEqual(
      await tampered.webhook("checkout.session.completed", {
        data: { object: tampered.current },
      }),
      { result: "reconciliation_required" },
    );
    assert(tampered.effects.includes("quarantine"));
    assert.equal(tampered.payments.length, 0);
  }

  // 4. Zero-discount order strictly rejects any non-zero line item discount.
  const zeroDiscount = harness();
  zeroDiscount.stored.checkoutSessionId = sessionId;
  zeroDiscount.stored.state = "open";
  zeroDiscount.current.status = "complete";
  zeroDiscount.current.payment_status = "paid";
  zeroDiscount.current.line_items!.data[0]!.amount_discount = 50;
  zeroDiscount.current.line_items!.data[0]!.amount_total = 1450;
  assert.deepEqual(
    await zeroDiscount.webhook("checkout.session.completed", {
      data: { object: zeroDiscount.current },
    }),
    { result: "reconciliation_required" },
  );
  assert(zeroDiscount.effects.includes("quarantine"));
  assert.equal(zeroDiscount.payments.length, 0);
});
