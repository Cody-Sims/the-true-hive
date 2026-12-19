import type { APIRoute } from "astro";
import type { AdminOrder } from "../../../domain/admin.ts";
import {
  readCheckoutConfig,
  type CheckoutConfig,
} from "../../../server/commerce/config.ts";
import { createFreeBarRedemptionOrder } from "../../../server/commerce/orders.ts";
import {
  OrderConflictError,
  OrderInputError,
  StoreClosedError,
  validateFreeBarRedemption,
} from "../../../server/commerce/rules.ts";
import { CHECKOUT_JSON_LIMIT } from "../../../server/commerce/stripe.ts";
import { ConfigurationError } from "../../../server/config.ts";
import { jsonResponse } from "../../../server/http.ts";
import { HttpInputError, readJsonBody } from "../../../server/http-input.ts";
import { requireBuyerMutation } from "../../../server/pickup/access.ts";
import { pickupErrorResponse } from "../../../server/pickup/http.ts";
import { PickupError } from "../../../server/pickup/rules.ts";
import { createCheckoutAttemptLimiter } from "../checkout.ts";

export interface FreeBarRedemptionRequest {
  operationId: string;
  variantKey: string;
  voucherCode: string;
  locationKey: string;
  buyerHash: string;
}

export interface RewardRedeemHttpDependencies {
  getConfig(): CheckoutConfig;
  readJsonBody(request: Request, maxBytes: number): Promise<unknown>;
  allowAttempt(): boolean;
  redeemFreeBar(
    input: FreeBarRedemptionRequest,
  ): Promise<{ order: AdminOrder; replayed: boolean }>;
}

const ALLOWED_REDEEM_KEYS = new Set([
  "operationId",
  "variantKey",
  "voucherCode",
]);

function validateRedeemBody(
  raw: unknown,
  locationKey: string,
  buyerHash: string,
): FreeBarRedemptionRequest {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new OrderInputError("Provide a JSON reward redemption payload.");
  }
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some((field) => !ALLOWED_REDEEM_KEYS.has(field))) {
    throw new OrderInputError("Unsupported reward redemption fields.");
  }
  const validated = validateFreeBarRedemption({
    operationId: value["operationId"],
    variantKey: value["variantKey"],
    voucherCode: value["voucherCode"],
    locationKey,
    buyerHash,
  });
  return {
    operationId: validated.operationId,
    variantKey: validated.variantKey,
    voucherCode: validated.voucherCode,
    locationKey: validated.locationKey,
    buyerHash: validated.buyerHash!,
  };
}

export function createRewardRedeemHandler(
  dependencies: RewardRedeemHttpDependencies,
) {
  return async (request: Request): Promise<Response> => {
    try {
      const config = dependencies.getConfig();
      if (config.mode !== "stripe-test" && config.mode !== "stripe-live") {
        return jsonResponse(
          {
            error: {
              code: "REDEMPTION_DISABLED",
              message: "Reward pickup redemption is currently disabled.",
            },
          },
          503,
        );
      }
      if (
        new URL(request.url).origin !== config.siteOrigin ||
        request.headers.get("Origin") !== config.siteOrigin
      ) {
        return jsonResponse(
          {
            error: {
              code: "INVALID_ORIGIN",
              message: "Use the configured storefront origin.",
            },
          },
          403,
        );
      }
      if (!dependencies.allowAttempt()) {
        const limited = jsonResponse(
          {
            error: {
              code: "REDEMPTION_RATE_LIMITED",
              message: "Too many redemption attempts. Retry later.",
            },
          },
          429,
        );
        limited.headers.set("Retry-After", "60");
        return limited;
      }
      const contentType = request.headers.get("Content-Type") ?? "";
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
        return jsonResponse(
          {
            error: {
              code: "INVALID_BODY",
              message: "Use an application/json request.",
            },
          },
          415,
        );
      }
      const buyer = requireBuyerMutation(request, config.siteOrigin);
      const rawBody = await dependencies.readJsonBody(
        request,
        CHECKOUT_JSON_LIMIT,
      );
      const input = validateRedeemBody(rawBody, config.locationKey, buyer.hash);
      const result = await dependencies.redeemFreeBar(input);
      const response = jsonResponse({
        orderId: result.order.id,
        state: result.order.state,
        totalMinor: result.order.totalMinor,
        paymentChannel: result.order.paymentChannel ?? "reward_voucher",
        redirectUrl: "/checkout/return",
        replayed: result.replayed,
      });
      response.headers.set("X-Robots-Tag", "noindex, nofollow");
      response.headers.set("Referrer-Policy", "no-referrer");
      return response;
    } catch (error) {
      if (error instanceof PickupError) return pickupErrorResponse(error);
      if (error instanceof StoreClosedError) {
        return jsonResponse(
          {
            error: {
              code: "STORE_CLOSED",
              message: "Store purchases are currently closed.",
            },
          },
          403,
        );
      }
      if (error instanceof HttpInputError) {
        return jsonResponse(
          {
            error: {
              code: error.code,
              message: "The request body is invalid or too large.",
            },
          },
          error.status,
        );
      }
      if (error instanceof OrderInputError) {
        return jsonResponse(
          {
            error: {
              code: "INVALID_REDEMPTION",
              message: error.message,
            },
          },
          400,
        );
      }
      if (error instanceof OrderConflictError) {
        return jsonResponse(
          {
            error: {
              code: "REDEMPTION_CONFLICT",
              message:
                "This voucher is unavailable, expired, or ineligible for the selected item.",
            },
          },
          409,
        );
      }
      if (error instanceof ConfigurationError) {
        return jsonResponse(
          {
            error: {
              code: "REDEMPTION_UNAVAILABLE",
              message: "Reward redemption is temporarily unavailable.",
            },
          },
          503,
        );
      }
      return jsonResponse(
        {
          error: {
            code: "REDEMPTION_UNAVAILABLE",
            message: "Reward redemption is temporarily unavailable.",
          },
        },
        503,
      );
    }
  };
}

const handler = createRewardRedeemHandler({
  getConfig: readCheckoutConfig,
  readJsonBody,
  allowAttempt: createCheckoutAttemptLimiter(Date.now, 30, 60_000),
  async redeemFreeBar(input) {
    const { getAdminPool } = await import("../../../server/admin/pool.ts");
    return createFreeBarRedemptionOrder(getAdminPool(), input);
  },
});

export const POST: APIRoute = ({ request }) => handler(request);
