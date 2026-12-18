import type { Pool } from "pg";
import {
  resolveCheckoutMode,
  type CheckoutMode,
  type CheckoutPresentation,
  type StoreSettings,
  type StorefrontStatus,
} from "../domain/storefront.ts";
import type { SiteConfig } from "./config.ts";
import { getPool } from "./db/pool.ts";

export const storeSettingsQuery = `
  SELECT purchases_enabled AS "purchasesEnabled", revision
  FROM storefront_settings WHERE id = 1
`;

export async function readStoreSettings(
  pool: Pick<Pool, "query">,
): Promise<StoreSettings> {
  const result = await pool.query<StoreSettings>(storeSettingsQuery);
  const row = result.rows[0];
  if (
    result.rows.length !== 1 ||
    !row ||
    typeof row.purchasesEnabled !== "boolean" ||
    !Number.isInteger(row.revision) ||
    row.revision < 1 ||
    row.revision > 2147483647
  )
    throw new Error("Store settings are unavailable.");
  return { purchasesEnabled: row.purchasesEnabled, revision: row.revision };
}

export async function getStorefrontStatus(
  config: SiteConfig,
  paymentReady: boolean,
  pool?: Pool,
): Promise<StorefrontStatus>;
export async function getStorefrontStatus(
  config: SiteConfig,
  paymentReady: CheckoutMode | CheckoutPresentation,
  pool?: Pool,
): Promise<StorefrontStatus & { checkoutMode: CheckoutMode }>;
export async function getStorefrontStatus(
  config: SiteConfig,
  paymentReady: boolean | CheckoutMode | CheckoutPresentation,
  pool?: Pool,
): Promise<StorefrontStatus> {
  const includeMode = typeof paymentReady !== "boolean";
  const requestedMode: CheckoutMode =
    typeof paymentReady === "boolean"
      ? paymentReady
        ? "stripe-test"
        : "disabled"
      : typeof paymentReady === "string"
        ? paymentReady
        : resolveCheckoutMode(paymentReady);
  const ready = requestedMode !== "disabled";
  const withMode = (
    status: StorefrontStatus,
    mode: CheckoutMode = requestedMode,
  ): StorefrontStatus =>
    includeMode ? { ...status, checkoutMode: mode } : status;
  const closed = { purchasesEnabled: false, checkoutEnabled: false };
  if (config.catalogSource !== "database" || !config.databaseUrl)
    return withMode({ ...closed, state: "unconfigured" }, "disabled");
  try {
    const settings = await readStoreSettings(pool ?? getPool(config));
    if (!settings.purchasesEnabled)
      return withMode({ ...closed, state: "closed" });
    return withMode({
      purchasesEnabled: true,
      checkoutEnabled: ready,
      state: ready ? "open" : "unconfigured",
    });
  } catch {
    return withMode({ ...closed, state: "unavailable" });
  }
}
