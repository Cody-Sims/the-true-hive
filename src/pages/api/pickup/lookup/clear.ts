import type { APIRoute } from "astro";
import { readConfig } from "../../../../server/config.ts";
import { createLookupClearHandler } from "../../../../server/pickup/lookup.ts";

const handler = createLookupClearHandler(() => readConfig().siteOrigin);

export const POST: APIRoute = ({ request }) => handler(request);
