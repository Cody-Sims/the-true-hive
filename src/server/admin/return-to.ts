const PARAM = "returnTo";
const PREFIX = "/inventory/";
const MAX_LENGTH = 2048;
const BASE = "https://route.invalid";

/**
 * Accepts only same-origin paths below /inventory/ (query and hash allowed).
 * Anything else, including protocol-relative or backslash tricks, control
 * characters, encoded path separators or dot segments, yields `fallback`.
 */
export function safeReturnTo(raw: unknown, fallback: string): string {
  if (
    typeof raw !== "string" ||
    raw.length > MAX_LENGTH ||
    !raw.startsWith(PREFIX) ||
    /[\\\u0000-\u0020\u007f-\u009f]/.test(raw)
  )
    return fallback;
  const pathEnd = raw.search(/[?#]/);
  const path = pathEnd === -1 ? raw : raw.slice(0, pathEnd);
  const rest = pathEnd === -1 ? "" : raw.slice(pathEnd);
  if (path.includes("%") || path.includes("//") || /%(?:00|0a|0d)/i.test(rest))
    return fallback;
  try {
    const url = new URL(raw, BASE);
    if (
      url.origin !== BASE ||
      url.pathname !== path ||
      !url.pathname.startsWith(PREFIX) ||
      /^\/inventory\/login\/?$/.test(url.pathname)
    )
      return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}

/** Path plus query of a request URL, suitable as `currentPathAndQuery` for withReturnTo. */
export function currentPathAndQuery(url: URL): string {
  return url.pathname + url.search;
}

/** Reads and validates the `returnTo` query parameter of a request URL. */
export function returnToFromUrl(url: URL, fallback: string): string {
  return safeReturnTo(url.searchParams.get(PARAM), fallback);
}

/**
 * Adds `returnTo=<current page>` to an internal link so the destination can
 * offer a Back link. An invalid current page or a non-path `href` returns
 * `href` unchanged; an existing `returnTo` on the current page is dropped so
 * links do not nest.
 */
export function withReturnTo(href: string, currentPathAndQuery: string) {
  if (!href.startsWith("/") || href.startsWith("//") || /[\\\s]/.test(href))
    return href;
  const current = safeReturnTo(currentPathAndQuery, "");
  if (!current) return href;
  const currentUrl = new URL(current, BASE);
  currentUrl.searchParams.delete(PARAM);
  const target = currentUrl.pathname + currentUrl.search + currentUrl.hash;
  const hashAt = href.indexOf("#");
  const hash = hashAt === -1 ? "" : href.slice(hashAt);
  const base = hashAt === -1 ? href : href.slice(0, hashAt);
  const joiner = base.includes("?") ? "&" : "?";
  return `${base}${joiner}${PARAM}=${encodeURIComponent(target)}${hash}`;
}
