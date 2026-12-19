export function readAppHostingUpstreamHost(
  environment: NodeJS.ProcessEnv,
): string {
  const host = environment["APP_HOSTING_UPSTREAM_HOST"];
  if (!host || !/^[a-z0-9][a-z0-9-]*\.[a-z][a-z0-9-]*\.run\.app$/.test(host)) {
    throw new Error(
      "Set APP_HOSTING_UPSTREAM_HOST to the exact Cloud Run service hostname.",
    );
  }
  return host;
}

export function normalizeAppHostingRequestHost(
  request: Request,
  origin: string,
  environment: NodeJS.ProcessEnv = process.env,
): void {
  const tier = environment["HIVE_HOSTING_ENV"];
  if (tier !== "uat" && tier !== "production") return;
  const canonicalHost = new URL(origin).host;
  // App Hosting invokes the IAM-protected service at its run.app hostname.
  if (
    request.headers.get("host") === readAppHostingUpstreamHost(environment) &&
    request.headers.get("x-forwarded-host") === canonicalHost &&
    request.headers.get("x-forwarded-proto") === "https" &&
    new URL(request.url).origin === origin
  ) {
    request.headers.set("host", canonicalHost);
  }
}
