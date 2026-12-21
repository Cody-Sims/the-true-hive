import type { APIRoute } from "astro";
import { readConfig, readOrderLookupEnabled } from "../../../server/config.ts";
import { getAdminPool } from "../../../server/admin/pool.ts";
import { readJsonBody } from "../../../server/http-input.ts";
import { readPickupSecret } from "../../../server/pickup/access.ts";
import {
  createLookupHandler,
  findLookupCandidates,
  lookupAddress,
  readTrustedProxyHops,
} from "../../../server/pickup/lookup.ts";
import { createDatabaseLookupLimiter } from "../../../server/pickup/lookup-limiter-db.ts";

const handler = createLookupHandler({
  getOrigin: () => readConfig().siteOrigin,
  getSecret: () => readPickupSecret(),
  readJsonBody,
  findCandidates: (query) => findLookupCandidates(getAdminPool(), query),
  limiter: createDatabaseLookupLimiter(() => getAdminPool()),
  enabled: () => readOrderLookupEnabled(),
});

export const POST: APIRoute = (context) =>
  handler(
    context.request,
    lookupAddress(
      context.request,
      () => context.clientAddress,
      readTrustedProxyHops(),
    ),
  );
