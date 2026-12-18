import { adminRoute, readAdminQuery } from "../../../../server/admin/http.ts";
import {
  createAdminAmbassador,
  listAdminAmbassadors,
  updateGrowthSettings,
} from "../../../../server/growth/referrals.ts";

export const GET = adminRoute(async (pool, _input, context) => {
  const query = readAdminQuery(context.url, ["limit", "offset"]);
  return listAdminAmbassadors(pool, {
    ...(typeof query["limit"] === "number" ? { limit: query["limit"] } : {}),
    ...(typeof query["offset"] === "number" ? { offset: query["offset"] } : {}),
  });
});

export const POST = adminRoute(
  async (pool, input, _context, actor) =>
    createAdminAmbassador(pool, input, actor.actorId),
  true,
  true,
);

export const PUT = adminRoute(
  async (pool, input, _context, actor) =>
    updateGrowthSettings(pool, input, actor.actorId),
  true,
);

export const PATCH = adminRoute(
  async (pool, input, _context, actor) =>
    updateGrowthSettings(pool, input, actor.actorId),
  true,
);
