import { getAdminPool } from "../../../../server/admin/pool.ts";
import { createAiRoutes } from "../../../../server/ai/http.ts";

export const POST = createAiRoutes({ pool: getAdminPool }).tallyPhoto;
