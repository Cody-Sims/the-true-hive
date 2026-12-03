import { makerGet } from "../../../../server/inventory/routes.ts";
export const GET = makerGet("supply-history", undefined, [
  "supplyKey",
  "movementType",
  "limit",
  "offset",
]);
