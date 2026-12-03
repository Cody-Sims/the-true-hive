import { makerGet, makerPost } from "../../../../server/inventory/routes.ts";
export const GET = makerGet("batches");
export const POST = makerPost("record_batch", undefined, true);
