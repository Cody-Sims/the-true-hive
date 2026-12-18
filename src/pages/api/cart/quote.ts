import type { APIRoute } from "astro";
import {
  PromotionInputError,
  type CartQuoteResult,
} from "../../../domain/promotions.ts";
import {
  ConfigurationError,
  readConfig,
  type SiteConfig,
} from "../../../server/config.ts";
import { jsonResponse } from "../../../server/http.ts";
import { HttpInputError, readJsonBody } from "../../../server/http-input.ts";
import { isRecordKey } from "../../../server/inventory/rules.ts";
import { readBuyerAccess } from "../../../server/pickup/access.ts";
import {
  quoteCartFromDatabase,
  readVerifiedReferralCookie,
  type CartQuoteRequest,
} from "../../../server/commerce/promotions.ts";
import { readVerifiedReferralCode } from "../../../server/growth/referrals.ts";
import {
  OrderConflictError,
  OrderInputError,
  optionalPromoCode,
  optionalVoucherCode,
} from "../../../server/commerce/rules.ts";
import { CHECKOUT_JSON_LIMIT } from "../../../server/commerce/stripe.ts";
import { createCheckoutAttemptLimiter } from "../checkout.ts";

export interface CartQuoteHttpDependencies {
  getConfig(): Pick<SiteConfig, "siteOrigin" | "catalogSource">;
  readJsonBody(request: Request, maxBytes: number): Promise<unknown>;
  allowAttempt(): boolean;
  readReferralCode?(request: Request): string | null;
  quoteCart(input: CartQuoteRequest): Promise<CartQuoteResult>;
}

const ALLOWED_QUOTE_KEYS = new Set([
  "lines",
  "code",
  "promoCode",
  "voucherCode",
]);

function validateQuoteBody(input: unknown): {
  lines: { variantKey: string; quantity: number }[];
  code?: string;
  voucherCode?: string;
} {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new OrderInputError("Provide a JSON cart quote payload.");
  }
  const value = input as Record<string, unknown>;
  if (Object.keys(value).some((field) => !ALLOWED_QUOTE_KEYS.has(field))) {
    throw new OrderInputError("Unsupported cart quote fields.");
  }
  const rawLines = value["lines"];
  if (!Array.isArray(rawLines) || rawLines.length > 20) {
    throw new OrderInputError("Provide 0 to 20 distinct cart lines.");
  }
  const seen = new Set<string>();
  const lines = rawLines.map((entry: unknown) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new OrderInputError("Each cart line must be an object.");
    }
    const line = entry as Record<string, unknown>;
    if (
      Object.keys(line).some(
        (field) => field !== "variantKey" && field !== "quantity",
      ) ||
      !isRecordKey(line["variantKey"]) ||
      typeof line["quantity"] !== "number" ||
      !Number.isInteger(line["quantity"]) ||
      line["quantity"] < 1 ||
      line["quantity"] > 100 ||
      seen.has(line["variantKey"])
    ) {
      throw new OrderInputError(
        "Each cart line requires a unique variantKey and whole quantity 1–100.",
      );
    }
    seen.add(line["variantKey"]);
    return {
      variantKey: line["variantKey"],
      quantity: line["quantity"],
    };
  });
  const rawEntered = value["code"] ?? value["promoCode"];
  const code =
    typeof rawEntered === "string" && rawEntered.trim().length > 32
      ? optionalVoucherCode(rawEntered)
      : optionalPromoCode(rawEntered);
  const voucherCode = optionalVoucherCode(value["voucherCode"]);
  return {
    lines,
    ...(code !== undefined ? { code } : {}),
    ...(voucherCode !== undefined ? { voucherCode } : {}),
  };
}

export function createCartQuoteHandler(
  dependencies: CartQuoteHttpDependencies,
) {
  return async (request: Request): Promise<Response> => {
    try {
      const config = dependencies.getConfig();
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
              code: "QUOTE_RATE_LIMITED",
              message: "Too many quote requests. Retry shortly.",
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
      if (config.catalogSource !== "database") {
        return jsonResponse(
          {
            error: {
              code: "QUOTE_UNAVAILABLE",
              message: "Cart quoting requires database catalog mode.",
            },
          },
          503,
        );
      }
      const body = validateQuoteBody(
        await dependencies.readJsonBody(request, CHECKOUT_JSON_LIMIT),
      );
      const referralCode = dependencies.readReferralCode
        ? dependencies.readReferralCode(request)
        : (readVerifiedReferralCode(request, config.siteOrigin) ??
          readVerifiedReferralCookie(request));
      let buyerHash: string | null = null;
      try {
        buyerHash = readBuyerAccess(request, config.siteOrigin)?.hash ?? null;
      } catch {
        buyerHash = null;
      }
      const quote = await dependencies.quoteCart({
        lines: body.lines,
        ...(body.code !== undefined ? { code: body.code } : {}),
        ...(body.voucherCode !== undefined
          ? { voucherCode: body.voucherCode }
          : {}),
        ...(referralCode ? { referralCode } : {}),
        ...(buyerHash ? { buyerHash } : {}),
      });
      const safeQuote =
        quote.appliedKind === "voucher"
          ? { ...quote, appliedKey: "voucher" }
          : quote;
      return jsonResponse(safeQuote);
    } catch (error) {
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
      if (
        error instanceof OrderInputError ||
        error instanceof PromotionInputError
      ) {
        return jsonResponse(
          {
            error: {
              code: "INVALID_QUOTE",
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
              code: "QUOTE_CONFLICT",
              message: "One or more cart items are unavailable for quoting.",
            },
          },
          409,
        );
      }
      if (error instanceof ConfigurationError) {
        return jsonResponse(
          {
            error: {
              code: "QUOTE_UNAVAILABLE",
              message: "Cart quoting is temporarily unavailable.",
            },
          },
          503,
        );
      }
      return jsonResponse(
        {
          error: {
            code: "QUOTE_UNAVAILABLE",
            message: "Cart quoting is temporarily unavailable.",
          },
        },
        503,
      );
    }
  };
}

const handler = createCartQuoteHandler({
  getConfig: readConfig,
  readJsonBody,
  allowAttempt: createCheckoutAttemptLimiter(Date.now, 120, 60_000),
  async quoteCart(input) {
    const { getAdminPool } = await import("../../../server/admin/pool.ts");
    return quoteCartFromDatabase(getAdminPool(), input);
  },
});

export const POST: APIRoute = ({ request }) => handler(request);
