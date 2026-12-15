import {
  deleteAdminProductLine,
  getAdminProductLine,
  updateAdminProductLine,
} from "../../../../server/admin/catalog.ts";
import { AdminError } from "../../../../server/admin/errors.ts";
import { adminRoute } from "../../../../server/admin/http.ts";

export const GET = adminRoute(async (pool, _input, context) => {
  const line = await getAdminProductLine(pool, context.params["key"]);
  if (!line)
    throw new AdminError(404, "NOT_FOUND", "The soap line does not exist.");
  return { line };
});

export const PUT = adminRoute(
  async (pool, input, context, admin) =>
    updateAdminProductLine(pool, context.params["key"], input, admin.actorId),
  true,
);

export const DELETE = adminRoute(
  async (pool, input, context, admin) =>
    deleteAdminProductLine(pool, context.params["key"], input, admin.actorId),
  true,
);
