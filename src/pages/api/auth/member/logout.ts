import type { APIRoute } from "astro";
import { readConfig } from "../../../../server/config.ts";
import { getAdminPool } from "../../../../server/admin/pool.ts";
import {
  MemberAuthError,
  logoutMemberSession,
} from "../../../../server/auth/member.ts";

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
    const { cookieHeader } = await logoutMemberSession(
      getAdminPool(),
      request,
      siteOrigin,
    );
    return json({ signedOut: true }, 200, { "Set-Cookie": cookieHeader });
  } catch (error) {
    if (error instanceof MemberAuthError) {
      return json(
        { error: { code: error.code, message: error.message } },
        error.status,
      );
    }
    return json(
      {
        error: {
          code: "AUTH_UNAVAILABLE",
          message: "Sign-out is temporarily unavailable.",
        },
      },
      503,
    );
  }
};
