/** Lowercase url-safe record key from a display name: "Main Studio (Storage)" -> "main-studio-storage". */
export function slugifyKey(text: unknown, max = 80): string {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, max)
    .replace(/-+$/, "");
}
