import { createHash, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import type { Pool } from "pg";
import {
  computeEmailHash,
  ReferralInputError,
} from "../../domain/referrals.ts";
import { normalizeOrderReference } from "../../domain/order-reference.ts";
import { HttpInputError } from "../http-input.ts";
import { jsonResponse } from "../http.ts";
import {
  assertPickupOrigin,
  clearLookupCookie,
  issueLookupGrant,
} from "./access.ts";
import { SCOPED_ORDER_STATES } from "./buyer.ts";
import { pickupErrorResponse } from "./http.ts";
import { PickupError } from "./rules.ts";

export const LOOKUP_NOT_FOUND_MESSAGE =
  "We couldn't find that order. Check the order number and the email used at checkout.";
const LOOKUP_BODY_LIMIT = 1024;
const LOOKUP_WINDOW_MS = 600_000;
const MINIMUM_RESPONSE_MS = 250;
// Never matches a real SHA-256 digest; keeps the comparison and query work uniform for unusable input.
const NO_HASH = "0".repeat(64);
const NO_ORDER = "00000000-0000-4000-8000-000000000000";

export interface LookupCandidate {
  orderKey: string;
  emailHash: string | null;
  eligible: boolean;
}

export interface LookupAttempt {
  address?: string | undefined;
  emailKey: string;
  referenceKey: string;
}

export interface LookupLimiter {
  allow(attempt: LookupAttempt): boolean;
}

export interface LookupDependencies {
  getOrigin(): string;
  getSecret(): Buffer;
  readJsonBody(request: Request, maximum: number): Promise<unknown>;
  findCandidates(query: {
    emailHash: string;
    reference: string;
  }): Promise<LookupCandidate[]>;
  limiter: LookupLimiter;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  minimumResponseMs?: number;
}

function invalid(message: string): never {
  throw new PickupError(400, "INVALID_PICKUP_INPUT", message);
}

export function parseLookupBody(input: unknown) {
  if (
    typeof input !== "object" ||
    input === null ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => key !== "reference" && key !== "email")
  )
    return invalid("Enter the order number and the email used at checkout.");
  const { reference, email } = input as Record<string, unknown>;
  if (typeof reference !== "string" || typeof email !== "string")
    return invalid("Enter the order number and the email used at checkout.");
  const normalizedReference = normalizeOrderReference(reference);
  if (!normalizedReference)
    return invalid("Enter the order number from your receipt.");
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254)
    return invalid("Enter the email used at checkout.");
  return { reference: normalizedReference, email: trimmed };
}

function digest(purpose: string, value: string) {
  return createHash("sha256")
    .update(`true-hive:pickup-lookup:${purpose}:v1:${value}`)
    .digest("hex");
}

/** Hashes exactly as stored in orders.customer_email_hash (computeEmailHash); unusable emails get the never-matching hash. */
function checkoutEmailHash(email: string) {
  try {
    return { hash: computeEmailHash(email), usable: true };
  } catch (error) {
    if (error instanceof ReferralInputError)
      return { hash: NO_HASH, usable: false };
    throw error;
  }
}

function hexBuffer(value: string | null | undefined) {
  return /^[0-9a-f]{64}$/.test(value ?? "")
    ? Buffer.from(value!, "hex")
    : Buffer.from(NO_HASH, "hex");
}

/**
 * Candidates are restricted to rows carrying the supplied email hash, so a reference alone is never
 * searched. At most two rows are read: a reference that does not isolate one order is "not found".
 */
export async function findLookupCandidates(
  database: Pick<Pool, "query">,
  query: { emailHash: string; reference: string },
): Promise<LookupCandidate[]> {
  const result = await database.query<LookupCandidate>(
    `SELECT o.order_key AS "orderKey",o.customer_email_hash AS "emailHash",
       (o.state=ANY($3::text[]) AND o.reconciliation_reason IS NULL
         AND NOT EXISTS(SELECT 1 FROM admin_operations a WHERE a.action='revoke_pickup_access' AND a.resource_key=o.order_key::text)) AS eligible
     FROM orders o
     WHERE o.customer_email_hash=$1 AND starts_with(replace(o.order_key::text,'-',''),$2)
     ORDER BY o.created_at DESC,o.order_key LIMIT 2`,
    [query.emailHash, query.reference, [...SCOPED_ORDER_STATES]],
  );
  return result.rows;
}

interface Bucket {
  start: number;
  count: number;
}

const STRICT_BUCKET_CAP = 5000;
const ADDRESS_BUCKET_CAP = 2000;

/**
 * Process-local budgets. They are per instance (apphosting maxInstances is 2), so the effective
 * limits can be up to that many times higher; a shared-store limiter is a documented follow-up.
 * The email, reference and global budgets are authoritative: their buckets are only ever dropped
 * once expired, and when the table is full of live buckets new keys fail closed instead of
 * evicting security state. The address budget is coarse best-effort only: it is skipped when no
 * address is known or its table is full, and it is checked first so a flooding address never
 * spends the authoritative budgets or allocates further buckets once limited.
 */
export function createLookupLimiter(
  now: () => number = Date.now,
  limits = { address: 60, email: 5, reference: 10, global: 600 },
): LookupLimiter {
  const strict = new Map<string, Bucket>();
  const addresses = new Map<string, Bucket>();
  const expired = (bucket: Bucket, time: number) =>
    time - bucket.start >= LOOKUP_WINDOW_MS;
  function sweep(table: Map<string, Bucket>, time: number) {
    for (const [name, bucket] of table)
      if (expired(bucket, time)) table.delete(name);
  }
  function consume(
    table: Map<string, Bucket>,
    cap: number,
    key: string,
    limit: number,
    onFull: boolean,
  ) {
    const time = now();
    let bucket = table.get(key);
    if (bucket && expired(bucket, time)) {
      table.delete(key);
      bucket = undefined;
    }
    if (!bucket) {
      if (table.size >= cap) sweep(table, time);
      if (table.size >= cap) return onFull;
      bucket = { start: time, count: 0 };
      table.set(key, bucket);
    }
    if (bucket.count > limit) return false;
    bucket.count++;
    return bucket.count <= limit;
  }
  return {
    allow(attempt) {
      if (
        attempt.address !== undefined &&
        !consume(
          addresses,
          ADDRESS_BUCKET_CAP,
          attempt.address.slice(0, 64),
          limits.address,
          true,
        )
      )
        return false;
      if (!consume(strict, STRICT_BUCKET_CAP, "global", limits.global, false))
        return false;
      const results = [
        consume(
          strict,
          STRICT_BUCKET_CAP,
          `email:${attempt.emailKey}`,
          limits.email,
          false,
        ),
        consume(
          strict,
          STRICT_BUCKET_CAP,
          `reference:${attempt.referenceKey}`,
          limits.reference,
          false,
        ),
      ];
      return results.every(Boolean);
    },
  };
}

// X-Forwarded-For's first entry is client-controlled, so only the right-most entry (appended by the
// trusted proxy) is used; without one, the adapter address. No address means no address budget.
export function lookupAddress(
  request: Request,
  clientAddress: () => string,
): string | undefined {
  const forwarded = request.headers
    .get("x-forwarded-for")
    ?.split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
  if (forwarded && isIP(forwarded)) return forwarded;
  try {
    const address = clientAddress();
    return address && isIP(address) ? address : undefined;
  } catch {
    return undefined;
  }
}

export function createLookupHandler(dependencies: LookupDependencies) {
  const now = dependencies.now ?? Date.now;
  const sleep =
    dependencies.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, milliseconds)));
  const minimum = dependencies.minimumResponseMs ?? MINIMUM_RESPONSE_MS;
  return async (
    request: Request,
    clientAddress?: string,
  ): Promise<Response> => {
    try {
      const origin = dependencies.getOrigin();
      assertPickupOrigin(request, origin, true);
      const input = parseLookupBody(
        await dependencies.readJsonBody(request, LOOKUP_BODY_LIMIT),
      );
      const secret = dependencies.getSecret();
      const email = checkoutEmailHash(input.email);
      const lowered = input.email.toLowerCase();
      if (
        !dependencies.limiter.allow({
          address: clientAddress,
          emailKey: email.usable ? email.hash : digest("email", lowered),
          referenceKey: input.reference.slice(0, 8),
        })
      ) {
        const limited = pickupErrorResponse(
          new PickupError(
            429,
            "PICKUP_RATE_LIMITED",
            "Too many lookup attempts. Try again in a few minutes.",
          ),
        );
        limited.headers.set("Retry-After", String(LOOKUP_WINDOW_MS / 1000));
        return limited;
      }
      const started = now();
      const candidates = await dependencies.findCandidates({
        emailHash: email.hash,
        reference: input.reference,
      });
      const candidate = candidates.length === 1 ? candidates[0]! : undefined;
      const hashMatches = timingSafeEqual(
        hexBuffer(candidate?.emailHash),
        hexBuffer(email.hash),
      );
      const found = Boolean(
        candidate && candidate.eligible && hashMatches && email.usable,
      );
      // Equal signing work on both paths; the failure result is discarded.
      const grant = issueLookupGrant(
        secret,
        origin,
        found ? candidate!.orderKey : NO_ORDER,
        now(),
      );
      const elapsed = now() - started;
      if (elapsed < minimum) await sleep(minimum - elapsed);
      const response = found
        ? jsonResponse({ found: true, orderCount: 1 })
        : jsonResponse(
            {
              error: {
                code: "ORDER_NOT_FOUND",
                message: LOOKUP_NOT_FOUND_MESSAGE,
              },
            },
            404,
          );
      if (found) response.headers.append("Set-Cookie", grant.cookie);
      response.headers.set("X-Robots-Tag", "noindex, nofollow");
      response.headers.set("Referrer-Policy", "no-referrer");
      return response;
    } catch (error) {
      if (!(error instanceof PickupError || error instanceof HttpInputError))
        console.error("Pickup lookup failed.");
      return pickupErrorResponse(error);
    }
  };
}

export function createLookupClearHandler(getOrigin: () => string) {
  return async (request: Request): Promise<Response> => {
    try {
      const origin = getOrigin();
      assertPickupOrigin(request, origin, true);
      const response = jsonResponse({ cleared: true });
      response.headers.append("Set-Cookie", clearLookupCookie(origin));
      response.headers.set("X-Robots-Tag", "noindex, nofollow");
      response.headers.set("Referrer-Policy", "no-referrer");
      return response;
    } catch (error) {
      return pickupErrorResponse(error);
    }
  };
}
