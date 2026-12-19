import type { APIRoute } from "astro";
import type { AdminActor, AdminOrder } from "../../../../domain/admin.ts";
import { getAdminPool } from "../../../../server/admin/pool.ts";
import { HttpInputError, readJsonBody } from "../../../../server/http-input.ts";
import { readCheckoutConfig } from "../../../../server/commerce/config.ts";
import * as orderPersistence from "../../../../server/commerce/orders.ts";
import {
  OrderInputError,
  OrderNotFoundError,
  positiveInteger,
  record,
  uuid,
} from "../../../../server/commerce/rules.ts";
import {
  CheckoutBoundaryError,
  createCheckoutServices,
  createOrderSettlementHooks,
  createStripeProvider,
  getCheckoutServices,
} from "../../../../server/commerce/stripe.ts";
import {
  orderErrorResponse,
  orderResponse,
  unauthorizedOrderResponse,
} from "../../../../server/commerce/errors.ts";
import {
  DEFAULT_RECONCILE_BATCH_LIMIT,
  markCheckoutActivity,
  type ReconcileSummary,
} from "../../../../server/commerce/reconcile-scheduler.ts";

export const prerender = false;

const RECONCILE_JSON_LIMIT = 4096;
const RECONCILABLE_STATES = new Set<AdminOrder["state"]>([
  "creating",
  "open",
  "reconciliation_required",
]);

export interface ReconcileAuditEntry {
  event: "admin.orders.reconcile";
  actorId: string;
  mode: "batch" | "single";
  orderId: string | null;
  limit: number | null;
  summary: ReconcileSummary;
}

export interface ReconcileOrdersDependencies {
  reconcileBatch(limit: number): Promise<ReconcileSummary>;
  getOrder(orderId: string): Promise<AdminOrder | null>;
  reconcileOrder(
    orderId: string,
  ): Promise<{ summary: ReconcileSummary; order: AdminOrder | null }>;
  audit?: (entry: ReconcileAuditEntry) => void;
}

type ParsedReconcileInput =
  { mode: "batch"; limit: number } | { mode: "single"; orderId: string };

function validateReconcileInput(input: unknown): ParsedReconcileInput {
  const value = record(input);
  const keys = Object.keys(value);
  if (keys.some((key) => key !== "limit" && key !== "orderId")) {
    throw new OrderInputError("Unsupported reconciliation request fields.");
  }
  const hasLimit = "limit" in value && value["limit"] !== undefined;
  const hasOrderId = "orderId" in value && value["orderId"] !== undefined;
  if (hasLimit && hasOrderId) {
    throw new OrderInputError(
      "Provide either a bounded limit or a single orderId, not both.",
    );
  }
  if (hasOrderId) {
    return { mode: "single", orderId: uuid(value["orderId"]) };
  }
  if (hasLimit) {
    return { mode: "batch", limit: positiveInteger(value["limit"], 100) };
  }
  return { mode: "batch", limit: DEFAULT_RECONCILE_BATCH_LIMIT };
}

function safeSummary(summary: ReconcileSummary): ReconcileSummary {
  return {
    checked: summary.checked,
    settled: summary.settled,
    pending: summary.pending,
    quarantined: summary.quarantined,
    failed: summary.failed,
  };
}

function requireActiveCheckoutConfig() {
  const config = readCheckoutConfig();
  if (config.mode !== "stripe-test" && config.mode !== "stripe-live") {
    throw new CheckoutBoundaryError(
      "CHECKOUT_UNAVAILABLE",
      503,
      "Checkout reconciliation is unavailable while checkout is disabled.",
    );
  }
  return config;
}

export function createReconcileOrdersHandler(
  dependencies: ReconcileOrdersDependencies,
) {
  const audit =
    dependencies.audit ??
    ((entry: ReconcileAuditEntry) => {
      console.info(JSON.stringify(entry));
    });

  return async ({
    locals,
    request,
  }: {
    locals: { admin?: AdminActor | undefined };
    request: Request;
  }): Promise<Response> => {
    if (!locals.admin) return unauthorizedOrderResponse();
    try {
      const parsed = validateReconcileInput(
        await readJsonBody(request, RECONCILE_JSON_LIMIT),
      );
      if (parsed.mode === "batch") {
        const summary = safeSummary(
          await dependencies.reconcileBatch(parsed.limit),
        );
        if (summary.pending > 0) markCheckoutActivity();
        audit({
          event: "admin.orders.reconcile",
          actorId: locals.admin.actorId,
          mode: "batch",
          orderId: null,
          limit: parsed.limit,
          summary,
        });
        return orderResponse({ summary });
      }
      const existing = await dependencies.getOrder(parsed.orderId);
      if (!existing) {
        throw new OrderNotFoundError("The order does not exist.");
      }
      if (!RECONCILABLE_STATES.has(existing.state)) {
        const summary: ReconcileSummary = {
          checked: 0,
          settled: 0,
          pending: 0,
          quarantined: 0,
          failed: 0,
        };
        audit({
          event: "admin.orders.reconcile",
          actorId: locals.admin.actorId,
          mode: "single",
          orderId: parsed.orderId,
          limit: null,
          summary,
        });
        return orderResponse({ summary, order: existing });
      }
      const refreshed = await dependencies.reconcileOrder(parsed.orderId);
      const summary = safeSummary(refreshed.summary);
      if (summary.pending > 0) markCheckoutActivity();
      audit({
        event: "admin.orders.reconcile",
        actorId: locals.admin.actorId,
        mode: "single",
        orderId: parsed.orderId,
        limit: null,
        summary,
      });
      return orderResponse({
        summary,
        ...(refreshed.order ? { order: refreshed.order } : {}),
      });
    } catch (error) {
      if (error instanceof HttpInputError) {
        return orderResponse(
          {
            error: {
              code: error.code,
              message:
                "The request body is invalid or exceeds the allowed size.",
            },
          },
          error.status,
        );
      }
      if (error instanceof CheckoutBoundaryError) {
        return orderResponse(
          { error: { code: error.code, message: error.message } },
          error.status,
        );
      }
      return orderErrorResponse(error);
    }
  };
}

const handler = createReconcileOrdersHandler({
  async reconcileBatch(limit) {
    const services = await getCheckoutServices();
    return services.reconcilePending(limit);
  },
  async getOrder(orderId) {
    requireActiveCheckoutConfig();
    return orderPersistence.getAdminOrder(getAdminPool(), orderId);
  },
  async reconcileOrder(orderId) {
    const config = requireActiveCheckoutConfig();
    const pool = getAdminPool();
    const hooks = await createOrderSettlementHooks();
    const services = createCheckoutServices({
      config,
      pool,
      provider: createStripeProvider(config),
      hooks,
      persistence: {
        ...orderPersistence,
        async listPendingCheckoutReservations(targetPool) {
          const single = await orderPersistence.getCheckoutReservation(
            targetPool,
            orderId,
          );
          return single && RECONCILABLE_STATES.has(single.state)
            ? [single]
            : [];
        },
      },
    });
    const summary = await services.reconcilePending(1);
    const order = await orderPersistence.getAdminOrder(pool, orderId);
    return { summary, order };
  },
});

export const POST: APIRoute = ({ locals, request }) =>
  handler({ locals, request });
