import type {
  CustomerPickupContext,
  PickupAvailability,
  PickupMutationReceipt,
} from "../../domain/pickup.ts";
import type { PickupActor, ScopedPickupActor } from "./service.ts";
import type { LookupAccess } from "./access.ts";
import type { MemberPickupAccess } from "./member-orders.ts";
import { pickupErrorResponse } from "./http.ts";
import {
  PickupError,
  validateAvailabilityQuery,
  validateBookingIntent,
  validateOrderMutation,
} from "./rules.ts";
import { assertPickupOrigin, readBuyerAccess, safeEqual } from "./access.ts";
import { jsonResponse } from "../http.ts";

export interface CustomerPickupDependencies {
  getOrigin(): string;
  allowAttempt(): boolean;
  readJsonBody(request: Request, maximum: number): Promise<unknown>;
  /** A buyer hash for same-browser access, or an order-scoped actor for lookup grants and members. */
  context(access: string | ScopedPickupActor): Promise<CustomerPickupContext>;
  /** Verified lookup grant from the request cookie; must return null for anything invalid. */
  readLookup?(request: Request): LookupAccess | null;
  /** Signed-in member with their own pickup-eligible order keys; null without a session. */
  readMember?(request: Request): Promise<MemberPickupAccess | null>;
  availability(input: unknown, actor: PickupActor): Promise<PickupAvailability>;
  booking(input: unknown, actor: PickupActor): Promise<PickupMutationReceipt>;
  help(input: unknown, actor: PickupActor): Promise<PickupMutationReceipt>;
}

export function readPickupAvailabilityQuery(url: URL) {
  const query: Record<string, unknown> = {};
  for (const [key, value] of url.searchParams) {
    if (
      !["orderId", "siteKey", "from", "days"].includes(key) ||
      Object.hasOwn(query, key)
    )
      throw new PickupError(
        400,
        "INVALID_PICKUP_INPUT",
        "Use each supported availability field only once.",
      );
    if (key === "days" && !/^[1-7]$/.test(value))
      throw new PickupError(
        400,
        "INVALID_PICKUP_INPUT",
        "Request one to seven days.",
      );
    query[key] = key === "days" ? Number(value) : value;
  }
  return validateAvailabilityQuery(query);
}

type PickupSource = "buyer" | "lookup" | "member";
const SOURCES: readonly string[] = ["buyer", "lookup", "member"];

interface PickupCredential {
  source: PickupSource;
  csrfToken: string;
  actor: PickupActor;
  contextAccess: string | ScopedPickupActor;
}

function readSource(url: URL): PickupSource | null {
  const values = url.searchParams.getAll("source");
  if (!values.length) return null;
  if (values.length > 1 || !SOURCES.includes(values[0]!))
    throw new PickupError(
      400,
      "INVALID_PICKUP_INPUT",
      "Choose a supported pickup access source.",
    );
  return values[0] as PickupSource;
}

function withoutSource(url: URL) {
  const copy = new URL(url);
  copy.searchParams.delete("source");
  return copy;
}

const isOrderNotFound = (error: unknown) =>
  error instanceof PickupError && error.code === "PICKUP_ORDER_NOT_FOUND";

export function createCustomerPickupHandler(
  action: string,
  dependencies: CustomerPickupDependencies,
) {
  return async (request: Request): Promise<Response> => {
    try {
      if (!["context", "availability", "booking", "help"].includes(action))
        throw new PickupError(
          404,
          "NOT_FOUND",
          "This pickup action does not exist.",
        );
      const mutation = action === "booking" || action === "help";
      if (request.method !== (mutation ? "POST" : "GET"))
        throw new PickupError(
          405,
          "INVALID_METHOD",
          "Use the supported pickup method.",
        );
      const origin = dependencies.getOrigin();
      assertPickupOrigin(request, origin, mutation);
      const url = new URL(request.url);
      const source = readSource(url);
      const query = withoutSource(url);
      const wanted = (name: PickupSource) => source === null || source === name;

      // Precedence buyer > lookup > member unless ?source picks one; later credentials load lazily.
      let deferred: unknown;
      async function* credentials(): AsyncGenerator<PickupCredential> {
        if (wanted("buyer")) {
          try {
            const buyer = readBuyerAccess(request, origin);
            if (buyer)
              yield {
                source: "buyer",
                csrfToken: buyer.csrfToken,
                actor: { kind: "buyer", hash: buyer.hash },
                contextAccess: buyer.hash,
              };
          } catch (error) {
            deferred = error;
          }
        }
        const lookup = wanted("lookup")
          ? (dependencies.readLookup?.(request) ?? null)
          : null;
        if (lookup) {
          const actor: ScopedPickupActor = {
            kind: "scoped",
            orderKeys: [lookup.orderKey],
            via: "lookup",
            subject: lookup.orderKey,
          };
          yield {
            source: "lookup",
            csrfToken: lookup.csrfToken,
            actor,
            contextAccess: actor,
          };
        }
        const member = wanted("member")
          ? await dependencies.readMember?.(request)
          : null;
        if (member) {
          const actor: ScopedPickupActor = {
            kind: "scoped",
            orderKeys: member.orderKeys,
            via: "member",
            subject: member.customerId,
          };
          yield {
            source: "member",
            csrfToken: member.csrfToken,
            actor,
            contextAccess: actor,
          };
        }
      }

      const token = request.headers.get("X-Pickup-CSRF") ?? "";
      const tokenShape = /^[A-Za-z0-9_-]{43}$/.test(token);
      let budgetUsed = false;
      let found = false;
      let mismatched = false;
      let lastNotFound: unknown;
      for await (const credential of credentials()) {
        found = true;
        // Mutations bind to the credential whose CSRF token the caller holds.
        if (
          mutation &&
          !(tokenShape && safeEqual(token, credential.csrfToken))
        ) {
          mismatched = true;
          continue;
        }
        if (!budgetUsed) {
          budgetUsed = true;
          if (!dependencies.allowAttempt())
            throw new PickupError(
              429,
              "PICKUP_RATE_LIMITED",
              "Too many pickup requests. Retry in a minute.",
            );
        }
        try {
          let result: unknown;
          if (action === "availability") {
            result = await dependencies.availability(
              readPickupAvailabilityQuery(query),
              credential.actor,
            );
          } else {
            if (query.search)
              throw new PickupError(
                400,
                "INVALID_PICKUP_INPUT",
                "This pickup action does not accept query fields.",
              );
            if (action === "context")
              result = {
                ...(await dependencies.context(credential.contextAccess)),
                csrfToken: credential.csrfToken,
                source: credential.source,
              };
            else {
              const input = await dependencies.readJsonBody(request, 2048);
              result =
                action === "booking"
                  ? await dependencies.booking(
                      validateBookingIntent(input),
                      credential.actor,
                    )
                  : await dependencies.help(
                      validateOrderMutation(input, true),
                      credential.actor,
                    );
            }
          }
          const response = jsonResponse(result);
          response.headers.set("X-Robots-Tag", "noindex, nofollow");
          response.headers.set("Referrer-Policy", "no-referrer");
          return response;
        } catch (error) {
          // Only a read that found no such order for this credential may try the next one.
          if (action === "availability" && isOrderNotFound(error)) {
            lastNotFound = error;
            continue;
          }
          throw error;
        }
      }
      if (lastNotFound) throw lastNotFound;
      if (mismatched)
        throw new PickupError(
          403,
          "INVALID_PICKUP_CSRF",
          "Refresh the authorized pickup page before retrying.",
        );
      if (deferred) throw deferred;
      if (!found && mutation)
        throw new PickupError(
          428,
          "PICKUP_ACCESS_REQUIRED",
          "Establish same-browser checkout access first.",
        );
      throw new PickupError(
        401,
        "PICKUP_ACCESS_REQUIRED",
        "Use the same browser that started checkout, look up your order, or contact the operator for help.",
      );
    } catch (error) {
      return pickupErrorResponse(error);
    }
  };
}
