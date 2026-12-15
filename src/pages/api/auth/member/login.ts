import type { APIRoute } from "astro";
import { readConfig } from "../../../../server/config.ts";
import { getAdminPool } from "../../../../server/admin/pool.ts";
import { HttpInputError, readJsonBody } from "../../../../server/http-input.ts";
import {
  MemberAuthError,
  assertSameOriginPost,
  loginMemberWithFirebaseIdentity,
  verifyMemberFirebaseIdToken,
} from "../../../../server/auth/member.ts";
import { createCheckoutAttemptLimiter } from "../../checkout.ts";

const allowLoginAttempt = createCheckoutAttemptLimiter(Date.now, 20);

function json(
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

export const POST: APIRoute = async ({ request }) => {
  try {
    const { siteOrigin } = readConfig();
    assertSameOriginPost(request, siteOrigin);
    if (!allowLoginAttempt()) {
      return json(
        {
          error: {
            code: "RATE_LIMITED",
            message: "Too many sign-in attempts. Please wait a minute.",
          },
        },
        429,
        { "Retry-After": "60" },
      );
    }

    const body = await readJsonBody(request, 20480);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new MemberAuthError(
        400,
        "INVALID_BODY",
        "A JSON object with idToken is required.",
      );
    }
    const raw = body as Record<string, unknown>;
    const idToken = typeof raw["idToken"] === "string" ? raw["idToken"] : "";
    const displayName =
      typeof raw["displayName"] === "string" ? raw["displayName"] : null;

    const verified = await verifyMemberFirebaseIdToken(idToken, displayName);
    const result = await loginMemberWithFirebaseIdentity(
      getAdminPool(),
      verified,
      { siteOrigin },
    );

    return json(
      {
        signedIn: true,
        role: result.member.role,
        displayFirstName: result.member.displayFirstName,
        referralCode: result.member.referralCode,
        referralUrl: `${siteOrigin}/r/${result.member.referralCode}`,
        signupBonusAwarded: result.signupBonusAwarded,
        pointsBalance: result.pointsBalance,
        csrfToken: result.member.csrfToken,
      },
      200,
      { "Set-Cookie": result.cookieHeader },
    );
  } catch (error) {
    if (error instanceof MemberAuthError) {
      return json(
        { error: { code: error.code, message: error.message } },
        error.status,
      );
    }
    if (error instanceof HttpInputError) {
      return json(
        { error: { code: error.code, message: error.message } },
        error.status,
      );
    }
    return json(
      {
        error: {
          code: "AUTH_UNAVAILABLE",
          message: "Customer account sign-in is temporarily unavailable.",
        },
      },
      503,
    );
  }
};
