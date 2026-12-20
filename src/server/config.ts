import { serviceContact } from "../content/service-contact.ts";
import { isRecordKey } from "./inventory/rules.ts";

export const publicSiteOrigin = "https://thetruehive.com";

export class ConfigurationError extends Error {}

export interface SiteConfig {
  siteOrigin: string;
  catalogSource: "showcase" | "database";
  uatShowcase?: boolean;
  indexable: boolean;
  orderLookupEnabled: boolean;
  databaseUrl: string | null;
  databaseTls: "verify-full" | "disable";
  storefrontLocationKey?: string | null;
  contact: {
    phone: string;
    phoneHref: string;
    facebook: string | null;
    instagram: string | null;
  };
}

function profile(value: string | undefined, field: string, hosts: string[]) {
  if (!value?.trim()) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new ConfigurationError(
      `${field} must be a complete HTTPS profile URL.`,
    );
  }
  if (
    url.protocol !== "https:" ||
    !hosts.includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname === "/" ||
    value.length > 2048
  ) {
    throw new ConfigurationError(
      `${field} must be a verified platform profile URL.`,
    );
  }
  return url.href;
}

/** The public order lookup is opt-in: only the exact string "true" enables it; unset or any other value leaves it off. */
export function readOrderLookupEnabled(
  environment: NodeJS.ProcessEnv = process.env,
): boolean {
  return environment["ORDER_LOOKUP_ENABLED"] === "true";
}

export function readConfig(
  environment: NodeJS.ProcessEnv = process.env,
): SiteConfig {
  const catalogSource = environment["CATALOG_SOURCE"] ?? "showcase";
  if (catalogSource !== "showcase" && catalogSource !== "database") {
    throw new ConfigurationError(
      "CATALOG_SOURCE must be showcase or database.",
    );
  }
  const indexableValue = environment["SITE_INDEXABLE"] ?? "false";
  if (indexableValue !== "true" && indexableValue !== "false") {
    throw new ConfigurationError("SITE_INDEXABLE must be true or false.");
  }
  const indexable = indexableValue === "true";
  if (indexable && catalogSource === "showcase") {
    throw new ConfigurationError(
      "A showcase catalog must not be made indexable.",
    );
  }
  let site: URL;
  try {
    site = new URL(environment["SITE_URL"] ?? publicSiteOrigin);
  } catch {
    throw new ConfigurationError("SITE_URL must be a valid site origin.");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(site.hostname);
  if (
    (site.protocol !== "https:" && !(loopback && site.protocol === "http:")) ||
    site.username ||
    site.password ||
    site.pathname !== "/" ||
    site.search ||
    site.hash
  ) {
    throw new ConfigurationError(
      "SITE_URL must be an HTTPS origin, or HTTP loopback for local use.",
    );
  }
  const databaseTls = environment["DATABASE_TLS"] ?? "verify-full";
  if (databaseTls !== "verify-full" && databaseTls !== "disable") {
    throw new ConfigurationError(
      "DATABASE_TLS must be verify-full or disable.",
    );
  }
  const configuredPhone = environment["CONTACT_PHONE"]?.trim();
  const storefrontLocationKey =
    environment["STOREFRONT_LOCATION_KEY"]?.trim() || null;
  if (storefrontLocationKey !== null && !isRecordKey(storefrontLocationKey)) {
    throw new ConfigurationError(
      "STOREFRONT_LOCATION_KEY must be a valid stable record key.",
    );
  }
  const phone = configuredPhone || serviceContact.phone;
  const normalizedPhone = configuredPhone
    ? configuredPhone.replace(/[ ()-]/g, "")
    : serviceContact.phoneHref.slice(4);
  if (
    phone &&
    (!/^\+?[\d ()-]{7,40}$/.test(phone) ||
      !/^\+?\d{7,15}$/.test(normalizedPhone ?? ""))
  ) {
    throw new ConfigurationError(
      "CONTACT_PHONE must be a valid public telephone number.",
    );
  }
  return {
    siteOrigin: site.origin,
    catalogSource,
    ...(catalogSource === "showcase" &&
    environment["HIVE_HOSTING_ENV"] === "uat"
      ? { uatShowcase: true }
      : {}),
    indexable:
      indexable &&
      environment["HIVE_HOSTING_ENV"] !== "uat" &&
      (site.origin === publicSiteOrigin || loopback),
    orderLookupEnabled: readOrderLookupEnabled(environment),
    databaseUrl: environment["DATABASE_URL"]?.trim() || null,
    databaseTls,
    storefrontLocationKey,
    contact: {
      phone,
      phoneHref: `tel:${normalizedPhone}`,
      facebook: profile(environment["FACEBOOK_URL"], "FACEBOOK_URL", [
        "facebook.com",
        "www.facebook.com",
        "m.facebook.com",
      ]),
      instagram: profile(environment["INSTAGRAM_URL"], "INSTAGRAM_URL", [
        "instagram.com",
        "www.instagram.com",
      ]),
    },
  };
}
