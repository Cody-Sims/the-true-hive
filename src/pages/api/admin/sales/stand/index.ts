import { makerGet, makerPost } from "../../../../../server/inventory/routes.ts";
export const GET = makerGet("sales");
export const POST = makerPost("record_stand_sale", undefined, true);
