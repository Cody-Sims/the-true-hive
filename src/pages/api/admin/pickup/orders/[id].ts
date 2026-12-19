import {
  adminRoute,
  readAdminQuery,
} from "../../../../../server/admin/http.ts";
import { getAdminPickupOrder } from "../../../../../server/pickup/admin-order.ts";

export const GET = adminRoute(async (pool, _input, context) => {
  readAdminQuery(context.url, []);
  return getAdminPickupOrder(pool, context.params["id"] ?? "");
});
