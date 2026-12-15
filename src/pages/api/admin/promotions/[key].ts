import type { APIRoute } from "astro";
import type { AdminActor } from "../../../../domain/admin.ts";
import { AdminError, adminError } from "../../../../server/admin/errors.ts";
import { adminRoute } from "../../../../server/admin/http.ts";
import {
  getAdminPromotion,
  updateAdminPromotion,
  type AdminPromotion,
} from "../../../../server/commerce/promotions.ts";
import { HttpInputError, readJsonBody } from "../../../../server/http-input.ts";

export interface AdminPromotionItemDependencies {
  getPromotion(promoKey: string): Promise<AdminPromotion | null>;
  updatePromotion(
    promoKey: string,
    input: unknown,
    actorId: string,
  ): Promise<{ promotion: AdminPromotion; replayed: boolean }>;
  readJsonBody?(request: Request, maxBytes: number): Promise<unknown>;
}

function adminJson(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

function unauthorizedResponse(): Response {
  return adminJson(
    {
      error: {
        code: "UNAUTHORIZED",
        message: "Administrator authentication is required.",
      },
    },
    401,
  );
}

function handleAdminFailure(error: unknown): Response {
  if (error instanceof HttpInputError) {
    return adminJson(
      { error: { code: error.code, message: error.message } },
      error.status,
    );
  }
  const safe = adminError(error);
  return adminJson(
    {
      error: {
        code: safe.code,
        message: safe.message,
        ...(safe.fields ? { fields: safe.fields } : {}),
        ...(safe.details ? { details: safe.details } : {}),
      },
    },
    safe.status,
  );
}

export function createAdminPromotionItemHandlers(
  dependencies: AdminPromotionItemDependencies,
) {
  const parseBody = dependencies.readJsonBody ?? readJsonBody;
  return {
    async GET({
      locals,
      params,
    }: {
      locals: { admin?: AdminActor | undefined };
      params: Record<string, string | undefined>;
      request: Request;
    }): Promise<Response> {
      if (!locals.admin) return unauthorizedResponse();
      try {
        const promoKey = params["key"] ?? "";
        const promotion = await dependencies.getPromotion(promoKey);
        if (!promotion) {
          throw new AdminError(404, "NOT_FOUND", "Promotion does not exist.");
        }
        return adminJson({ promotion });
      } catch (error) {
        return handleAdminFailure(error);
      }
    },
    async PUT({
      locals,
      params,
      request,
    }: {
      locals: { admin?: AdminActor | undefined };
      params: Record<string, string | undefined>;
      request: Request;
    }): Promise<Response> {
      if (!locals.admin) return unauthorizedResponse();
      try {
        const promoKey = params["key"] ?? "";
        const input = await parseBody(request, 65536);
        const result = await dependencies.updatePromotion(
          promoKey,
          input,
          locals.admin.actorId,
        );
        return adminJson(result);
      } catch (error) {
        return handleAdminFailure(error);
      }
    },
  };
}

export const GET: APIRoute = adminRoute(async (pool, _input, context) => {
  const promotion = await getAdminPromotion(pool, context.params["key"] ?? "");
  if (!promotion) {
    throw new AdminError(404, "NOT_FOUND", "Promotion does not exist.");
  }
  return { promotion };
});

export const PUT: APIRoute = adminRoute(
  async (pool, input, context, admin) =>
    updateAdminPromotion(
      pool,
      context.params["key"] ?? "",
      input,
      admin.actorId,
    ),
  true,
);
