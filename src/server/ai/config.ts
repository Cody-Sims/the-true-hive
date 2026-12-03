import { isIP } from "node:net";
import { AiError } from "./errors.ts";

export type AiConfig =
  | { enabled: false }
  | {
      enabled: true;
      baseUrl: string;
      apiKey: string;
      textModel: string;
      visionModel?: string;
      timeoutMs: number;
      maxTokens: number;
      rateLimitPerHour: number;
      httpReferer?: string;
      appTitle?: string;
    };

function invalid(): never {
  throw new AiError(
    503,
    "AI_CONFIGURATION",
    "AI extraction is not configured correctly.",
  );
}

function printable(value: string | undefined, max: number): string {
  if (
    !value ||
    value.length > max ||
    !/^[\x20-\x7e]+$/.test(value) ||
    !value.trim()
  )
    invalid();
  return value;
}

function endpoint(value: string | undefined): string {
  if (!value || value.length > 2000) invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    invalid();
  }
  const host = url.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[?#]/.test(value) ||
    (!host.includes(".") && !isIP(host)) ||
    /(^|\.)(localhost|local|internal|lan|home|invalid)$/.test(host) ||
    host === "metadata.google.internal" ||
    host.endsWith(".home.arpa")
  )
    invalid();
  if (isIP(host) === 4) {
    const [a = 0, b = 0] = host.split(".").map(Number);
    if (
      [0, 10, 127].includes(a) ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || b === 0)) ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19))
    )
      invalid();
  } else if (isIP(host) === 6 && !/^[23][0-9a-f]{3}:/.test(host)) {
    invalid();
  }
  return url.href.replace(/\/+$/, "");
}

export function readAiConfig(
  env: Record<string, string | undefined> = process.env,
): AiConfig {
  const flag = env["AI_WORKFLOWS_ENABLED"] ?? "false";
  if (flag !== "true" && flag !== "false") invalid();
  if (flag === "false") return { enabled: false };
  function number(name: string, fallback: number, min: number, max: number) {
    const value = env[name] ?? String(fallback);
    if (!/^\d+$/.test(value) || Number(value) < min || Number(value) > max)
      invalid();
    return Number(value);
  }
  const visionModel = env["AI_VISION_MODEL"];
  const httpReferer = env["AI_HTTP_REFERER"];
  const appTitle = env["AI_APP_TITLE"];
  return {
    enabled: true,
    baseUrl: endpoint(env["AI_BASE_URL"]),
    apiKey: printable(env["AI_API_KEY"], 512),
    textModel: printable(env["AI_TEXT_MODEL"], 160),
    ...(visionModel ? { visionModel: printable(visionModel, 160) } : {}),
    timeoutMs: number("AI_TIMEOUT_MS", 25000, 3000, 60000),
    maxTokens: number("AI_MAX_TOKENS", 1500, 256, 4096),
    rateLimitPerHour: number("AI_RATE_LIMIT_PER_HOUR", 60, 1, 500),
    ...(httpReferer !== undefined
      ? { httpReferer: printable(httpReferer, 200) }
      : {}),
    ...(appTitle !== undefined ? { appTitle: printable(appTitle, 200) } : {}),
  };
}

export function requireAiConfig(
  config: AiConfig,
): asserts config is Extract<AiConfig, { enabled: true }> {
  if (!config.enabled)
    throw new AiError(503, "AI_DISABLED", "AI extraction is not enabled.");
}
