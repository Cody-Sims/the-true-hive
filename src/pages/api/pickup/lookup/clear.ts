import type { APIRoute } from "astro";
import {
  readConfig,
  readOrderLookupEnabled,
} from "../../../../server/config.ts";
import { createLookupClearHandler } from "../../../../server/pickup/lookup.ts";

const handler = createLookupClearHandler(
  () => readConfig().siteOrigin,
  () => readOrderLookupEnabled(),
);

export const POST: APIRoute = ({ request }) => handler(request);
