import {
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { PickupError } from "./rules.ts";

export interface BuyerAccess {
  hash: string;
  csrfToken: string;
}

function originConfig(siteOrigin: string) {
  const url = new URL(siteOrigin);
  const secure = url.protocol === "https:";
  if (
    url.origin !== siteOrigin ||
    (!secure &&
      !(
        url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
      ))
  )
    throw new PickupError(
      503,
      "PICKUP_UNAVAILABLE",
      "The storefront origin is unavailable.",
    );
  return {
    origin: url.origin,
    host: url.host,
    secure,
    cookieName: `${secure ? "__Host-" : "dev-"}hive-buyer`,
  };
}

function checkOrigin(request: Request, siteOrigin: string, mutation: boolean) {
  const config = originConfig(siteOrigin);
  if (
    new URL(request.url).origin !== config.origin ||
    (request.headers.has("Host") &&
      request.headers.get("Host")?.toLowerCase() !== config.host) ||
    (mutation && request.headers.get("Origin") !== config.origin) ||
    (request.headers.has("Origin") &&
      request.headers.get("Origin") !== config.origin) ||
    (mutation &&
      request.headers.has("Sec-Fetch-Site") &&
      request.headers.get("Sec-Fetch-Site") !== "same-origin")
  )
    throw new PickupError(
      403,
      "INVALID_ORIGIN",
      "Use the configured storefront origin.",
    );
  if (mutation && request.method !== "POST")
    throw new PickupError(405, "INVALID_METHOD", "Use a pickup POST request.");
  if (
    mutation &&
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(
      request.headers.get("Content-Type") ?? "",
    )
  )
    throw new PickupError(
      415,
      "INVALID_BODY",
      "Use an application/json request.",
    );
  return config;
}

function readNonce(request: Request, name: string) {
  const header = request.headers.get("Cookie") ?? "";
  if (header.length > 8192)
    throw new PickupError(
      401,
      "PICKUP_ACCESS_REQUIRED",
      "Buyer access is unavailable.",
    );
  const matches = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  if (matches.length > 1)
    throw new PickupError(
      401,
      "PICKUP_ACCESS_REQUIRED",
      "Buyer access is ambiguous.",
    );
  if (!matches.length) return null;
  const value = matches[0]!.slice(name.length + 1);
  if (!/^[A-Za-z0-9_-]{43}$/.test(value))
    throw new PickupError(
      401,
      "PICKUP_ACCESS_REQUIRED",
      "Buyer access is unavailable.",
    );
  return value;
}

function access(nonce: string): BuyerAccess {
  return {
    hash: createHash("sha256")
      .update(`true-hive:buyer:v1:${nonce}`)
      .digest("hex"),
    csrfToken: createHmac("sha256", nonce)
      .update("true-hive:pickup-csrf:v1")
      .digest("base64url"),
  };
}

export function prepareBuyerAccess(
  request: Request,
  siteOrigin: string,
  mint: () => string = () => randomBytes(32).toString("base64url"),
): BuyerAccess & { cookie: string } {
  const config = checkOrigin(request, siteOrigin, true);
  const nonce = readNonce(request, config.cookieName) ?? mint();
  if (!/^[A-Za-z0-9_-]{43}$/.test(nonce))
    throw new PickupError(
      503,
      "PICKUP_UNAVAILABLE",
      "Buyer access could not be established.",
    );
  return {
    ...access(nonce),
    cookie: `${config.cookieName}=${nonce}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${config.secure ? "; Secure" : ""}`,
  };
}

export function readBuyerAccess(
  request: Request,
  siteOrigin: string,
): BuyerAccess | null {
  const config = checkOrigin(request, siteOrigin, false);
  const nonce = readNonce(request, config.cookieName);
  return nonce ? access(nonce) : null;
}

export function requireBuyerMutation(
  request: Request,
  siteOrigin: string,
): BuyerAccess {
  checkOrigin(request, siteOrigin, true);
  const buyer = readBuyerAccess(request, siteOrigin);
  if (!buyer)
    throw new PickupError(
      428,
      "PICKUP_ACCESS_REQUIRED",
      "Establish same-browser checkout access first.",
    );
  const token = request.headers.get("X-Pickup-CSRF") ?? "";
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(token) ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(buyer.csrfToken))
  )
    throw new PickupError(
      403,
      "INVALID_PICKUP_CSRF",
      "Refresh the authorized pickup page before retrying.",
    );
  return buyer;
}

export function assertPickupOrigin(
  request: Request,
  siteOrigin: string,
  mutation: boolean,
) {
  return checkOrigin(request, siteOrigin, mutation);
}

/** Compares two strings in constant time over fixed-length digests, never short-circuiting on length. */
export function safeEqual(left: string, right: string): boolean {
  const digest = (value: string) =>
    createHash("sha256")
      .update("true-hive:pickup-compare:v1")
      .update(value)
      .digest();
  return timingSafeEqual(digest(left), digest(right));
}

/*
 * Order-scoped credentials. CSRF tokens (X-Pickup-CSRF) are derived per credential type and
 * domain-separated, so a token for one credential type never validates for another:
 *   buyer  : HMAC-SHA256(nonce, "true-hive:pickup-csrf:v1")                      (above)
 *   lookup : HMAC-SHA256(csrfKey, "true-hive:pickup-csrf:lookup:v1\0" + cookie)  csrfKey = HKDF(secret, "...:lookup-csrf:v1")
 *   member : HMAC-SHA256(memberCsrf, "true-hive:pickup-csrf:member:v1\0" + customerId)  memberCsrf = the member-session CSRF
 * The lookup grant is stateless: "v1.<order uuid>.<expiry epoch seconds>.<HMAC-SHA256 signature>" with
 * a signing key = HKDF-SHA256(ADMIN_CSRF_SECRET, info "true-hive:pickup-lookup:grant:v1").
 */
export const LOOKUP_GRANT_TTL_SECONDS = 3600;
const GRANT_PATTERN =
  /^v1\.([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.(\d{10})\.([A-Za-z0-9_-]{43})$/;

export interface LookupAccess {
  orderKey: string;
  csrfToken: string;
  expiresAt: number;
}

function unavailable(): never {
  throw new PickupError(
    503,
    "PICKUP_UNAVAILABLE",
    "Order lookup is temporarily unavailable.",
  );
}

/** Reuses ADMIN_CSRF_SECRET with the admin configuration's strength rules; fails closed when absent or weak. */
export function readPickupSecret(
  environment: NodeJS.ProcessEnv = process.env,
): Buffer {
  const value = environment["ADMIN_CSRF_SECRET"];
  if (
    !value ||
    value.length > 1024 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value) ||
    new Set(value).size < 12
  )
    return unavailable();
  const secret = Buffer.from(value, "base64");
  if (secret.byteLength < 32 || secret.toString("base64") !== value)
    return unavailable();
  return secret;
}

function subkey(secret: Buffer, purpose: string): Buffer {
  if (!Buffer.isBuffer(secret) || secret.byteLength < 32) return unavailable();
  return Buffer.from(
    hkdfSync(
      "sha256",
      secret,
      Buffer.alloc(0),
      `true-hive:pickup-lookup:${purpose}:v1`,
      32,
    ),
  );
}

function grantSignature(secret: Buffer, payload: string) {
  return createHmac("sha256", subkey(secret, "grant"))
    .update(payload)
    .digest("base64url");
}

export function lookupCsrfToken(secret: Buffer, cookieValue: string): string {
  return createHmac("sha256", subkey(secret, "csrf"))
    .update(`true-hive:pickup-csrf:lookup:v1\0${cookieValue}`)
    .digest("base64url");
}

export function memberPickupCsrfToken(
  memberCsrfToken: string,
  customerId: string,
): string {
  return createHmac("sha256", memberCsrfToken)
    .update(`true-hive:pickup-csrf:member:v1\0${customerId}`)
    .digest("base64url");
}

export function lookupCookieName(siteOrigin: string) {
  return originConfig(siteOrigin).cookieName.replace(
    "hive-buyer",
    "hive-lookup",
  );
}

function serializeLookupCookie(
  siteOrigin: string,
  value: string,
  maxAge: number,
) {
  const config = originConfig(siteOrigin);
  return `${lookupCookieName(siteOrigin)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${config.secure ? "; Secure" : ""}`;
}

export function clearLookupCookie(siteOrigin: string) {
  return serializeLookupCookie(siteOrigin, "", 0);
}

export function issueLookupGrant(
  secret: Buffer,
  siteOrigin: string,
  orderKey: string,
  now = Date.now(),
): { cookie: string; csrfToken: string } {
  if (!GRANT_PATTERN.test(`v1.${orderKey}.0000000000.${"A".repeat(43)}`))
    return unavailable();
  const expires = Math.floor(now / 1000) + LOOKUP_GRANT_TTL_SECONDS;
  const payload = `v1.${orderKey.toLowerCase()}.${expires}`;
  const value = `${payload}.${grantSignature(secret, payload)}`;
  return {
    cookie: serializeLookupCookie(siteOrigin, value, LOOKUP_GRANT_TTL_SECONDS),
    csrfToken: lookupCsrfToken(secret, value),
  };
}

/** Returns null for a missing, malformed, tampered, expired or ambiguous grant; never throws on bad input. */
export function readLookupAccess(
  request: Request,
  siteOrigin: string,
  secret: Buffer,
  now = Date.now(),
): LookupAccess | null {
  const name = lookupCookieName(siteOrigin);
  const header = request.headers.get("Cookie") ?? "";
  if (header.length > 8192 || !header.includes(`${name}=`)) return null;
  const matches = header
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`));
  if (matches.length !== 1) return null;
  const value = matches[0]!.slice(name.length + 1);
  const parts = GRANT_PATTERN.exec(value);
  if (!parts) return null;
  const [, orderKey, expires, signature] = parts as unknown as [
    string,
    string,
    string,
    string,
  ];
  const expected = grantSignature(secret, `v1.${orderKey}.${expires}`);
  const seconds = Number(expires);
  if (
    !safeEqual(signature, expected) ||
    seconds <= now / 1000 ||
    seconds > now / 1000 + LOOKUP_GRANT_TTL_SECONDS + 5
  )
    return null;
  return {
    orderKey,
    csrfToken: lookupCsrfToken(secret, value),
    expiresAt: seconds * 1000,
  };
}
