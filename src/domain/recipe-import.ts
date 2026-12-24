export interface RecipeSheetLine {
  name: string;
  grams: number;
}

export interface RecipeSheet {
  title: string;
  lines: RecipeSheetLine[];
}

const units = String.raw`(\d+(?:\.\d{1,3})?)\s+(\d+(?:\.\d{1,3})?)\s+(\d+(?:\.\d{1,3})?)`;
const oil = new RegExp(
  String.raw`^(\d+)\s+(.+?)\s+(\d+(?:\.\d{1,3})?)\s+${units}$`,
);
const totals = new RegExp(
  String.raw`^Totals\s+(\d+(?:\.\d{1,3})?)\s+${units}$`,
  "i",
);
const massRow = new RegExp(String.raw`^(.+?)\s+${units}$`);
const normalized = (name: string) =>
  name.trim().replace(/\s+/g, " ").toLowerCase();
const usableMass = (value: number) => value > 0 && value <= 100_000;

export function parseRecipeSheet(text: string): RecipeSheet {
  const invalid = () =>
    new Error(
      "Could not verify the formula table. Use a text-based SoapCalc-style PDF or enter the weights manually.",
    );
  if (text.length > 32_000) throw invalid();
  const rows = text
    .split(/\r?\n/)
    .map((row) => row.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const start = rows.findIndex((row) =>
    /Oil\s*\/\s*Fat.*%.*Pounds.*Ounces.*Grams/i.test(row),
  );
  const end = rows.findIndex((row, index) => index > start && totals.test(row));
  if (start < 1 || end <= start + 1 || end - start > 31) throw invalid();
  const lines: RecipeSheetLine[] = [];
  const seen = new Set<string>();
  const add = (name: string, grams: number) => {
    const key = normalized(name);
    if (
      !usableMass(grams) ||
      seen.has(key) ||
      !key ||
      name.length > 160 ||
      /[<>]/.test(name)
    )
      throw invalid();
    seen.add(key);
    lines.push({ name, grams });
  };
  let percentSum = 0;
  for (const [index, row] of rows.slice(start + 1, end).entries()) {
    const match = oil.exec(row);
    if (!match || Number(match[1]) !== index + 1 || Number(match[3]) <= 0)
      throw invalid();
    add(match[2]!, Number(match[6]));
    percentSum += Number(match[3]);
  }
  const total = totals.exec(rows[end]!)!;
  const oilGrams = Number(total[4]);
  const oilSum = lines.reduce((sum, line) => sum + line.grams, 0);
  const tolerance = 0.01 * lines.length + 0.001;
  if (
    Math.abs(oilSum - oilGrams) > tolerance ||
    Math.abs(percentSum - 100) > tolerance ||
    Math.abs(Number(total[1]) - 100) > 0.01
  )
    throw invalid();

  const summary = new Map<string, RecipeSheetLine>();
  for (const row of rows.slice(0, start)) {
    const match = massRow.exec(row);
    if (!match) continue;
    const name = match[1]!;
    const key = /^lye\s*[-–]\s*(?:NaOH|KOH)$/i.test(name)
      ? "lye"
      : normalized(name);
    if (!["water", "lye", "oils", "fragrance"].includes(key)) continue;
    if (summary.has(key)) throw invalid();
    summary.set(key, { name, grams: Number(match[4]) });
  }
  if (
    !summary.has("water") ||
    !summary.has("lye") ||
    !summary.has("fragrance") ||
    Math.abs((summary.get("oils")?.grams ?? -1) - oilGrams) > 0.01
  )
    throw invalid();
  for (const key of ["water", "lye", "fragrance"]) {
    const line = summary.get(key);
    if (line && (key !== "fragrance" || line.grams !== 0))
      add(line.name, line.grams);
  }
  return { title: rows[0]!.slice(0, 160), lines };
}

export function suggestSupplyKey(
  name: string,
  supplies: readonly { key: string; name: string }[],
): string {
  const matches = supplies.filter(
    (supply) => normalized(supply.name) === normalized(name),
  );
  return matches.length === 1 ? matches[0]!.key : "";
}
