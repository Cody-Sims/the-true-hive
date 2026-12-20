import type { APIRoute } from "astro";
import { readConfig } from "../../../server/config.ts";
import { getAdminPool } from "../../../server/admin/pool.ts";
import { readJsonBody } from "../../../server/http-input.ts";
import { readPickupSecret } from "../../../server/pickup/access.ts";
import {
  createLookupHandler,
  createLookupLimiter,
  findLookupCandidates,
  lookupAddress,
} from "../../../server/pickup/lookup.ts";

const handler = createLookupHandler({
  getOrigin: () => readConfig().siteOrigin,
  getSecret: () => readPickupSecret(),
  readJsonBody,
  findCandidates: (query) => findLookupCandidates(getAdminPool(), query),
  limiter: createLookupLimiter(),
});

export const POST: APIRoute = (context) =>
  handler(
    context.request,
    lookupAddress(context.request, () => context.clientAddress),
  );
