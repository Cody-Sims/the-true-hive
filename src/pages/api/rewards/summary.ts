import type { APIRoute } from "astro";
import { readConfig } from "../../../server/config.ts";
import { getAdminPool } from "../../../server/admin/pool.ts";
import { readBuyerAccess } from "../../../server/pickup/access.ts";
import { PickupError } from "../../../server/pickup/rules.ts";
import {
  LoyaltyBoundaryError,
  getBuyerRewardsSummary,
  type BuyerRewardsSummary,
} from "../../../server/growth/loyalty.ts";
import { createCheckoutAttemptLimiter } from "../checkout.ts";

export interface RewardsSummaryDependencies {
  getOrigin(): string;
  allowAttempt(): boolean;
  getSummary(
    buyerHash: string,
    siteOrigin: string,
  ): Promise<BuyerRewardsSummary>;
}

function rewardsJson(
  value: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
      ...extraHeaders,
    },
  });
}

export function createRewardsSummaryHandler(
  dependencies: RewardsSummaryDependencies,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method !== "GET") {
        return rewardsJson(
          {
            error: {
              code: "INVALID_METHOD",
              message: "Use GET to view your Hive Rewards summary.",
            },
          },
          405,
        );
      }

      const siteOrigin = dependencies.getOrigin();
      const buyer = readBuyerAccess(request, siteOrigin);
      if (!buyer) {
        return rewardsJson(
          {
            error: {
              code: "BUYER_ACCESS_REQUIRED",
              message:
                "Use the same browser that started checkout to view your Hive Rewards.",
            },
          },
          401,
        );
      }

      if (!dependencies.allowAttempt()) {
        return rewardsJson(
          {
            error: {
              code: "REWARDS_RATE_LIMITED",
              message: "Too many rewards requests. Retry in a minute.",
            },
          },
          429,
          { "Retry-After": "60" },
        );
      }

      if (new URL(request.url).search) {
        return rewardsJson(
          {
            error: {
              code: "INVALID_REWARDS_INPUT",
              message: "This rewards endpoint does not accept query fields.",
            },
          },
          400,
        );
      }

      const summary = await dependencies.getSummary(buyer.hash, siteOrigin);
      return rewardsJson({
        enrolled: summary.enrolled,
        loyaltyEnabled: summary.loyaltyEnabled,
        pointsBalance: summary.pointsBalance,
        policy: summary.policy,
        freeBarMaxValueMinor: summary.freeBarMaxValueMinor,
        progress: summary.progress,
        referralCode: summary.referralCode,
        referralUrl: summary.referralUrl,
        activeVouchers: summary.activeVouchers,
        recentLedger: summary.recentLedger,
        csrfToken: buyer.csrfToken,
      });
    } catch (error) {
      if (
        error instanceof PickupError ||
        error instanceof LoyaltyBoundaryError
      ) {
        return rewardsJson(
          {
            error: {
              code: error.code,
              message: error.message,
            },
          },
          error.status,
        );
      }
      return rewardsJson(
        {
          error: {
            code: "REWARDS_UNAVAILABLE",
            message:
              "Hive Rewards are temporarily unavailable. Please try again shortly.",
          },
        },
        503,
      );
    }
  };
}

const handler = createRewardsSummaryHandler({
  getOrigin: () => readConfig().siteOrigin,
  allowAttempt: createCheckoutAttemptLimiter(Date.now, 120),
  getSummary: (buyerHash, siteOrigin) =>
    getBuyerRewardsSummary(getAdminPool(), buyerHash, { siteOrigin }),
});

export const GET: APIRoute = ({ request }) => handler(request);
