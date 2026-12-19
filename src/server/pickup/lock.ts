import type { PoolClient } from "pg";

export async function lockPickupScheduling(client: PoolClient): Promise<void> {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtextextended('pickup-scheduling-operator',0))",
  );
}
