import type { APIRoute } from "astro";
import type { AdminActor } from "../../../../../domain/admin.ts";
import type { OrderReleaseResult } from "../../../../../domain/commerce.ts";
import { getAdminPool } from "../../../../../server/admin/pool.ts";
import {
  HttpInputError,
  readJsonBody,
} from "../../../../../server/http-input.ts";
import { releaseRefundedCommitment } from "../../../../../server/commerce/orders.ts";
import {
  orderResponse,
  orderErrorResponse,
  unauthorizedOrderResponse,
} from "../../../../../server/commerce/errors.ts";

export const prerender = false;

const ORDER_RELEASE_JSON_LIMIT = 4096;

export interface OrderReleaseHandlerDependencies {
  releaseOrder(
    orderId: string,
    input: unknown,
    actorId: string,
  ): Promise<OrderReleaseResult>;
}

export function createOrderReleaseHandler(
  dependencies: OrderReleaseHandlerDependencies,
) {
  return async ({
    locals,
    params,
    request,
  }: {
    locals: { admin?: AdminActor | undefined };
    params: { id?: string | undefined };
    request: Request;
  }): Promise<Response> => {
    if (!locals.admin) return unauthorizedOrderResponse();
    try {
      const input = await readJsonBody(request, ORDER_RELEASE_JSON_LIMIT);
      return orderResponse(
        await dependencies.releaseOrder(
          params.id ?? "",
          input,
          locals.admin.actorId,
        ),
      );
    } catch (error) {
      if (error instanceof HttpInputError) {
        return orderResponse(
          {
            error: {
              code: error.code,
              message:
                "The request body is invalid or exceeds the allowed size.",
            },
          },
          error.status,
        );
      }
      return orderErrorResponse(error);
    }
  };
}

const handler = createOrderReleaseHandler({
  releaseOrder(orderId, input, actorId) {
    return releaseRefundedCommitment(getAdminPool(), orderId, input, actorId);
  },
});

export const POST: APIRoute = ({ locals, params, request }) =>
  handler({ locals, params, request });
