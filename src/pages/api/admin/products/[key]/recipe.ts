import { makerGet, makerPost } from "../../../../../server/inventory/routes.ts";
export const GET = makerGet("recipe", "key");
export const PUT = makerPost("save_recipe", "key", true);
