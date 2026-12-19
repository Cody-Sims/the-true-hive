import { adminRoute, readAdminQuery } from "../../../../server/admin/http.ts";
import {
  getSamplesWorkspace,
  recordSampleDistribution,
} from "../../../../server/growth/sampling.ts";

export const GET = adminRoute(async (pool, _input, context) => {
  const query = readAdminQuery(context.url, ["limit", "offset"]);
  return getSamplesWorkspace(pool, {
    ...(typeof query["limit"] === "number" ? { limit: query["limit"] } : {}),
    ...(typeof query["offset"] === "number" ? { offset: query["offset"] } : {}),
  });
});

export const POST = adminRoute(
  async (pool, input, _context, actor) =>
    recordSampleDistribution(pool, input, actor.actorId),
  true,
  true,
);
