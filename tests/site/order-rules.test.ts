import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { AdminOrder, AdminProduct } from "../../src/domain/admin.ts";
import {
  OrderInputError,
  mapStripeDisputeStatus,
  orderQuery,
  validateCheckout,
  validateDispute,
  validateOrderRelease,
  validatePayment,
  validatePickup,
  validateRefund,
} from "../../src/server/commerce/rules.ts";

test("checkout strips browser prices and uses only server location and line intent", () => {
  const operationId = randomUUID();
  assert.deepEqual(
    validateCheckout(
      {
        operationId,
        locationKey: "attacker-location",
        totalMinor: 1,
        lines: [{ variantKey: "soap-bar", quantity: 2, priceMinor: 1 }],
      },
      "pickup",
    ),
    {
      operationId,
      locationKey: "pickup",
      lines: [{ variantKey: "soap-bar", quantity: 2 }],
    },
  );
});

test("normalized receipts accept bounded reconciliation IDs and null intents, not raw provider payloads", () => {
  const receipt = {
    eventId: `reconcile_${"a".repeat(64)}`,
    orderId: randomUUID(),
    sessionId: "cs_test_session",
    paymentIntentId: null,
    totalMinor: 800,
    currency: "USD",
    customer: { email: "test-only@example.invalid" },
  };
  const { customer, ...normalized } = receipt;
  assert.deepEqual(validatePayment(receipt), normalized);
  for (const change of [
    { eventId: "e".repeat(256) },
    { sessionId: "contains spaces" },
    { paymentIntentId: "" },
    { orderId: "invalid" },
    { currency: "usd" },
    { totalMinor: 0 },
    { totalMinor: Infinity },
  ])
    assert.throws(
      () => validatePayment({ ...receipt, ...change }),
      OrderInputError,
    );
});

test("pickup uses the trusted actor and requires a bounded positive expected revision", () => {
  const operationId = randomUUID();
  assert.deepEqual(
    validatePickup(
      { operationId, expectedRevision: 3, actorId: "browser-actor" },
      "operator:test",
    ),
    {
      operationId,
      expectedRevision: 3,
      actorId: "operator:test",
    },
  );
  for (const expectedRevision of [
    undefined,
    null,
    0,
    -1,
    1.5,
    "1",
    2147483648,
  ]) {
    assert.throws(
      () => validatePickup({ operationId, expectedRevision }, "operator:test"),
      OrderInputError,
    );
  }
});

test("checkout rejects unsafe keys, quantities, identities and duplicate lines", () => {
  const valid = {
    operationId: randomUUID(),
    lines: [{ variantKey: "soap-bar", quantity: 1 }],
  };
  for (const invalid of [
    null,
    { ...valid, operationId: "not-a-uuid" },
    { ...valid, lines: [] },
    { ...valid, lines: Array(21).fill(valid.lines[0]) },
    { ...valid, lines: [valid.lines[0], valid.lines[0]] },
    ...[0, -1, 1.5, 101, "1", NaN, Infinity].map((quantity) => ({
      ...valid,
      lines: [{ variantKey: "soap-bar", quantity }],
    })),
    { ...valid, lines: [{ variantKey: "';drop table", quantity: 1 }] },
  ]) {
    assert.throws(() => validateCheckout(invalid, "pickup"), OrderInputError);
  }
  assert.throws(
    () => validateCheckout(valid, "Invalid location"),
    OrderInputError,
  );
});

test("payment receipts validate optional itemized totals, email hash, and receipt reference", () => {
  const base = {
    eventId: "evt_tax_123",
    orderId: randomUUID(),
    sessionId: "cs_test_tax",
    paymentIntentId: "pi_tax_123",
    totalMinor: 1646,
    currency: "USD",
  };
  const emailHash = "c".repeat(64);
  assert.deepEqual(
    validatePayment({
      ...base,
      subtotalMinor: 1500,
      discountMinor: 0,
      taxMinor: 146,
      customerEmailHash: emailHash,
      receiptReference: "pi_tax_123",
    }),
    {
      ...base,
      subtotalMinor: 1500,
      discountMinor: 0,
      taxMinor: 146,
      customerEmailHash: emailHash,
      receiptReference: "pi_tax_123",
    },
  );
  assert.deepEqual(
    validatePayment({
      ...base,
      taxMinor: 0,
      customerEmailHash: null,
      receiptReference: null,
    }),
    {
      ...base,
      taxMinor: 0,
      customerEmailHash: null,
      receiptReference: null,
    },
  );
  for (const invalid of [
    { subtotalMinor: 0 },
    { subtotalMinor: -100 },
    { discountMinor: -1 },
    { taxMinor: -1 },
    { taxMinor: 1.5 },
    { customerEmailHash: "A".repeat(64) },
    { customerEmailHash: "short" },
    { customerEmailHash: 123 },
    { receiptReference: "" },
    { receiptReference: "   " },
    { receiptReference: "r".repeat(256) },
    { receiptReference: 42 },
  ]) {
    assert.throws(
      () => validatePayment({ ...base, ...invalid }),
      OrderInputError,
    );
  }
});

test("order query accepts post-012 refund and cancellation states and rejects unknown states", () => {
  for (const state of [
    "creating",
    "open",
    "paid",
    "expired",
    "picked_up",
    "partially_refunded",
    "refunded",
    "cancelled",
    "reconciliation_required",
  ]) {
    assert.equal(orderQuery({ state }).state, state);
  }
  assert.throws(() => orderQuery({ state: "unknown_state" }), OrderInputError);
});

test("validateRefund normalizes refund receipts and rejects invalid amounts, currencies, or provider IDs", () => {
  assert.deepEqual(
    validateRefund({
      eventId: "evt_refund_1",
      paymentIntentId: "pi_refund_1",
      refundedMinor: 500,
      currency: "USD",
      rawCharge: { ignored: true },
    }),
    {
      eventId: "evt_refund_1",
      paymentIntentId: "pi_refund_1",
      refundedMinor: 500,
      currency: "USD",
    },
  );
  assert.equal(
    validateRefund({
      eventId: "evt_refund_zero",
      paymentIntentId: "pi_refund_1",
      refundedMinor: 0,
      currency: "USD",
    }).refundedMinor,
    0,
  );
  for (const invalid of [
    null,
    {
      eventId: "",
      paymentIntentId: "pi_1",
      refundedMinor: 500,
      currency: "USD",
    },
    {
      eventId: "e".repeat(256),
      paymentIntentId: "pi_1",
      refundedMinor: 500,
      currency: "USD",
    },
    {
      eventId: "evt_1",
      paymentIntentId: "contains space",
      refundedMinor: 500,
      currency: "USD",
    },
    {
      eventId: "evt_1",
      paymentIntentId: "pi_1",
      refundedMinor: -1,
      currency: "USD",
    },
    {
      eventId: "evt_1",
      paymentIntentId: "pi_1",
      refundedMinor: 1.5,
      currency: "USD",
    },
    {
      eventId: "evt_1",
      paymentIntentId: "pi_1",
      refundedMinor: NaN,
      currency: "USD",
    },
    {
      eventId: "evt_1",
      paymentIntentId: "pi_1",
      refundedMinor: 2147483648,
      currency: "USD",
    },
    {
      eventId: "evt_1",
      paymentIntentId: "pi_1",
      refundedMinor: "500",
      currency: "USD",
    },
    {
      eventId: "evt_1",
      paymentIntentId: "pi_1",
      refundedMinor: 500,
      currency: "usd",
    },
    {
      eventId: "evt_1",
      paymentIntentId: "pi_1",
      refundedMinor: 500,
      currency: "US",
    },
  ]) {
    assert.throws(() => validateRefund(invalid), OrderInputError);
  }
});

test("validateDispute and mapStripeDisputeStatus validate and map Stripe dispute statuses", () => {
  assert.equal(
    mapStripeDisputeStatus("warning_needs_response"),
    "needs_response",
  );
  assert.equal(mapStripeDisputeStatus("needs_response"), "needs_response");
  assert.equal(mapStripeDisputeStatus("warning_under_review"), "under_review");
  assert.equal(mapStripeDisputeStatus("under_review"), "under_review");
  assert.equal(mapStripeDisputeStatus("won"), "won");
  assert.equal(mapStripeDisputeStatus("warning_closed"), "won");
  assert.equal(mapStripeDisputeStatus("lost"), "lost");
  for (const unknown of ["prevented", "open", "", null, undefined, 42]) {
    assert.equal(mapStripeDisputeStatus(unknown), null);
  }

  for (const eventType of [
    "charge.dispute.created",
    "charge.dispute.closed",
  ] as const) {
    for (const disputeState of [
      "needs_response",
      "under_review",
      "won",
      "lost",
    ] as const) {
      assert.deepEqual(
        validateDispute({
          eventId: "evt_disp_1",
          eventType,
          paymentIntentId: "pi_disp_1",
          disputeState,
          extra: "stripped",
        }),
        {
          eventId: "evt_disp_1",
          eventType,
          paymentIntentId: "pi_disp_1",
          disputeState,
        },
      );
    }
  }

  for (const invalid of [
    null,
    {
      eventId: "evt_1",
      eventType: "charge.dispute.funds_withdrawn",
      paymentIntentId: "pi_1",
      disputeState: "needs_response",
    },
    {
      eventId: "evt_1",
      eventType: "charge.dispute.created",
      paymentIntentId: "pi_1",
      disputeState: "warning_needs_response",
    },
    {
      eventId: "",
      eventType: "charge.dispute.created",
      paymentIntentId: "pi_1",
      disputeState: "needs_response",
    },
    {
      eventId: "evt_1",
      eventType: "charge.dispute.closed",
      paymentIntentId: "bad id",
      disputeState: "won",
    },
  ]) {
    assert.throws(() => validateDispute(invalid), OrderInputError);
  }
});

test("validateOrderRelease enforces resolution, bounded reason, expectedRevision, and trusted actor", () => {
  const operationId = randomUUID();
  assert.deepEqual(
    validateOrderRelease(
      {
        operationId,
        expectedRevision: 5,
        resolution: "release_to_sellable",
        reason: "  Customer cancelled before pickup  ",
        actorId: "forged-actor",
      },
      "operator:verified",
    ),
    {
      operationId,
      expectedRevision: 5,
      resolution: "release_to_sellable",
      reason: "Customer cancelled before pickup",
      actorId: "operator:verified",
    },
  );
  assert.deepEqual(
    validateOrderRelease(
      {
        operationId,
        expectedRevision: 1,
        resolution: "write_off",
        reason: "a".repeat(500),
      },
      "operator:verified",
    ),
    {
      operationId,
      expectedRevision: 1,
      resolution: "write_off",
      reason: "a".repeat(500),
      actorId: "operator:verified",
    },
  );

  for (const invalid of [
    null,
    {
      operationId: "not-uuid",
      expectedRevision: 1,
      resolution: "release_to_sellable",
      reason: "ok",
    },
    {
      operationId,
      expectedRevision: 0,
      resolution: "release_to_sellable",
      reason: "ok",
    },
    {
      operationId,
      expectedRevision: -1,
      resolution: "release_to_sellable",
      reason: "ok",
    },
    {
      operationId,
      expectedRevision: 1.5,
      resolution: "release_to_sellable",
      reason: "ok",
    },
    {
      operationId,
      expectedRevision: 2147483648,
      resolution: "release_to_sellable",
      reason: "ok",
    },
    {
      operationId,
      expectedRevision: 1,
      resolution: "auto_restock",
      reason: "ok",
    },
    {
      operationId,
      expectedRevision: 1,
      resolution: "release_to_sellable",
      reason: "",
    },
    {
      operationId,
      expectedRevision: 1,
      resolution: "release_to_sellable",
      reason: "   ",
    },
    {
      operationId,
      expectedRevision: 1,
      resolution: "write_off",
      reason: "r".repeat(501),
    },
    {
      operationId,
      expectedRevision: 1,
      resolution: "write_off",
      reason: 123,
    },
  ]) {
    assert.throws(
      () => validateOrderRelease(invalid, "operator:verified"),
      OrderInputError,
    );
  }
  assert.throws(
    () =>
      validateOrderRelease(
        {
          operationId,
          expectedRevision: 1,
          resolution: "release_to_sellable",
          reason: "Valid reason",
        },
        "invalid actor!",
      ),
    OrderInputError,
  );
});

const root = new URL("../../", import.meta.url);
async function renderAdminComponent(
  relativePath: string,
  props: Record<string, unknown>,
) {
  const cache = new Map<string, Promise<string>>();
  async function load(file: URL): Promise<string> {
    let pending = cache.get(file.href);
    if (!pending) {
      pending = (async () => {
        const source = await readFile(file, "utf8");
        let code: string;
        if (file.pathname.endsWith(".astro")) {
          code = transform(source, {
            filename: file.pathname,
            internalURL: "astro/compiler-runtime",
            resolvePath: (specifier) => specifier,
          }).code;
        } else {
          code = stripTypeScriptTypes(source, { mode: "transform" });
        }
        const [imports] = parse(code);
        for (const item of [...imports].reverse()) {
          if (!item.specifier) continue;
          const resolved = item.specifier.endsWith("?url")
            ? `data:text/javascript,${encodeURIComponent(`export default ${JSON.stringify(new URL(item.specifier.slice(0, -4), file).pathname)};`)}`
            : item.specifier.endsWith(".css")
              ? "data:text/javascript,export default {}"
              : item.specifier.startsWith(".")
                ? await load(new URL(item.specifier, file))
                : import.meta.resolve(item.specifier);
          code = code.slice(0, item.start) + resolved + code.slice(item.end);
        }
        return `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
      })();
      cache.set(file.href, pending);
    }
    return pending;
  }
  const mod = await import(await load(new URL(relativePath, root)));
  const container = await AstroContainer.create();
  return container.renderToString(mod.default, { props });
}

test("OrderView displays Subtotal, conditional Discount and Refunded, Tax, and Total", async () => {
  const baseOrder: AdminOrder = {
    id: "33333333-3333-4333-8333-333333333333",
    state: "paid",
    locationKey: "pickup-main",
    subtotalMinor: 1500,
    discountMinor: 0,
    taxMinor: 146,
    refundedMinor: 0,
    totalMinor: 1646,
    paymentChannel: "stripe",
    disputeState: null,
    currency: "USD",
    revision: 3,
    createdAt: "2026-12-15T10:00:00Z",
    paidAt: "2026-12-15T10:05:00Z",
    pickedUpAt: null,
    reconciliationReason: null,
    lines: [
      {
        variantKey: "soap-bar",
        title: "Soap",
        label: "Unscented",
        quantity: 2,
        priceMinor: 750,
      },
    ],
  };

  const withoutExtras = await renderAdminComponent(
    "src/components/admin/OrderView.astro",
    { order: baseOrder },
  );
  assert.match(withoutExtras, /<dt>Subtotal<\/dt>[\s\S]*?\$15\.00/);
  assert.match(withoutExtras, /<dt>Tax<\/dt>[\s\S]*?\$1\.46/);
  assert.match(withoutExtras, /<dt>Total<\/dt>[\s\S]*?\$16\.46/);
  assert.doesNotMatch(withoutExtras, /<dt>Discount<\/dt>/);
  assert.doesNotMatch(withoutExtras, /<dt>Refunded<\/dt>/);

  const withDiscountAndRefund = await renderAdminComponent(
    "src/components/admin/OrderView.astro",
    {
      order: {
        ...baseOrder,
        state: "partially_refunded",
        discountMinor: 300,
        taxMinor: 117,
        refundedMinor: 500,
        totalMinor: 1317,
      },
    },
  );
  assert.match(withDiscountAndRefund, /<dt>Subtotal<\/dt>[\s\S]*?\$15\.00/);
  assert.match(withDiscountAndRefund, /<dt>Discount<\/dt>[\s\S]*?-\$3\.00/);
  assert.match(withDiscountAndRefund, /<dt>Tax<\/dt>[\s\S]*?\$1\.17/);
  assert.match(withDiscountAndRefund, /<dt>Refunded<\/dt>[\s\S]*?-\$5\.00/);
  assert.match(withDiscountAndRefund, /<dt>Total<\/dt>[\s\S]*?\$13\.17/);
});

test("ProductForm exposes optional Stripe tax code and tax behavior fields with explicit no-guessing guidance", async () => {
  const product: AdminProduct = {
    key: "soap",
    slug: "soap",
    title: "Soap",
    summary: "Summary",
    details: [],
    ingredients: [],
    category: "soap",
    imageKey: "soap",
    kind: "active",
    status: "draft",
    revision: 2,
    stripeTaxCode: "txcd_35010000",
    taxBehavior: "inclusive",
    variants: [],
  };
  const html = await renderAdminComponent(
    "src/components/admin/ProductForm.astro",
    { product },
  );
  assert.match(html, /name="stripeTaxCode"/);
  assert.match(html, /value="txcd_35010000"/);
  assert.match(html, /pattern="txcd_\[0-9\]\{8\}"/);
  assert.match(html, /never guess/i);
  assert.match(html, /name="taxBehavior"/);
  assert.match(html, /value="exclusive"/);
  assert.match(html, /value="inclusive"[^>]*selected/);
});
