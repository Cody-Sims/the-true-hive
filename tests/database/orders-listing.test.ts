import test, { beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import {
  countOrdersByState,
  getAdminOrder,
  listAdminOrders,
} from "../../src/server/commerce/orders.ts";
import { OrderInputError } from "../../src/server/commerce/rules.ts";
import { countOrderAlerts } from "../../src/server/commerce/reconcile-scheduler.ts";
import { ADMIN_ORDER_STATES } from "../../src/domain/admin.ts";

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

interface Seed {
  id?: string;
  state?: string;
  createdAt?: string;
  location?: string;
  disputeState?: string | null;
  reason?: string | null;
  paid?: boolean;
  lines?: [string, number][];
  discountMinor?: number;
  promo?: string;
  voucher?: string;
  referralCode?: string;
}

async function seed(options: Seed = {}) {
  const id = options.id ?? randomUUID();
  const state = options.state ?? "paid";
  await pool.query(
    `INSERT INTO orders (order_key,request_hash,location_key,state,subtotal_minor,total_minor,
       created_at,paid_at,dispute_state,reconciliation_reason,discount_minor,applied_promotion_key,
       applied_voucher_id,applied_referral_code,payment_channel)
     SELECT $1,$2,$3,$4,1000,1000-$9::int,$5,$6,$7,$8,$9,$10,$11,$12,
       CASE WHEN $9::int=1000 THEN 'reward_voucher' ELSE 'stripe' END`,
    [
      id,
      "a".repeat(64),
      options.location ?? "pickup",
      state,
      options.createdAt ?? "2026-01-15T15:00:00Z",
      options.paid === false || state === "creating" || state === "open"
        ? null
        : (options.createdAt ?? "2026-01-15T15:00:00Z"),
      options.disputeState ?? null,
      options.reason ?? null,
      options.discountMinor ?? 0,
      options.promo ?? null,
      options.voucher ?? null,
      options.referralCode ?? null,
    ],
  );
  for (const [variant, quantity] of options.lines ?? [["soap-a", 1]])
    await pool.query(
      `INSERT INTO order_lines (order_key,variant_key,quantity,price_minor,title,label)
       SELECT $1,variant_key,$3,price_minor,'Test soap',label FROM product_variants WHERE variant_key=$2`,
      [id, variant, quantity],
    );
  return id;
}

async function days(from: string, to: string) {
  return (await listAdminOrders(pool, { from, to, limit: 100 })).orders.map(
    (order) => order.createdAt,
  );
}

beforeEach(async () => {
  schema = `orders_listing_${randomUUID().replaceAll("-", "")}`;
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
      VALUES ('soap-a','soap','TEST-A','Small',800),('soap-b','soap','TEST-B','Large',1200);
    INSERT INTO inventory_locations (location_key,name,active,pickup_enabled)
      VALUES ('pickup','Test-only pickup',true,true),('shelf','Test-only shelf',true,false);
  `);
});

afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});
after(async () => {
  await admin.end();
});

test("state, attention, location and ID-prefix filters narrow the list and the total", async () => {
  const paid = await seed({ id: "a1b2c3d4-0000-4000-8000-000000000001" });
  const disputed = await seed({
    state: "paid",
    disputeState: "needs_response",
    location: "shelf",
  });
  await seed({ state: "paid", disputeState: "won" });
  const flagged = await seed({ state: "paid", reason: "Needs a human look." });
  const quarantined = await seed({ state: "reconciliation_required" });
  const pickedUp = await seed({ state: "picked_up" });

  const ids = async (query: object) =>
    new Set((await listAdminOrders(pool, query)).orders.map((o) => o.id));
  assert.deepEqual(await ids({ state: "picked_up" }), new Set([pickedUp]));
  assert.deepEqual(
    await ids({ state: "attention" }),
    new Set([disputed, flagged, quarantined]),
  );
  assert.deepEqual(await ids({ locationKey: "shelf" }), new Set([disputed]));
  assert.deepEqual(await ids({ state: "", q: "" }), await ids({}));
  assert.equal(
    (await listAdminOrders(pool, { state: "attention", limit: 1 })).total,
    3,
  );
  assert.deepEqual(await ids({ q: paid }), new Set([paid]));
  assert.deepEqual(await ids({ q: "#A1B2C3D4" }), new Set([paid]));
  assert.deepEqual(await ids({ q: "a1b2-c3d4" }), new Set([paid]));
  assert.deepEqual(await ids({ q: "a1b2c3d4-0000-4000" }), new Set([paid]));
  assert.deepEqual(await ids({ q: "a1b2c3d5" }), new Set());
  assert.deepEqual(
    await ids({ q: paid.slice(0, 6), state: "paid", locationKey: "pickup" }),
    new Set([paid]),
  );
});

test("invalid filters are rejected as OrderInputError without querying", async () => {
  for (const query of [
    { state: "bogus" },
    { state: ["paid"] },
    { q: "abc" },
    { q: "zzzz1234" },
    { q: "a1b2%" },
    { q: "a".repeat(41) },
    { from: "2026-02-30" },
    { from: "2026-2-3" },
    { to: "1999-12-31" },
    { from: "2026-03-02", to: "2026-03-01" },
    { locationKey: "Not A Key" },
  ])
    await assert.rejects(listAdminOrders(pool, query), OrderInputError);
  await assert.rejects(countOrdersByState(pool, { q: "xyz" }), OrderInputError);
});

test("date filters are inclusive store-local days across DST changes", async () => {
  const at = async (createdAt: string) => seed({ createdAt });
  // Spring forward 2026-03-08: EST midnight is 05:00Z, EDT midnight on the 9th is 04:00Z.
  await at("2026-03-08T04:59:59Z");
  await at("2026-03-08T05:00:00Z");
  await at("2026-03-09T03:59:59Z");
  await at("2026-03-09T04:00:00Z");
  assert.deepEqual(await days("2026-03-08", "2026-03-08"), [
    "2026-03-09T03:59:59.000Z",
    "2026-03-08T05:00:00.000Z",
  ]);
  assert.equal((await days("2026-03-07", "2026-03-09")).length, 4);
  assert.deepEqual(await days("2026-03-09", "2026-03-09"), [
    "2026-03-09T04:00:00.000Z",
  ]);
  // Fall back 2026-11-01 (25 hours): EDT midnight 04:00Z until EST midnight 05:00Z on the 2nd.
  await at("2026-11-01T03:59:59Z");
  await at("2026-11-01T04:00:00Z");
  await at("2026-11-02T04:59:59Z");
  await at("2026-11-02T05:00:00Z");
  assert.deepEqual(await days("2026-11-01", "2026-11-01"), [
    "2026-11-02T04:59:59.000Z",
    "2026-11-01T04:00:00.000Z",
  ]);
  assert.deepEqual(await days("2026-11-02", "2026-11-30"), [
    "2026-11-02T05:00:00.000Z",
  ]);
  assert.equal(
    (await listAdminOrders(pool, { from: "2026-11-02", limit: 1 })).total,
    1,
  );
  assert.equal(
    (await listAdminOrders(pool, { to: "2026-03-08", limit: 1 })).total,
    3,
  );
});

test("the attention filter and badge count agree and counts match list totals", async () => {
  for (const state of ADMIN_ORDER_STATES)
    await seed({ state, paid: !["creating", "open"].includes(state) });
  await seed({ disputeState: "needs_response" });
  await seed({ disputeState: "under_review" });
  await seed({ reason: "Needs review." });
  await seed({ state: "open", reason: "Uncertain create response." });

  const counts = await countOrdersByState(pool);
  assert.equal(counts.total, 13);
  assert.deepEqual(
    Object.keys(counts.byState).sort(),
    [...ADMIN_ORDER_STATES].sort(),
  );
  assert.equal(counts.attention, await countOrderAlerts(pool));
  assert.equal(counts.attention, 4);
  assert.equal(
    (await listAdminOrders(pool, { state: "attention" })).total,
    counts.attention,
  );
  assert.equal((await listAdminOrders(pool, {})).total, counts.total);
  for (const state of ADMIN_ORDER_STATES)
    assert.equal(
      (await listAdminOrders(pool, { state })).total,
      counts.byState[state],
      state,
    );
  assert.equal(counts.byState.paid, 4);

  const filtered = await countOrdersByState(pool, {
    state: "paid",
    from: "2026-01-16",
  });
  assert.equal(filtered.total, 0);
  assert.equal(filtered.attention, 0);
  assert.equal(filtered.byState.paid, 0);
});

test("rows carry location names, pickup bookings and batched lines", async () => {
  await pool.query(`
    INSERT INTO pickup_sites (site_key,label,area,timezone,private_instructions,slot_minutes,capacity,
      notice_hours,horizon_days,reschedule_cutoff_hours,travel_buffer_minutes,weekly,exceptions)
    VALUES ('stand','Test stand','Test area','America/New_York','',30,1,0,14,0,0,
      '{"0":[],"1":[],"2":[],"3":[],"4":[],"5":[],"6":[]}','{}')`);
  const booked = await seed({
    createdAt: "2026-01-16T15:00:00Z",
    lines: [
      ["soap-b", 2],
      ["soap-a", 1],
    ],
  });
  const plain = await seed({
    createdAt: "2026-01-15T15:00:00Z",
    location: "shelf",
  });
  await pool.query(
    `INSERT INTO pickup_bookings (booking_id,order_key,site_key,site_label,timezone,starts_at,ends_at,
       travel_buffer_minutes,status,reschedule_cutoff_hours)
     VALUES ($1,$2,'stand','Test stand','America/New_York','2026-01-20T18:00:00Z','2026-01-20T18:30:00Z',0,'scheduled',0)`,
    [randomUUID(), booked],
  );

  const { orders } = await listAdminOrders(pool, {});
  assert.deepEqual(
    orders.map((o) => o.id),
    [booked, plain],
  );
  assert.equal(orders[0]!.locationName, "Test-only pickup");
  assert.deepEqual(orders[0]!.pickup, {
    siteKey: "stand",
    siteLabel: "Test stand",
    startsAt: "2026-01-20T18:00:00.000Z",
    endsAt: "2026-01-20T18:30:00.000Z",
    timezone: "America/New_York",
    status: "scheduled",
  });
  assert.deepEqual(
    orders[0]!.lines.map((line) => [line.variantKey, line.quantity]),
    [
      ["soap-a", 1],
      ["soap-b", 2],
    ],
  );
  assert.equal(orders[1]!.locationName, "Test-only shelf");
  assert.equal(orders[1]!.pickup, null);
  assert.equal(orders[1]!.lines.length, 1);

  const detail = (await getAdminOrder(pool, booked))!;
  assert.equal(detail.locationName, "Test-only pickup");
  assert.equal(detail.pickup?.siteLabel, "Test stand");
  assert.equal((await getAdminOrder(pool, plain))!.pickup, null);
});

test("pagination is stable when many orders share one timestamp", async () => {
  const created = new Set<string>();
  for (let index = 0; index < 5; index += 1)
    created.add(await seed({ createdAt: "2026-02-01T12:00:00Z" }));
  const seen: string[] = [];
  for (let offset = 0; offset < 5; offset += 2) {
    const page = await listAdminOrders(pool, { limit: 2, offset });
    assert.equal(page.total, 5);
    seen.push(...page.orders.map((order) => order.id));
  }
  assert.equal(new Set(seen).size, 5);
  assert.deepEqual(new Set(seen), created);
  assert.deepEqual(
    seen,
    [...seen].sort().reverse(),
    "ties break by order_key descending",
  );
  assert.deepEqual(
    (await listAdminOrders(pool, { limit: 2, offset: 6 })).orders,
    [],
  );
});

test("detail events are ordered, human-readable and free of identifiers or payloads", async () => {
  const id = await seed({
    state: "cancelled",
    createdAt: "2026-02-01T12:00:00Z",
    reason: "Refund exceeded the order total.",
  });
  await pool.query(
    "UPDATE orders SET payment_intent_id='pi_secret_value',customer_email_hash=$2,paid_at='2026-02-01T12:05:00Z',picked_up_at='2026-02-02T09:00:00Z' WHERE order_key=$1",
    [id, "b".repeat(64)],
  );
  const staff = "a".repeat(40);
  const hash = "c".repeat(64);
  await pool.query(
    `INSERT INTO payment_events (event_key,event_type,order_key,request_hash,result,created_at) VALUES
      ('evt_refund','charge.refunded',$1,$2,'partially_refunded','2026-02-03T10:00:00Z'),
      ('evt_dispute','charge.dispute.created',$1,$2,'dispute_updated','2026-02-04T10:00:00Z'),
      ('evt_dispute_closed','charge.dispute.closed',$1,$2,'dispute_updated','2026-02-05T10:00:00Z'),
      ('evt_refund_full','charge.refunded',$1,$2,'refunded','2026-02-06T10:00:00Z'),
      ('evt_ignored','charge.refunded',$1,$2,'ignored','2026-02-06T11:00:00Z'),
      ('evt_dupe','charge.refunded',$1,$2,'already_processed','2026-02-06T12:00:00Z'),
      ('evt_quarantine','charge.refunded',$1,$2,'reconciliation_required','2026-02-07T10:00:00Z')`,
    [id, hash],
  );
  await pool.query(
    `INSERT INTO admin_operations (operation_id,actor_key,action,resource_key,request_hash,result,created_at) VALUES
      ($1,$3,'order_release',$2,$4,'{"resolution":"write_off"}','2026-02-08T10:00:00Z'),
      ($5,'system:reconcile','revoke_pickup_access',$2,$4,'{}','2026-02-09T10:00:00Z'),
      ($6,$3,'update_location','other-order',$4,'{}','2026-02-09T11:00:00Z')`,
    [randomUUID(), id, staff, hash, randomUUID(), randomUUID()],
  );

  const order = (await getAdminOrder(pool, id))!;
  const labels = order.events.map((event) => event.label);
  assert.deepEqual(labels, [
    "Order placed",
    "Payment received",
    "Picked up",
    "Partially refunded",
    "Dispute opened",
    "Dispute closed",
    "Refunded in full",
    "Flagged for reconciliation",
    "Stock written off",
    "Customer pickup link revoked",
  ]);
  const times = order.events.map((event) => Date.parse(event.at));
  assert.deepEqual(
    times,
    [...times].sort((a, b) => a - b),
  );
  assert.equal(
    order.events.find((event) => event.kind === "reconciliation")?.detail,
    "Refund exceeded the order total.",
  );
  assert.equal(
    order.events.find((event) => event.kind === "release")?.actor,
    "Staff",
  );
  assert.equal(
    order.events.find((event) => event.kind === "pickup_access_revoked")?.actor,
    "System",
  );
  assert.equal(order.events[0]!.actor, null);
  const serialized = JSON.stringify(order);
  for (const secret of [staff, hash, "pi_secret_value", "evt_", "b".repeat(64)])
    assert(!serialized.includes(secret), secret);
});

test("discount labels and product keys come from stored promotion, voucher and referral data without codes", async () => {
  const customer = randomUUID();
  await pool.query(
    `INSERT INTO customer_accounts (customer_id,email_normalized,email_hash,alias_guard_hash,referral_code)
     VALUES ($1,'buyer@example.test',$2,$2,'TESTREF1')`,
    [customer, "d".repeat(64)],
  );
  await pool.query(`
    INSERT INTO promotions (promo_key,code,title,kind,bundle_qty,bundle_price_minor)
      VALUES ('bundle-3','SECRETBUNDLE','Soap trio','bundle_fixed_price',3,2500);
    INSERT INTO promotions (promo_key,code,title,kind,percent_bps)
      VALUES ('spring','SPRING10','Spring sale','percent_off',1000);`);
  const voucher = async (source: string, kind: string) => {
    const id = randomUUID();
    await pool.query(
      `INSERT INTO reward_vouchers (voucher_id,code,customer_id,source,kind,max_value_minor,percent_bps)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        id,
        `CODE-${id.slice(0, 8).toUpperCase()}`,
        customer,
        source,
        kind,
        kind === "free_bar" ? 1000 : null,
        kind === "percent_off" ? 1000 : null,
      ],
    );
    return id;
  };
  const expected = new Map<string, string | null>();
  const add = async (label: string | null, options: Seed) =>
    expected.set(await seed(options), label);
  await add("3-for-$25 bundle", { discountMinor: 250, promo: "bundle-3" });
  await add("Spring sale", { discountMinor: 100, promo: "spring" });
  await add("Free bar", {
    discountMinor: 1000,
    voucher: await voucher("loyalty_500", "free_bar"),
  });
  await add("Referral reward", {
    discountMinor: 100,
    voucher: await voucher("referral_reward", "percent_off"),
  });
  await add("Loyalty reward", {
    discountMinor: 100,
    voucher: await voucher("loyalty_500", "percent_off"),
  });
  await add("Referral discount", {
    discountMinor: 100,
    referralCode: "FRIEND-1",
  });
  await add(null, { promo: "spring" });
  await add(null, {});

  const { orders } = await listAdminOrders(pool, {});
  for (const [id, label] of expected)
    assert.equal(
      orders.find((order) => order.id === id)!.discountReason,
      label,
      String(label),
    );
  for (const [id, label] of expected)
    assert.equal((await getAdminOrder(pool, id))!.discountReason, label);
  const serialized = JSON.stringify([
    orders,
    ...(await Promise.all(
      [...expected.keys()].map((id) => getAdminOrder(pool, id)),
    )),
  ]);
  for (const code of ["SECRETBUNDLE", "SPRING10", "CODE-", "FRIEND-1"])
    assert(!serialized.includes(code), code);

  const [first] = orders.filter(
    (order) => order.id === [...expected.keys()][0],
  );
  assert.deepEqual(
    first!.lines.map((line) => line.productKey),
    ["soap"],
  );
  const detail = (await getAdminOrder(pool, first!.id))!;
  assert.deepEqual(
    detail.lines.map((line) => line.productKey),
    ["soap"],
  );
});
