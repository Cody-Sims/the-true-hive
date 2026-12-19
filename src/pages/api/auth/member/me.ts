import type { APIRoute } from "astro";
import { readConfig } from "../../../../server/config.ts";
import { getAdminPool } from "../../../../server/admin/pool.ts";
import { readMemberSession } from "../../../../server/auth/member.ts";

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      "Referrer-Policy": "no-referrer",
    },
  });
}

export const GET: APIRoute = async ({ request }) => {
  try {
    const { siteOrigin } = readConfig();
    const member = await readMemberSession(getAdminPool(), request, siteOrigin);
    if (!member) {
      return json({ signedIn: false, role: "guest" });
    }
    return json({
      signedIn: true,
      role: member.role,
      displayFirstName: member.displayFirstName,
      referralCode: member.referralCode,
      referralUrl: `${siteOrigin}/r/${member.referralCode}`,
      csrfToken: member.csrfToken,
    });
  } catch {
    return json({ signedIn: false, role: "guest" });
  }
};
