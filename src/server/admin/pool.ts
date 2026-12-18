import { Pool } from "pg";
import { databaseOptions } from "../db/connection.mjs";
import { AdminConfigurationError, type AdminConfig } from "./config.ts";

let pool: Pool | undefined;
let writerUrl: string | undefined;

export function getAdminPool(config?: Pick<AdminConfig, "databaseUrl">): Pool {
  const databaseUrl = config
    ? config.databaseUrl
    : process.env["ADMIN_DATABASE_URL"]?.trim();
  if (!databaseUrl || databaseUrl === process.env["MIGRATION_DATABASE_URL"])
    throw new AdminConfigurationError();
  if (pool && writerUrl !== databaseUrl) throw new AdminConfigurationError();
  if (!pool) {
    // Allow disabled TLS strictly for explicit non-production loopback development/test runs;
    // databaseOptions() independently enforces that non-loopback hosts cannot disable TLS.
    const tlsMode =
      process.env["NODE_ENV"] !== "production" &&
      process.env["DATABASE_TLS"] === "disable"
        ? "disable"
        : "verify-full";
    pool = new Pool({
      ...databaseOptions(databaseUrl, tlsMode),
      application_name: "the-true-hive-admin",
      max: 3,
      allowExitOnIdle: true,
    });
    pool.on("error", () =>
      console.error(
        "An idle inventory database connection closed unexpectedly.",
      ),
    );
    writerUrl = databaseUrl;
  }
  return pool;
}
