import type { APIRoute } from "astro";
import { readConfig } from "../../../server/config.ts";
import { getAdminPool } from "../../../server/admin/pool.ts";
import { HttpInputError, readJsonBody } from "../../../server/http-input.ts";
import { requireBuyerMutation } from "../../../server/pickup/access.ts";
import { PickupError } from "../../../server/pickup/rules.ts";
import {
  LoyaltyBoundaryError,
  claimFreeBarVoucher,
  type ClaimFreeBarVoucherResult,
} from "../../../server/growth/loyalty.ts";
import {
  MemberAuthError,
  requireMemberMutation,
  type MemberSession,
} from "../../../server/auth/member.ts";
import { createCheckoutAttemptLimiter } from "../checkout.ts";

const CLAIM_JSON_LIMIT = 1024;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface RewardsClaimDependencies {
  getOrigin(): string;
  allowAttempt(): boolean;
  readJsonBody(request: Request, maxBytes: number): Promise<unknown>;
  requireMember?(request: Request, siteOrigin: string): Promise<MemberSession>;
  claim(input: {
    buyerHash?: string | undefined;
    customerId?: string | undefined;
    operationId: string;
    siteOrigin: string;
  }): Promise<ClaimFreeBarVoucherResult>;
}

function claimJson(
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

function parseClaimOperationId(body: unknown): string {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new LoyaltyBoundaryError(
      400,
      "INVALID_REWARDS_INPUT",
      "A JSON object with operationId is required.",
    );
  }
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.some((k) => k !== "operationId")) {
    throw new LoyaltyBoundaryError(
      400,
      "INVALID_REWARDS_INPUT",
      "The voucher claim request contains unsupported fields.",
    );
  }
  const op = record["operationId"];
  if (typeof op !== "string" || !UUID_PATTERN.test(op)) {
    throw new LoyaltyBoundaryError(
      400,
      "INVALID_REWARDS_INPUT",
      "A valid UUID operationId is required to claim a Free Bar voucher.",
    );
  }
  return op.toLowerCase();
}

export function createRewardsClaimHandler(
  dependencies: RewardsClaimDependencies,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    try {
      const siteOrigin = dependencies.getOrigin();
      let member: MemberSession | null = null;
      let buyerHash: string | undefined;
      if (dependencies.requireMember && request.headers.has("X-Member-CSRF")) {
        member = await dependencies.requireMember(request, siteOrigin);
      } else {
        const buyer = requireBuyerMutation(request, siteOrigin);
        buyerHash = buyer.hash;
      }

      if (!dependencies.allowAttempt()) {
        return claimJson(
          {
            error: {
              code: "REWARDS_RATE_LIMITED",
              message: "Too many voucher claim requests. Retry in a minute.",
            },
          },
          429,
          { "Retry-After": "60" },
        );
      }

      if (new URL(request.url).search) {
        return claimJson(
          {
            error: {
              code: "INVALID_REWARDS_INPUT",
              message: "This rewards endpoint does not accept query fields.",
            },
          },
          400,
        );
      }

      const rawBody = await dependencies.readJsonBody(
        request,
        CLAIM_JSON_LIMIT,
      );
      const operationId = parseClaimOperationId(rawBody);
      const result = await dependencies.claim({
        ...(member ? { customerId: member.customerId } : { buyerHash }),
        operationId,
        siteOrigin,
      });

      return claimJson(
        {
          voucher: result.voucher,
          pointsSpent: result.pointsSpent,
          pointsBalance: result.pointsBalance,
          progress: result.progress,
          entryId: result.entryId,
          replayed: result.replayed,
        },
        result.replayed ? 200 : 201,
      );
    } catch (error) {
      if (error instanceof HttpInputError) {
        return claimJson(
          { error: { code: error.code, message: error.message } },
          error.status,
        );
      }
      if (error instanceof PickupError || error instanceof MemberAuthError) {
        return claimJson(
          { error: { code: error.code, message: error.message } },
          error.status,
        );
      }
      if (error instanceof LoyaltyBoundaryError) {
        return claimJson(
          {
            error: {
              code: error.code,
              message: error.message,
              ...(error.details ? { details: error.details } : {}),
            },
          },
          error.status,
        );
      }
      return claimJson(
        {
          error: {
            code: "REWARDS_UNAVAILABLE",
            message:
              "Free Bar voucher claims are temporarily unavailable. Please try again shortly.",
          },
        },
        503,
      );
    }
  };
}

const handler = createRewardsClaimHandler({
  getOrigin: () => readConfig().siteOrigin,
  allowAttempt: createCheckoutAttemptLimiter(Date.now, 30),
  readJsonBody,
  requireMember: (request, siteOrigin) =>
    requireMemberMutation(getAdminPool(), request, siteOrigin),
  claim: (input) => claimFreeBarVoucher(getAdminPool(), input),
});

export const POST: APIRoute = ({ request }) => handler(request);
