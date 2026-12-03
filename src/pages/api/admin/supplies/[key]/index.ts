import { makerGet, makerPost } from "../../../../../server/inventory/routes.ts";
export const GET = makerGet("supplies", "key");
export const PUT = makerPost("update_supply", "key");
