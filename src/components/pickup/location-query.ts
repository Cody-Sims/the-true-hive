/** `?location=` selects an inventory location; `?stock=` is the legacy name and still works. */
export function selectedLocationKey(params: URLSearchParams): string {
  const raw = params.get("location") || params.get("stock") || "";
  return raw.trim().slice(0, 80);
}

export function writeSelectedLocation(url: URL, key: string): void {
  url.searchParams.delete("stock");
  if (key) url.searchParams.set("location", key);
  else url.searchParams.delete("location");
}
