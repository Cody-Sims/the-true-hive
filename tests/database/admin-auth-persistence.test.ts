import assert from "node:assert/strict";
import test, { after, afterEach, beforeEach } from "node:test";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { Pool, type PoolClient } from "pg";
import { databaseOptions } from "../../src/server/db/connection.mjs";
import { migrateDatabase } from "../../scripts/migrate.mjs";
import { changeAdminAccess } from "../../scripts/admin-access.mjs";
import { AdminConfigurationError } from "../../src/server/admin/config.ts";
import {
  checkAdminDatabaseAccess,
  createAdminPersistence,
} from "../../src/server/auth/persistence.ts";

const connection = process.env["TEST_DATABASE_URL"];
assert(connection, "Use the isolated true_hive_test database.");
const url = new URL(connection);
assert.equal(url.hostname, "127.0.0.1");
assert.equal(url.pathname, "/true_hive_test");
const options = databaseOptions(connection, "disable");
const operator = new Pool({ ...options, max: 3 });
let runtime: Pool;
let role: string;
let migrated = false;

beforeEach(async () => {
  assert.equal(
    (
      await operator.query(
        "SELECT count(*)::int AS count FROM pg_tables WHERE schemaname='public'",
      )
    ).rows[0].count,
    0,
    "The dedicated public-schema fixture must be empty before migration.",
  );
  await migrateDatabase(operator);
  migrated = true;
  role = `auth_runtime_${randomUUID().replaceAll("-", "")}`;
  await operator.query(`CREATE ROLE "${role}" NOLOGIN NOINHERIT`);
  await operator.query(`GRANT "${role}" TO CURRENT_USER WITH SET TRUE`);
  await operator.query(`GRANT USAGE ON SCHEMA public TO "${role}"`);
  await operator.query(
    `GRANT SELECT,INSERT,UPDATE ON products,product_variants,inventory_locations,inventory_levels,orders,admin_sessions TO "${role}"`,
  );
  await operator.query(
    `GRANT DELETE ON products,product_variants,inventory_levels TO "${role}"`,
  );
  await operator.query(
    `GRANT SELECT,INSERT,UPDATE ON pickup_sites,pickup_bookings,pickup_help_requests TO "${role}"`,
  );
  await operator.query(
    `GRANT SELECT,INSERT,DELETE ON pickup_site_stock_locations TO "${role}"`,
  );
  await operator.query(`GRANT SELECT,UPDATE ON pickup_settings TO "${role}"`);
  await operator.query(
    `GRANT SELECT,INSERT ON inventory_movements,admin_operations,order_lines,payment_events TO "${role}"`,
  );
  await operator.query(`GRANT SELECT ON admin_memberships TO "${role}"`);
  await operator.query(
    `GRANT SELECT,UPDATE ON storefront_settings TO "${role}"`,
  );
  await operator.query(
    `GRANT SELECT, UPDATE(assignee,status,revision,updated_at,updated_by)
     ON team_tasks TO "${role}"`,
  );
  await operator.query(
    `GRANT SELECT,INSERT,UPDATE ON supply_items,production_batches TO "${role}"`,
  );
  await operator.query(
    `GRANT SELECT,INSERT,UPDATE,DELETE ON product_recipes,recipe_ingredients TO "${role}"`,
  );
  await operator.query(
    `GRANT SELECT,INSERT ON supply_movements,production_batch_outputs,production_batch_consumptions,production_batch_releases,stand_sales,stand_sale_lines TO "${role}"`,
  );
  await operator.query(
    `GRANT SELECT,INSERT,UPDATE,DELETE ON product_lines TO "${role}"`,
  );
  await operator.query(`GRANT SELECT,UPDATE ON growth_settings TO "${role}"`);
  await operator.query(
    `GRANT SELECT,INSERT ON sample_distributions,sample_feedback,loyalty_ledger TO "${role}"`,
  );
  await operator.query(
    `GRANT SELECT,INSERT,UPDATE ON customer_accounts,promotions,reward_vouchers,referral_attributions TO "${role}"`,
  );
  runtime = new Pool({ ...options, max: 1 });
  await runtime.query(`SET ROLE "${role}"`);
  await runtime.query("SET search_path=public");
  await checkAdminDatabaseAccess(runtime);
});

afterEach(async () => {
  await runtime?.end();
  if (migrated) {
    await operator.query(`
      DROP TABLE public.loyalty_ledger,public.referral_attributions,public.reward_vouchers,
        public.promotions,public.sample_feedback,public.sample_distributions,
        public.customer_accounts,public.growth_settings,public.product_lines,
        public.stand_sale_lines,public.stand_sales,public.production_batch_releases,
        public.production_batch_consumptions,public.production_batch_outputs,public.production_batches,
        public.recipe_ingredients,public.product_recipes,public.supply_movements,public.supply_items,
        public.pickup_help_requests,public.pickup_bookings,public.pickup_site_stock_locations,
        public.pickup_sites,public.pickup_settings,public.admin_sessions,public.admin_memberships,public.admin_operations,
        public.payment_events,public.order_lines,public.orders,public.inventory_movements,
        public.inventory_levels,public.inventory_locations,public.product_variants,
        public.products,public.storefront_settings,public.team_tasks,public.schema_migrations CASCADE;
      DROP FUNCTION public.prevent_inventory_history_changes(),
        public.prevent_admin_commerce_history_changes(),
        public.valid_product_ingredients(jsonb),
        public.valid_product_merchandising(jsonb),
        public.prevent_pickup_buyer_rebinding(),
        public.prevent_two_tier_history_changes(),
        public.preserve_production_batch_provenance(),
        public.prevent_growth_history_changes();
      DROP FUNCTION IF EXISTS public.preserve_order_reserved_totals();
      DROP FUNCTION IF EXISTS public.pause_session_insert_fixture();
    `);
    migrated = false;
  }
  if (role) {
    await operator.query(`REVOKE ALL ON SCHEMA public FROM "${role}"`);
    await operator.query(`DROP ROLE "${role}"`);
    role = "";
  }
});

after(async () => {
  await operator.end();
});

async function until(condition: () => Promise<boolean>) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (await condition()) return;
    await setTimeout(10);
  }
  assert.fail("The expected native transaction barrier was not reached.");
}

async function blockedBy(client: PoolClient, pid: number, blocker: number) {
  const result = await client.query<{ blockers: number[] }>(
    "SELECT pg_blocking_pids($1) AS blockers",
    [pid],
  );
  const row = result.rows[0];
  assert(row);
  return row.blockers.includes(blocker);
}

test("session creation racing revocation cannot survive a later membership grant", async () => {
  const uid = "fixture-racing-admin";
  await changeAdminAccess(operator, uid, true);
  await operator.query(`
    CREATE FUNCTION public.pause_session_insert_fixture() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN PERFORM pg_advisory_xact_lock(719311); RETURN NEW; END; $$;
    CREATE TRIGGER pause_session_insert_fixture BEFORE INSERT ON public.admin_sessions
      FOR EACH ROW EXECUTE FUNCTION public.pause_session_insert_fixture();
  `);
  const coordinator = await operator.connect();
  const revoker = new Pool({ ...options, max: 1 });
  const controlPid = (await coordinator.query("SELECT pg_backend_pid() AS pid"))
    .rows[0].pid;
  const sessionPid = (await runtime.query("SELECT pg_backend_pid() AS pid"))
    .rows[0].pid;
  const revokePid = (await revoker.query("SELECT pg_backend_pid() AS pid"))
    .rows[0].pid;
  const persistence = createAdminPersistence(runtime);
  let saving: Promise<void> | undefined;
  let revoking: Promise<void> | undefined;
  try {
    await coordinator.query("SELECT pg_advisory_lock(719311)");
    saving = persistence.saveSession(
      "c".repeat(64),
      uid,
      new Date(Date.now() + 3600000),
    );
    void saving.catch(() => {});
    await until(() => blockedBy(coordinator, sessionPid, controlPid));
    let revoked = false;
    revoking = changeAdminAccess(revoker, uid, false).finally(() => {
      revoked = true;
    });
    void revoking.catch(() => {});
    await until(
      async () =>
        revoked || (await blockedBy(coordinator, revokePid, sessionPid)),
    );
    await coordinator.query("SELECT pg_advisory_unlock(719311)");
    await Promise.all([saving, revoking]);
    await changeAdminAccess(operator, uid, true);
    assert.equal(await persistence.isMember(uid), true);
    assert.equal(
      await persistence.isSessionActive("c".repeat(64), uid, new Date()),
      false,
    );
  } finally {
    await coordinator.query("SELECT pg_advisory_unlock(719311)");
    coordinator.release();
    await Promise.allSettled(
      [saving, revoking].filter((value) => value !== undefined),
    );
    await revoker.end();
  }
});

test("column-only membership write grants fail the actual runtime permission preflight", async () => {
  await operator.query(
    "INSERT INTO admin_memberships(uid,active) VALUES ('fixture-disabled',false)",
  );
  for (const privilege of ["UPDATE(active)", "INSERT(uid,active)"]) {
    await operator.query(
      `GRANT ${privilege} ON public.admin_memberships TO "${role}"`,
    );
    if (privilege.startsWith("UPDATE")) {
      assert.equal(
        (
          await runtime.query(
            "UPDATE admin_memberships SET active=true WHERE uid='fixture-disabled'",
          )
        ).rowCount,
        1,
      );
    } else {
      assert.equal(
        (
          await runtime.query(
            "INSERT INTO admin_memberships(uid,active) VALUES ('fixture-added',true)",
          )
        ).rowCount,
        1,
      );
    }
    await assert.rejects(
      checkAdminDatabaseAccess(runtime),
      AdminConfigurationError,
    );
    await operator.query(
      `REVOKE ${privilege} ON public.admin_memberships FROM "${role}"`,
    );
    await checkAdminDatabaseAccess(runtime);
  }
});

test("store settings preflight rejects column-only delegation grants", async () => {
  await operator.query(
    `GRANT UPDATE(purchases_enabled) ON storefront_settings TO "${role}" WITH GRANT OPTION`,
  );
  await assert.rejects(
    checkAdminDatabaseAccess(runtime),
    AdminConfigurationError,
  );
});

test("store settings runtime requires SELECT and UPDATE, and rejects destructive or delegating privileges", async () => {
  for (const privilege of ["SELECT", "UPDATE"]) {
    await operator.query(
      `REVOKE ${privilege} ON storefront_settings FROM "${role}"`,
    );
    await assert.rejects(
      checkAdminDatabaseAccess(runtime),
      AdminConfigurationError,
    );
    await operator.query(
      `GRANT ${privilege} ON storefront_settings TO "${role}"`,
    );
    await checkAdminDatabaseAccess(runtime);
  }
  for (const privilege of [
    "INSERT",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
  ]) {
    await operator.query(
      `GRANT ${privilege} ON storefront_settings TO "${role}"`,
    );
    await assert.rejects(
      checkAdminDatabaseAccess(runtime),
      AdminConfigurationError,
    );
    await operator.query(
      `REVOKE ${privilege} ON storefront_settings FROM "${role}"`,
    );
    await checkAdminDatabaseAccess(runtime);
  }
  await operator.query(
    `GRANT SELECT ON storefront_settings TO "${role}" WITH GRANT OPTION`,
  );
  await assert.rejects(
    checkAdminDatabaseAccess(runtime),
    AdminConfigurationError,
  );
});

test("native catalog and scheduling startup requires exactly the new write grants", async () => {
  for (const [table, privilege] of [
    ["products", "DELETE"],
    ["product_variants", "DELETE"],
    ["inventory_levels", "DELETE"],
    ["pickup_sites", "SELECT"],
    ["pickup_sites", "INSERT"],
    ["pickup_sites", "UPDATE"],
    ["pickup_bookings", "INSERT"],
    ["pickup_bookings", "UPDATE"],
    ["pickup_help_requests", "INSERT"],
    ["pickup_site_stock_locations", "DELETE"],
    ["pickup_settings", "SELECT"],
    ["pickup_settings", "UPDATE"],
  ]) {
    await operator.query(`REVOKE ${privilege} ON ${table} FROM "${role}"`);
    await assert.rejects(
      checkAdminDatabaseAccess(runtime),
      AdminConfigurationError,
    );
    await operator.query(`GRANT ${privilege} ON ${table} TO "${role}"`);
    await checkAdminDatabaseAccess(runtime);
  }
});

test("native scheduling runtime rejects destructive and delegating grants", async () => {
  for (const [table, privilege] of [
    ["pickup_settings", "INSERT"],
    ["pickup_settings", "DELETE"],
    ["pickup_settings", "TRUNCATE"],
    ["pickup_sites", "DELETE"],
    ["pickup_bookings", "DELETE"],
    ["pickup_help_requests", "DELETE"],
    ["pickup_site_stock_locations", "UPDATE"],
    ["pickup_sites", "UPDATE WITH GRANT OPTION"],
    ["order_lines", "DELETE"],
    ["inventory_locations", "DELETE"],
  ]) {
    const [base] = privilege!.split(" WITH GRANT OPTION");
    const grantOption = privilege!.includes("WITH GRANT OPTION")
      ? " WITH GRANT OPTION"
      : "";
    await operator.query(
      `GRANT ${base} ON ${table} TO "${role}"${grantOption}`,
    );
    await assert.rejects(
      checkAdminDatabaseAccess(runtime),
      AdminConfigurationError,
    );
    if (grantOption)
      await operator.query(
        `REVOKE GRANT OPTION FOR ${base} ON ${table} FROM "${role}"`,
      );
    else await operator.query(`REVOKE ${base} ON ${table} FROM "${role}"`);
    await checkAdminDatabaseAccess(runtime);
  }
});

test("team board runtime requires exactly the read and workflow-write permissions", async () => {
  for (const privilege of ["SELECT", "UPDATE(status)"]) {
    await operator.query(`REVOKE ${privilege} ON team_tasks FROM "${role}"`);
    await assert.rejects(
      checkAdminDatabaseAccess(runtime),
      AdminConfigurationError,
    );
    await operator.query(`GRANT ${privilege} ON team_tasks TO "${role}"`);
    await checkAdminDatabaseAccess(runtime);
  }
  for (const privilege of ["UPDATE(title)", "INSERT(title)", "DELETE"]) {
    await operator.query(`GRANT ${privilege} ON team_tasks TO "${role}"`);
    await assert.rejects(
      checkAdminDatabaseAccess(runtime),
      AdminConfigurationError,
    );
    await operator.query(`REVOKE ${privilege} ON team_tasks FROM "${role}"`);
    await checkAdminDatabaseAccess(runtime);
  }
  await operator.query(
    `GRANT UPDATE(status) ON team_tasks TO "${role}" WITH GRANT OPTION`,
  );
  await assert.rejects(
    checkAdminDatabaseAccess(runtime),
    AdminConfigurationError,
  );
});
