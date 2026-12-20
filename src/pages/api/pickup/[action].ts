import type { APIRoute } from "astro";
import { readConfig } from "../../../server/config.ts";
import { getAdminPool } from "../../../server/admin/pool.ts";
import { readJsonBody } from "../../../server/http-input.ts";
import {
  createCustomerPickupHandler,
  type CustomerPickupDependencies,
} from "../../../server/pickup/customer-http.ts";
import {
  getCustomerPickupContext,
  getPickupAvailability,
  bookPickup,
  requestPickupHelp,
} from "../../../server/pickup/service.ts";
import { PickupError } from "../../../server/pickup/rules.ts";
import { createCheckoutAttemptLimiter } from "../checkout.ts";
import { memberCookieName } from "../../../server/auth/member.ts";
import {
  readLookupAccess,
  readPickupSecret,
} from "../../../server/pickup/access.ts";
import { readMemberPickupAccess } from "../../../server/pickup/member-orders.ts";

const allowMemberRead = createCheckoutAttemptLimiter(Date.now, 120);

const dependencies: CustomerPickupDependencies = {
  getOrigin: () => readConfig().siteOrigin,
  allowAttempt: createCheckoutAttemptLimiter(Date.now, 120),
  readJsonBody,
  readLookup: (request) => {
    try {
      return readLookupAccess(
        request,
        readConfig().siteOrigin,
        readPickupSecret(),
      );
    } catch {
      return null;
    }
  },
  readMember: async (request) => {
    const origin = readConfig().siteOrigin;
    if (
      !(request.headers.get("Cookie") ?? "").includes(
        `${memberCookieName(origin)}=`,
      )
    )
      return null;
    if (!allowMemberRead())
      throw new PickupError(
        429,
        "PICKUP_RATE_LIMITED",
        "Too many pickup requests. Retry in a minute.",
      );
    return readMemberPickupAccess(getAdminPool(), request, origin);
  },
  context: (access) => getCustomerPickupContext(getAdminPool(), access),
  availability: (input, actor) =>
    getPickupAvailability(getAdminPool(), input, actor),
  booking: (input, actor) => bookPickup(getAdminPool(), input, actor),
  help: (input, actor) => requestPickupHelp(getAdminPool(), input, actor),
};
const handle: APIRoute = ({ request, params }) =>
  createCustomerPickupHandler(params["action"] ?? "", dependencies)(request);
export const GET = handle;
export const POST = handle;
