import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const project = "the-true-hive-uat";
const stock = "uat-test-stock";
const point = "uat-test-pickup";
const actor = "uat-rehearsal:pickup-worker";
const orderPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** @typedef {{id:string,state:string,revision:number,location:string,site:string|null,session:string,paymentIntent?:string,bookingStatus?:string|null}} RehearsalOrder */
/**
 * @typedef {{
 * getOrder?: (id:string) => Promise<RehearsalOrder|undefined>,
 * verifySandboxOrder?: (order:RehearsalOrder) => Promise<boolean>,
 * collect?: (order:RehearsalOrder) => Promise<void>,
 * setup?: () => Promise<void>,
 * close: () => Promise<void>
 * }} Runtime
 */

async function getProject() {
  const response = await fetch(
    "http://metadata.google.internal/computeMetadata/v1/project/project-id",
    {
      headers: { "Metadata-Flavor": "Google" },
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    },
  );
  if (!response.ok || response.headers.get("Metadata-Flavor") !== "Google")
    throw new Error("The rehearsal requires Google Cloud runtime identity.");
  return (await response.text()).trim();
}

/** @param {NodeJS.ProcessEnv} environment @returns {Promise<Runtime>} */
async function openRuntime(environment) {
  const [
    { Pool },
    { databaseOptions },
    { readCheckoutConfig },
    { createStripeProvider },
    { checkAdminDatabaseAccess },
    pickup,
    orders,
  ] = await Promise.all([
    import("pg"),
    import("../src/server/db/connection.mjs"),
    import("../src/server/commerce/config.ts"),
    import("../src/server/commerce/stripe.ts"),
    import("../src/server/auth/persistence.ts"),
    import("../src/server/pickup/service.ts"),
    import("../src/server/commerce/orders.ts"),
  ]);
  const config = readCheckoutConfig(environment);
  if (config.mode !== "stripe-test" || config.locationKey !== stock)
    throw new Error(
      "The rehearsal requires the configured synthetic Stripe stock.",
    );
  const writerUrl = environment["ADMIN_DATABASE_URL"] ?? "";
  const database = new URL(writerUrl);
  if (
    database.hostname.replace("-pooler.", ".") !==
      environment["UAT_REHEARSAL_DB_HOST"] ||
    database.pathname !== environment["UAT_REHEARSAL_DB_PATH"]
  )
    throw new Error(
      "The rehearsal database does not match the pinned UAT target.",
    );
  const pool = new Pool({
    ...databaseOptions(writerUrl, "verify-full"),
    max: 2,
  });
  const stripe = createStripeProvider(config);
  try {
    await checkAdminDatabaseAccess(pool);
    if (
      !(
        await pool.query(
          "SELECT 1 FROM inventory_locations WHERE location_key=$1 AND active AND pickup_enabled",
          [stock],
        )
      ).rowCount
    )
      throw new Error("The synthetic UAT pickup stock location is not active.");
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    async setup() {
      const current = (
        await pool.query(
          `SELECT p.site_key, p.active,
          ARRAY(SELECT l.location_key FROM pickup_site_stock_locations l
          WHERE l.site_key=p.site_key ORDER BY l.location_key) AS locations
         FROM pickup_sites p WHERE p.active OR p.site_key=$1`,
          [point],
        )
      ).rows;
      if (
        current.some(
          (s) =>
            s.site_key !== point ||
            !s.active ||
            s.locations.length !== 1 ||
            s.locations[0] !== stock,
        )
      )
        throw new Error(
          "Pickup setup would affect a point outside the rehearsal.",
        );
      if (!current.length) {
        await pickup.createPickupSite(
          pool,
          {
            operationId: randomUUID(),
            site: {
              key: point,
              label: "UAT Test Pickup (No Real Collection)",
              area: "Synthetic rehearsal only",
              timezone: "America/New_York",
              privateInstructions: "Synthetic appointment only. Do not travel.",
              active: true,
              stockLocationKeys: [stock],
              slotMinutes: 30,
              capacity: 2,
              noticeHours: 0,
              horizonDays: 7,
              rescheduleCutoffHours: 0,
              travelBufferMinutes: 0,
              weekly: Object.fromEntries(
                Array.from({ length: 7 }, (_, day) => [
                  day,
                  [{ start: "09:00", end: "17:00" }],
                ]),
              ),
              exceptions: {},
            },
          },
          actor,
        );
      }
      const settings = await pickup.getPickupSettings(pool);
      if (!settings.enabled) {
        await pickup.updatePickupSettings(
          pool,
          {
            operationId: randomUUID(),
            expectedRevision: settings.revision,
            enabled: true,
          },
          actor,
          { siteKey: point, locationKey: stock },
        );
      }
      if (!(await pickup.getPickupSettings(pool)).enabled)
        throw new Error("Pickup settings did not persist.");
    },
    async getOrder(id) {
      return (
        await pool.query(
          `SELECT o.order_key AS id, o.state, o.revision, o.location_key AS location,
          o.checkout_session_id AS session, o.payment_intent_id AS "paymentIntent",
          b.site_key AS site, b.status AS "bookingStatus"
         FROM orders o LEFT JOIN pickup_bookings b USING(order_key)
         WHERE o.order_key=$1 AND o.location_key=$2`,
          [id, stock],
        )
      ).rows[0];
    },
    async verifySandboxOrder(order) {
      const session = await stripe.checkout.sessions.retrieve(order.session);
      return (
        session.livemode === false &&
        session.payment_status === "paid" &&
        session.client_reference_id === order.id &&
        session.metadata?.app === "the-true-hive" &&
        session.metadata.orderId === order.id &&
        session.payment_intent === order.paymentIntent &&
        (session.customer_details?.email ?? session.customer_email) ===
          environment["UAT_PICKUP_BUYER_EMAIL"]
      );
    },
    async collect(order) {
      const operationId = randomUUID();
      const intent = { operationId, expectedRevision: order.revision };
      const scope = {
        siteKey: point,
        locationKey: stock,
        checkoutSessionId: order.session,
      };
      const receipt = await orders.recordOrderPickup(
        pool,
        order.id,
        intent,
        actor,
        scope,
      );
      const replay = await orders.recordOrderPickup(
        pool,
        order.id,
        intent,
        actor,
        scope,
      );
      const levels = (
        await pool.query(
          "SELECT before_data->'levels' AS before, after_data->'levels' AS after FROM admin_operations WHERE operation_id=$1 AND actor_key=$2 AND action='pickup' AND resource_key=$3",
          [operationId, actor, order.id],
        )
      ).rows[0];
      const levelChanges = receipt.order.lines.every((line) => {
        const before = levels?.before?.find(
          (/** @type {{variant_key: string}} */ row) =>
            row.variant_key === line.variantKey,
        );
        const after = levels?.after?.find(
          (/** @type {{variant_key: string}} */ row) =>
            row.variant_key === line.variantKey,
        );
        return (
          before &&
          after &&
          after.held === before.held &&
          after.on_hand === before.on_hand - line.quantity &&
          after.committed === before.committed - line.quantity
        );
      });
      const audit = (
        await pool.query(
          `SELECT count(*)::int AS movements, coalesce(bool_and(m.delta=-l.quantity
          AND m.after_on_hand=m.before_on_hand-l.quantity), false) AS correct
         FROM inventory_movements m JOIN order_lines l
           ON l.order_key=$1 AND l.variant_key=m.variant_key
         WHERE m.location_key=$2 AND m.actor_id=$3
           AND m.movement_type IN ('order_pickup', 'loyalty_redemption', 'referral_redemption')
           AND m.reason=$4`,
          [
            order.id,
            stock,
            actor,
            `Order pickup ${order.id}; operation ${operationId}`,
          ],
        )
      ).rows[0];
      if (
        receipt.order.state !== "picked_up" ||
        receipt.replayed ||
        !replay.replayed ||
        replay.order.revision !== receipt.order.revision ||
        !levelChanges ||
        audit?.movements !== receipt.order.lines.length ||
        !audit.correct
      )
        throw new Error("Collection audit did not confirm one stock change.");
    },
    close: () => pool.end(),
  };
}

/** @param {{environment?: NodeJS.ProcessEnv, getProject?: () => Promise<string>, openRuntime?: (environment:NodeJS.ProcessEnv) => Promise<Runtime>}} options */
export async function runUatPickup(options = {}) {
  const environment = options.environment ?? process.env;
  const expected = {
    HIVE_HOSTING_ENV: "uat",
    SITE_URL: "https://uat.thetruehive.com",
    SITE_INDEXABLE: "false",
    CHECKOUT_MODE: "stripe-test",
    CHECKOUT_LOCATION_KEY: stock,
    STOREFRONT_LOCATION_KEY: stock,
  };
  if (
    Object.entries(expected).some(
      ([key, value]) => environment[key] !== value,
    ) ||
    (await (options.getProject ?? getProject)()) !== project
  )
    throw new Error(
      "The rehearsal requires the isolated UAT project and Stripe test mode.",
    );
  const step = environment["UAT_PICKUP_STEP"];
  const id = environment["UAT_PICKUP_ORDER"]?.toLowerCase();
  const buyer = environment["UAT_PICKUP_BUYER_EMAIL"] ?? "";
  if (
    (step !== "setup" && step !== "collect") ||
    (step === "setup" && id) ||
    (step === "collect" &&
      (!id ||
        !orderPattern.test(id) ||
        !/^truehive-uat-[a-z0-9-]{1,40}@example\.com$/.test(buyer)))
  )
    throw new Error(
      "Pin exactly one supported rehearsal step and its required order.",
    );
  const runtime = await (options.openRuntime ?? openRuntime)(environment);
  try {
    if (step === "setup" && runtime.setup) {
      await runtime.setup();
      return { pickupConfigured: true };
    }
    if (
      step === "collect" &&
      id &&
      runtime.getOrder &&
      runtime.verifySandboxOrder &&
      runtime.collect
    ) {
      const order = await runtime.getOrder(id);
      if (
        !order ||
        order.id !== id ||
        order.state !== "paid" ||
        order.location !== stock ||
        order.site !== point ||
        order.bookingStatus !== "scheduled" ||
        !/^cs_test_/.test(order.session) ||
        !(await runtime.verifySandboxOrder(order))
      )
        throw new Error(
          "Collection requires a paid sandbox order booked at the rehearsal point.",
        );
      await runtime.collect(order);
      return { collected: true, replayVerified: true };
    }
    throw new Error(
      "The rehearsal runtime does not support the requested step.",
    );
  } finally {
    await runtime.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  try {
    console.log(JSON.stringify(await runUatPickup()));
  } catch {
    console.error(
      "UAT pickup rehearsal failed; inspect the active configuration or audited receipts before retrying.",
    );
    process.exitCode = 1;
  }
}
