import type { APIRoute } from "astro";
import { readConfig } from "../../server/config.ts";
import { HttpInputError } from "../../server/http-input.ts";
import { SamplingInputError } from "../../domain/sampling.ts";
import {
  FeedbackBoundaryError,
  validateFeedbackPayload,
  type SubmitSampleFeedbackResult,
} from "../../server/growth/sampling.ts";

export const FEEDBACK_JSON_LIMIT = 8192;

export interface FeedbackHttpDependencies {
  getOrigin(): string;
  allowAttempt(): boolean;
  readJsonBody(request: Request, maxBytes: number): Promise<unknown>;
  submit(
    input: unknown,
    siteOrigin: string,
  ): Promise<SubmitSampleFeedbackResult>;
}

function feedbackJson(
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

export function createFeedbackAttemptLimiter(
  now: () => number = Date.now,
  maximum = 30,
  windowMs = 60_000,
): () => boolean {
  if (
    !Number.isInteger(maximum) ||
    maximum < 1 ||
    maximum > 10000 ||
    !Number.isInteger(windowMs) ||
    windowMs < 100 ||
    windowMs > 3600000
  ) {
    throw new Error("Invalid feedback attempt budget.");
  }
  let start = now();
  let count = 0;
  // Fixed process-wide budget intentionally does not trust proxy/IP headers.
  return () => {
    const current = now();
    if (current < start) return false;
    if (current - start >= windowMs) {
      start = current;
      count = 0;
    }
    if (count >= maximum) return false;
    count++;
    return true;
  };
}

export function createFeedbackHandler(
  dependencies: FeedbackHttpDependencies,
): (request: Request) => Promise<Response> {
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method !== "POST") {
        return feedbackJson(
          {
            error: {
              code: "METHOD_NOT_ALLOWED",
              message: "Use POST to submit soap feedback.",
            },
          },
          405,
        );
      }
      const siteOrigin = dependencies.getOrigin();
      if (
        new URL(request.url).origin !== siteOrigin ||
        request.headers.get("Origin") !== siteOrigin
      ) {
        return feedbackJson(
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
        return feedbackJson(
          {
            error: {
              code: "FEEDBACK_RATE_LIMITED",
              message:
                "Too many feedback submissions right now. Please try again in a minute.",
            },
          },
          429,
          { "Retry-After": "60" },
        );
      }
      const contentType = request.headers.get("Content-Type") ?? "";
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(contentType)) {
        return feedbackJson(
          {
            error: {
              code: "INVALID_CONTENT_TYPE",
              message: "Use an application/json request.",
            },
          },
          415,
        );
      }

      const rawBody = await dependencies.readJsonBody(
        request,
        FEEDBACK_JSON_LIMIT,
      );
      const validated = validateFeedbackPayload(rawBody);
      const result = await dependencies.submit(validated, siteOrigin);

      return feedbackJson(
        {
          feedbackId: result.feedbackId,
          bonusPointsAwarded: result.bonusPointsAwarded,
          pointsBalance: result.pointsBalance,
          referralCode: result.referralCode,
          referralUrl: result.referralUrl,
        },
        201,
      );
    } catch (error) {
      if (error instanceof HttpInputError) {
        return feedbackJson(
          { error: { code: error.code, message: error.message } },
          error.status,
        );
      }
      if (error instanceof SamplingInputError) {
        return feedbackJson(
          { error: { code: error.code, message: error.message } },
          400,
        );
      }
      if (error instanceof FeedbackBoundaryError) {
        return feedbackJson(
          { error: { code: error.code, message: error.message } },
          error.status,
        );
      }
      return feedbackJson(
        {
          error: {
            code: "FEEDBACK_UNAVAILABLE",
            message:
              "Soap feedback is temporarily unavailable. Please try again shortly.",
          },
        },
        503,
      );
    }
  };
}

const handler = createFeedbackHandler({
  getOrigin: () => readConfig().siteOrigin,
  allowAttempt: createFeedbackAttemptLimiter(),
  async readJsonBody(request, maxBytes) {
    const { readJsonBody } = await import("../../server/http-input.ts");
    return readJsonBody(request, maxBytes);
  },
  async submit(input, siteOrigin) {
    const [{ getAdminPool }, { submitSampleFeedback }] = await Promise.all([
      import("../../server/admin/pool.ts"),
      import("../../server/growth/sampling.ts"),
    ]);
    return submitSampleFeedback(getAdminPool(), input, siteOrigin);
  },
});

export const POST: APIRoute = ({ request }) => handler(request);
