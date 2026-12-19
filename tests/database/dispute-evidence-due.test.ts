import test, { beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  applyOrderDispute,
  getAdminOrder,
} from "../../src/server/commerce/orders.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(
  connection,
  "TEST_DATABASE_URL must name the isolated PostgreSQL test instance.",
);
const url = new URL(connection);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/true_hive_test");
const admin = new Pool({ connectionString: connection, max: 1 });
let pool: Pool;
let schema: string;
let orderId: string;

beforeEach(async () => {
  schema = `dispute_due_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString: connection,
    options: `-c search_path=${schema}`,
    max: 2,
  });
  await migrateDatabase(pool);
  await pool.query(
    `INSERT INTO inventory_locations (location_key,name,active,pickup_enabled)
     VALUES ('pickup','Test-only pickup',true,true)`,
  );
  orderId = randomUUID();
  await pool.query(
    `INSERT INTO orders (order_key,request_hash,location_key,state,subtotal_minor,total_minor,
       paid_at,payment_intent_id)
     VALUES ($1,$2,'pickup','paid',1000,1000,CURRENT_TIMESTAMP,'pi_due_test')`,
    [orderId, "a".repeat(64)],
  );
});

afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});
after(async () => {
  await admin.end();
});

const receipt = (
  eventId: string,
  eventType:
    | "charge.dispute.created"
    | "charge.dispute.updated"
    | "charge.dispute.closed",
  disputeState: "needs_response" | "under_review" | "won" | "lost",
  evidenceDueAt?: string | null,
) => ({
  eventId,
  eventType,
  paymentIntentId: "pi_due_test",
  disputeState,
  disputeId: "dp_test",
  ...(evidenceDueAt !== undefined ? { evidenceDueAt } : {}),
});

const due = async () =>
  (await getAdminOrder(pool, orderId))!.evidenceDueAt ?? null;

test("evidence_due_at is nullable, starts empty and follows the dispute events", async () => {
  assert.equal(await due(), null);
  const first = "2026-12-24T23:59:00.000Z";
  assert.equal(
    await applyOrderDispute(
      pool,
      receipt("evt_a", "charge.dispute.created", "needs_response", first),
    ),
    "dispute_updated",
  );
  assert.equal(await due(), first);
  assert.equal(
    await applyOrderDispute(
      pool,
      receipt("evt_a", "charge.dispute.created", "needs_response", first),
    ),
    "already_processed",
  );
  const extended = "2026-12-30T23:59:00.000Z";
  assert.equal(
    await applyOrderDispute(
      pool,
      receipt("evt_b", "charge.dispute.updated", "needs_response", extended),
    ),
    "dispute_updated",
  );
  assert.equal(await due(), extended);
  assert.equal(
    await applyOrderDispute(
      pool,
      receipt("evt_c", "charge.dispute.updated", "needs_response", extended),
    ),
    "already_processed",
  );
  assert.equal(
    await applyOrderDispute(
      pool,
      receipt("evt_d", "charge.dispute.closed", "won", extended),
    ),
    "dispute_updated",
  );
  assert.equal(await due(), null);
  const order = (await getAdminOrder(pool, orderId))!;
  assert.equal(order.disputeState, "won");
});

test("a redelivered event stored without a deadline is not a conflict", async () => {
  await applyOrderDispute(
    pool,
    receipt("evt_x", "charge.dispute.created", "needs_response"),
  );
  assert.equal(await due(), null);
  assert.equal(
    await applyOrderDispute(
      pool,
      receipt(
        "evt_x",
        "charge.dispute.created",
        "needs_response",
        "2026-12-24T23:59:00.000Z",
      ),
    ),
    "already_processed",
  );
});
