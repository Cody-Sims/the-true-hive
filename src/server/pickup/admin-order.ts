import type { Pool } from "pg";
import type {
  OperatorPickupOrder,
  PickupSettings,
} from "../../domain/pickup.ts";
import { PickupError } from "./rules.ts";
import {
  buildOperatorOrders,
  getPickupSettings,
  listSites,
  operatorOrderSelect,
  transaction,
  type OperatorOrderRow,
} from "./service.ts";

export interface AdminPickupOrder {
  settings: PickupSettings;
  order: OperatorPickupOrder;
  stockLocationLabel: string;
}

const ORDER_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * One order's pickup view for the operator order page. Uses the same row
 * building as the Pickups desk, but any existing order resolves: unpaid or
 * closed orders simply carry no bookable sites.
 */
export async function getAdminPickupOrder(
  pool: Pool,
  orderId: string,
): Promise<AdminPickupOrder> {
  if (typeof orderId !== "string" || !ORDER_ID.test(orderId))
    throw new PickupError(
      400,
      "INVALID_PICKUP_INPUT",
      "A UUID order identity is required.",
      { orderId: "A UUID order identity is required." },
    );
  return transaction(
    pool,
    async (client) => {
      const settings = await getPickupSettings(client);
      const row = (
        await client.query<OperatorOrderRow>(
          `${operatorOrderSelect} WHERE o.order_key=$1`,
          [orderId.toLowerCase()],
        )
      ).rows[0];
      if (!row)
        throw new PickupError(
          404,
          "PICKUP_ORDER_NOT_FOUND",
          "This order does not exist.",
        );
      const [order] = await buildOperatorOrders(
        client,
        await listSites(client),
        [row],
      );
      const location = (
        await client.query<{ label: string }>(
          "SELECT name AS label FROM inventory_locations WHERE location_key=$1",
          [row.locationKey],
        )
      ).rows[0];
      return {
        settings,
        order: order!,
        stockLocationLabel: location?.label ?? row.locationKey,
      };
    },
    true,
  );
}
