import type { APIRoute } from "astro";
import { readConfig, readOrderLookupEnabled } from "../../../server/config.ts";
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
import { createCheckoutAttemptLimiter } from "../checkout.ts";
import {
  readLookupAccess,
  readPickupSecret,
} from "../../../server/pickup/access.ts";
import { readMemberPickupAccess } from "../../../server/pickup/member-orders.ts";
import { createMemberReadGuard } from "../../../server/pickup/member-read-budget.ts";
import {
  lookupAddress,
  readTrustedProxyHops,
} from "../../../server/pickup/lookup.ts";

const guardMemberRead = createMemberReadGuard();

const dependencies: CustomerPickupDependencies = {
  getOrigin: () => readConfig().siteOrigin,
  allowAttempt: createCheckoutAttemptLimiter(Date.now, 120),
  readJsonBody,
  readLookup: (request) => {
    try {
      if (!readOrderLookupEnabled()) return null;
      return readLookupAccess(
        request,
        readConfig().siteOrigin,
        readPickupSecret(),
      );
    } catch {
      return null;
    }
  },
  context: (access) => getCustomerPickupContext(getAdminPool(), access),
  availability: (input, actor) =>
    getPickupAvailability(getAdminPool(), input, actor),
  booking: (input, actor) => bookPickup(getAdminPool(), input, actor),
  help: (input, actor) => requestPickupHelp(getAdminPool(), input, actor),
};
const handle: APIRoute = ({ request, params, clientAddress }) => {
  const address = lookupAddress(
    request,
    () => clientAddress,
    readTrustedProxyHops(),
  );
  return createCustomerPickupHandler(params["action"] ?? "", {
    ...dependencies,
    readMember: async (memberRequest) => {
      const origin = readConfig().siteOrigin;
      if (!guardMemberRead(memberRequest, origin, address)) return null;
      return readMemberPickupAccess(getAdminPool(), memberRequest, origin);
    },
  })(request);
};
export const GET = handle;
export const POST = handle;
