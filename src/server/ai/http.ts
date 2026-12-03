import type { APIRoute } from "astro";
import type { Pool } from "pg";
import type { AdminActor } from "../../domain/admin.ts";
import type { AiInventoryContext } from "../../domain/ai.ts";
import { adminError } from "../admin/errors.ts";
import { HttpInputError, readJsonBody } from "../http-input.ts";
import { extractInventoryDraft, readAiConfig } from "./adapter.ts";
import { requireAiConfig } from "./config.ts";
import { AiError } from "./errors.ts";
import { consumeAiAttempt, readAiInput } from "./guard.ts";

interface RouteDependencies {
  pool: () => Pick<Pool, "query">;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex, nofollow",
    },
  });
}

async function readContext(
  pool: Pick<Pool, "query">,
): Promise<AiInventoryContext> {
  const [supplies, products, variants] = await Promise.all([
    pool.query<AiInventoryContext["supplies"][number]>(
      "SELECT supply_key AS key,name FROM supply_items WHERE active ORDER BY supply_key LIMIT 301",
    ),
    pool.query<AiInventoryContext["products"][number]>(
      "SELECT product_key AS key,title FROM products WHERE NOT archived ORDER BY product_key LIMIT 301",
    ),
    pool.query<AiInventoryContext["variants"][number]>(
      `SELECT v.variant_key AS key,p.title,v.label FROM product_variants v
       JOIN products p ON p.product_key=v.product_key
       WHERE v.active AND NOT p.archived ORDER BY v.variant_key LIMIT 301`,
    ),
  ]);
  return {
    supplies: supplies.rows,
    products: products.rows,
    variants: variants.rows,
  };
}

export function createAiRoutes(dependencies: RouteDependencies): {
  extract: APIRoute;
  tallyPhoto: APIRoute;
} {
  function route(photo: boolean): APIRoute {
    return async (context) => {
      // Middleware owns verified sessions, host isolation and mutation CSRF checks.
      const admin = (context.locals as { admin?: AdminActor }).admin;
      if (!admin)
        return json(
          {
            error: {
              code: "UNAUTHORIZED",
              message: "Administrator authentication is required.",
            },
          },
          401,
        );
      try {
        const config = readAiConfig(dependencies.env);
        requireAiConfig(config);
        if (photo && !config.visionModel)
          throw new AiError(
            503,
            "VISION_NOT_CONFIGURED",
            "Photo tally reading is not enabled on this server. Use text or manual entry instead.",
          );
        consumeAiAttempt(admin.uid, config.rateLimitPerHour);
        if (
          !/^application\/json(?:\s*;|$)/i.test(
            context.request.headers.get("content-type") ?? "",
          )
        )
          throw new AiError(
            415,
            "INVALID_AI_INPUT",
            "Send an application/json draft request.",
          );
        const input = await readJsonBody(context.request, 12 * 1024 * 1024);
        const note = readAiInput(input);
        if (photo && (note.kind !== "sale" || !note.imageBase64))
          throw new AiError(
            400,
            "INVALID_AI_INPUT",
            "A tally photo requires a sale draft and an image.",
          );
        const inventory = await readContext(dependencies.pool());
        const draft = await extractInventoryDraft(input, inventory, {
          ...(dependencies.env ? { env: dependencies.env } : {}),
          ...(dependencies.fetch ? { fetch: dependencies.fetch } : {}),
        });
        return json({ draft });
      } catch (error) {
        const safe =
          error instanceof HttpInputError ? error : adminError(error);
        return json(
          { error: { code: safe.code, message: safe.message } },
          safe.status,
        );
      }
    };
  }
  return { extract: route(false), tallyPhoto: route(true) };
}
