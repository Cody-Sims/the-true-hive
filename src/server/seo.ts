const publicSeoPaths = [
  "/",
  "/goods",
  "/about",
  "/services",
  "/contact",
  "/privacy",
  "/accessibility",
] as const;

const productPath = /^\/goods\/[a-z0-9][a-z0-9-]{0,79}$/;

export function canonicalPublicPath(url: URL): string | null {
  const path = url.pathname.replace(/\/$/, "") || "/";
  if (path === "/goods" && url.searchParams.has("q")) return null;
  return publicSeoPaths.some((entry) => entry === path) ||
    productPath.test(path)
    ? path
    : null;
}

export function sitemapPaths(slugs: readonly string[]): string[] {
  return [
    ...publicSeoPaths,
    ...new Set(
      slugs
        .map((slug) => `/goods/${slug}`)
        .filter((path) => productPath.test(path)),
    ),
  ];
}
