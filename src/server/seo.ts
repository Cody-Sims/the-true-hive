const publicSeoPaths = [
  "/",
  "/goods",
  "/about",
  "/services",
  "/contact",
  "/privacy",
  "/refunds",
  "/pickup",
  "/accessibility",
] as const;

const productPath = /^\/goods\/[a-z0-9][a-z0-9-]{0,79}$/;

export interface Breadcrumb {
  name: string;
  href?: string;
}

export function breadcrumbStructuredData(
  canonical: string,
  breadcrumbs: readonly Breadcrumb[],
) {
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: breadcrumbs.map(({ name, href }, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name,
      item: href ? new URL(href, canonical).href : canonical,
    })),
  };
}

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
