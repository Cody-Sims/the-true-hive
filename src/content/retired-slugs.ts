// Old product slug -> current product slug. Add an entry when a product's slug
// changes so saved links keep working; the target must be a live catalog slug.
export const retiredProductSlugs: Record<string, string> = {};

export function retiredSlugTarget(
  slug: unknown,
  map: Record<string, string> = retiredProductSlugs,
): string | null {
  if (typeof slug !== "string" || !Object.hasOwn(map, slug)) return null;
  const target = map[slug];
  return target && target !== slug ? target : null;
}
