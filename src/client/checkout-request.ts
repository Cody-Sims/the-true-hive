async function requestWithBuyerAccess(
  endpoint: string,
  body: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<Response> {
  const send = options.fetch ?? fetch;
  const common: RequestInit = {
    method: "POST",
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: options.signal ?? AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json", Accept: "application/json" },
  };
  const preflight = await send("/api/checkout/access", {
    ...common,
    body: "{}",
  });
  if (!preflight.ok) return preflight;
  const result: unknown = await preflight.json();
  if (
    !result ||
    typeof result !== "object" ||
    Array.isArray(result) ||
    Object.keys(result).some((key) => !["ready", "csrfToken"].includes(key)) ||
    !("ready" in result) ||
    result.ready !== true ||
    !("csrfToken" in result) ||
    typeof result.csrfToken !== "string" ||
    !/^[A-Za-z0-9_-]{43}$/.test(result.csrfToken)
  )
    throw new Error("Checkout browser access could not be verified.");
  return send(endpoint, {
    ...common,
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Pickup-CSRF": result.csrfToken,
    },
    body,
  });
}

export async function requestCheckout(
  body: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<Response> {
  return requestWithBuyerAccess("/api/checkout", body, options);
}

export async function requestFreeBarRedemption(
  body: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<Response> {
  return requestWithBuyerAccess("/api/rewards/redeem", body, options);
}

export async function requestCartQuote(
  payload: {
    lines: { variantKey: string; quantity: number }[];
    code?: string | null;
  },
  options: { fetch?: typeof fetch; signal?: AbortSignal } = {},
): Promise<Response> {
  const send = options.fetch ?? fetch;
  const body: Record<string, unknown> = {
    lines: payload.lines.map(({ variantKey, quantity }) => ({
      variantKey,
      quantity,
    })),
  };
  if (payload.code) body["code"] = payload.code;
  return send("/api/cart/quote", {
    method: "POST",
    mode: "same-origin",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    signal: options.signal ?? AbortSignal.timeout(15_000),
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
}
