import { expect, test } from "@playwright/test";

test("a missing page sends one CSP nonce for its header and inline scripts", async ({
  request,
}) => {
  const response = await request.get("/definitely-missing-page");
  expect(response.status()).toBe(404);
  const csp = response.headers()["content-security-policy"] ?? "";
  const headerNonce = /'nonce-([^']+)'/.exec(csp)?.[1];
  const body = await response.text();
  const bodyNonces = [...body.matchAll(/<script[^>]*\snonce="([^"]+)"/g)].map(
    (match) => match[1],
  );
  expect(bodyNonces.length).toBeGreaterThan(0);
  for (const nonce of bodyNonces) expect(nonce).toBe(headerNonce);
});
