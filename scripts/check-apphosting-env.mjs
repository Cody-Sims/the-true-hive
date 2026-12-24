import { readAppHostingUpstreamHost } from "../src/server/apphosting.ts";
import { readReconcileIntervalSeconds } from "../src/server/commerce/reconcile-scheduler.ts";
import { readConfig } from "../src/server/config.ts";
import { readProductImagesConfig } from "../src/server/media/config.ts";
import { readUatAccessCode, uatOrigin } from "../src/server/uat-access.ts";

const productionOrigin = "https://thetruehive.com";
const productionFirebaseProject = "the-true-hive";
const uatFirebaseProject = "the-true-hive-uat";

function check(phase, environment) {
  if (phase !== "build" && phase !== "runtime") {
    throw new Error("Specify the build or runtime phase.");
  }
  const tier = environment.HIVE_HOSTING_ENV;
  if (tier !== "uat" && tier !== "production") {
    throw new Error("Set HIVE_HOSTING_ENV to uat or production.");
  }
  const siteUrl = environment.SITE_URL;
  if (!siteUrl) throw new Error("Set SITE_URL explicitly for App Hosting.");
  const site = readConfig(environment);
  if (siteUrl !== site.siteOrigin || !siteUrl.startsWith("https://")) {
    throw new Error("SITE_URL must be an exact HTTPS origin.");
  }
  if (tier === "production" && siteUrl !== productionOrigin) {
    throw new Error("Production SITE_URL must use the canonical origin.");
  }
  if (tier === "uat") {
    if (siteUrl !== uatOrigin)
      throw new Error("UAT must use the canonical UAT origin.");
    if (site.indexable) throw new Error("UAT cannot be indexable.");
    if (
      ![undefined, "disabled", "stripe-test"].includes(
        environment.CHECKOUT_MODE,
      )
    ) {
      throw new Error("UAT checkout must be disabled or use Stripe test mode.");
    }
  }
  if (readReconcileIntervalSeconds(environment) !== 0) {
    throw new Error(
      "Disable in-process checkout reconciliation on App Hosting.",
    );
  }
  if (phase === "build") return;
  readProductImagesConfig(environment);
  if (tier === "uat" && !readUatAccessCode(environment)) {
    throw new Error(
      "Set UAT_TESTER_GATE to a 32-byte hex access code using Secret Manager.",
    );
  }
  readAppHostingUpstreamHost(environment);
  const expectedProject =
    tier === "uat" ? uatFirebaseProject : productionFirebaseProject;
  if (
    (environment.INVENTORY_ENABLED === "true" ||
      environment.FIREBASE_PROJECT_ID) &&
    environment.FIREBASE_PROJECT_ID !== expectedProject
  ) {
    throw new Error(
      `${tier === "uat" ? "UAT" : "Production"} must use its own Firebase project.`,
    );
  }
  if (
    (tier === "production" || site.catalogSource === "database") &&
    (site.catalogSource !== "database" || !site.databaseUrl)
  ) {
    throw new Error(
      "Set CATALOG_SOURCE=database and its environment-specific DATABASE_URL.",
    );
  }
  if (site.catalogSource === "database" && site.databaseTls !== "verify-full") {
    throw new Error("App Hosting database connections must verify TLS.");
  }
}

try {
  check(process.argv[2], process.env);
} catch (error) {
  console.error(`App Hosting preflight: ${error.message}`);
  process.exitCode = 1;
}
