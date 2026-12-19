import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import { transform } from "@astrojs/compiler-rs";
import { parse } from "es-module-lexer";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import type { Pool, PoolClient } from "pg";
import type { AdminOrder, OrderDisputeState } from "../../src/domain/admin.ts";
import type { OrderReleaseResult } from "../../src/domain/commerce.ts";
import {
  applyOrderDispute,
  applyOrderRefund,
  releaseRefundedCommitment,
} from "../../src/server/commerce/orders.ts";
import {
  OrderConflictError,
  OrderInputError,
  OrderNotFoundError,
} from "../../src/server/commerce/rules.ts";
import {
  createOrderReleaseHandler,
  POST as releasePost,
} from "../../src/pages/api/admin/orders/[id]/release.ts";
import type { AdminConfig } from "../../src/server/admin/config.ts";
import { issueCsrf } from "../../src/server/auth/csrf.ts";
import {
  cookieNames,
  createAdminBoundary,
} from "../../src/server/auth/http.ts";
import {
  createAdminAuth,
  type VerifiedIdentity,
} from "../../src/server/auth/service.ts";

interface FakeOrderRow {
  order_key: string;
  state: AdminOrder["state"];
  location_key: string;
  subtotal_minor: number;
  discount_minor: number;
  tax_minor: number;
  refunded_minor: number;
  total_minor: number;
  payment_channel: "stripe" | "reward_voucher";
  customer_email_hash: string | null;
  receipt_reference: string | null;
  dispute_state: OrderDisputeState | null;
  currency: "USD";
  checkout_session_id: string | null;
  payment_intent_id: string | null;
  checkout_expires_at: Date | null;
  request_hash: string;
  revision: number;
  created_at: Date;
  paid_at: Date | null;
  picked_up_at: Date | null;
  reconciliation_reason: string | null;
  buyer_hash: string | null;
  buyer_access_expires_at: Date | null;
}

interface FakeLineRow {
  order_key: string;
  variant_key: string;
  quantity: number;
  price_minor: number;
  title: string;
  label: string;
}

interface FakeStockRow {
  variant_key: string;
  location_key: string;
  on_hand: number;
  held: number;
  committed: number;
  unavailable: number;
  revision: number;
}

interface FakePaymentEvent {
  event_key: string;
  event_type: string;
  order_key: string;
  request_hash: string;
  result: string;
}

interface FakeAdminOperation {
  operation_id: string;
  actor_key: string;
  action: string;
  resource_key: string;
  request_hash: string;
  before_data: unknown;
  after_data: unknown;
  result: unknown;
}

interface FakeMovement {
  operation_id: string;
  variant_key: string;
  location_key: string;
  delta: number;
  actor_id: string;
  reason: string;
  before_on_hand: number;
  after_on_hand: number;
  before_revision: number;
  after_revision: number;
}

function createOrderDbFixture(orderOverrides: Partial<FakeOrderRow> = {}) {
  const orderId =
    orderOverrides.order_key ?? "33333333-3333-4333-8333-333333333333";
  const initialState = {
    orders: [
      {
        order_key: orderId,
        state: "paid" as AdminOrder["state"],
        location_key: "pickup-main",
        subtotal_minor: 1500,
        discount_minor: 0,
        tax_minor: 0,
        refunded_minor: 0,
        total_minor: 1500,
        payment_channel: "stripe" as const,
        customer_email_hash: null,
        receipt_reference: "pi_orderFixture",
        dispute_state: null,
        currency: "USD" as const,
        checkout_session_id: "cs_test_orderFixture",
        payment_intent_id: "pi_orderFixture",
        checkout_expires_at: new Date("2026-12-15T11:00:00Z"),
        request_hash: "a".repeat(64),
        revision: 3,
        created_at: new Date("2026-12-15T10:00:00Z"),
        paid_at: new Date("2026-12-15T10:05:00Z"),
        picked_up_at: null,
        reconciliation_reason: null,
        buyer_hash: null,
        buyer_access_expires_at: null,
        ...orderOverrides,
      },
    ],
    lines: [
      {
        order_key: orderId,
        variant_key: "soap-a",
        quantity: 2,
        price_minor: 500,
        title: "Honey Oat Soap",
        label: "Regular bar",
      },
      {
        order_key: orderId,
        variant_key: "soap-b",
        quantity: 1,
        price_minor: 500,
        title: "Lavender Soap",
        label: "Regular bar",
      },
    ] as FakeLineRow[],
    stocks: [
      {
        variant_key: "soap-a",
        location_key: "pickup-main",
        on_hand: 10,
        held: 0,
        committed: 2,
        unavailable: 0,
        revision: 4,
      },
      {
        variant_key: "soap-b",
        location_key: "pickup-main",
        on_hand: 8,
        held: 0,
        committed: 1,
        unavailable: 0,
        revision: 2,
      },
    ] as FakeStockRow[],
    paymentEvents: [] as FakePaymentEvent[],
    adminOperations: [] as FakeAdminOperation[],
    movements: [] as FakeMovement[],
  };

  let state = structuredClone(initialState);
  let snapshot: typeof initialState | null = null;
  const queries: string[] = [];
  const txLog: string[] = [];

  const client = {
    async query(sql: string, params: unknown[] = []) {
      const normalized = sql.replace(/\s+/g, " ").trim();
      queries.push(normalized);

      if (normalized.startsWith("BEGIN")) {
        txLog.push("BEGIN");
        snapshot = structuredClone(state);
        return { rows: [], rowCount: 0 };
      }
      if (normalized === "COMMIT") {
        txLog.push("COMMIT");
        snapshot = null;
        return { rows: [], rowCount: 0 };
      }
      if (normalized === "ROLLBACK") {
        txLog.push("ROLLBACK");
        if (snapshot) {
          state = snapshot;
          snapshot = null;
        }
        return { rows: [], rowCount: 0 };
      }
      if (normalized.startsWith("SELECT pg_advisory_xact_lock")) {
        return { rows: [{ pg_advisory_xact_lock: "" }], rowCount: 1 };
      }

      // payment_events lookup
      if (
        normalized.startsWith(
          "SELECT event_type,order_key,request_hash,result FROM payment_events WHERE event_key=$1",
        )
      ) {
        const found = state.paymentEvents.filter(
          (row) => row.event_key === params[0],
        );
        return { rows: structuredClone(found), rowCount: found.length };
      }
      // payment_events insert
      if (normalized.startsWith("INSERT INTO payment_events")) {
        const [event_key, event_type, order_key, request_hash, result] =
          params as [string, string, string, string, string];
        if (state.paymentEvents.some((row) => row.event_key === event_key)) {
          throw new Error("duplicate key value violates unique constraint");
        }
        state.paymentEvents.push({
          event_key,
          event_type,
          order_key,
          request_hash,
          result,
        });
        return { rows: [], rowCount: 1 };
      }

      // orders select by payment_intent_id
      if (normalized.includes("FROM orders WHERE payment_intent_id=$1")) {
        const found = state.orders
          .filter((row) => row.payment_intent_id === params[0])
          .sort((a, b) => (a.order_key < b.order_key ? -1 : 1));
        return { rows: structuredClone(found), rowCount: found.length };
      }
      // orders select by order_key
      if (normalized.includes("FROM orders WHERE order_key=$1")) {
        const found = state.orders.filter((row) => row.order_key === params[0]);
        return { rows: structuredClone(found), rowCount: found.length };
      }
      // orders update: refund
      if (
        normalized.startsWith(
          "UPDATE orders SET refunded_minor=GREATEST(refunded_minor,$2), state=$3",
        )
      ) {
        const [id, refundedMinor, nextState] = params as [
          string,
          number,
          AdminOrder["state"],
        ];
        const row = state.orders.find((item) => item.order_key === id)!;
        row.refunded_minor = Math.max(row.refunded_minor, refundedMinor);
        row.state = nextState;
        row.revision += 1;
        return { rows: [structuredClone(row)], rowCount: 1 };
      }
      // orders update: dispute
      if (normalized.startsWith("UPDATE orders SET dispute_state=$2")) {
        const [id, disputeState] = params as [string, OrderDisputeState];
        const row = state.orders.find((item) => item.order_key === id)!;
        row.dispute_state = disputeState;
        row.revision += 1;
        return { rows: [structuredClone(row)], rowCount: 1 };
      }
      // orders update: quarantine
      if (
        normalized.startsWith(
          "UPDATE orders SET state=$2,reconciliation_reason=$3",
        )
      ) {
        const [id, nextState, reason] = params as [
          string,
          AdminOrder["state"],
          string,
        ];
        const row = state.orders.find((item) => item.order_key === id)!;
        row.state = nextState;
        row.reconciliation_reason = reason;
        row.revision += 1;
        return { rows: [structuredClone(row)], rowCount: 1 };
      }
      // orders update: order_release cancelled
      if (
        normalized.startsWith(
          "UPDATE orders SET state='cancelled',revision=revision+1",
        )
      ) {
        const [id] = params as [string];
        const row = state.orders.find((item) => item.order_key === id)!;
        row.state = "cancelled";
        row.revision += 1;
        return { rows: [structuredClone(row)], rowCount: 1 };
      }

      // order_lines select
      if (
        normalized.includes(
          "FROM order_lines ol JOIN product_variants v ON v.variant_key=ol.variant_key WHERE ol.order_key=$1",
        )
      ) {
        const found = state.lines
          .filter((row) => row.order_key === params[0])
          .sort((a, b) => (a.variant_key < b.variant_key ? -1 : 1))
          .map((row) => ({ ...row, product_key: "soap" }));
        return { rows: structuredClone(found), rowCount: found.length };
      }

      // admin_operations select by operation_id
      if (
        normalized.startsWith(
          "SELECT action,actor_key,resource_key,request_hash,result FROM admin_operations WHERE operation_id=$1",
        )
      ) {
        const found = state.adminOperations.filter(
          (row) => row.operation_id === params[0],
        );
        return { rows: structuredClone(found), rowCount: found.length };
      }
      // admin_operations check prior order_release for order
      if (
        normalized.startsWith(
          "SELECT 1 FROM admin_operations WHERE action='order_release' AND resource_key=$1",
        )
      ) {
        const found = state.adminOperations.filter(
          (row) =>
            row.action === "order_release" && row.resource_key === params[0],
        );
        return {
          rows: found.map(() => ({ "?column?": 1 })),
          rowCount: found.length,
        };
      }
      // admin_operations insert
      if (normalized.startsWith("INSERT INTO admin_operations")) {
        const [
          operation_id,
          actor_key,
          resource_key,
          request_hash,
          before_data,
          after_data,
          result,
        ] = params as [string, string, string, string, string, string, string];
        const actionMatch = normalized.match(/'(order_release|pickup)'/);
        state.adminOperations.push({
          operation_id,
          actor_key,
          action: actionMatch?.[1] ?? "order_release",
          resource_key,
          request_hash,
          before_data: JSON.parse(before_data),
          after_data: JSON.parse(after_data),
          result: JSON.parse(result),
        });
        return { rows: [], rowCount: 1 };
      }

      // inventory_levels lock
      if (normalized.includes("FROM inventory_levels WHERE variant_key=ANY")) {
        const [keys, location] = params as [string[], string];
        const found = state.stocks
          .filter(
            (row) =>
              keys.includes(row.variant_key) && row.location_key === location,
          )
          .sort((a, b) => (a.variant_key < b.variant_key ? -1 : 1));
        return { rows: structuredClone(found), rowCount: found.length };
      }
      // inventory_levels update: release_to_sellable (committed only)
      if (
        normalized.startsWith(
          "UPDATE inventory_levels SET committed=committed-$3,revision=revision+1",
        )
      ) {
        const [variantKey, locationKey, qty] = params as [
          string,
          string,
          number,
        ];
        const row = state.stocks.find(
          (item) =>
            item.variant_key === variantKey &&
            item.location_key === locationKey,
        )!;
        row.committed -= qty;
        row.revision += 1;
        return { rows: [], rowCount: 1 };
      }
      // inventory_levels update: write_off (committed and on_hand)
      if (
        normalized.startsWith(
          "UPDATE inventory_levels SET committed=committed-$3,on_hand=on_hand-$3,revision=revision+1",
        )
      ) {
        const [variantKey, locationKey, qty] = params as [
          string,
          string,
          number,
        ];
        const row = state.stocks.find(
          (item) =>
            item.variant_key === variantKey &&
            item.location_key === locationKey,
        )!;
        row.committed -= qty;
        row.on_hand -= qty;
        row.revision += 1;
        return { rows: [], rowCount: 1 };
      }
      // inventory_movements insert
      if (normalized.startsWith("INSERT INTO inventory_movements")) {
        const [
          operation_id,
          variant_key,
          location_key,
          delta,
          actor_id,
          reason,
          before_on_hand,
          after_on_hand,
          before_revision,
          after_revision,
        ] = params as [
          string,
          string,
          string,
          number,
          string,
          string,
          number,
          number,
          number,
          number,
        ];
        // Enforce PostgreSQL schema CHECK constraint (1..500 trimmed chars)
        assert(
          reason.trim().length >= 1 && reason.trim().length <= 500,
          `Movement reason violates DB CHECK (1..500): length ${reason.trim().length}`,
        );
        state.movements.push({
          operation_id,
          variant_key,
          location_key,
          delta,
          actor_id,
          reason,
          before_on_hand,
          after_on_hand,
          before_revision,
          after_revision,
        });
        return { rows: [], rowCount: 1 };
      }

      throw new Error(`Unexpected SQL in test fixture: ${normalized}`);
    },
    release() {},
  } as unknown as PoolClient;

  const pool = {
    async connect() {
      return client;
    },
  } as unknown as Pool;

  return {
    orderId,
    pool,
    queries,
    txLog,
    get state() {
      return state;
    },
  };
}

test("applyOrderRefund settles partial and full refunds, fires onOrderRefunded in-tx, and NEVER touches inventory (D25)", async () => {
  const db = createOrderDbFixture();
  const hookCalls: {
    hasClient: boolean;
    orderId: string;
    refundedMinor: number;
    fullRefund: boolean;
  }[] = [];

  const partial = await applyOrderRefund(
    db.pool,
    {
      eventId: "evt_refund_partial",
      paymentIntentId: "pi_orderFixture",
      refundedMinor: 500,
      currency: "USD",
    },
    {
      async onOrderRefunded(client, orderId, refundedMinor, fullRefund) {
        hookCalls.push({
          hasClient: typeof client.query === "function",
          orderId,
          refundedMinor,
          fullRefund,
        });
      },
    },
  );
  assert.equal(partial, "partially_refunded");
  assert.equal(db.state.orders[0]!.state, "partially_refunded");
  assert.equal(db.state.orders[0]!.refunded_minor, 500);
  assert.equal(db.state.orders[0]!.revision, 4);
  assert.deepEqual(hookCalls, [
    {
      hasClient: true,
      orderId: db.orderId,
      refundedMinor: 500,
      fullRefund: false,
    },
  ]);

  // Duplicate event replay returns already_processed without re-firing hook
  const replay = await applyOrderRefund(
    db.pool,
    {
      eventId: "evt_refund_partial",
      paymentIntentId: "pi_orderFixture",
      refundedMinor: 500,
      currency: "USD",
    },
    async () => {
      assert.fail("Hook must not fire on replayed refund event");
    },
  );
  assert.equal(replay, "already_processed");
  assert.equal(db.state.orders[0]!.revision, 4);

  // Colliding eventId with altered payload fails closed
  await assert.rejects(
    applyOrderRefund(db.pool, {
      eventId: "evt_refund_partial",
      paymentIntentId: "pi_orderFixture",
      refundedMinor: 600,
      currency: "USD",
    }),
    OrderConflictError,
  );

  // Full refund transitions state to refunded and fires direct callback hook style
  const full = await applyOrderRefund(
    db.pool,
    {
      eventId: "evt_refund_full",
      paymentIntentId: "pi_orderFixture",
      refundedMinor: 1500,
      currency: "USD",
    },
    async (client, orderId, refundedMinor, fullRefund) => {
      hookCalls.push({
        hasClient: typeof client.query === "function",
        orderId,
        refundedMinor,
        fullRefund,
      });
    },
  );
  assert.equal(full, "refunded");
  assert.equal(db.state.orders[0]!.state, "refunded");
  assert.equal(db.state.orders[0]!.refunded_minor, 1500);
  assert.equal(db.state.orders[0]!.revision, 5);
  assert.equal(hookCalls.length, 2);
  assert.equal(hookCalls[1]!.fullRefund, true);

  // Out-of-order smaller refund preserves monotonic refunded_minor and never re-fires hook
  const outOfOrder = await applyOrderRefund(
    db.pool,
    {
      eventId: "evt_refund_stale",
      paymentIntentId: "pi_orderFixture",
      refundedMinor: 300,
      currency: "USD",
    },
    async () => {
      assert.fail("Hook must not fire on stale lower refund amount");
    },
  );
  assert.equal(outOfOrder, "already_processed");
  assert.equal(db.state.orders[0]!.refunded_minor, 1500);
  assert.equal(db.state.orders[0]!.state, "refunded");

  // D25 invariant: ZERO queries touched inventory_levels or inventory_movements
  assert.equal(
    db.queries.some(
      (sql) =>
        sql.includes("inventory_levels") || sql.includes("inventory_movements"),
    ),
    false,
  );
  assert.deepEqual(db.state.stocks[0]!.committed, 2);
  assert.deepEqual(db.state.stocks[0]!.on_hand, 10);
  assert.equal(db.state.movements.length, 0);
});

test("applyOrderRefund quarantines over-refunds, preserves picked_up_at, ignores unknown PIs, and rolls back on hook failure", async () => {
  // Over-refund (> total_minor) quarantines without mutating refunded_minor or inventory
  const over = createOrderDbFixture();
  const overResult = await applyOrderRefund(
    over.pool,
    {
      eventId: "evt_over_refund",
      paymentIntentId: "pi_orderFixture",
      refundedMinor: 1501,
      currency: "USD",
    },
    async () => {
      assert.fail("Hook must not fire on quarantined over-refund");
    },
  );
  assert.equal(overResult, "reconciliation_required");
  assert.equal(over.state.orders[0]!.refunded_minor, 0);
  assert.match(over.state.orders[0]!.reconciliation_reason ?? "", /exceeds/i);

  // Picked-up order preserves picked_up_at when refunded so release stays strictly blocked
  const pickedAt = new Date("2026-12-15T12:00:00Z");
  const picked = createOrderDbFixture({
    state: "picked_up",
    picked_up_at: pickedAt,
  });
  const pickedResult = await applyOrderRefund(picked.pool, {
    eventId: "evt_picked_refund",
    paymentIntentId: "pi_orderFixture",
    refundedMinor: 1500,
    currency: "USD",
  });
  assert.equal(pickedResult, "refunded");
  assert.equal(picked.state.orders[0]!.state, "refunded");
  assert.equal(
    picked.state.orders[0]!.picked_up_at?.toISOString(),
    pickedAt.toISOString(),
  );

  // Unknown payment_intent is ignored without mutating any order or payment_events
  const unknown = createOrderDbFixture();
  const ignored = await applyOrderRefund(unknown.pool, {
    eventId: "evt_unmatched",
    paymentIntentId: "pi_unrelatedDashboardCharge",
    refundedMinor: 500,
    currency: "USD",
  });
  assert.equal(ignored, "ignored");
  assert.equal(unknown.state.paymentEvents.length, 0);
  assert.equal(unknown.state.orders[0]!.refunded_minor, 0);

  // Hook failure rolls back the entire transaction cleanly
  const rollback = createOrderDbFixture();
  await assert.rejects(
    applyOrderRefund(
      rollback.pool,
      {
        eventId: "evt_hook_fails",
        paymentIntentId: "pi_orderFixture",
        refundedMinor: 1500,
        currency: "USD",
      },
      async () => {
        throw new Error("loyalty clawback failed");
      },
    ),
    /loyalty clawback failed/,
  );
  assert.equal(rollback.state.orders[0]!.refunded_minor, 0);
  assert.equal(rollback.state.orders[0]!.state, "paid");
  assert.equal(rollback.state.paymentEvents.length, 0);
  assert.equal(rollback.txLog.at(-1), "ROLLBACK");

  // Late refund event on an already cancelled/released order keeps state='cancelled'
  const cancelled = createOrderDbFixture({
    state: "cancelled",
    refunded_minor: 500,
  });
  const cancelledResult = await applyOrderRefund(cancelled.pool, {
    eventId: "evt_late_cancelled_refund",
    paymentIntentId: "pi_orderFixture",
    refundedMinor: 1500,
    currency: "USD",
  });
  assert.equal(cancelledResult, "refunded");
  assert.equal(cancelled.state.orders[0]!.state, "cancelled");
  assert.equal(cancelled.state.orders[0]!.refunded_minor, 1500);
});

test("applyOrderDispute updates dispute_state idempotently, resists out-of-order regression, and never touches stock", async () => {
  const db = createOrderDbFixture();
  assert.equal(
    await applyOrderDispute(db.pool, {
      eventId: "evt_disp_created",
      eventType: "charge.dispute.created",
      paymentIntentId: "pi_orderFixture",
      disputeState: "needs_response",
    }),
    "dispute_updated",
  );
  assert.equal(db.state.orders[0]!.dispute_state, "needs_response");

  // Duplicate event is idempotent
  assert.equal(
    await applyOrderDispute(db.pool, {
      eventId: "evt_disp_created",
      eventType: "charge.dispute.created",
      paymentIntentId: "pi_orderFixture",
      disputeState: "needs_response",
    }),
    "already_processed",
  );

  // Close dispute as won
  assert.equal(
    await applyOrderDispute(db.pool, {
      eventId: "evt_disp_closed",
      eventType: "charge.dispute.closed",
      paymentIntentId: "pi_orderFixture",
      disputeState: "won",
    }),
    "dispute_updated",
  );
  assert.equal(db.state.orders[0]!.dispute_state, "won");

  // Delayed created event arriving after closed must not regress won -> needs_response
  assert.equal(
    await applyOrderDispute(db.pool, {
      eventId: "evt_disp_late_created",
      eventType: "charge.dispute.created",
      paymentIntentId: "pi_orderFixture",
      disputeState: "needs_response",
    }),
    "already_processed",
  );
  assert.equal(db.state.orders[0]!.dispute_state, "won");

  // Unknown payment_intent is ignored cleanly
  assert.equal(
    await applyOrderDispute(db.pool, {
      eventId: "evt_disp_unknown",
      eventType: "charge.dispute.created",
      paymentIntentId: "pi_unrelated",
      disputeState: "needs_response",
    }),
    "ignored",
  );

  // Zero inventory mutations
  assert.equal(
    db.queries.some(
      (sql) =>
        sql.includes("inventory_levels") || sql.includes("inventory_movements"),
    ),
    false,
  );
});

test("releaseRefundedCommitment supports release_to_sellable and write_off with idempotency and strict guards", async () => {
  // 1. release_to_sellable: decrements committed ONLY, on_hand unchanged, no inventory_movements
  const sellableDb = createOrderDbFixture({
    state: "refunded",
    refunded_minor: 1500,
    revision: 5,
  });
  const op1 = randomUUID();
  const released = await releaseRefundedCommitment(
    sellableDb.pool,
    sellableDb.orderId,
    {
      operationId: op1,
      expectedRevision: 5,
      resolution: "release_to_sellable",
      reason: "Customer cancelled prior to pickup",
    },
    "operator:test",
  );
  assert.equal(released.replayed, false);
  assert.equal(released.resolution, "release_to_sellable");
  assert.equal(released.order.state, "cancelled");
  assert.equal(released.order.revision, 6);
  assert.deepEqual(
    sellableDb.state.stocks.map((s) => ({
      v: s.variant_key,
      on_hand: s.on_hand,
      committed: s.committed,
      revision: s.revision,
    })),
    [
      { v: "soap-a", on_hand: 10, committed: 0, revision: 5 },
      { v: "soap-b", on_hand: 8, committed: 0, revision: 3 },
    ],
  );
  assert.equal(sellableDb.state.movements.length, 0);
  assert.equal(sellableDb.state.adminOperations.length, 1);
  assert.equal(sellableDb.state.adminOperations[0]!.action, "order_release");

  // Exact replay with same operationId returns replayed: true without touching stock again
  const replayed = await releaseRefundedCommitment(
    sellableDb.pool,
    sellableDb.orderId,
    {
      operationId: op1,
      expectedRevision: 5,
      resolution: "release_to_sellable",
      reason: "Customer cancelled prior to pickup",
    },
    "operator:test",
  );
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.order.revision, 6);
  assert.equal(sellableDb.state.stocks[0]!.committed, 0);

  // Double release with a new operationId is rejected even with latest revision
  await assert.rejects(
    releaseRefundedCommitment(
      sellableDb.pool,
      sellableDb.orderId,
      {
        operationId: randomUUID(),
        expectedRevision: 6,
        resolution: "release_to_sellable",
        reason: "Attempt double release",
      },
      "operator:test",
    ),
    OrderConflictError,
  );

  // Reusing operationId with different payload is rejected
  await assert.rejects(
    releaseRefundedCommitment(
      sellableDb.pool,
      sellableDb.orderId,
      {
        operationId: op1,
        expectedRevision: 5,
        resolution: "write_off",
        reason: "Changed resolution",
      },
      "operator:test",
    ),
    OrderConflictError,
  );

  // 2. write_off: decrements committed AND on_hand and records append-only negative inventory_movements
  const writeOffDb = createOrderDbFixture({
    state: "refunded",
    refunded_minor: 1500,
    revision: 5,
  });
  const op2 = randomUUID();
  const longReason = "Damaged during holding: " + "x".repeat(476); // 500 chars total
  const writtenOff = await releaseRefundedCommitment(
    writeOffDb.pool,
    writeOffDb.orderId,
    {
      operationId: op2,
      expectedRevision: 5,
      resolution: "write_off",
      reason: longReason,
    },
    "operator:test",
  );
  assert.equal(writtenOff.replayed, false);
  assert.equal(writtenOff.resolution, "write_off");
  assert.equal(writtenOff.order.state, "cancelled");
  assert.deepEqual(
    writeOffDb.state.stocks.map((s) => ({
      v: s.variant_key,
      on_hand: s.on_hand,
      committed: s.committed,
    })),
    [
      { v: "soap-a", on_hand: 8, committed: 0 },
      { v: "soap-b", on_hand: 7, committed: 0 },
    ],
  );
  assert.equal(writeOffDb.state.movements.length, 2);
  assert.equal(writeOffDb.state.movements[0]!.delta, -2);
  assert.equal(writeOffDb.state.movements[0]!.before_on_hand, 10);
  assert.equal(writeOffDb.state.movements[0]!.after_on_hand, 8);
  assert.equal(writeOffDb.state.movements[1]!.delta, -1);
  assert.notEqual(
    writeOffDb.state.movements[0]!.operation_id,
    writeOffDb.state.movements[1]!.operation_id,
  );
  assert.match(
    writeOffDb.state.movements[0]!.reason,
    new RegExp(`^Order write-off ${writeOffDb.orderId}: .*operation ${op2}$`),
  );
  assert(writeOffDb.state.movements[0]!.reason.length <= 500);

  // 3. Guard rejections: picked-up refunded order, non-refunded order, stale revision, insufficient stock
  const pickedRefunded = createOrderDbFixture({
    state: "refunded",
    refunded_minor: 1500,
    picked_up_at: new Date("2026-12-15T12:00:00Z"),
    revision: 5,
  });
  await assert.rejects(
    releaseRefundedCommitment(
      pickedRefunded.pool,
      pickedRefunded.orderId,
      {
        operationId: randomUUID(),
        expectedRevision: 5,
        resolution: "release_to_sellable",
        reason: "Cannot release picked-up order",
      },
      "operator:test",
    ),
    OrderConflictError,
  );

  for (const state of [
    "paid",
    "partially_refunded",
    "open",
    "expired",
  ] as const) {
    const blocked = createOrderDbFixture({ state, revision: 5 });
    await assert.rejects(
      releaseRefundedCommitment(
        blocked.pool,
        blocked.orderId,
        {
          operationId: randomUUID(),
          expectedRevision: 5,
          resolution: "release_to_sellable",
          reason: "Invalid state",
        },
        "operator:test",
      ),
      OrderConflictError,
    );
  }

  const stale = createOrderDbFixture({
    state: "refunded",
    refunded_minor: 1500,
    revision: 7,
  });
  await assert.rejects(
    releaseRefundedCommitment(
      stale.pool,
      stale.orderId,
      {
        operationId: randomUUID(),
        expectedRevision: 5,
        resolution: "release_to_sellable",
        reason: "Stale revision",
      },
      "operator:test",
    ),
    OrderConflictError,
  );
});

test("POST /api/admin/orders/[id]/release enforces admin auth, CSRF boundary, bounded JSON, and resolution handling", async () => {
  const orderId = "33333333-3333-4333-8333-333333333333";

  // Direct call without verified admin locals returns 401 before opening DB
  const unauth = await releasePost({
    locals: {},
    params: { id: orderId },
    request: new Request(
      `https://inventory.example/api/admin/orders/${orderId}/release`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          operationId: randomUUID(),
          expectedRevision: 3,
          resolution: "release_to_sellable",
          reason: "Forged call",
        }),
      },
    ),
  } as unknown as Parameters<typeof releasePost>[0]);
  assert.equal(unauth.status, 401);
  assert.equal((await unauth.json()).error.code, "UNAUTHORIZED");
  assert.equal(unauth.headers.get("Cache-Control"), "no-store");
  assert.equal(unauth.headers.get("X-Robots-Tag"), "noindex, nofollow");

  // Middleware boundary enforces session + Origin + signed CSRF
  const now = 1_800_000_000_000;
  const adminConfig: AdminConfig = {
    enabled: true,
    origin: "https://inventory.example",
    secureCookies: true,
    databaseUrl: "postgres://writer:private@database.example/hive",
    csrfSecret: randomBytes(32).toString("base64"),
    projectId: "hive-test",
    apiKey: "public-test-key",
    serviceAccount: null,
  };
  const identity: VerifiedIdentity = {
    uid: "operator-uid",
    aud: "hive-test",
    iss: "https://session.firebase.google.com/hive-test",
    email_verified: true,
    auth_time: now / 1000,
    firebase: { sign_in_provider: "google.com", sign_in_second_factor: "totp" },
  };
  const auth = createAdminAuth(
    adminConfig,
    {
      verifyIdToken: async () => identity,
      verifySessionCookie: async () => identity,
      createSessionCookie: async () => "session-cookie",
      isMember: async () => true,
      isSessionActive: async () => true,
      saveSession: async () => {},
      revokeSession: async () => {},
    },
    () => now,
  );
  const boundary = createAdminBoundary(adminConfig, auth);
  const names = cookieNames(adminConfig);
  const csrf = issueCsrf(
    adminConfig.csrfSecret!,
    "verified-session",
    Date.now(),
  );

  const missingCsrf = await boundary.gate(
    new Request(`${adminConfig.origin}/api/admin/orders/${orderId}/release`, {
      method: "POST",
      headers: {
        Origin: adminConfig.origin,
        Cookie: `${names.session}=verified-session; ${names.csrf}=${csrf.nonce}`,
        "Content-Type": "application/json",
      },
      body: "{}",
    }),
    {},
  );
  assert.equal(missingCsrf.response?.status, 403);

  const validLocals: { admin?: { uid: string; actorId: string } } = {};
  const validGate = await boundary.gate(
    new Request(`${adminConfig.origin}/api/admin/orders/${orderId}/release`, {
      method: "POST",
      headers: {
        Origin: adminConfig.origin,
        Cookie: `${names.session}=verified-session; ${names.csrf}=${csrf.nonce}`,
        "X-CSRF-Token": csrf.token,
        "Content-Type": "application/json",
      },
      body: "{}",
    }),
    validLocals,
  );
  assert.equal(validGate.response, null);
  assert.ok(validLocals.admin?.actorId);

  // Handler delegates with trusted actorId and maps errors cleanly
  const received: { id: string; input: unknown; actorId: string }[] = [];
  const sampleCancelled: AdminOrder = {
    id: orderId,
    state: "cancelled",
    locationKey: "pickup-main",
    subtotalMinor: 1500,
    discountMinor: 0,
    taxMinor: 0,
    refundedMinor: 1500,
    totalMinor: 1500,
    paymentChannel: "stripe",
    disputeState: null,
    currency: "USD",
    revision: 6,
    createdAt: "2026-12-15T10:00:00Z",
    paidAt: "2026-12-15T10:05:00Z",
    pickedUpAt: null,
    reconciliationReason: null,
    lines: [],
  };
  let forcedError: unknown = null;
  const handler = createOrderReleaseHandler({
    async releaseOrder(id, input, actorId): Promise<OrderReleaseResult> {
      received.push({ id, input, actorId });
      if (forcedError) throw forcedError;
      const resolution =
        (input as { resolution?: "release_to_sellable" | "write_off" })
          .resolution ?? "release_to_sellable";
      return { order: sampleCancelled, resolution, replayed: false };
    },
  });

  const invoke = (body: string) =>
    handler({
      locals: { admin: { uid: "admin-1", actorId: "operator:verified" } },
      params: { id: orderId },
      request: new Request(
        `https://inventory.example/api/admin/orders/${orderId}/release`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body,
        },
      ),
    });

  const ok = await invoke(
    JSON.stringify({
      operationId: randomUUID(),
      expectedRevision: 5,
      resolution: "write_off",
      reason: "Water damaged",
      actorId: "operator:forged",
    }),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("X-Robots-Tag"), "noindex, nofollow");
  const okBody = await ok.json();
  assert.equal(okBody.resolution, "write_off");
  assert.equal(okBody.order.state, "cancelled");
  assert.equal(received[0]!.actorId, "operator:verified");

  assert.equal((await invoke("not-json")).status, 400);
  assert.equal(
    (await invoke(JSON.stringify({ reason: "x".repeat(5000) }))).status,
    413,
  );

  for (const [error, status] of [
    [new OrderInputError("bad"), 400],
    [new OrderNotFoundError("missing"), 404],
    [new OrderConflictError("stale"), 409],
    [new Error("db down"), 503],
  ] as const) {
    forcedError = error;
    const response = await invoke(
      JSON.stringify({
        operationId: randomUUID(),
        expectedRevision: 5,
        resolution: "release_to_sellable",
        reason: "ok",
      }),
    );
    assert.equal(response.status, status);
  }
});

const root = new URL("../../", import.meta.url);
async function renderOrderView(props: Record<string, unknown>) {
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
          const resolved = item.specifier.endsWith(".css")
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
  const mod = await import(
    await load(new URL("src/components/admin/OrderView.astro", root))
  );
  const container = await AstroContainer.create();
  return container.renderToString(mod.default, { props });
}

test("OrderView renders prominent dispute banners, refund status, and audited release form only for unpicked refunded orders", async () => {
  const baseOrder: AdminOrder = {
    id: "33333333-3333-4333-8333-333333333333",
    state: "refunded",
    locationKey: "pickup-main",
    subtotalMinor: 1500,
    discountMinor: 0,
    taxMinor: 0,
    refundedMinor: 1500,
    totalMinor: 1500,
    paymentChannel: "stripe",
    disputeState: null,
    currency: "USD",
    revision: 5,
    createdAt: "2026-12-15T10:00:00Z",
    paidAt: "2026-12-15T10:05:00Z",
    pickedUpAt: null,
    reconciliationReason: null,
    lines: [
      {
        variantKey: "soap-a",
        title: "Honey Oat Soap",
        label: "Regular bar",
        quantity: 2,
        priceMinor: 750,
      },
    ],
  };

  // Unpicked refunded order shows audited release form + refund details, no dispute banner
  const refundedHtml = await renderOrderView({
    order: baseOrder,
    csrfToken: "signed-csrf-fixture",
  });
  assert.doesNotMatch(refundedHtml, /data-order-dispute=/);
  assert.match(refundedHtml, /data-order-refunded[^>]*>-\$15\.00/);
  assert.match(refundedHtml, /data-order-refund-status/);
  assert.match(refundedHtml, /data-admin-form="order-release"/);
  assert.match(
    refundedHtml,
    /data-endpoint="\/api\/admin\/orders\/33333333-3333-4333-8333-333333333333\/release"/,
  );
  assert.match(refundedHtml, /name="expectedRevision"[^>]*value="5"/);
  assert.match(
    refundedHtml,
    /name="operationId"[^>]*value="[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}"/i,
  );
  assert.match(refundedHtml, /method="post"/i);
  assert.match(refundedHtml, /data-csrf-token="signed-csrf-fixture"/);
  assert.doesNotMatch(refundedHtml, /name="csrfToken"/);
  assert.match(refundedHtml, /value="release_to_sellable"/);
  assert.match(refundedHtml, /Release to sellable stock/);
  assert.match(refundedHtml, /value="write_off"/);
  assert.match(refundedHtml, /Write off stock/);
  assert.match(refundedHtml, /This can't be undone/);
  assert.match(refundedHtml, /<textarea[^>]*name="reason"[^>]*required/);

  // Dispute warning banners render for every dispute_state
  for (const [disputeState, expectedRole] of [
    ["needs_response", "alert"],
    ["under_review", "status"],
    ["won", "status"],
    ["lost", "alert"],
  ] as const) {
    const html = await renderOrderView({
      order: { ...baseOrder, state: "paid", refundedMinor: 0, disputeState },
    });
    assert.match(html, new RegExp(`data-order-dispute="${disputeState}"`));
    assert.match(html, new RegExp(`role="${expectedRole}"`));
    assert.match(html, new RegExp(disputeState));
  }

  // Release form is NOT rendered when picked up, partially refunded, cancelled, paid, or commitmentReleased
  for (const variant of [
    { order: { ...baseOrder, pickedUpAt: "2026-12-15T12:00:00Z" } },
    {
      order: {
        ...baseOrder,
        state: "partially_refunded" as const,
        refundedMinor: 500,
      },
    },
    { order: { ...baseOrder, state: "cancelled" as const } },
    { order: { ...baseOrder, state: "paid" as const, refundedMinor: 0 } },
    { order: baseOrder, commitmentReleased: true },
  ]) {
    const html = await renderOrderView(variant);
    assert.doesNotMatch(html, /data-admin-form="order-release"/);
  }

  // Review #3: unpicked partially_refunded orders STILL render the physical handover pickup form
  const partialHtml = await renderOrderView({
    order: {
      ...baseOrder,
      state: "partially_refunded" as const,
      refundedMinor: 500,
      pickedUpAt: null,
    },
  });
  assert.match(partialHtml, /data-admin-form="pickup"/);
});

test("review regressions: inclusive tax settles accurately, terminal replays clear refunded/cancelled carts, charge.dispute.updated settles, and unsettled webhook races return 503", async () => {
  const { createCheckoutServices, STRIPE_API_VERSION } =
    await import("../../src/server/commerce/stripe.ts");
  const { validateDispute, validatePayment } =
    await import("../../src/server/commerce/rules.ts");

  // Review #9: charge.dispute.updated accepted by validator
  const updatedReceipt = validateDispute({
    eventId: "evt_dispute_upd_1",
    eventType: "charge.dispute.updated",
    paymentIntentId: "pi_test_upd_1",
    disputeState: "under_review",
    disputeId: "dp_test_1",
  });
  assert.equal(updatedReceipt.eventType, "charge.dispute.updated");
  assert.equal(updatedReceipt.disputeId, "dp_test_1");

  // Review #1: validatePayment accepts exclusiveTaxMinor <= taxMinor and rejects exclusiveTaxMinor > taxMinor
  const inclusiveReceipt = validatePayment({
    eventId: "evt_inc_1",
    orderId: "11111111-1111-4111-8111-111111111111",
    sessionId: "cs_test_inc_1",
    paymentIntentId: "pi_test_inc_1",
    subtotalMinor: 1000,
    discountMinor: 0,
    taxMinor: 85,
    exclusiveTaxMinor: 0,
    totalMinor: 1000,
    currency: "USD",
  });
  assert.equal(inclusiveReceipt.exclusiveTaxMinor, 0);
  assert.throws(() =>
    validatePayment({
      eventId: "evt_inc_bad",
      orderId: "11111111-1111-4111-8111-111111111111",
      sessionId: "cs_test_inc_1",
      paymentIntentId: "pi_test_inc_1",
      taxMinor: 50,
      exclusiveTaxMinor: 60,
      totalMinor: 1050,
      currency: "USD",
    }),
  );

  const orderId = "22222222-2222-4222-8222-222222222222";
  const expiresIso = "2026-12-16T00:00:00.000Z";
  const expiresSec = Math.floor(Date.parse(expiresIso) / 1000);
  const inclusiveOrder = {
    id: orderId,
    state: "open" as const,
    locationKey: "madisonville",
    subtotalMinor: 1000,
    discountMinor: 0,
    taxMinor: 0,
    refundedMinor: 0,
    totalMinor: 1000,
    paymentChannel: "stripe" as const,
    disputeState: null,
    currency: "USD" as const,
    lines: [
      {
        variantKey: "true-soap-4oz",
        quantity: 1,
        priceMinor: 1000,
        title: "The True Soap",
        label: "4 oz Bar",
        taxBehavior: "inclusive" as const,
      },
    ],
    checkoutSessionId: "cs_test_inclusive_1",
    checkoutExpiresAt: expiresIso,
    requestHash: "a".repeat(64),
    createdAt: "2026-12-15T23:00:00.000Z",
  };

  let settledPayment: unknown = null;
  let capturedDispute: unknown = null;
  const inclusiveSession = {
    id: "cs_test_inclusive_1",
    object: "checkout.session",
    livemode: false,
    mode: "payment",
    status: "complete",
    payment_status: "paid",
    payment_intent: "pi_test_inclusive_1",
    client_reference_id: orderId,
    metadata: { app: "the-true-hive", orderId },
    currency: "usd",
    amount_subtotal: 1000,
    amount_total: 1000,
    expires_at: expiresSec,
    allowed_payment_method_types: ["card"],
    payment_method_types: ["card"],
    automatic_tax: { enabled: true, status: "complete" },
    total_details: { amount_discount: 0, amount_shipping: 0, amount_tax: 85 },
    line_items: {
      has_more: false,
      data: [
        {
          currency: "usd",
          quantity: 1,
          amount_subtotal: 1000,
          amount_discount: 0,
          amount_tax: 85,
          amount_total: 1000,
          price: {
            livemode: false,
            currency: "usd",
            unit_amount: 1000,
            type: "one_time",
            billing_scheme: "per_unit",
            tax_behavior: "inclusive",
            product: {
              deleted: false,
              livemode: false,
              name: "The True Soap — 4 oz Bar",
              metadata: { app: "the-true-hive", variantKey: "true-soap-4oz" },
            },
          },
        },
      ],
    },
  };

  let nextEvent: Record<string, unknown> = {
    id: "evt_inc_paid_1",
    type: "checkout.session.completed",
    livemode: false,
    api_version: STRIPE_API_VERSION,
    data: { object: inclusiveSession },
  };
  let reservedState: "open" | "partially_refunded" | "refunded" | "cancelled" =
    "open";

  const services = createCheckoutServices({
    config: {
      mode: "stripe-test",
      locationKey: "madisonville",
      siteOrigin: "https://thetruehive.com",
      secretKey: "rk_test_1234567890abcdef",
      webhookSecret: "whsec_1234567890abcdef",
      taxEnabled: true,
    },
    pool: {} as never,
    provider: {
      webhooks: {
        constructEvent: () => nextEvent as never,
      },
      checkout: {
        sessions: {
          create: async () => inclusiveSession as never,
          retrieve: async () => inclusiveSession as never,
          listLineItems: async () => inclusiveSession.line_items as never,
          expire: async () => inclusiveSession as never,
        },
      },
      paymentIntents: {
        retrieve: async () =>
          ({
            id: "pi_test_race_1",
            metadata: { app: "the-true-hive", orderId },
          }) as never,
      },
    },
    persistence: {
      reserveCheckout: async () => ({
        ...inclusiveOrder,
        state: reservedState,
      }),
      attachCheckoutSession: async () => inclusiveOrder,
      recoverCheckoutSession: async () => inclusiveOrder,
      getCheckoutReservation: async () => ({
        ...inclusiveOrder,
        state: reservedState,
      }),
      applyCheckoutPayment: async (_pool, receipt) => {
        settledPayment = receipt;
        return "paid";
      },
      releaseExpiredCheckout: async () => "expired",
      markCheckoutReconciliation: async () => {},
      listPendingCheckoutReservations: async () => [],
      applyOrderRefund: async () => "ignored",
      applyOrderDispute: async (_pool, receipt) => {
        capturedDispute = receipt;
        return "dispute_updated";
      },
    },
  });

  // Review #1: Inclusive tax paid webhook settles (not quarantined!) with exclusiveTaxMinor = 0
  const incRes = await services.handleWebhook(new Uint8Array([1]), "sig");
  assert.equal(incRes.result, "paid");
  assert.equal(
    (settledPayment as { exclusiveTaxMinor?: number; taxMinor?: number })
      .taxMinor,
    85,
  );
  assert.equal(
    (settledPayment as { exclusiveTaxMinor?: number }).exclusiveTaxMinor,
    0,
  );

  // Review #2: Early charge.refunded racing unsettled order throws 503 retryable error
  nextEvent = {
    id: "evt_race_ref_1",
    type: "charge.refunded",
    livemode: false,
    api_version: STRIPE_API_VERSION,
    data: {
      object: {
        object: "charge",
        livemode: false,
        payment_intent: "pi_test_race_1",
        currency: "usd",
        amount_refunded: 1000,
        metadata: { app: "the-true-hive", orderId },
      },
    },
  };
  await assert.rejects(
    services.handleWebhook(new Uint8Array([1]), "sig"),
    (error: unknown) =>
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      (error as { status: number }).status === 503,
  );

  // Review #9: charge.dispute.updated settles cleanly instead of returning ignored
  nextEvent = {
    id: "evt_disp_upd_live_1",
    type: "charge.dispute.updated",
    livemode: false,
    api_version: STRIPE_API_VERSION,
    data: {
      object: {
        id: "dp_test_99",
        object: "dispute",
        livemode: false,
        payment_intent: "pi_test_inclusive_1",
        status: "under_review",
      },
    },
  };
  const dispRes = await services.handleWebhook(new Uint8Array([1]), "sig");
  assert.equal(dispRes.result, "dispute_updated");
  assert.equal(
    (capturedDispute as { eventType: string }).eventType,
    "charge.dispute.updated",
  );

  // Review #8: createCheckout terminal replay clears cart for partially_refunded, refunded, and cancelled
  for (const terminalState of [
    "partially_refunded",
    "refunded",
    "cancelled",
  ] as const) {
    reservedState = terminalState;
    const replay = await services.createCheckout({
      operationId: orderId,
      lines: [{ variantKey: "true-soap-4oz", quantity: 1 }],
    });
    assert.ok("terminal" in replay);
    assert.equal(replay.terminal.outcome, "settled");
  }
});
