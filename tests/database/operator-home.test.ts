import test, { beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  getOperatorHome,
  homeIsUnavailable,
} from "../../src/server/inventory/home.ts";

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

// 12:00 America/New_York; the store day is 2026-06-15 even though UTC is later.
const NOW = new Date("2026-06-15T16:00:00Z");
const HASH = "a".repeat(64);

async function order(
  state: string,
  extra: { reason?: string | null; dispute?: string | null } = {},
) {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO orders (order_key,request_hash,location_key,state,subtotal_minor,total_minor,paid_at,
       reconciliation_reason,dispute_state)
     VALUES ($1,$2,'studio',$3,1000,1000,$4,$5,$6)`,
    [
      id,
      HASH,
      state,
      state === "creating" || state === "open" ? null : NOW,
      extra.reason ?? null,
      extra.dispute ?? null,
    ],
  );
  return id;
}
async function booking(orderId: string, status: string, startsInHours: number) {
  await pool.query(
    `INSERT INTO pickup_bookings (booking_id,order_key,site_key,site_label,timezone,starts_at,ends_at,
       travel_buffer_minutes,reschedule_cutoff_hours,status)
     VALUES ($1,$2,'stand','Test stand','America/New_York',
       now() + make_interval(hours => $3), now() + make_interval(hours => $3) + interval '30 minutes',0,0,$4)`,
    [randomUUID(), orderId, startsInHours, status],
  );
}
async function batch(
  code: string,
  status: string,
  units: number,
  target: string | null,
) {
  await pool.query(
    `INSERT INTO production_batches (batch_id,operation_id,batch_code,product_key,location_key,loaves,total_units,
       recipe_revision,recipe_snapshot,curing_status,curing_units,released_units,cure_target_date,released_at,released_by,actor_id)
     VALUES ($1,$2,$3,'soap','studio',1,$4,1,'{}'::jsonb,$5,$6,$7,$8,$9,$10,'test-actor')`,
    [
      randomUUID(),
      randomUUID(),
      code,
      units,
      status,
      status === "curing" ? units : 0,
      status === "curing" ? 0 : units,
      target,
      status === "released" ? NOW : null,
      status === "released" ? "test-actor" : null,
    ],
  );
}

beforeEach(async () => {
  schema = `operator_home_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({
    connectionString: connection,
    options: `-c search_path=${schema}`,
    max: 4,
  });
  await migrateDatabase(pool);
  await pool.query(`
    INSERT INTO products (product_key,slug,title,summary,category,image_key,kind,published)
      VALUES ('soap','soap','Test soap','Test-only description','soap','soap','active',true);
    INSERT INTO product_variants (variant_key,product_key,sku,label,price_minor)
      VALUES ('soap-a','soap','TEST-A','Small',800);
    INSERT INTO inventory_locations (location_key,name,active,pickup_enabled)
      VALUES ('studio','Test-only studio',true,true);
    INSERT INTO pickup_sites (site_key,label,area,timezone,private_instructions,slot_minutes,capacity,
      notice_hours,horizon_days,reschedule_cutoff_hours,travel_buffer_minutes,weekly,exceptions)
    VALUES ('stand','Test stand','Test area','America/New_York','',30,1,0,14,0,0,
      '{"0":[],"1":[],"2":[],"3":[],"4":[],"5":[],"6":[]}','{}');
  `);
});
afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});
after(async () => {
  await admin.end();
});

test("an empty database reads as real zeros, not unavailable", async () => {
  const home = await getOperatorHome(pool, NOW);
  assert.equal(home.today, "2026-06-15");
  assert.deepEqual(home.orders, {
    status: "ready",
    data: { needsAttention: 0 },
  });
  assert.deepEqual(home.supplies, {
    status: "ready",
    data: { active: 0, out: 0, low: 0 },
  });
  assert.deepEqual(home.curing, {
    status: "ready",
    data: {
      batches: 0,
      units: 0,
      ready: 0,
      undated: 0,
      nextReadyDate: null,
    },
  });
  assert.deepEqual(home.activity, { status: "ready", data: [] });
  assert.equal(homeIsUnavailable(home), false);
});

test("supplies count out and low among active items only", async () => {
  await pool.query(`
    INSERT INTO supply_items (supply_key,name,on_hand_mg,reorder_threshold_mg,archived,active) VALUES
      ('plenty','Plenty',9000,1000,false,true),
      ('low','Low',900,1000,false,true),
      ('edge','Edge',1000,1000,false,true),
      ('out','Out',0,1000,false,true),
      ('gone','Gone',0,1000,true,false)`);
  const home = await getOperatorHome(pool, NOW);
  assert.deepEqual(home.supplies, {
    status: "ready",
    data: { active: 4, out: 1, low: 2 },
  });
});

test("curing readiness uses the store day and keeps undated batches separate", async () => {
  await batch("READY-1", "curing", 10, "2026-06-14");
  await batch("TODAY-1", "curing", 5, "2026-06-15");
  await batch("LATER-1", "curing", 7, "2026-07-01");
  await batch("LATER-2", "curing", 7, "2026-06-20");
  await batch("NODATE-1", "curing", 3, null);
  await batch("DONE-1", "released", 4, "2026-06-01");
  const home = await getOperatorHome(pool, NOW);
  assert.deepEqual(home.curing, {
    status: "ready",
    data: {
      batches: 5,
      units: 32,
      ready: 2,
      undated: 1,
      nextReadyDate: "2026-06-20",
    },
  });
  // 03:00 UTC on the 16th is still the 15th in New York.
  const late = await getOperatorHome(pool, new Date("2026-06-16T03:00:00Z"));
  assert.equal(late.today, "2026-06-15");
});

test("orders needing attention reuse the shared predicate", async () => {
  await order("paid");
  await order("reconciliation_required");
  await order("paid", { dispute: "needs_response" });
  await order("paid", { dispute: "won" });
  await order("paid", { reason: "Needs a human look." });
  const home = await getOperatorHome(pool, NOW);
  assert.deepEqual(home.orders, {
    status: "ready",
    data: { needsAttention: 3 },
  });
});

test("pickups use the same groups as the Pickups desk", async () => {
  await order("paid");
  await order("partially_refunded");
  const scheduled = await order("paid");
  await booking(scheduled, "scheduled", 48);
  const later = await order("paid");
  await booking(later, "scheduled", 72);
  const review = await order("paid");
  await booking(review, "needs_review", 24);
  const help = await order("paid");
  await pool.query("INSERT INTO pickup_help_requests (order_key) VALUES ($1)", [
    help,
  ]);
  const pickedUp = await order("picked_up");
  await booking(pickedUp, "scheduled", -24);
  await order("expired");
  const home = await getOperatorHome(pool, NOW);
  assert.equal(home.pickups.status, "ready");
  if (home.pickups.status !== "ready") return;
  assert.equal(home.pickups.data.needsAttention, 2);
  assert.equal(home.pickups.data.needsAppointment, 1);
  assert.equal(home.pickups.data.scheduled, 2);
  const next = new Date(home.pickups.data.nextAppointmentAt!).getTime();
  assert.ok(Math.abs(next - (Date.now() + 48 * 3_600_000)) < 120_000);
});

test("recent activity merges stock and supply movements newest first", async () => {
  await pool.query(`
    INSERT INTO inventory_levels (variant_key,location_key,on_hand) VALUES ('soap-a','studio',5);
    INSERT INTO supply_items (supply_key,name,on_hand_mg) VALUES ('lye','Lye',500);
    INSERT INTO inventory_movements (operation_id,variant_key,location_key,delta,actor_id,reason,before_on_hand,after_on_hand,created_at)
      VALUES ('${randomUUID()}','soap-a','studio',5,'test-actor','Count',0,5,'2026-06-14T10:00:00Z');
    INSERT INTO supply_movements (movement_id,operation_id,supply_key,movement_type,delta_mg,before_mg,after_mg,
      before_revision,after_revision,reason,actor_id,created_at)
      VALUES ('${randomUUID()}','${randomUUID()}','lye','restock',500,0,500,1,2,'Restock','test-actor','2026-06-15T09:00:00Z');`);
  const home = await getOperatorHome(pool, NOW);
  assert.equal(home.activity.status, "ready");
  if (home.activity.status !== "ready") return;
  assert.deepEqual(
    home.activity.data.map((item) => [item.kind, item.subject, item.delta]),
    [
      ["supply", "Lye", 500],
      ["product", "Test soap", 5],
    ],
  );
  assert.equal(home.activity.data[1]!.detail, "Small");
});

test("a failing section is unavailable while the others still load", async () => {
  await pool.query("DROP TABLE pickup_help_requests CASCADE");
  const home = await getOperatorHome(pool, NOW);
  assert.deepEqual(home.pickups, { status: "unavailable" });
  assert.equal(home.supplies.status, "ready");
  assert.equal(homeIsUnavailable(home), false);
  const broken = await getOperatorHome(
    {
      query: async () => {
        throw new Error("database offline");
      },
    },
    NOW,
  );
  assert.equal(homeIsUnavailable(broken), true);
});
