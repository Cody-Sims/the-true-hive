import type { Pool } from "pg";
import { AdminConfigurationError } from "../admin/config.ts";

export function createAdminPersistence(pool: Pool) {
  return {
    async isMember(uid: string) {
      const result = await pool.query(
        "SELECT 1 FROM public.admin_memberships WHERE uid = $1 AND active = true",
        [uid],
      );
      return result.rowCount === 1;
    },
    async isSessionActive(hash: string, uid: string, now: Date) {
      const result = await pool.query(
        `SELECT 1 FROM public.admin_sessions
         WHERE session_hash = $1 AND uid = $2 AND revoked_at IS NULL AND expires_at > $3`,
        [hash, uid, now],
      );
      return result.rowCount === 1;
    },
    async saveSession(hash: string, uid: string, expiresAt: Date) {
      const client = await pool.connect();
      let discard = false;
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",
          [`admin-access:${uid}`],
        );
        const result = await client.query(
          `INSERT INTO public.admin_sessions (session_hash, uid, expires_at)
           SELECT $1, uid, $3 FROM public.admin_memberships WHERE uid = $2 AND active = true`,
          [hash, uid, expiresAt],
        );
        if (result.rowCount !== 1) throw new AdminConfigurationError();
        await client.query("COMMIT");
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
          discard = true;
        }
        throw error;
      } finally {
        client.release(discard);
      }
    },
    async revokeSession(hash: string) {
      await pool.query(
        `UPDATE public.admin_sessions SET revoked_at = COALESCE(revoked_at, CURRENT_TIMESTAMP)
         WHERE session_hash = $1`,
        [hash],
      );
    },
  };
}

export async function checkAdminDatabaseAccess(pool: Pick<Pool, "query">) {
  const role = await pool.query<{ safe: boolean }>(`
    SELECT NOT EXISTS (
      SELECT 1 FROM pg_roles r
      WHERE pg_has_role(r.oid, 'MEMBER')
        AND (r.rolsuper OR r.rolcreaterole OR r.rolcreatedb OR r.rolreplication OR r.rolbypassrls)
    )
    AND NOT EXISTS (
      SELECT 1 FROM pg_namespace n
      WHERE n.nspname = 'public' AND pg_has_role(n.nspowner, 'MEMBER')
    )
    AND NOT has_schema_privilege(current_user, 'public', 'CREATE')
    AND has_schema_privilege(current_user, 'public', 'USAGE')
    AND current_schema() = 'public'
    AND current_schemas(false) = ARRAY['public']::name[]
    AND NOT EXISTS (
      SELECT 1 FROM pg_database d
      WHERE d.datname = current_database() AND pg_has_role(d.datdba, 'MEMBER')
    )
    AND NOT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'S')
        AND pg_has_role(c.relowner, 'MEMBER')
    )
    AND NOT EXISTS (
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND pg_has_role(p.proowner, 'MEMBER')
    ) AS safe
  `);
  if (role.rows[0]?.safe !== true) throw new AdminConfigurationError();
  const required: Record<string, string[]> = {
    admin_memberships: ["SELECT"],
    admin_sessions: ["SELECT", "INSERT", "UPDATE"],
    products: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    product_variants: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    inventory_locations: ["SELECT", "INSERT", "UPDATE"],
    inventory_levels: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    inventory_movements: ["SELECT", "INSERT"],
    admin_operations: ["SELECT", "INSERT"],
    orders: ["SELECT", "INSERT", "UPDATE"],
    order_lines: ["SELECT", "INSERT"],
    payment_events: ["SELECT", "INSERT"],
    storefront_settings: ["SELECT", "UPDATE"],
    team_tasks: ["SELECT"],
    pickup_settings: ["SELECT", "UPDATE"],
    pickup_sites: ["SELECT", "INSERT", "UPDATE"],
    pickup_site_stock_locations: ["SELECT", "INSERT", "DELETE"],
    pickup_bookings: ["SELECT", "INSERT", "UPDATE"],
    pickup_help_requests: ["SELECT", "INSERT", "UPDATE"],
    supply_items: ["SELECT", "INSERT", "UPDATE"],
    supply_movements: ["SELECT", "INSERT"],
    product_recipes: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    recipe_ingredients: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    production_batches: ["SELECT", "INSERT", "UPDATE"],
    production_batch_outputs: ["SELECT", "INSERT"],
    production_batch_consumptions: ["SELECT", "INSERT"],
    production_batch_releases: ["SELECT", "INSERT"],
    stand_sales: ["SELECT", "INSERT"],
    stand_sale_lines: ["SELECT", "INSERT"],
    growth_settings: ["SELECT", "UPDATE"],
    sample_distributions: ["SELECT", "INSERT"],
    sample_feedback: ["SELECT", "INSERT"],
    loyalty_ledger: ["SELECT", "INSERT"],
    customer_accounts: ["SELECT", "INSERT", "UPDATE"],
    customer_sessions: ["SELECT", "INSERT", "UPDATE"],
    promotions: ["SELECT", "INSERT", "UPDATE"],
    reward_vouchers: ["SELECT", "INSERT", "UPDATE"],
    referral_attributions: ["SELECT", "INSERT", "UPDATE"],
  };
  const noDelegation = [
    "REFERENCES",
    "TRIGGER",
    "SELECT WITH GRANT OPTION",
    "INSERT WITH GRANT OPTION",
    "UPDATE WITH GRANT OPTION",
    "DELETE WITH GRANT OPTION",
  ];
  const forbidden: Record<string, string[]> = {
    admin_memberships: ["INSERT", "UPDATE", "DELETE", "TRUNCATE"],
    inventory_movements: ["UPDATE", "DELETE", "TRUNCATE"],
    admin_operations: ["UPDATE", "DELETE", "TRUNCATE"],
    payment_events: ["UPDATE", "DELETE", "TRUNCATE"],
    order_lines: ["UPDATE", "DELETE", "TRUNCATE"],
    inventory_locations: ["DELETE", "TRUNCATE"],
    products: ["TRUNCATE", ...noDelegation],
    product_variants: ["TRUNCATE", ...noDelegation],
    inventory_levels: ["TRUNCATE", ...noDelegation],
    pickup_settings: ["INSERT", "DELETE", "TRUNCATE", ...noDelegation],
    pickup_sites: ["DELETE", "TRUNCATE", ...noDelegation],
    pickup_site_stock_locations: ["UPDATE", "TRUNCATE", ...noDelegation],
    pickup_bookings: ["DELETE", "TRUNCATE", ...noDelegation],
    pickup_help_requests: ["DELETE", "TRUNCATE", ...noDelegation],
    supply_items: ["DELETE", "TRUNCATE", ...noDelegation],
    supply_movements: ["UPDATE", "DELETE", "TRUNCATE", ...noDelegation],
    product_recipes: ["TRUNCATE", ...noDelegation],
    recipe_ingredients: ["TRUNCATE", ...noDelegation],
    production_batches: ["DELETE", "TRUNCATE", ...noDelegation],
    production_batch_outputs: ["UPDATE", "DELETE", "TRUNCATE", ...noDelegation],
    production_batch_consumptions: [
      "UPDATE",
      "DELETE",
      "TRUNCATE",
      ...noDelegation,
    ],
    production_batch_releases: [
      "UPDATE",
      "DELETE",
      "TRUNCATE",
      ...noDelegation,
    ],
    stand_sales: ["UPDATE", "DELETE", "TRUNCATE", ...noDelegation],
    stand_sale_lines: ["UPDATE", "DELETE", "TRUNCATE", ...noDelegation],
    growth_settings: ["INSERT", "DELETE", "TRUNCATE", ...noDelegation],
    sample_distributions: ["UPDATE", "DELETE", "TRUNCATE", ...noDelegation],
    sample_feedback: ["UPDATE", "DELETE", "TRUNCATE", ...noDelegation],
    loyalty_ledger: ["UPDATE", "DELETE", "TRUNCATE", ...noDelegation],
    customer_accounts: ["DELETE", "TRUNCATE", ...noDelegation],
    customer_sessions: ["DELETE", "TRUNCATE", ...noDelegation],
    promotions: ["DELETE", "TRUNCATE", ...noDelegation],
    reward_vouchers: ["DELETE", "TRUNCATE", ...noDelegation],
    referral_attributions: ["DELETE", "TRUNCATE", ...noDelegation],
    storefront_settings: [
      "INSERT",
      "DELETE",
      "TRUNCATE",
      "REFERENCES",
      "TRIGGER",
      "SELECT WITH GRANT OPTION",
      "UPDATE WITH GRANT OPTION",
    ],
    team_tasks: [
      "INSERT",
      "DELETE",
      "TRUNCATE",
      "REFERENCES",
      "TRIGGER",
      "SELECT WITH GRANT OPTION",
      "UPDATE WITH GRANT OPTION",
    ],
  };
  const checks = [
    ...Object.entries(required).flatMap(([table, privileges]) =>
      privileges.map((privilege) => ({ table, privilege, expected: true })),
    ),
    ...Object.entries(forbidden).flatMap(([table, privileges]) =>
      privileges.map((privilege) => ({ table, privilege, expected: false })),
    ),
  ];
  const result = await pool.query<{ safe: boolean }>(
    `SELECT bool_and(COALESCE(
      has_table_privilege(current_user,
        to_regclass('public.' || (entry->>'table')), entry->>'privilege') = (entry->>'expected')::boolean
      AND CASE WHEN (entry->>'expected')::boolean = false
        AND entry->>'privilege' IN (
          'INSERT','UPDATE','REFERENCES',
          'SELECT WITH GRANT OPTION','INSERT WITH GRANT OPTION','UPDATE WITH GRANT OPTION'
        )
        THEN NOT has_any_column_privilege(current_user,
          to_regclass('public.' || (entry->>'table')), entry->>'privilege')
        ELSE true END, false)) AS safe
      FROM jsonb_array_elements($1::jsonb) AS entry`,
    [JSON.stringify(checks)],
  );
  if (result.rows[0]?.safe !== true) throw new AdminConfigurationError();
  const taskWrites = await pool.query<{ safe: boolean }>(
    `SELECT COALESCE(
      NOT has_table_privilege(current_user, 'public.team_tasks', 'UPDATE')
      AND count(*) FILTER (WHERE attname::text = ANY($1::text[])) = cardinality($1::text[])
      AND bool_and(has_column_privilege(current_user, attrelid, attnum, 'UPDATE')
        = (attname::text = ANY($1::text[]))), false) AS safe
      FROM pg_attribute
      WHERE attrelid = to_regclass('public.team_tasks') AND attnum > 0 AND NOT attisdropped`,
    [["assignee", "status", "revision", "updated_at", "updated_by"]],
  );
  if (taskWrites.rows[0]?.safe !== true) throw new AdminConfigurationError();
  await pool.query("EXPLAIN SELECT photo FROM public.products WHERE false");
  await pool.query(
    "EXPLAIN SELECT stripe_tax_code, tax_behavior FROM public.products WHERE false",
  );
  await pool.query(
    `EXPLAIN SELECT subtotal_minor, discount_minor, tax_minor, refunded_minor,
                    payment_channel, customer_email_hash, receipt_reference, dispute_state
     FROM public.orders WHERE false`,
  );
  await pool.query(
    "EXPLAIN SELECT merchandising FROM public.products WHERE false",
  );
  await pool.query(
    "EXPLAIN SELECT scent FROM public.product_variants WHERE false",
  );
  await pool.query(
    "EXPLAIN SELECT firebase_uid FROM public.customer_accounts WHERE false",
  );
  await pool.query(
    "EXPLAIN SELECT signup_bonus_points FROM public.growth_settings WHERE false",
  );
  await pool.query(
    "EXPLAIN SELECT movement_type, sample_id, voucher_id, order_key FROM public.inventory_movements WHERE false",
  );
  await pool.query(
    `EXPLAIN SELECT customer_id, applied_promotion_key, applied_voucher_id, applied_referral_code
     FROM public.orders WHERE false`,
  );
}
