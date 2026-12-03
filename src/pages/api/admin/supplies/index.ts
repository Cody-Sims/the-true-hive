import { makerGet, makerPost } from "../../../../server/inventory/routes.ts";
export const GET = makerGet("supplies", undefined, [
  "search",
  "category",
  "status",
  "limit",
  "offset",
]);
export const POST = makerPost("create_supply", undefined, true);
