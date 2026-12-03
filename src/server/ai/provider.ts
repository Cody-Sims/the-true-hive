import type { AiConfig } from "./config.ts";
import { AiError } from "./errors.ts";
import { parseFailed } from "./guard.ts";

const MAX_RESPONSE_BYTES = 262_144;

async function readResponse(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  if (
    response.redirected ||
    (response.status >= 300 && response.status < 400)
  ) {
    await response.body?.cancel().catch(() => {});
    throw new AiError(
      503,
      "AI_UNAVAILABLE",
      "AI extraction is temporarily unavailable.",
    );
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    if (response.status === 429)
      throw new AiError(
        429,
        "AI_UPSTREAM_RATE_LIMITED",
        "AI is busy. Retry later or use manual entry.",
      );
    throw new AiError(
      503,
      "AI_UNAVAILABLE",
      "AI extraction is temporarily unavailable.",
    );
  }
  if (
    !/^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;|$)/i.test(
      response.headers.get("content-type") ?? "",
    ) ||
    Number(response.headers.get("content-length")) > MAX_RESPONSE_BYTES
  ) {
    await response.body?.cancel().catch(() => {});
    parseFailed();
  }
  if (!response.body) parseFailed();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        parseFailed();
      }
      chunks.push(value);
    }
    signal.throwIfAborted();
    try {
      const envelope = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          Buffer.concat(chunks, bytes),
        ),
      );
      const content = envelope?.choices?.[0]?.message?.content;
      if (typeof content !== "string") parseFailed();
      let json = content.trim();
      if (json.startsWith("```") && json.endsWith("```")) {
        json = json.slice(3, -3);
        if (json.startsWith("json")) json = json.slice(4);
      }
      return JSON.parse(json);
    } catch (error) {
      if (error instanceof AiError) throw error;
      parseFailed();
    }
  } finally {
    signal.removeEventListener("abort", abort);
    reader.releaseLock();
  }
}

export async function completeJson(
  config: Extract<AiConfig, { enabled: true }>,
  messages: unknown[],
  vision: boolean,
  fetcher: typeof fetch = fetch,
): Promise<unknown> {
  const controller = new AbortController();
  const timeout = new AiError(
    504,
    "AI_TIMEOUT",
    "AI extraction timed out. Retry or use manual entry.",
  );
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort(timeout);
      reject(timeout);
    }, config.timeoutMs);
  });
  const request = async () => {
    const response = await fetcher(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
        ...(config.httpReferer ? { "HTTP-Referer": config.httpReferer } : {}),
        ...(config.appTitle ? { "X-Title": config.appTitle } : {}),
      },
      body: JSON.stringify({
        model: vision ? config.visionModel : config.textModel,
        messages,
        max_tokens: config.maxTokens,
        temperature: 0.1,
        response_format: { type: "json_object" },
      }),
    });
    if (controller.signal.aborted) {
      await response.body?.cancel().catch(() => {});
      throw timeout;
    }
    return readResponse(response, controller.signal);
  };
  try {
    return await Promise.race([request(), deadline]);
  } catch (error) {
    if (controller.signal.aborted) throw timeout;
    if (error instanceof AiError) throw error;
    throw new AiError(
      503,
      "AI_UNAVAILABLE",
      "AI extraction is temporarily unavailable.",
    );
  } finally {
    clearTimeout(timer!);
  }
}
