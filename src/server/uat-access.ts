import { createHmac, timingSafeEqual } from "node:crypto";
import { HttpInputError, readRawBody } from "./http-input.ts";

export const uatOrigin = "https://uat.thetruehive.com";
const accessPath = "/uat-access";
const cookieName = "__Host-hive-uat";
const sessionSeconds = 8 * 60 * 60;
const hexCode = /^[a-f0-9]{64}$/;

export function requiresUatAccess(
  environment: NodeJS.ProcessEnv = process.env,
) {
  return (
    environment["HIVE_HOSTING_ENV"] === "uat" ||
    environment["SITE_URL"] === uatOrigin
  );
}

export function readUatAccessCode(
  environment: NodeJS.ProcessEnv = process.env,
) {
  const code = environment["UAT_TESTER_GATE"];
  return code && hexCode.test(code) ? Buffer.from(code, "hex") : null;
}

function sessionMac(expires: string, key: Buffer) {
  return createHmac("sha256", key)
    .update(`true-hive:uat-access:v1:${expires}`)
    .digest();
}

function authorized(request: Request, key: Buffer, now: number) {
  const cookie = request.headers.get("cookie");
  if (!cookie || cookie.length > 32768) return false;
  const matching = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${cookieName}=`));
  if (matching.length !== 1) return false;
  const match = /^(\d{10})\.([a-f0-9]{64})$/.exec(
    matching[0]!.slice(cookieName.length + 1),
  );
  if (!match) return false;
  const [, expires, mac] = match;
  const expiry = Number(expires);
  return (
    expiry > now &&
    expiry <= now + sessionSeconds &&
    timingSafeEqual(Buffer.from(mac!, "hex"), sessionMac(expires!, key))
  );
}

function signInPage(method: string, rejected = false) {
  return new Response(
    method === "HEAD"
      ? null
      : `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>The True Hive UAT sign-in</title></head>
<body><main><h1>UAT sign-in</h1>
<section aria-labelledby="admin-title">
<h2 id="admin-title">Administrators</h2>
<p><a href="/inventory/login">Sign in as an administrator</a> using your UAT Google account and authenticator. No tester code is needed.</p>
</section>
<section aria-labelledby="tester-title">
<h2 id="tester-title">Storefront testers</h2>
<p>Enter the access code from your UAT operator. This does not grant inventory access.</p>
${rejected ? '<p role="alert">That access code was not accepted.</p>' : ""}
<form method="post" action="${accessPath}">
<label for="code">Tester access code</label>
<input id="code" name="code" type="password" maxlength="64" autocomplete="current-password" required>
<button type="submit">Sign in</button>
</form></section></main></body></html>`,
    {
      status: 401,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "same-origin",
      },
    },
  );
}

export async function gateUatRequest(
  request: Request,
  environment: NodeJS.ProcessEnv = process.env,
  now = Math.floor(Date.now() / 1000),
  hasAdminSession?: () => Promise<boolean>,
): Promise<Response | null> {
  if (!requiresUatAccess(environment)) return null;
  const url = new URL(request.url);
  const safeRead = request.method === "GET" || request.method === "HEAD";
  if (safeRead && url.pathname === "/api/health/live") return null;
  if (url.origin !== uatOrigin || request.headers.get("host") !== url.host)
    return new Response(null, { status: 404 });
  if (safeRead && url.pathname === "/robots.txt") return null;
  if (safeRead && url.pathname === "/sitemap.xml")
    return new Response(null, { status: 404 });
  if (
    request.method === "POST" &&
    url.pathname === "/api/webhooks/stripe" &&
    environment["CHECKOUT_MODE"] === "stripe-test"
  )
    return null;

  const key = readUatAccessCode(environment);
  if (!key) return new Response(null, { status: 503 });
  if (
    (safeRead && url.pathname === "/inventory/login") ||
    (request.method === "POST" &&
      ["/api/admin/session", "/api/admin/enrollment"].includes(url.pathname))
  )
    return null;

  if (url.pathname === accessPath && request.method === "POST") {
    if (request.headers.get("origin") !== uatOrigin)
      return new Response(null, { status: 403 });
    const type = request.headers.get("content-type")?.split(";", 1)[0]?.trim();
    if (type !== "application/x-www-form-urlencoded")
      return new Response(null, { status: 415 });
    try {
      const entries = [
        ...new URLSearchParams((await readRawBody(request, 256)).toString()),
      ];
      const [name, code] = entries[0] ?? [];
      if (
        entries.length !== 1 ||
        name !== "code" ||
        !code ||
        !hexCode.test(code) ||
        !timingSafeEqual(Buffer.from(code, "hex"), key)
      )
        return signInPage(request.method, true);
      const expires = String(now + sessionSeconds);
      const token = `${expires}.${sessionMac(expires, key).toString("hex")}`;
      return new Response(null, {
        status: 303,
        headers: {
          Location: "/",
          "Set-Cookie": `${cookieName}=${token}; Path=/; Max-Age=${sessionSeconds}; HttpOnly; Secure; SameSite=Lax`,
        },
      });
    } catch (error) {
      if (!(error instanceof HttpInputError)) throw error;
      return new Response(null, { status: error.status });
    }
  }
  if (authorized(request, key, now) || (await hasAdminSession?.())) {
    if (safeRead && url.pathname === accessPath)
      return new Response(null, { status: 303, headers: { Location: "/" } });
    return null;
  }
  if (
    safeRead &&
    !url.pathname.startsWith("/api/") &&
    !url.pathname.startsWith("/media/")
  ) {
    if (url.pathname === accessPath) return signInPage(request.method);
    return new Response(null, {
      status: 303,
      headers: { Location: accessPath },
    });
  }
  return new Response(null, { status: 401 });
}
