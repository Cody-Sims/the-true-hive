import {
  createAdminProductLine,
  listAdminProductLines,
} from "../../../../server/admin/catalog.ts";
import { adminRoute } from "../../../../server/admin/http.ts";

export const GET = adminRoute(async (pool) => ({
  lines: await listAdminProductLines(pool),
}));

export const POST = adminRoute(
  async (pool, input, _context, admin) =>
    createAdminProductLine(pool, input, admin.actorId),
  true,
  true,
);
