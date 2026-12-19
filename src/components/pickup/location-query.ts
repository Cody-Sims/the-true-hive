/** `?location=` selects an inventory location; `?stock=` is the legacy name and still works. */
export function selectedLocationKey(params: URLSearchParams): string {
  const raw = params.get("location") || params.get("stock") || "";
  return raw.trim().slice(0, 80);
}

export function suppliedPickupPointsHref(key: string): string {
  const query = key ? `?location=${encodeURIComponent(key)}` : "";
  return `/inventory/locations${query}#pickup-points`;
}
