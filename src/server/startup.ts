import { Pool } from "pg";
import { readConfig, type SiteConfig } from "./config.ts";
import { CatalogUnavailableError, checkDatabase } from "./catalog.ts";
import { databaseOptions } from "./db/connection.mjs";
import {
  prepareCheckoutStartup,
  readCheckoutConfig,
} from "./commerce/config.ts";
import {
  createReconcileScheduler,
  DEFAULT_RECONCILE_BATCH_LIMIT,
  hasPendingCheckoutWork,
  readReconcileIntervalSeconds,
  type ReconcileScheduler,
  type ReconcileSummary,
} from "./commerce/reconcile-scheduler.ts";
import {
  createCheckoutServices,
  createOrderSettlementHooks,
  createStripeProvider,
} from "./commerce/stripe.ts";
import * as orderPersistence from "./commerce/orders.ts";
import {
  readAdminConfig,
  AdminConfigurationError,
  type AdminConfig,
  assertSameDatabaseTarget,
} from "./admin/config.ts";
import { getAdminPool } from "./admin/pool.ts";

export async function prepareStartup(
  config: SiteConfig = readConfig(),
  suppliedPool?: Pool,
  adminConfig: AdminConfig = readAdminConfig(),
  environment: NodeJS.ProcessEnv = process.env,
): Promise<void> {
  prepareCheckoutStartup(environment);
  readReconcileIntervalSeconds(environment);
  if (adminConfig.enabled && config.catalogSource === "database")
    assertSameDatabaseTarget(
      config.databaseUrl ?? "",
      adminConfig.databaseUrl ?? "",
      config.databaseTls,
    );
  await prepareAdminStartup(adminConfig);
  if (config.catalogSource === "showcase") return;
  let pool = suppliedPool;
  if (!pool) {
    if (!config.databaseUrl)
      throw new CatalogUnavailableError("NOT_CONFIGURED");
    pool = new Pool(databaseOptions(config.databaseUrl, config.databaseTls));
  }

  try {
    await checkDatabase(config, pool);
  } finally {
    if (!suppliedPool) await pool.end();
  }
}

export interface ReconcileSchedulerRuntimeDependencies {
  pool?: Pool;
  reconcile?: () => Promise<ReconcileSummary>;
  hasPendingWork?: () => Promise<boolean>;
  onError?: (error: unknown) => void;
}

export function startReconcileSchedulerIfConfigured(
  environment: NodeJS.ProcessEnv = process.env,
  dependencies?: ReconcileSchedulerRuntimeDependencies,
): ReconcileScheduler | null {
  const intervalSeconds = readReconcileIntervalSeconds(environment);
  if (intervalSeconds === 0) return null;
  const checkoutConfig = readCheckoutConfig(environment);
  if (
    checkoutConfig.mode !== "stripe-test" &&
    checkoutConfig.mode !== "stripe-live"
  ) {
    return null;
  }
  const pool =
    dependencies?.pool ??
    getAdminPool({
      databaseUrl: environment["ADMIN_DATABASE_URL"]?.trim() || null,
    });
  let reconcile = dependencies?.reconcile;
  if (!reconcile) {
    let servicesPromise: Promise<
      ReturnType<typeof createCheckoutServices>
    > | null = null;
    const getServices = () => {
      if (!servicesPromise) {
        servicesPromise = createOrderSettlementHooks().then((hooks) =>
          createCheckoutServices({
            config: checkoutConfig,
            persistence: orderPersistence,
            pool,
            provider: createStripeProvider(checkoutConfig),
            hooks,
          }),
        );
      }
      return servicesPromise;
    };
    reconcile = async () =>
      (await getServices()).reconcilePending(DEFAULT_RECONCILE_BATCH_LIMIT);
  }
  return createReconcileScheduler({
    intervalSeconds,
    pool,
    reconcile,
    hasPendingWork:
      dependencies?.hasPendingWork ?? (() => hasPendingCheckoutWork(pool)),
    onError: dependencies?.onError,
  });
}

export interface AdminStartupDependencies {
  checkDatabase(): Promise<void>;
  checkProvider(): Promise<void>;
}

export async function prepareAdminStartup(
  config: AdminConfig = readAdminConfig(),
  dependencies?: AdminStartupDependencies,
): Promise<void> {
  if (!config.enabled) return;
  try {
    if (dependencies) {
      await dependencies.checkDatabase();
      await dependencies.checkProvider();
      return;
    }
    if (!config.databaseUrl) throw new AdminConfigurationError();
    const { checkAdminDatabaseAccess } = await import("./auth/persistence.ts");
    const pool = new Pool({
      ...databaseOptions(config.databaseUrl),
      max: 1,
      application_name: "the-true-hive-admin-preflight",
    });
    try {
      await checkAdminDatabaseAccess(pool);
    } finally {
      await pool.end();
    }
    const { checkFirebaseReadiness } = await import("./auth/firebase.ts");
    await checkFirebaseReadiness(config);
  } catch {
    throw new AdminConfigurationError();
  }
}
