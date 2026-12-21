import type { APIRoute } from "astro";
import {
  ReferralInputError,
  validateReferralCode,
} from "../../domain/referrals.ts";
import { readConfig } from "../../server/config.ts";
import {
  createReferralCookie,
  lookupActiveReferralCode,
} from "../../server/growth/referrals.ts";

export interface ReferralRedirectDependencies {
  getOrigin(): string;
  lookupActiveCode(code: string): Promise<string | null>;
  createCookie(code: string, siteOrigin: string): string;
}

function neutralRedirect(): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: "/goods",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function createReferralRedirectHandler(
  dependencies: ReferralRedirectDependencies,
): (rawCode: string | undefined) => Promise<Response> {
  return async (rawCode: string | undefined): Promise<Response> => {
    let candidateCode: string;
    try {
      candidateCode = validateReferralCode(rawCode);
    } catch (error) {
      if (error instanceof ReferralInputError) return neutralRedirect();
      return neutralRedirect();
    }

    let activeCode: string | null = null;
    try {
      activeCode = await dependencies.lookupActiveCode(candidateCode);
    } catch {
      return neutralRedirect();
    }

    if (!activeCode) {
      return neutralRedirect();
    }

    let setCookie: string;
    try {
      setCookie = dependencies.createCookie(
        activeCode,
        dependencies.getOrigin(),
      );
    } catch {
      return neutralRedirect();
    }

    return new Response(null, {
      status: 302,
      headers: {
        Location: "/goods?view=in-stock&ref=applied",
        "Set-Cookie": setCookie,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
        "X-Content-Type-Options": "nosniff",
      },
    });
  };
}

const handler = createReferralRedirectHandler({
  getOrigin: () => readConfig().siteOrigin,
  async lookupActiveCode(code) {
    const { getAdminPool } = await import("../../server/admin/pool.ts");
    return lookupActiveReferralCode(getAdminPool(), code);
  },
  createCookie: (code, siteOrigin) => createReferralCookie(code, siteOrigin),
});

export const GET: APIRoute = ({ params }) => handler(params["code"]);
