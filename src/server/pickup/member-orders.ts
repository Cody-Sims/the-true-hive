import type { Pool } from "pg";
import { readMemberSession } from "../auth/member.ts";
import { memberPickupCsrfToken } from "./access.ts";
import { SCOPED_ORDER_STATES } from "./buyer.ts";

export interface MemberPickupAccess {
  customerId: string;
  csrfToken: string;
  orderKeys: string[];
}

/** Newest-first keys of the member's own pickup-eligible orders (orders.customer_id link only). */
export async function listMemberOrderKeys(
  database: Pick<Pool, "query">,
  customerId: string,
): Promise<string[]> {
  const result = await database.query<{ id: string }>(
    `SELECT o.order_key AS id FROM orders o
     WHERE o.customer_id=$1 AND o.state=ANY($2::text[]) AND o.reconciliation_reason IS NULL
       AND NOT EXISTS(SELECT 1 FROM admin_operations a WHERE a.action='revoke_pickup_access' AND a.resource_key=o.order_key::text)
     ORDER BY o.created_at DESC,o.order_key LIMIT 20`,
    [customerId, [...SCOPED_ORDER_STATES]],
  );
  return result.rows.map((row) => row.id);
}

export async function readMemberPickupAccess(
  pool: Pool,
  request: Request,
  siteOrigin: string,
  now = Date.now(),
): Promise<MemberPickupAccess | null> {
  const member = await readMemberSession(pool, request, siteOrigin, now);
  if (!member) return null;
  return {
    customerId: member.customerId,
    csrfToken: memberPickupCsrfToken(member.csrfToken, member.customerId),
    orderKeys: await listMemberOrderKeys(pool, member.customerId),
  };
}
