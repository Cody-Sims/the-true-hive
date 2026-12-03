import { adminRoute, readAdminQuery } from "../admin/http.ts";
import { makerRead, makerWrite } from "./maker.ts";

export const makerGet = (
  resource: string,
  param?: string,
  queries: string[] = [],
) =>
  adminRoute((pool, _input, context) =>
    makerRead(
      pool,
      resource,
      param ? context.params[param] : undefined,
      readAdminQuery(context.url, queries),
    ),
  );
export const makerPost = (action: string, param?: string, created = false) =>
  adminRoute(
    (pool, input, context, actor) =>
      makerWrite(
        pool,
        action,
        input,
        actor.actorId,
        param ? context.params[param] : undefined,
      ),
    true,
    created,
  );
