import assert from "node:assert/strict";
import test, { after, afterEach, beforeEach } from "node:test";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { databaseOptions } from "../../src/server/db/connection.mjs";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import { pickupSite } from "../fixtures/pickup.ts";
import {
  bookPickup,
  createPickupSite,
  getCustomerPickupContext,
  getPickupAvailability,
  requestPickupHelp,
  updatePickupSettings,
  type PickupActor,
  type ScopedPickupActor,
} from "../../src/server/pickup/service.ts";
import { PickupError } from "../../src/server/pickup/rules.ts";
import {
  applyCheckoutPayment,
  attachCheckoutSession,
  recordOrderPickup,
  reserveCheckout,
} from "../../src/server/commerce/orders.ts";
import { readScopedOrders } from "../../src/server/pickup/buyer.ts";
import {
  createLookupHandler,
  createLookupLimiter,
  findLookupCandidates,
  LOOKUP_WINDOW_MS,
} from "../../src/server/pickup/lookup.ts";
import { createDatabaseLookupLimiter } from "../../src/server/pickup/lookup-limiter-db.ts";
import { listMemberOrderKeys } from "../../src/server/pickup/member-orders.ts";
import { createCustomerPickupHandler } from "../../src/server/pickup/customer-http.ts";
import {
  lookupCookieName,
  readLookupAccess,
  readPickupSecret,
} from "../../src/server/pickup/access.ts";
import { readJsonBody } from "../../src/server/http-input.ts";
import {
  computeAliasGuardHash,
  computeEmailHash,
} from "../../src/domain/referrals.ts";
import type { PickupAvailability } from "../../src/domain/pickup.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(connection, "Use an isolated local TEST_DATABASE_URL.");
assert.equal(new URL(connection).hostname, "127.0.0.1");
const options = databaseOptions(connection, "disable");
const admin = new Pool({ ...options, max: 1 });
let pool: Pool;
let schema: string;

beforeEach(async () => {
  schema = `lookup_${randomUUID().replaceAll("-", "")}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);
  pool = new Pool({ ...options, options: `-c search_path=${schema}` });
  await migrateDatabase(pool);
  await pool.query(`
    INSERT INTO products(product_key,slug,title,summary,category,image_key,kind,published)
      VALUES ('test-soap','test-soap','Test soap','Fixture only','soap','soap','active',true);
    INSERT INTO product_variants(variant_key,product_key,sku,label,price_minor,active)
      VALUES ('test-bar','test-soap','TEST-BAR','Test format',500,true);
    INSERT INTO inventory_locations(location_key,name,active,pickup_enabled)
      VALUES ('test-stock','Test fulfillment stock',true,true);
    INSERT INTO inventory_levels(variant_key,location_key,on_hand)
      VALUES ('test-bar','test-stock',50);
    UPDATE storefront_settings SET purchases_enabled=true;
  `);
});
afterEach(async () => {
  await pool?.end();
  await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
});
after(async () => {
  await admin.end();
});

const email = "guest@example.test";
const emailHash = computeEmailHash(email);
const otherEmailHash = computeEmailHash("someone-else@example.test");
const uuid = (prefix: string, suffix: number): ReturnType<typeof randomUUID> =>
  `${prefix}-0000-4000-8000-${String(suffix).padStart(12, "0")}`;

async function reserved(
  operationId: string,
  hash: string | null,
  buyerHash?: string,
) {
  const intent = {
    operationId,
    lines: [{ variantKey: "test-bar", quantity: 1 }],
  };
  const reservation = await reserveCheckout(
    pool,
    intent,
    "test-stock",
    buyerHash,
  );
  await pool.query(
    "UPDATE orders SET customer_email_hash=$2 WHERE order_key=$1",
    [operationId, hash],
  );
  return { intent, reservation };
}

async function paidOrder(
  operationId = randomUUID(),
  hash: string | null = emailHash,
  customerId: string | null = null,
  buyerHash?: string,
) {
  const { intent, reservation } = await reserved(operationId, hash, buyerHash);
  const sessionId = `cs_test_${operationId.replaceAll("-", "")}`;
  await attachCheckoutSession(
    pool,
    operationId,
    sessionId,
    reservation.checkoutExpiresAt,
  );
  await applyCheckoutPayment(pool, {
    eventId: `evt_${randomUUID().replaceAll("-", "")}`,
    orderId: intent.operationId,
    sessionId,
    paymentIntentId: `pi_${randomUUID().replaceAll("-", "")}`,
    totalMinor: reservation.totalMinor,
    currency: "USD",
  });
  await pool.query(
    "UPDATE orders SET customer_email_hash=$2,customer_id=$3 WHERE order_key=$1",
    [operationId, hash, customerId],
  );
  return operationId;
}

async function revoke(orderId: string) {
  await pool.query(
    "INSERT INTO admin_operations(operation_id,actor_key,action,resource_key,request_hash,result) VALUES($1,'operator:revoke-fixture','revoke_pickup_access',$2,$3,'{}'::jsonb)",
    [randomUUID(), orderId, "c".repeat(64)],
  );
}

async function configuredPoint(
  overrides: Partial<ReturnType<typeof pickupSite>> = {},
) {
  const weekly = Object.fromEntries(
    [0, 1, 2, 3, 4, 5, 6].map((day) => [
      day,
      [{ start: "18:00", end: "20:00" }],
    ]),
  );
  const point = pickupSite({
    noticeHours: 0,
    privateInstructions: "TEST_PRIVATE_ARRIVAL_VALUE",
    weekly: weekly as ReturnType<typeof pickupSite>["weekly"],
    ...overrides,
  });
  const { revision: _revision, ...site } = point;
  await createPickupSite(
    pool,
    { operationId: randomUUID(), site },
    "operator:pickup-test",
  );
  await updatePickupSettings(
    pool,
    { operationId: randomUUID(), expectedRevision: 1, enabled: true },
    "operator:pickup-test",
  );
  return point;
}

function scoped(
  orderKeys: string[],
  via: "lookup" | "member" = "lookup",
  subject = orderKeys[0]!,
): ScopedPickupActor {
  return { kind: "scoped", orderKeys, via, subject };
}

function bookingInput(availability: PickupAvailability, orderId: string) {
  const slot = availability.slots[0]!;
  return {
    operationId: randomUUID(),
    orderId,
    siteKey: slot.siteKey,
    date: slot.date,
    slotId: slot.id,
    expectedOrderRevision: availability.orderRevision,
    expectedSiteRevision: slot.siteRevision,
    expectedSettingsRevision: availability.settingsRevision,
    expectedBookingRevision: availability.bookingRevision,
  };
}

const tomorrow = (zone: string, now: number) =>
  new Date(now + 86400_000).toLocaleDateString("en-CA", { timeZone: zone });

test("lookup candidates are bound to the checkout email hash, never to a bare reference", async () => {
  const mine = await paidOrder(uuid("a6f95e95", 1));
  const theirs = await paidOrder(uuid("a6f95e95", 2), otherEmailHash);
  const unpaid = (await reserved(uuid("b0b0b0b0", 3), emailHash)).intent
    .operationId;
  await paidOrder(uuid("c0c0c0c0", 4), null);
  const find = (hash: string, reference: string) =>
    findLookupCandidates(pool, { emailHash: hash, reference });
  assert.deepEqual(
    (await find(emailHash, "a6f95e95")).map((row) => row.orderKey),
    [mine],
  );
  assert.deepEqual(
    (await find(emailHash, mine.replaceAll("-", ""))).map(
      (row) => row.orderKey,
    ),
    [mine],
  );
  assert.deepEqual(
    (await find(otherEmailHash, "a6f95e95")).map((row) => row.orderKey),
    [theirs],
  );
  assert.deepEqual(
    await find(computeEmailHash("nobody@example.test"), "a6f95e95"),
    [],
  );
  assert.deepEqual(await find(emailHash, "ffffffff"), []);
  assert.deepEqual(await find("0".repeat(64), "c0c0c0c0"), []);
  const result = await find(emailHash, "a6f95e95");
  assert.deepEqual(Object.keys(result[0]!).sort(), [
    "eligible",
    "emailHash",
    "orderKey",
  ]);
  assert.equal(result[0]!.eligible, true);
  assert.equal((await find(emailHash, "b0b0b0b0"))[0]!.eligible, false);
  assert.equal(unpaid.length, 36);
  await revoke(mine);
  assert.equal((await find(emailHash, "a6f95e95"))[0]!.eligible, false);
});

test("a reference shared by two of one email's orders is ambiguous and a longer prefix isolates one", async () => {
  const first = await paidOrder(uuid("a6f95e95", 1));
  const second = await paidOrder(uuid("a6f95e95", 2));
  const short = await findLookupCandidates(pool, {
    emailHash,
    reference: "a6f95e95",
  });
  assert.equal(short.length, 2);
  const long = await findLookupCandidates(pool, {
    emailHash,
    reference: second.replaceAll("-", ""),
  });
  assert.deepEqual(
    long.map((row) => row.orderKey),
    [second],
  );
  assert.notEqual(first, second);
});

test("scoped orders are limited to granted keys, eligible states and unrevoked access", async () => {
  const paid = await paidOrder();
  const other = await paidOrder();
  const open = (await reserved(randomUUID(), emailHash)).intent.operationId;
  const flagged = await paidOrder();
  await pool.query(
    "UPDATE orders SET reconciliation_reason='fixture mismatch' WHERE order_key=$1",
    [flagged],
  );
  assert.deepEqual(
    (await readScopedOrders(pool, [paid, open, flagged])).map(
      (order) => order.id,
    ),
    [paid],
  );
  assert.deepEqual(
    (await readScopedOrders(pool, [paid, other]))
      .map((order) => order.id)
      .sort(),
    [paid, other].sort(),
  );
  assert.deepEqual(await readScopedOrders(pool, [paid], Date.now(), other), []);
  assert.deepEqual(await readScopedOrders(pool, []), []);
  // the legacy bearer expiry does not bound a freshly proven credential
  assert.equal(
    (await readScopedOrders(pool, [paid], Date.now() + 90 * 86400_000)).length,
    1,
  );
  for (const bad of [["not-a-uuid"], [paid, "x"], Array(51).fill(paid)])
    await assert.rejects(
      readScopedOrders(pool, bad as string[]),
      (error) => error instanceof PickupError && error.status === 401,
    );
  await assert.rejects(
    readScopedOrders(pool, [paid], Date.now(), "bad"),
    (error) => error instanceof PickupError && error.status === 400,
  );
  await revoke(paid);
  assert.deepEqual(
    await readScopedOrders(pool, [paid, other]).then((r) => r.map((o) => o.id)),
    [other],
  );
});

test("a scoped actor books, reschedules under the customer cutoff, replays and audits under its own key", async () => {
  const orderId = await paidOrder();
  const sibling = await paidOrder();
  const point = await configuredPoint({ rescheduleCutoffHours: 72 });
  const now = Date.now();
  const date = tomorrow(point.timezone, now);
  const actor = scoped([orderId]);
  const context = await getCustomerPickupContext(pool, actor, now);
  assert.deepEqual(
    context.orders.map((order) => [order.id, order.reference]),
    [[orderId, orderId.slice(0, 8).toUpperCase()]],
  );
  assert.equal(context.orders[0]!.canSchedule, true);
  assert.equal(
    JSON.stringify(context).includes(point.privateInstructions),
    false,
  );
  const availability = await getPickupAvailability(
    pool,
    { orderId, siteKey: point.key, from: date, days: 1 },
    actor,
    now,
  );
  await assert.rejects(
    getPickupAvailability(
      pool,
      { orderId: sibling, siteKey: point.key, from: date, days: 1 },
      actor,
      now,
    ),
    (error) =>
      error instanceof PickupError && error.code === "PICKUP_ORDER_NOT_FOUND",
  );
  const input = bookingInput(availability, orderId);
  const receipt = await bookPickup(pool, input, actor, now);
  assert.equal(receipt.replayed, false);
  assert.equal((await bookPickup(pool, input, actor, now)).replayed, true);
  assert.equal(
    (
      await pool.query(
        "SELECT actor_key FROM admin_operations WHERE operation_id=$1",
        [input.operationId],
      )
    ).rows[0].actor_key,
    `scoped:lookup:${orderId}`,
  );
  // an operation id used by a different actor kind never replays across actors
  await assert.rejects(
    bookPickup(pool, input, scoped([orderId], "member", randomUUID()), now),
  );
  const booked = await getPickupAvailability(
    pool,
    { orderId, siteKey: point.key, from: date, days: 1 },
    { kind: "admin", actorId: "operator:pickup-test" },
    now,
  );
  assert.ok(booked.slots.length);
  await assert.rejects(
    getPickupAvailability(
      pool,
      { orderId, siteKey: point.key, from: date, days: 1 },
      actor,
      now,
    ),
    (error) =>
      error instanceof PickupError &&
      error.code === "PICKUP_CHANGE_WINDOW_CLOSED",
  );
  const after = await getCustomerPickupContext(pool, actor, now);
  assert.equal(after.orders[0]!.canSchedule, false);
  assert.equal(
    after.orders[0]!.instructions,
    null,
    "lookup grants never receive private directions",
  );
  assert.equal(after.orders[0]!.instructionsWithheld, true);
  const help = {
    operationId: randomUUID(),
    orderId,
    expectedOrderRevision: after.orders[0]!.revision,
    expectedBookingRevision: receipt.revision,
  };
  assert.equal(
    (await requestPickupHelp(pool, help, actor, now)).replayed,
    false,
  );
});

test("revoked, unpaid, collected and disabled-scheduling orders stay blocked for scoped actors", async () => {
  const orderId = await paidOrder();
  const point = await configuredPoint();
  const now = Date.now();
  const date = tomorrow(point.timezone, now);
  const actor = scoped([orderId]);
  const availability = await getPickupAvailability(
    pool,
    { orderId, siteKey: point.key, from: date, days: 1 },
    actor,
    now,
  );
  const input = bookingInput(availability, orderId);
  await updatePickupSettings(
    pool,
    { operationId: randomUUID(), expectedRevision: 2, enabled: false },
    "operator:pickup-test",
  );
  await assert.rejects(
    bookPickup(pool, input, actor, now),
    (error) =>
      error instanceof PickupError &&
      error.code === "PICKUP_SCHEDULING_DISABLED",
  );
  assert.equal(
    (await getCustomerPickupContext(pool, actor, now)).orders[0]!.canSchedule,
    false,
  );
  await revoke(orderId);
  assert.deepEqual(
    (await getCustomerPickupContext(pool, actor, now)).orders,
    [],
  );
  await assert.rejects(
    bookPickup(pool, input, actor, now),
    (error) => error instanceof PickupError && error.status === 404,
  );
  const collected = await paidOrder();
  const revision = (
    await pool.query("SELECT revision FROM orders WHERE order_key=$1", [
      collected,
    ])
  ).rows[0].revision;
  await recordOrderPickup(
    pool,
    collected,
    { operationId: randomUUID(), expectedRevision: revision },
    "operator:pickup-test",
  );
  const view = await getCustomerPickupContext(pool, scoped([collected]), now);
  assert.equal(view.orders[0]!.state, "picked_up");
  assert.equal(view.orders[0]!.canSchedule, false);
  assert.deepEqual(
    (
      await getCustomerPickupContext(
        pool,
        scoped([(await reserved(randomUUID(), emailHash)).intent.operationId]),
        now,
      )
    ).orders,
    [],
  );
});

async function member(address: string) {
  const customerId = randomUUID();
  await pool.query(
    `INSERT INTO customer_accounts(customer_id,email_normalized,email_hash,alias_guard_hash,referral_code)
     VALUES($1,$2,$3,$4,$5)`,
    [
      customerId,
      address,
      computeEmailHash(address),
      computeAliasGuardHash(address),
      `T${customerId.slice(0, 8).toUpperCase()}`,
    ],
  );
  return customerId;
}

test("member order keys are only the member's own eligible, unrevoked orders", async () => {
  const mine = await member("member-one@example.test");
  const theirs = await member("member-two@example.test");
  const own = await paidOrder(randomUUID(), null, mine);
  const ownRevoked = await paidOrder(randomUUID(), null, mine);
  const foreign = await paidOrder(randomUUID(), null, theirs);
  await paidOrder(randomUUID(), emailHash, null);
  const pending = randomUUID();
  await reserved(pending, null);
  await pool.query("UPDATE orders SET customer_id=$2 WHERE order_key=$1", [
    pending,
    mine,
  ]);
  await revoke(ownRevoked);
  assert.deepEqual(await listMemberOrderKeys(pool, mine), [own]);
  assert.deepEqual(await listMemberOrderKeys(pool, theirs), [foreign]);
  const actor = scoped(await listMemberOrderKeys(pool, mine), "member", mine);
  const point = await configuredPoint();
  const now = Date.now();
  await assert.rejects(
    getPickupAvailability(
      pool,
      {
        orderId: foreign,
        siteKey: point.key,
        from: tomorrow(point.timezone, now),
        days: 1,
      },
      actor,
      now,
    ),
    (error) =>
      error instanceof PickupError && error.code === "PICKUP_ORDER_NOT_FOUND",
  );
  const context = await getCustomerPickupContext(pool, actor, now);
  assert.deepEqual(
    context.orders.map((order) => order.id),
    [own],
  );
});

test("guest lookup end to end: one generic 404, a grant for exactly one order, and scoped booking through the HTTP handlers", async () => {
  const origin = "https://shop.example";
  const secret = readPickupSecret({
    ADMIN_CSRF_SECRET: Buffer.from(
      Array.from({ length: 48 }, (_, index) => (index * 7 + 3) % 251),
    ).toString("base64"),
  });
  const orderId = await paidOrder(uuid("a6f95e95", 1));
  const sibling = await paidOrder(uuid("a6f95e95", 2), emailHash);
  const stranger = await paidOrder(uuid("d4d4d4d4", 3), otherEmailHash);
  const point = await configuredPoint();
  const lookup = createLookupHandler({
    getOrigin: () => origin,
    getSecret: () => secret,
    readJsonBody,
    findCandidates: (query) => findLookupCandidates(pool, query),
    limiter: createLookupLimiter(),
    minimumResponseMs: 0,
  });
  const ask = (reference: string, address: string) =>
    lookup(
      new Request(`${origin}/api/pickup/lookup`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ reference, email: address }),
      }),
      "203.0.113.5",
    );
  const bodies = new Set<string>();
  for (const [reference, address] of [
    ["a6f95e95", email],
    ["a6f95e95", "wrong@example.test"],
    ["d4d4d4d4", email],
    ["eeeeeeee", email],
  ] as const) {
    const response = await ask(reference, address);
    assert.equal(response.status, 404, `${reference} ${address}`);
    bodies.add(await response.text());
  }
  assert.equal(bodies.size, 1, "indistinguishable failures");
  const success = await ask(sibling.replaceAll("-", ""), email.toUpperCase());
  assert.equal(success.status, 200);
  const cookie = success.headers.get("set-cookie")!;
  assert.match(cookie, /HttpOnly/);
  const value = cookie.split(";")[0]!.split("=")[1]!;
  const cookieHeader = `${lookupCookieName(origin)}=${value}`;
  const deps = {
    getOrigin: () => origin,
    allowAttempt: () => true,
    readJsonBody,
    readLookup: (request: Request) => readLookupAccess(request, origin, secret),
    context: (access: string | ScopedPickupActor) =>
      getCustomerPickupContext(pool, access),
    availability: (input: unknown, actor: PickupActor) =>
      getPickupAvailability(pool, input, actor),
    booking: (input: unknown, actor: PickupActor) =>
      bookPickup(pool, input, actor),
    help: (input: unknown, actor: PickupActor) =>
      requestPickupHelp(pool, input, actor),
  };
  const get = (action: string, query = "") =>
    createCustomerPickupHandler(
      action,
      deps,
    )(
      new Request(`${origin}/api/pickup/${action}${query}`, {
        headers: { Cookie: cookieHeader },
      }),
    );
  const context = await get("context");
  assert.equal(context.status, 200);
  const body = await context.json();
  assert.deepEqual(
    body.orders.map((order: { id: string }) => order.id),
    [sibling],
  );
  assert.equal(body.orders[0].reference, sibling.slice(0, 8).toUpperCase());
  const text = JSON.stringify(body);
  for (const forbidden of [email, emailHash, orderId, stranger, "buyer"])
    assert.equal(text.includes(forbidden), false, forbidden);
  const date = tomorrow(point.timezone, Date.now());
  const query = (id: string) =>
    `?orderId=${id}&siteKey=${point.key}&from=${date}&days=1`;
  assert.equal((await get("availability", query(orderId))).status, 404);
  assert.equal((await get("availability", query(stranger))).status, 404);
  const availability = await (await get("availability", query(sibling))).json();
  const input = bookingInput(availability, sibling);
  const post = (payload: unknown, token: string) =>
    createCustomerPickupHandler(
      "booking",
      deps,
    )(
      new Request(`${origin}/api/pickup/booking`, {
        method: "POST",
        headers: {
          Cookie: cookieHeader,
          Origin: origin,
          "Content-Type": "application/json",
          "X-Pickup-CSRF": token,
        },
        body: JSON.stringify(payload),
      }),
    );
  assert.equal((await post(input, "z".repeat(43))).status, 403);
  assert.equal(
    (await post({ ...input, orderId }, body.csrfToken)).status,
    404,
    "a grant cannot book a sibling order",
  );
  assert.equal((await post(input, body.csrfToken)).status, 200);
  await revoke(sibling);
  assert.deepEqual((await (await get("context")).json()).orders, []);
  assert.equal((await post(input, body.csrfToken)).status, 404);
});

test("private arrival directions are withheld from lookup grants but kept for buyer and member credentials", async () => {
  const customerId = await member("directions@example.test");
  const orderId = await paidOrder(
    randomUUID(),
    emailHash,
    customerId,
    "a".repeat(64),
  );
  const point = await configuredPoint();
  const now = Date.now();
  const date = tomorrow(point.timezone, now);
  const lookup = scoped([orderId]);
  const availability = await getPickupAvailability(
    pool,
    { orderId, siteKey: point.key, from: date, days: 1 },
    lookup,
    now,
  );
  await bookPickup(pool, bookingInput(availability, orderId), lookup, now);
  const guest = (await getCustomerPickupContext(pool, lookup, now)).orders[0]!;
  assert.equal(guest.instructions, null);
  assert.equal(guest.instructionsWithheld, true);
  assert.equal(
    JSON.stringify(guest).includes(point.privateInstructions),
    false,
  );
  assert.ok(guest.booking, "the appointment itself stays visible");
  for (const access of [
    scoped([orderId], "member", customerId),
    "a".repeat(64),
  ]) {
    const order = (await getCustomerPickupContext(pool, access, now))
      .orders[0]!;
    assert.equal(order.instructions, point.privateInstructions);
    assert.equal("instructionsWithheld" in order, false);
  }
});

test("a lookup grant is not marked withheld when there is nothing to withhold", async () => {
  const orderId = await paidOrder();
  const point = await configuredPoint({ privateInstructions: "" });
  const now = Date.now();
  const lookup = scoped([orderId]);
  const availability = await getPickupAvailability(
    pool,
    {
      orderId,
      siteKey: point.key,
      from: tomorrow(point.timezone, now),
      days: 1,
    },
    lookup,
    now,
  );
  await bookPickup(pool, bookingInput(availability, orderId), lookup, now);
  const order = (await getCustomerPickupContext(pool, lookup, now)).orders[0]!;
  assert.equal(order.instructions, null);
  assert.equal("instructionsWithheld" in order, false);
  const unbooked = await paidOrder();
  const fresh = (await getCustomerPickupContext(pool, scoped([unbooked]), now))
    .orders[0]!;
  assert.equal("instructionsWithheld" in fresh, false);
});

const attemptFor = (key: string, reference = "a6f95e95", address?: string) => ({
  address,
  emailKey: computeEmailHash(key),
  referenceKey: reference,
});
const noWarning = () => {};

test("migration 017 adds the email-hash lookup index and the digest-only attempts table", async () => {
  const index = await pool.query(
    `SELECT indexdef FROM pg_indexes WHERE schemaname=$1 AND indexname='orders_customer_email_hash_idx'`,
    [schema],
  );
  assert.match(
    index.rows[0]?.indexdef,
    /\(customer_email_hash, created_at DESC\)/,
  );
  assert.match(
    index.rows[0]?.indexdef,
    /WHERE \(customer_email_hash IS NOT NULL\)/,
  );
  const columns = await pool.query(
    `SELECT column_name FROM information_schema.columns
     WHERE table_schema=$1 AND table_name='pickup_lookup_attempts' ORDER BY ordinal_position`,
    [schema],
  );
  assert.deepEqual(
    columns.rows.map((row) => row.column_name),
    ["bucket", "window_start", "attempts"],
  );
  await assert.rejects(
    pool.query(
      "INSERT INTO pickup_lookup_attempts(bucket,window_start,attempts) VALUES ('guest@example.test',now(),1)",
    ),
    { code: "23514" },
  );
});

test("the shared limiter enforces the email and reference budgets across instances", async () => {
  const time = 1_800_000_000_000;
  const instances = [0, 1].map(() =>
    createDatabaseLookupLimiter(() => pool, {
      now: () => time,
      warn: noWarning,
    }),
  );
  const emails: boolean[] = [];
  for (let index = 0; index < 7; index++)
    emails.push(
      await instances[index % 2]!.allow(
        attemptFor("one@example.test", `e${index}000000`),
      ),
    );
  assert.deepEqual(emails, [true, true, true, true, true, false, false]);
  const references: boolean[] = [];
  for (let index = 0; index < 11; index++)
    references.push(
      await instances[index % 2]!.allow(
        attemptFor(`ref${index}@example.test`, "bbbbbbbb"),
      ),
    );
  assert.deepEqual(references, [...Array(10).fill(true), false]);
});

test("the global shared budget stays authoritative and allocates no further rows once spent", async () => {
  const time = 1_800_000_000_000;
  const limiter = createDatabaseLookupLimiter(() => pool, {
    now: () => time,
    warn: noWarning,
    limits: { address: 60, email: 5, reference: 10, global: 3 },
  });
  const results: boolean[] = [];
  for (let index = 0; index < 5; index++)
    results.push(
      await limiter.allow(
        attemptFor(`g${index}@example.test`, `c${index}000000`),
      ),
    );
  assert.deepEqual(results, [true, true, true, false, false]);
  const rows = await pool.query(
    "SELECT count(*)::int AS rows, max(attempts)::int AS most FROM pickup_lookup_attempts",
  );
  assert.deepEqual(rows.rows[0], { rows: 7, most: 5 });
});

test("the shared limiter is atomic under concurrent attempts from several instances", async () => {
  const time = 1_800_000_000_000;
  const instances = [0, 1, 2].map(() =>
    createDatabaseLookupLimiter(() => pool, {
      now: () => time,
      warn: noWarning,
    }),
  );
  const results = await Promise.all(
    Array.from({ length: 24 }, (_, index) =>
      instances[index % 3]!.allow(
        attemptFor("race@example.test", `d${index}00000`.slice(0, 8)),
      ),
    ),
  );
  assert.equal(results.filter(Boolean).length, 5);
});

test("a new window resets the budgets and prunes expired windows in bounded batches", async () => {
  let time = 1_800_000_000_000;
  const limiter = createDatabaseLookupLimiter(() => pool, {
    now: () => time,
    warn: noWarning,
    random: () => 0.5,
  });
  for (let index = 0; index < 5; index++)
    assert.equal(
      await limiter.allow(attemptFor("roll@example.test", `a${index}000000`)),
      true,
    );
  assert.equal(
    await limiter.allow(attemptFor("roll@example.test", "ab000000")),
    false,
  );
  const start = Math.floor(time / LOOKUP_WINDOW_MS) * LOOKUP_WINDOW_MS;
  await pool.query(
    `INSERT INTO pickup_lookup_attempts(bucket,window_start,attempts)
     SELECT md5(n::text)||md5((n+1)::text), $1::timestamptz - interval '1 hour', 1 FROM generate_series(1,501) AS n`,
    [new Date(start)],
  );
  const expired = () =>
    pool
      .query(
        "SELECT count(*)::int AS n FROM pickup_lookup_attempts WHERE window_start < $1",
        [new Date(start)],
      )
      .then((result) => result.rows[0].n as number);
  assert.equal(await expired(), 501 + 0);
  // Inside the same window nothing is pruned (random gate closed and window already seen).
  assert.equal(
    await limiter.allow(attemptFor("other@example.test", "f1000000")),
    true,
  );
  time += LOOKUP_WINDOW_MS;
  assert.equal(
    await limiter.allow(attemptFor("roll@example.test", "ac000000")),
    true,
  );
  // Rolling the window pruned at most one batch of 500, including nothing from the live window.
  assert.equal(await expired(), 1);
  const live = await pool.query(
    "SELECT count(*)::int AS n FROM pickup_lookup_attempts WHERE window_start=$1",
    [new Date(start + LOOKUP_WINDOW_MS)],
  );
  assert.equal(live.rows[0].n, 3);
  // The occasional (1%) prune finishes the remainder.
  const chance = createDatabaseLookupLimiter(() => pool, {
    now: () => time,
    warn: noWarning,
    random: () => 0,
  });
  await chance.allow(attemptFor("chance@example.test", "f2000000"));
  assert.equal(await expired(), 0);
});

test("the shared limiter stores only digests, never the email, reference or address", async () => {
  const limiter = createDatabaseLookupLimiter(() => pool, { warn: noWarning });
  await limiter.allow(
    attemptFor("guest@example.test", "a6f95e95", "203.0.113.5"),
  );
  await limiter.allow({
    emailKey: "not-a-real-hash",
    referenceKey: "a6f95e95",
  });
  const rows = await pool.query("SELECT bucket FROM pickup_lookup_attempts");
  assert.equal(rows.rowCount, 4);
  for (const row of rows.rows) assert.match(row.bucket, /^[0-9a-f]{64}$/);
  const dump = JSON.stringify(rows.rows);
  for (const secret of [
    emailHash,
    "a6f95e95",
    "203.0.113.5",
    "guest",
    "not-a-real-hash",
  ])
    assert.equal(dump.includes(secret), false, secret);
});

test("the shared limiter degrades to the in-process limiter when the table is missing, warning once", async () => {
  await pool.query("DROP TABLE pickup_lookup_attempts");
  let time = 1_800_000_000_000;
  const warnings: string[] = [];
  const limiter = createDatabaseLookupLimiter(() => pool, {
    now: () => time,
    warn: (message) => warnings.push(message),
  });
  const results: boolean[] = [];
  for (let index = 0; index < 7; index++)
    results.push(
      await limiter.allow(
        attemptFor("down@example.test", `a${index}000000`, "203.0.113.9"),
      ),
    );
  assert.deepEqual(results, [true, true, true, true, true, false, false]);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0]!, /per-instance limits \(SQLSTATE 42P01\)/);
  assert.doesNotMatch(warnings[0]!, /down@|203\.0|a6f95e95/);
  time += 600_000;
  await limiter.allow(attemptFor("down@example.test", "b1000000"));
  assert.equal(warnings.length, 2);
});

test("the shared limiter degrades without blocking customers when the runtime role lacks privilege", async () => {
  const role = `lookup_role_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  await admin.query(`CREATE ROLE "${role}" NOLOGIN NOINHERIT`);
  let restricted: Pool | undefined;
  try {
    await admin.query(`GRANT "${role}" TO CURRENT_USER WITH SET TRUE`);
    await admin.query(`GRANT USAGE ON SCHEMA "${schema}" TO "${role}"`);
    restricted = new Pool({
      ...options,
      max: 1,
      // A startup option: a failed pool.query discards its connection, and a session-level SET ROLE with it.
      options: `-c search_path=${schema} -c role=${role}`,
    });
    const warnings: string[] = [];
    const limiter = createDatabaseLookupLimiter(() => restricted!, {
      warn: (message) => warnings.push(message),
    });
    const results: boolean[] = [];
    for (let index = 0; index < 6; index++)
      results.push(
        await limiter.allow(
          attemptFor("denied@example.test", `a${index}000000`),
        ),
      );
    assert.deepEqual(results, [true, true, true, true, true, false]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0]!, /SQLSTATE 42501/);
    // Once the owner grants the documented privileges the shared limiter takes over.
    await admin.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON "${schema}".pickup_lookup_attempts TO "${role}"`,
    );
    assert.equal(
      await limiter.allow(attemptFor("granted@example.test", "e1000000")),
      true,
    );
    const stored = await pool.query(
      "SELECT count(*)::int AS n FROM pickup_lookup_attempts",
    );
    assert.equal(stored.rows[0].n, 3);
  } finally {
    await restricted?.end();
    await admin
      .query(`REVOKE ALL ON SCHEMA "${schema}" FROM "${role}"`)
      .catch(() => {});
    await admin.query(`DROP OWNED BY "${role}"`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS "${role}"`);
  }
});

test("the lookup handler answers a generic 429 from the shared budget on any instance", async () => {
  const origin = "https://shop.example";
  const secret = readPickupSecret({
    ADMIN_CSRF_SECRET: Buffer.from(
      Array.from({ length: 48 }, (_, index) => (index * 7 + 3) % 251),
    ).toString("base64"),
  });
  const orderId = await paidOrder(uuid("a6f95e95", 1));
  const make = () =>
    createLookupHandler({
      getOrigin: () => origin,
      getSecret: () => secret,
      readJsonBody,
      findCandidates: (query) => findLookupCandidates(pool, query),
      limiter: createDatabaseLookupLimiter(() => pool, { warn: noWarning }),
      minimumResponseMs: 0,
    });
  const instances = [make(), make()];
  const ask = (index: number, reference: string) =>
    instances[index % 2]!(
      new Request(`${origin}/api/pickup/lookup`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ reference, email: "wrong@example.test" }),
      }),
      "203.0.113.5",
    );
  for (let index = 0; index < 5; index++)
    assert.equal(
      (await ask(index, orderId.replaceAll("-", "").slice(0, 8))).status,
      404,
    );
  const limited = await ask(5, orderId.replaceAll("-", "").slice(0, 8));
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "600");
  assert.equal(
    ((await limited.json()) as any).error.code,
    "PICKUP_RATE_LIMITED",
  );
});
