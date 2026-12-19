export const LOOKUP_NOT_FOUND =
  "We couldn't find that order. Check the order number and the email used at checkout.";

export function normalizeReference(value: string) {
  return value.trim().replace(/^#/, "").replace(/\s+/g, "").toUpperCase();
}

export function retryHint(header: string | null) {
  const seconds = Number(header);
  if (!header || !Number.isFinite(seconds) || seconds <= 0)
    return "a few minutes";
  if (seconds <= 60) return "a minute";
  return `about ${Math.ceil(Math.min(seconds, 3600) / 60)} minutes`;
}
