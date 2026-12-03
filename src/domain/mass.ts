export type MassUnit = "g" | "oz" | "lb" | "kg";

export class MassUnitError extends Error {
  readonly code = "INVALID_MASS";
}

const factors: Record<MassUnit, readonly [bigint, bigint]> = {
  g: [1000n, 1n],
  oz: [45359237n, 1600n],
  lb: [45359237n, 100n],
  kg: [1000000n, 1n],
};

export function decimalRatio(value: number | string): [bigint, bigint] {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "number" && !Number.isFinite(value))
  )
    throw new MassUnitError("Use a finite decimal quantity.");
  const text = String(value).trim();
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:e([+-]?\d+))?$/i.exec(
    text,
  );
  if (!match || text.length > 1024)
    throw new MassUnitError("Use a finite decimal quantity.");
  const exponent = Number(match[5] ?? 0);
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000)
    throw new MassUnitError("Decimal exponent is out of bounds.");
  const fraction = match[3] ?? match[4] ?? "";
  const coefficient =
    BigInt(`${match[2] ?? "0"}${fraction}`) * (match[1] === "-" ? -1n : 1n);
  const scale = fraction.length - exponent;
  return scale >= 0
    ? [coefficient, 10n ** BigInt(scale)]
    : [coefficient * 10n ** BigInt(-scale), 1n];
}

export function roundRatio(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new MassUnitError("Invalid mass denominator.");
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const rounded = (absolute * 2n + denominator) / (denominator * 2n);
  return negative ? -rounded : rounded;
}

export function safeMassInteger(value: bigint): number {
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  if (value < -limit || value > limit)
    throw new MassUnitError("Mass exceeds the safe integer range.");
  return Number(value);
}

function factor(unit: MassUnit): readonly [bigint, bigint] {
  if (!Object.hasOwn(factors, unit))
    throw new MassUnitError("Unsupported mass unit.");
  return factors[unit];
}

function canonical(mg: number): bigint {
  if (!Number.isSafeInteger(mg))
    throw new MassUnitError("Use a safe whole milligram quantity.");
  return BigInt(mg);
}

export function toMilligrams(
  quantity: number | string,
  unit: MassUnit,
): number {
  const [numerator, denominator] = decimalRatio(quantity);
  const [multiplier, divisor] = factor(unit);
  return safeMassInteger(
    roundRatio(numerator * multiplier, denominator * divisor),
  );
}

export function fromMilligrams(mg: number, unit: MassUnit): number {
  canonical(mg);
  const [multiplier, divisor] = factor(unit);
  return (mg / Number(multiplier)) * Number(divisor);
}

export function formatMass(
  mg: number,
  unit: "g" | "oz",
  precision = unit === "g" ? 1 : 2,
): string {
  if (!Number.isInteger(precision) || precision < 0 || precision > 6)
    throw new MassUnitError("Use a display precision between zero and six.");
  const value = canonical(mg);
  const [multiplier, divisor] = factor(unit);
  const rounded = roundRatio(
    value * divisor * 10n ** BigInt(precision),
    multiplier,
  );
  const digits = (rounded < 0n ? -rounded : rounded)
    .toString()
    .padStart(precision + 1, "0");
  const formatted = precision
    ? `${digits.slice(0, -precision)}.${digits.slice(-precision)}`
    : digits;
  return `${value < 0n ? "-" : ""}${formatted} ${unit}`;
}

export function formatDualMass(
  mg: number,
  primary: "g" | "oz" = "oz",
): { main: string; sub: string } {
  if (primary !== "g" && primary !== "oz")
    throw new MassUnitError("Unsupported display unit.");
  return {
    main: formatMass(mg, primary),
    sub: formatMass(mg, primary === "g" ? "oz" : "g"),
  };
}
