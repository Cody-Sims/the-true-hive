import { isIP } from "node:net";
import { ConfigurationError, readConfig } from "../config.ts";
import { databaseOptions } from "../db/connection.mjs";
import { isRecordKey } from "../inventory/rules.ts";
import { assertSameDatabaseTarget } from "../admin/config.ts";

export type StripeCheckoutMode = "stripe-test" | "stripe-live";

export interface StripeCheckoutConfig {
  mode: StripeCheckoutMode;
  locationKey: string;
  siteOrigin: string;
  secretKey: string;
  webhookSecret: string;
  taxEnabled?: boolean;
}

export type StripeTestConfig = StripeCheckoutConfig;

export type CheckoutConfig = { mode: "disabled" } | StripeCheckoutConfig;

const SYNTHETIC_LOCATION_PATTERN =
  /(?:^|-)(?:test|sandbox|demo|staging|fake)(?:-|$)/i;

export function readCheckoutConfig(
  environment: NodeJS.ProcessEnv = process.env,
): CheckoutConfig {
  const mode = environment["CHECKOUT_MODE"] ?? "disabled";
  if (mode === "disabled") return { mode };
  try {
    if (mode !== "stripe-test" && mode !== "stripe-live") throw new Error();
    const site = readConfig(environment);
    const origin = new URL(environment["SITE_URL"] ?? "");
    const publicDatabase = databaseOptions(
      site.databaseUrl ?? "",
      site.databaseTls,
    );
    const privateDatabase = databaseOptions(
      environment["ADMIN_DATABASE_URL"] ?? "",
      "verify-full",
    );
    assertSameDatabaseTarget(
      publicDatabase.connectionString,
      privateDatabase.connectionString,
      site.databaseTls,
    );
    const locationKey = environment["CHECKOUT_LOCATION_KEY"];
    const storefrontLocationKey =
      (site as typeof site & { storefrontLocationKey?: string | null })
        .storefrontLocationKey ??
      (environment["STOREFRONT_LOCATION_KEY"]?.trim() || null);
    const secretKey = environment["STRIPE_SECRET_KEY"];
    const webhookSecret = environment["STRIPE_WEBHOOK_SECRET"];
    const rawTaxEnabled = environment["STRIPE_TAX_ENABLED"];
    if (
      rawTaxEnabled !== undefined &&
      rawTaxEnabled !== "true" &&
      rawTaxEnabled !== "false"
    ) {
      throw new Error();
    }
    const taxEnabled = rawTaxEnabled === "true";
    const secretKeyPattern =
      mode === "stripe-live"
        ? /^(?:sk|rk)_live_[a-zA-Z0-9]{8,240}$/
        : /^(?:sk|rk)_test_[a-zA-Z0-9]{8,240}$/;
    if (
      site.catalogSource !== "database" ||
      environment["INVENTORY_ENABLED"] !== "true" ||
      environment["ADMIN_DATABASE_URL"] ===
        environment["MIGRATION_DATABASE_URL"] ||
      !isRecordKey(locationKey) ||
      (storefrontLocationKey !== null &&
        (!isRecordKey(storefrontLocationKey) ||
          storefrontLocationKey !== locationKey)) ||
      (mode === "stripe-live" &&
        (SYNTHETIC_LOCATION_PATTERN.test(locationKey) ||
          (storefrontLocationKey !== null &&
            SYNTHETIC_LOCATION_PATTERN.test(storefrontLocationKey)))) ||
      typeof secretKey !== "string" ||
      !secretKeyPattern.test(secretKey) ||
      typeof webhookSecret !== "string" ||
      !/^whsec_[a-zA-Z0-9]{8,240}$/.test(webhookSecret) ||
      origin.protocol !== "https:" ||
      !origin.hostname.includes(".") ||
      isIP(origin.hostname.replace(/^\[|\]$/g, "")) !== 0 ||
      /(?:^|\.)(?:localhost|local|internal)$/.test(origin.hostname) ||
      origin.port
    ) {
      throw new Error();
    }
    return {
      mode,
      locationKey,
      siteOrigin: site.siteOrigin,
      secretKey,
      webhookSecret,
      taxEnabled,
    };
  } catch {
    throw new ConfigurationError(
      "Checkout requires valid private database, public origin and Stripe configuration.",
    );
  }
}

export function getCheckoutPresentation(
  environment: NodeJS.ProcessEnv = process.env,
): {
  enabled: boolean;
  mode: "disabled" | StripeCheckoutMode;
  locationKey: string | null;
} {
  try {
    const config = readCheckoutConfig(environment);
    return config.mode === "disabled"
      ? { enabled: false, mode: "disabled", locationKey: null }
      : {
          enabled: true,
          mode: config.mode,
          locationKey: config.locationKey,
        };
  } catch {
    return { enabled: false, mode: "disabled", locationKey: null };
  }
}

export function prepareCheckoutStartup(
  environment: NodeJS.ProcessEnv = process.env,
): void {
  readCheckoutConfig(environment);
}
