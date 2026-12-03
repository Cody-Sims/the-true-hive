import type {
  AiDraftKind,
  AiInventoryContext,
  AiInventoryDraft,
} from "../../domain/ai.ts";
import { AiError } from "./errors.ts";
import { createAttemptLimiter } from "../auth/limiter.ts";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, keys: string[]) {
  return Object.keys(value).every((key) => keys.includes(key));
}

function string(value: unknown, max: number): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= max
  );
}

export function readAiInput(input: unknown): {
  kind: AiDraftKind;
  text: string;
  imageBase64?: string;
} {
  if (
    record(input) &&
    typeof input["imageBase64"] === "string" &&
    input["imageBase64"].length > 11_184_840
  )
    throw new AiError(
      413,
      "IMAGE_TOO_LARGE",
      "The image must be at most 8 MiB.",
    );
  if (
    !record(input) ||
    !onlyKeys(input, ["kind", "text", "imageBase64"]) ||
    typeof input["kind"] !== "string" ||
    !["batch", "sale", "product"].includes(input["kind"]) ||
    (input["text"] !== undefined &&
      (typeof input["text"] !== "string" || input["text"].length > 4000)) ||
    (input["imageBase64"] !== undefined &&
      (typeof input["imageBase64"] !== "string" ||
        !/^(?:data:image\/(?:jpeg|png|webp);base64,)?[A-Za-z0-9+/]+={0,2}$/.test(
          input["imageBase64"],
        ))) ||
    ((typeof input["text"] !== "string" || !input["text"].trim()) &&
      !input["imageBase64"])
  )
    throw new AiError(
      400,
      "INVALID_AI_INPUT",
      "Use a batch, sale or product draft with at most 4,000 text characters or a base64 JPEG, PNG or WebP image.",
    );
  const text =
    typeof input["text"] === "string"
      ? input["text"].replace(/\0/g, "").toWellFormed()
      : "";
  if (!text.trim() && !input["imageBase64"])
    throw new AiError(400, "INVALID_AI_INPUT", "Provide a note or an image.");
  return {
    kind: input["kind"] as AiDraftKind,
    text,
    ...(typeof input["imageBase64"] === "string"
      ? { imageBase64: input["imageBase64"] }
      : {}),
  };
}

const attempts = new Map<
  string,
  {
    limit: number;
    expires: number;
    limiter: ReturnType<typeof createAttemptLimiter>;
  }
>();

export function consumeAiAttempt(uid: string, limit: number): void {
  const now = Date.now();
  for (const [key, entry] of attempts) {
    if (entry.expires <= now) attempts.delete(key);
  }
  let entry = attempts.get(uid);
  if (!entry || entry.limit !== limit) {
    if (!entry && attempts.size >= 5000)
      throw new AiError(
        429,
        "RATE_LIMITED",
        "AI extraction is busy. Retry later.",
      );
    entry = {
      limit,
      expires: now + 3_600_000,
      limiter: createAttemptLimiter(limit, 3_600_000),
    };
    attempts.set(uid, entry);
  }
  try {
    entry.limiter.consume();
  } catch {
    throw new AiError(
      429,
      "RATE_LIMITED",
      "The hourly AI extraction limit was reached. Use manual entry or retry later.",
    );
  }
}

export function grounding(context: AiInventoryContext): string {
  const safe: AiInventoryContext = { supplies: [], variants: [], products: [] };
  for (const [group, fields] of [
    ["supplies", ["name"]],
    ["variants", ["title", "label"]],
    ["products", ["title"]],
  ] as const) {
    const rows = context?.[group];
    if (!Array.isArray(rows) || rows.length > 300)
      throw new AiError(
        400,
        "AI_CONTEXT_INVALID",
        "The inventory grounding snapshot is too large or invalid.",
      );
    const seen = new Set<string>();
    for (const entry of rows) {
      const row: unknown = entry;
      if (
        !record(row) ||
        !string(row["key"], 160) ||
        seen.has(row["key"]) ||
        fields.some((field) => !string(row[field], 300))
      )
        throw new AiError(
          400,
          "AI_CONTEXT_INVALID",
          "The inventory grounding snapshot is too large or invalid.",
        );
      seen.add(row["key"]);
      (safe[group] as Record<string, string>[]).push(
        Object.fromEntries(
          ["key", ...fields].map((field) => [field, row[field] as string]),
        ),
      );
    }
  }
  const result = JSON.stringify(safe)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e");
  if (result.length > 16000)
    throw new AiError(
      400,
      "AI_CONTEXT_INVALID",
      "The inventory grounding snapshot is too large or invalid.",
    );
  return result;
}

export function untrustedNote(text: string): string {
  return `<untrusted_operator_note>${text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</untrusted_operator_note>`;
}

export function parseFailed(): never {
  throw new AiError(
    502,
    "AI_PARSE_FAILED",
    "AI returned an invalid draft. Use manual entry or retry.",
  );
}

function words(value: string): string[] {
  return (
    value
      .toLowerCase()
      .replace(/bars\b/g, "bar")
      .replace(/wolves\b/g, "wolf")
      .match(/[a-z0-9]+/g) ?? []
  );
}

function nameMatches(
  rows: { key: string; name: string }[],
  text: string,
): { key: string; name: string }[] {
  const mentioned = words(text);
  const tokens = (name: string) =>
    words(name).filter((word) => !["the", "a", "an", "of"].includes(word));
  const exact = rows.filter((row) => {
    const name = tokens(row.name);
    return name.length > 0 && name.every((word) => mentioned.includes(word));
  });
  return exact.length
    ? exact
    : rows.filter((row) =>
        tokens(row.name).some((word) => mentioned.includes(word)),
      );
}

export function validateDraft(
  value: unknown,
  kind: AiDraftKind,
  context: AiInventoryContext,
  sourceText?: string,
): AiInventoryDraft {
  if (
    !record(value) ||
    !onlyKeys(value, ["kind", "summary", "lines", "warnings"]) ||
    value["kind"] !== kind ||
    !string(value["summary"], 2000) ||
    !Array.isArray(value["lines"]) ||
    value["lines"].length > 100 ||
    !Array.isArray(value["warnings"]) ||
    value["warnings"].length > 20 ||
    value["warnings"].some((warning: unknown) => !string(warning, 500))
  )
    parseFailed();
  const seen = new Set<string>();
  const lines: AiInventoryDraft["lines"] = [];
  for (const line of value["lines"]) {
    if (
      !record(line) ||
      !onlyKeys(line, [
        "raw",
        "variantKey",
        "productKey",
        "supplyKey",
        "quantity",
        "unit",
        "ambiguous",
      ]) ||
      !string(line["raw"], 1000) ||
      typeof line["quantity"] !== "number" ||
      !Number.isFinite(line["quantity"]) ||
      line["quantity"] <= 0 ||
      line["quantity"] > 1_000_000_000 ||
      (line["unit"] !== undefined && !string(line["unit"], 32)) ||
      (line["ambiguous"] !== undefined &&
        typeof line["ambiguous"] !== "boolean")
    )
      parseFailed();
    for (const [field, rows] of [
      ["variantKey", context.variants],
      ["productKey", context.products],
      ["supplyKey", context.supplies],
    ] as const) {
      const key = line[field];
      if (key === undefined) continue;
      const identity = `${field}:${String(key)}`;
      if (
        typeof key !== "string" ||
        !rows.some((row) => row.key === key) ||
        seen.has(identity)
      )
        parseFailed();
      seen.add(identity);
    }
    let ambiguous = line["ambiguous"] === true;
    for (const [field, rows] of [
      ["supplyKey", context.supplies],
      [
        "productKey",
        context.products.map((product) => ({
          key: product.key,
          name: product.title,
        })),
      ],
    ] as const) {
      if (line[field] === undefined) continue;
      const matches = nameMatches(rows, line["raw"]);
      if (
        matches.length !== 1 ||
        matches[0]?.key !== line[field] ||
        (sourceText !== undefined &&
          !nameMatches(rows, sourceText).some((row) => row.key === line[field]))
      )
        ambiguous = true;
    }
    if (line["variantKey"]) {
      const selected = context.variants.find(
        (variant) => variant.key === line["variantKey"],
      )!;
      const productRows = [
        ...new Map(
          context.variants.map((variant) => [
            variant.title.toLowerCase(),
            { key: variant.title.toLowerCase(), name: variant.title },
          ]),
        ).values(),
      ];
      const selectedTitleKey = selected.title.toLowerCase();
      const productMatches = nameMatches(productRows, line["raw"]);
      if (
        productRows.length > 1 &&
        (productMatches.length !== 1 ||
          productMatches[0]?.key !== selectedTitleKey ||
          (sourceText !== undefined &&
            !nameMatches(productRows, sourceText).some(
              (row) => row.key === selectedTitleKey,
            )))
      )
        ambiguous = true;
      const alternatives = context.variants.filter(
        (variant) =>
          variant.title.toLowerCase() === selected.title.toLowerCase(),
      );
      const labelMatches = (text: string) =>
        alternatives.filter((variant) => {
          const rawWords = words(text);
          const labelWords = words(variant.label).filter(
            (word) =>
              !/^\d+$/.test(word) &&
              !["oz", "g", "gram", "grams"].includes(word),
          );
          return (
            labelWords.length > 0 &&
            labelWords.every((word) => rawWords.includes(word))
          );
        });
      const matches = labelMatches(line["raw"]);
      if (
        alternatives.length > 1 &&
        (matches.length !== 1 ||
          matches[0]?.key !== selected.key ||
          (sourceText !== undefined &&
            !labelMatches(sourceText).some(
              (variant) => variant.key === selected.key,
            )))
      )
        ambiguous = true;
    } else if (line["productKey"] && kind !== "product") {
      const product = context.products.find(
        (row) => row.key === line["productKey"],
      )!;
      if (
        context.variants.filter(
          (row) => row.title.toLowerCase() === product.title.toLowerCase(),
        ).length > 1
      )
        ambiguous = true;
    }
    lines.push({
      raw: line["raw"],
      quantity: line["quantity"],
      ...(line["unit"] !== undefined ? { unit: line["unit"] } : {}),
      ...(ambiguous
        ? { ambiguous: true }
        : {
            ...(line["variantKey"] !== undefined
              ? { variantKey: line["variantKey"] as string }
              : {}),
            ...(line["productKey"] !== undefined
              ? { productKey: line["productKey"] as string }
              : {}),
            ...(line["supplyKey"] !== undefined
              ? { supplyKey: line["supplyKey"] as string }
              : {}),
          }),
    });
  }
  const warnings = [...value["warnings"]] as string[];
  if (
    lines.some(
      (line) =>
        line.ambiguous ||
        (!line.variantKey && !line.productKey && !line.supplyKey),
    )
  )
    warnings.push("Review unresolved or ambiguous lines before confirming.");
  return {
    kind,
    summary: value["summary"],
    lines,
    warnings: [...new Set(warnings)],
  };
}
