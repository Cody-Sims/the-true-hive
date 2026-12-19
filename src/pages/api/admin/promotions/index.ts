import type { APIRoute } from "astro";
import type { AdminActor } from "../../../../domain/admin.ts";
import { adminError } from "../../../../server/admin/errors.ts";
import { adminRoute } from "../../../../server/admin/http.ts";
import {
  createAdminPromotion,
  listAdminPromotions,
  type AdminPromotion,
} from "../../../../server/commerce/promotions.ts";
import { HttpInputError, readJsonBody } from "../../../../server/http-input.ts";

export interface AdminPromotionsIndexDependencies {
  listPromotions(): Promise<AdminPromotion[]>;
  createPromotion(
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

export function createAdminPromotionsIndexHandlers(
  dependencies: AdminPromotionsIndexDependencies,
) {
  const parseBody = dependencies.readJsonBody ?? readJsonBody;
  return {
    async GET({
      locals,
    }: {
      locals: { admin?: AdminActor | undefined };
      request: Request;
    }): Promise<Response> {
      if (!locals.admin) return unauthorizedResponse();
      try {
        return adminJson({ promotions: await dependencies.listPromotions() });
      } catch (error) {
        return handleAdminFailure(error);
      }
    },
    async POST({
      locals,
      request,
    }: {
      locals: { admin?: AdminActor | undefined };
      request: Request;
    }): Promise<Response> {
      if (!locals.admin) return unauthorizedResponse();
      try {
        const input = await parseBody(request, 65536);
        const result = await dependencies.createPromotion(
          input,
          locals.admin.actorId,
        );
        return adminJson(result, result.replayed ? 200 : 201);
      } catch (error) {
        return handleAdminFailure(error);
      }
    },
  };
}

export const GET: APIRoute = adminRoute(async (pool) => ({
  promotions: await listAdminPromotions(pool),
}));

export const POST: APIRoute = adminRoute(
  async (pool, input, _context, admin) =>
    createAdminPromotion(pool, input, admin.actorId),
  true,
  true,
);
