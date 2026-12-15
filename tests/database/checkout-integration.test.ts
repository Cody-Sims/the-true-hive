import assert from "node:assert/strict";
import test, { after, afterEach, beforeEach } from "node:test";
import { createHash, randomUUID } from "node:crypto";
import { Pool } from "pg";
import Stripe from "stripe";
import { databaseOptions } from "../../src/server/db/connection.mjs";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import * as orders from "../../src/server/commerce/orders.ts";
import {
  createCheckoutServices,
  STRIPE_API_VERSION,
  type CheckoutProvider,
} from "../../src/server/commerce/stripe.ts";
import {
  createAdminProduct,
  getAdminProduct,
  updateAdminProduct,
} from "../../src/server/admin/catalog.ts";
import { AdminError } from "../../src/server/admin/errors.ts";
import { createCheckoutHandler } from "../../src/pages/api/checkout.ts";
import { readJsonBody } from "../../src/server/http-input.ts";
import { buyerHeaders } from "../fixtures/buyer.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(connection, "Use the isolated true_hive_test database.");
assert.equal(new URL(connection).pathname, "/true_hive_test");
const options = databaseOptions(connection, "disable");
const admin = new Pool({ ...options, max: 1 });
let pool: Pool;
let schema: string;
const config = {
  mode: "stripe-test" as const,
  locationKey: "test-pickup",
  siteOrigin: "https://shop.example.test",
  secretKey: "sk_test_offlineFixture",
  webhookSecret: "whsec_offlineFixture",
};
const sdk = new Stripe(config.secretKey, { apiVersion: STRIPE_API_VERSION });

beforeEach(async () => {
  schema = `checkout_pair_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ ...options, options: `-c search_path=${schema}` });
  await migrateDatabase(pool);
  await pool.query(`
    UPDATE storefront_settings SET purchases_enabled=true;
    INSERT INTO products(product_key,slug,title,summary,category,image_key,kind,published)
      VALUES ('test-soap','test-soap','Soap','Test-only merchandise','soap','soap','active',true);
    INSERT INTO product_variants(variant_key,product_key,sku,label,price_minor)
      VALUES ('test-bar','test-soap','TEST-BAR','Unscented',750);
    INSERT INTO inventory_locations(location_key,name,active,pickup_enabled)
      VALUES ('test-pickup','Test-only pickup',true,true);
    INSERT INTO inventory_levels(variant_key,location_key,on_hand)
      VALUES ('test-bar','test-pickup',10);
  `);
});

afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});

after(async () => {
  await admin.end();
});

function intent() {
  return {
    operationId: randomUUID(),
    lines: [{ variantKey: "test-bar", quantity: 1 }],
  };
}

function provider(
  dropFirstResponse = false,
  activeConfig: typeof config & { taxEnabled?: boolean } = config,
) {
  const sessions = new Map<string, Stripe.Checkout.Session>();
  const attempts: string[] = [];
  let drop = dropFirstResponse;
  const implementation: CheckoutProvider = {
    webhooks: sdk.webhooks,
    checkout: {
      sessions: {
        async create(input, request) {
          assert(request.idempotencyKey);
          attempts.push(JSON.stringify(input));
          let stored = sessions.get(request.idempotencyKey);
          if (!stored) {
            const order = await orders.getCheckoutReservation(
              pool,
              request.idempotencyKey,
            );
            assert(order);
            const id = `cs_test_${order.id.replaceAll("-", "")}`;
            stored = {
              id,
              object: "checkout.session",
              mode: "payment",
              livemode: false,
              status: "open",
              payment_status: "unpaid",
              allowed_payment_method_types: ["card"],
              payment_method_types: ["card"],
              currency: "usd",
              amount_subtotal: order.subtotalMinor,
              amount_total: order.totalMinor,
              ...(activeConfig.taxEnabled
                ? {
                    automatic_tax: {
                      enabled: true,
                      liability: null,
                      provider: null,
                      status: "requires_location_inputs",
                    },
                  }
                : {}),
              total_details: {
                amount_discount: order.discountMinor,
                amount_tax: 0,
                amount_shipping: 0,
              },
              client_reference_id: order.id,
              metadata: { app: "the-true-hive", orderId: order.id },
              expires_at: input.expires_at,
              url: `https://checkout.stripe.com/c/pay/${id}`,
              line_items: {
                object: "list",
                has_more: false,
                url: `/v1/checkout/sessions/${id}/line_items`,
                data: order.lines.map((line) => ({
                  id: `li_${line.variantKey}`,
                  object: "item",
                  currency: "usd",
                  quantity: line.quantity,
                  amount_subtotal: line.quantity * line.priceMinor,
                  amount_total: line.quantity * line.priceMinor,
                  amount_discount: 0,
                  amount_tax: 0,
                  price: {
                    id: `price_${line.variantKey}`,
                    object: "price",
                    livemode: false,
                    currency: "usd",
                    unit_amount: line.priceMinor,
                    type: "one_time",
                    billing_scheme: "per_unit",
                    product: {
                      id: `prod_${line.variantKey}`,
                      object: "product",
                      livemode: false,
                      name: `${line.title} — ${line.label}`,
                      metadata: {
                        app: "the-true-hive",
                        variantKey: line.variantKey,
                      },
                    },
                  },
                })),
              },
            } as unknown as Stripe.Checkout.Session;
            sessions.set(request.idempotencyKey, stored);
          }
          if (drop) {
            drop = false;
            throw new Error("Test-only lost provider response");
          }
          return structuredClone(stored);
        },
        async retrieve(id) {
          const session = [...sessions.values()].find(
            (value) => value.id === id,
          );
          assert(session);
          return structuredClone(session);
        },
        async listLineItems(id) {
          const session = [...sessions.values()].find(
            (value) => value.id === id,
          );
          assert(session?.line_items);
          return structuredClone(session.line_items);
        },
        async expire(id) {
          const session = [...sessions.values()].find(
            (value) => value.id === id,
          );
          assert(session);
          session.status = "expired";
          return structuredClone(session);
        },
      },
    },
  };
  return {
    sessions,
    attempts,
    services: createCheckoutServices({
      config: activeConfig,
      pool,
      provider: implementation,
      persistence: orders,
      now: () => Date.now(),
    }),
  };
}

test("a lost create response retries the same provider intent without duplicating a hold or session", async () => {
  const input = intent();
  const buyerHash = "b".repeat(64);
  const fixture = provider(true);
  await assert.rejects(fixture.services.createCheckout(input, buyerHash));
  await pool.query("UPDATE storefront_settings SET purchases_enabled=false");
  const retry = await fixture.services.createCheckout(input, buyerHash);
  const again = await fixture.services.createCheckout(input, buyerHash);
  assert("checkoutUrl" in retry && "checkoutUrl" in again);
  assert.equal(retry.checkoutUrl, again.checkoutUrl);
  assert.equal(fixture.sessions.size, 1);
  assert.equal(fixture.attempts.length, 2);
  assert.equal(fixture.attempts[0], fixture.attempts[1]);
  assert.deepEqual(
    (await pool.query("SELECT on_hand,held,committed FROM inventory_levels"))
      .rows,
    [{ on_hand: 10, held: 1, committed: 0 }],
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM orders")).rows[0].n,
    1,
  );
  assert.equal(
    (await pool.query("SELECT buyer_hash FROM orders")).rows[0].buyer_hash,
    buyerHash,
  );
});

test("a signed expired session recovers a missing association after the original deadline", async (context) => {
  const input = intent();
  const fixture = provider(true);
  await assert.rejects(fixture.services.createCheckout(input));
  const session = fixture.sessions.get(input.operationId);
  assert(session);
  await pool.query("UPDATE storefront_settings SET purchases_enabled=false");
  session.status = "expired";
  context.mock.timers.enable({ apis: ["Date"], now: Date.now() + 2 * 3600000 });
  const payload = JSON.stringify({
    id: "evt_testExpiredAssociation",
    object: "event",
    livemode: false,
    api_version: STRIPE_API_VERSION,
    type: "checkout.session.expired",
    data: { object: session },
  });
  const signature = sdk.webhooks.generateTestHeaderString({
    payload,
    secret: config.webhookSecret,
    timestamp: Math.floor(Date.now() / 1000),
  });
  const result = await fixture.services.handleWebhook(
    Buffer.from(payload),
    signature,
  );
  assert.equal(result.result, "expired");
  assert.deepEqual(await fixture.services.createCheckout(input), {
    terminal: {
      outcome: "released",
      operationId: input.operationId,
      lines: input.lines,
    },
  });
  assert.equal(fixture.attempts.length, 1);
  assert.deepEqual(
    (await pool.query("SELECT on_hand,held,committed FROM inventory_levels"))
      .rows,
    [{ on_hand: 10, held: 0, committed: 0 }],
  );
});

test("a signed paid order acknowledges a matching replay without reserving or charging again", async () => {
  const input = intent();
  const fixture = provider();
  await fixture.services.createCheckout(input);
  const session = fixture.sessions.get(input.operationId);
  assert(session);
  await pool.query("UPDATE storefront_settings SET purchases_enabled=false");
  session.status = "complete";
  session.payment_status = "paid";
  session.payment_intent = "pi_offlineFixture";
  const payload = JSON.stringify({
    id: "evt_testPaidReplay",
    object: "event",
    livemode: false,
    api_version: STRIPE_API_VERSION,
    type: "checkout.session.completed",
    data: { object: session },
  });
  const signature = sdk.webhooks.generateTestHeaderString({
    payload,
    secret: config.webhookSecret,
    timestamp: Math.floor(Date.now() / 1000),
  });
  assert.equal(
    (await fixture.services.handleWebhook(Buffer.from(payload), signature))
      .result,
    "paid",
  );
  assert.deepEqual(await fixture.services.createCheckout(input), {
    terminal: {
      outcome: "settled",
      operationId: input.operationId,
      lines: input.lines,
    },
  });
  assert.equal(fixture.attempts.length, 1);
  assert.equal(fixture.sessions.size, 1);
  assert.deepEqual(
    (await pool.query("SELECT on_hand,held,committed FROM inventory_levels"))
      .rows,
    [{ on_hand: 10, held: 0, committed: 1 }],
  );
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM orders")).rows[0].n,
    1,
  );
});

test("real stock conflicts reach the public checkout as conflicts, not uncertain outages", async () => {
  await pool.query("UPDATE inventory_levels SET on_hand=0");
  const fixture = provider();
  const handler = createCheckoutHandler({
    getConfig: () => config,
    readJsonBody,
    getServices: async () => fixture.services,
    allowAttempt: () => true,
  });

  const response = await handler(
    new Request(`${config.siteOrigin}/api/checkout`, {
      method: "POST",
      headers: {
        Origin: config.siteOrigin,
        "Content-Type": "application/json",
        ...buyerHeaders(config.siteOrigin),
      },
      body: JSON.stringify(intent()),
    }),
  );
  assert.equal(response.status, 409);
  assert.equal(fixture.attempts.length, 0);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM orders")).rows[0].n,
    0,
  );
});

test("a closed store returns STORE_CLOSED with no provider call, stock mutation or order, and can reopen", async () => {
  await pool.query("UPDATE storefront_settings SET purchases_enabled=false");
  const fixture = provider();
  const handler = createCheckoutHandler({
    getConfig: () => config,
    readJsonBody,
    getServices: async () => fixture.services,
    allowAttempt: () => true,
  });
  const input = intent();
  const response = await handler(
    new Request(`${config.siteOrigin}/api/checkout`, {
      method: "POST",
      headers: {
        Origin: config.siteOrigin,
        "Content-Type": "application/json",
        ...buyerHeaders(config.siteOrigin),
      },
      body: JSON.stringify(input),
    }),
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error.code, "STORE_CLOSED");
  assert.equal(fixture.attempts.length, 0);
  assert.equal(
    (await pool.query("SELECT count(*)::int AS n FROM orders")).rows[0].n,
    0,
  );
  assert.deepEqual(
    (await pool.query("SELECT held,committed,revision FROM inventory_levels"))
      .rows,
    [{ held: 0, committed: 0, revision: 1 }],
  );
  await pool.query("UPDATE storefront_settings SET purchases_enabled=true");
  assert("checkoutUrl" in (await fixture.services.createCheckout(input)));
  assert.equal(fixture.attempts.length, 1);
});

test("unsupported test-payment totals are rejected before stock holds or provider calls", async () => {
  for (const price of [49, 100000000]) {
    await pool.query("UPDATE product_variants SET price_minor=$1", [price]);
    const fixture = provider();
    await assert.rejects(fixture.services.createCheckout(intent()));
    assert.equal(fixture.attempts.length, 0);
    assert.deepEqual(
      (await pool.query("SELECT held,committed FROM inventory_levels")).rows,
      [{ held: 0, committed: 0 }],
    );
    assert.equal(
      (await pool.query("SELECT count(*)::int AS n FROM orders")).rows[0].n,
      0,
    );
  }
});

test("supported full-length merchandise labels do not create poisoned checkout holds", async () => {
  await pool.query("UPDATE products SET title=$1", ["S".repeat(160)]);
  await pool.query("UPDATE product_variants SET label=$1", ["B".repeat(160)]);
  const fixture = provider();
  const result = await fixture.services.createCheckout(intent());
  assert("checkoutUrl" in result);
  assert.match(
    result.checkoutUrl,
    /^https:\/\/checkout\.stripe\.com\/c\/pay\//,
  );
  assert.equal(fixture.sessions.size, 1);
  assert.deepEqual(
    (await pool.query("SELECT held,committed FROM inventory_levels")).rows,
    [{ held: 1, committed: 0 }],
  );
});

test("admin product tax fields round-trip, forward to tax-enabled checkout, settle taxable orders, and quarantine incomplete tax", async () => {
  const actor = "operator:tax-integration";
  const baseProduct = {
    key: "taxed-soap",
    slug: "taxed-soap",
    title: "Taxed Soap",
    summary: "Tax integration fixture",
    details: [],
    category: "soap",
    imageKey: "soap",
    kind: "active",
  };
  const baseVariants = [
    {
      key: "taxed-bar",
      sku: "TAXED-BAR",
      label: "4 oz Bar",
      priceMinor: 750,
      currency: "USD",
      active: true,
    },
  ];

  // Invalid tax code and behavior fail before persistence.
  for (const invalid of [
    { stripeTaxCode: "soap" },
    { stripeTaxCode: "txcd_1234567" },
    { taxBehavior: "unspecified" },
  ]) {
    await assert.rejects(
      createAdminProduct(
        pool,
        {
          operationId: randomUUID(),
          product: { ...baseProduct, ...invalid },
          variants: baseVariants,
        },
        actor,
      ),
      (err: unknown) => err instanceof AdminError && err.status === 400,
    );
  }

  // Create with valid tax classification and publish.
  const created = await createAdminProduct(
    pool,
    {
      operationId: randomUUID(),
      product: {
        ...baseProduct,
        stripeTaxCode: "txcd_35010000",
        taxBehavior: "exclusive",
      },
      variants: baseVariants,
    },
    actor,
  );
  assert.equal(created.product.stripeTaxCode, "txcd_35010000");
  assert.equal(created.product.taxBehavior, "exclusive");

  // Omitting tax fields on update preserves existing classification.
  const published = await updateAdminProduct(
    pool,
    baseProduct.key,
    {
      operationId: randomUUID(),
      expectedRevision: 1,
      action: "publish",
      product: baseProduct,
      variants: baseVariants,
    },
    actor,
  );
  assert.equal(published.product.stripeTaxCode, "txcd_35010000");
  assert.equal(published.product.taxBehavior, "exclusive");

  await pool.query(
    "UPDATE inventory_levels SET on_hand=10 WHERE variant_key='taxed-bar' AND location_key='test-pickup'",
  );

  // Tax-enabled checkout forwards product tax_code and tax_behavior and settles taxed webhook atomically.
  const taxEnabledConfig = { ...config, taxEnabled: true };
  const fixture = provider(false, taxEnabledConfig);
  const input = {
    operationId: randomUUID(),
    lines: [{ variantKey: "taxed-bar", quantity: 1 }],
  };
  const started = await fixture.services.createCheckout(input);
  assert("checkoutUrl" in started);
  const createPayload = JSON.parse(fixture.attempts[0]!);
  assert.deepEqual(createPayload.automatic_tax, { enabled: true });
  assert.equal(createPayload.billing_address_collection, "auto");
  assert.equal(
    createPayload.line_items[0].price_data.tax_behavior,
    "exclusive",
  );
  assert.equal(
    createPayload.line_items[0].price_data.product_data.tax_code,
    "txcd_35010000",
  );

  const session = fixture.sessions.get(input.operationId)!;
  session.status = "complete";
  session.payment_status = "paid";
  session.payment_intent = "pi_taxFixture";
  session.automatic_tax = {
    enabled: true,
    liability: null,
    provider: null,
    status: "complete",
  };
  session.amount_total = 823;
  session.total_details = {
    amount_discount: 0,
    amount_shipping: 0,
    amount_tax: 73,
  };
  session.line_items!.data[0]!.amount_tax = 73;
  session.line_items!.data[0]!.amount_total = 823;
  session.customer_details = {
    email: "Buyer@Example.com",
  } as Stripe.Checkout.Session.CustomerDetails;

  const payload = JSON.stringify({
    id: "evt_taxSettlement",
    object: "event",
    livemode: false,
    api_version: STRIPE_API_VERSION,
    type: "checkout.session.completed",
    data: { object: session },
  });
  const signature = sdk.webhooks.generateTestHeaderString({
    payload,
    secret: config.webhookSecret,
    timestamp: Math.floor(Date.now() / 1000),
  });
  assert.equal(
    (await fixture.services.handleWebhook(Buffer.from(payload), signature))
      .result,
    "paid",
  );
  assert.deepEqual(
    (
      await pool.query(
        `SELECT state,subtotal_minor,discount_minor,tax_minor,total_minor,
                customer_email_hash,receipt_reference
         FROM orders WHERE order_key=$1`,
        [input.operationId],
      )
    ).rows,
    [
      {
        state: "paid",
        subtotal_minor: 750,
        discount_minor: 0,
        tax_minor: 73,
        total_minor: 823,
        customer_email_hash: createHash("sha256")
          .update("true-hive:customer-email:v1:buyer@example.com")
          .digest("hex"),
        receipt_reference: "pi_taxFixture",
      },
    ],
  );
  assert.deepEqual(await fixture.services.createCheckout(input), {
    terminal: {
      outcome: "settled",
      operationId: input.operationId,
      lines: input.lines,
    },
  });

  // Incomplete automatic_tax.status quarantines durably without committing held stock.
  const incompleteInput = {
    operationId: randomUUID(),
    lines: [{ variantKey: "taxed-bar", quantity: 1 }],
  };
  await fixture.services.createCheckout(incompleteInput);
  const incompleteSession = fixture.sessions.get(incompleteInput.operationId)!;
  incompleteSession.status = "complete";
  incompleteSession.payment_status = "paid";
  incompleteSession.payment_intent = "pi_incompleteTax";
  incompleteSession.automatic_tax = {
    enabled: true,
    liability: null,
    provider: null,
    status: "requires_location_inputs",
  };
  const incompletePayload = JSON.stringify({
    id: "evt_incompleteTax",
    object: "event",
    livemode: false,
    api_version: STRIPE_API_VERSION,
    type: "checkout.session.completed",
    data: { object: incompleteSession },
  });
  const incompleteSig = sdk.webhooks.generateTestHeaderString({
    payload: incompletePayload,
    secret: config.webhookSecret,
    timestamp: Math.floor(Date.now() / 1000),
  });
  assert.equal(
    (
      await fixture.services.handleWebhook(
        Buffer.from(incompletePayload),
        incompleteSig,
      )
    ).result,
    "reconciliation_required",
  );
  assert.deepEqual(
    (
      await pool.query("SELECT state FROM orders WHERE order_key=$1", [
        incompleteInput.operationId,
      ])
    ).rows,
    [{ state: "reconciliation_required" }],
  );
  assert.deepEqual(
    (
      await pool.query(
        "SELECT held,committed FROM inventory_levels WHERE variant_key='taxed-bar' AND location_key='test-pickup'",
      )
    ).rows,
    [{ held: 1, committed: 1 }],
  );

  // Explicit blank clears product tax fields back to null.
  const cleared = await updateAdminProduct(
    pool,
    baseProduct.key,
    {
      operationId: randomUUID(),
      expectedRevision: 2,
      action: "save",
      product: { ...baseProduct, stripeTaxCode: "", taxBehavior: "" },
      variants: baseVariants,
    },
    actor,
  );
  assert.equal(cleared.product.stripeTaxCode, null);
  assert.equal(cleared.product.taxBehavior, null);
  assert.equal(
    (await getAdminProduct(pool, baseProduct.key))?.stripeTaxCode,
    null,
  );
});
