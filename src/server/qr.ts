export class QrInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QrInputError";
  }
}

export type QrEccLevel = "M" | "L";

export interface QrEncodeOptions {
  ecc?: QrEccLevel;
}

export interface QrSvgOptions {
  label?: string;
  size?: number;
  ecc?: QrEccLevel;
}

interface VersionSpec {
  version: number;
  ecc: QrEccLevel;
  eccFormatBits: number;
  blocks: number;
  dataPerBlock: number;
  ecPerBlock: number;
  maxBytes: number;
}

// ISO/IEC 18004 Table 7 & Table 9 (Byte mode, Versions 1-6, ECC Level M and L).
const VERSION_SPECS: Record<QrEccLevel, readonly VersionSpec[]> = {
  M: [
    {
      version: 1,
      ecc: "M",
      eccFormatBits: 0b00,
      blocks: 1,
      dataPerBlock: 16,
      ecPerBlock: 10,
      maxBytes: 14,
    },
    {
      version: 2,
      ecc: "M",
      eccFormatBits: 0b00,
      blocks: 1,
      dataPerBlock: 28,
      ecPerBlock: 16,
      maxBytes: 26,
    },
    {
      version: 3,
      ecc: "M",
      eccFormatBits: 0b00,
      blocks: 1,
      dataPerBlock: 44,
      ecPerBlock: 26,
      maxBytes: 42,
    },
    {
      version: 4,
      ecc: "M",
      eccFormatBits: 0b00,
      blocks: 2,
      dataPerBlock: 32,
      ecPerBlock: 18,
      maxBytes: 62,
    },
    {
      version: 5,
      ecc: "M",
      eccFormatBits: 0b00,
      blocks: 2,
      dataPerBlock: 43,
      ecPerBlock: 24,
      maxBytes: 84,
    },
    {
      version: 6,
      ecc: "M",
      eccFormatBits: 0b00,
      blocks: 4,
      dataPerBlock: 27,
      ecPerBlock: 16,
      maxBytes: 106,
    },
  ],
  L: [
    {
      version: 1,
      ecc: "L",
      eccFormatBits: 0b01,
      blocks: 1,
      dataPerBlock: 19,
      ecPerBlock: 7,
      maxBytes: 17,
    },
    {
      version: 2,
      ecc: "L",
      eccFormatBits: 0b01,
      blocks: 1,
      dataPerBlock: 34,
      ecPerBlock: 10,
      maxBytes: 32,
    },
    {
      version: 3,
      ecc: "L",
      eccFormatBits: 0b01,
      blocks: 1,
      dataPerBlock: 55,
      ecPerBlock: 15,
      maxBytes: 53,
    },
    {
      version: 4,
      ecc: "L",
      eccFormatBits: 0b01,
      blocks: 1,
      dataPerBlock: 80,
      ecPerBlock: 20,
      maxBytes: 78,
    },
    {
      version: 5,
      ecc: "L",
      eccFormatBits: 0b01,
      blocks: 1,
      dataPerBlock: 108,
      ecPerBlock: 26,
      maxBytes: 106,
    },
    {
      version: 6,
      ecc: "L",
      eccFormatBits: 0b01,
      blocks: 2,
      dataPerBlock: 68,
      ecPerBlock: 18,
      maxBytes: 134,
    },
  ],
};

// GF(256) lookup tables with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]!;
  }
}

const generatorCache = new Map<number, Uint8Array>();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(ecCount: number): Uint8Array {
  const cached = generatorCache.get(ecCount);
  if (cached) return cached;
  let poly: Uint8Array<ArrayBufferLike> = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    const root = GF_EXP[i]!;
    const next = new Uint8Array(poly.length + 1);
    for (let j = 0; j < poly.length; j++) {
      const coeff = poly[j]!;
      next[j]! ^= coeff;
      next[j + 1]! ^= gfMul(coeff, root);
    }
    poly = next;
  }
  generatorCache.set(ecCount, poly);
  return poly;
}

function rsRemainder(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ rem[0]!;
    for (let j = 0; j < ecCount - 1; j++) {
      rem[j] = rem[j + 1]! ^ gfMul(gen[j + 1]!, factor);
    }
    rem[ecCount - 1] = gfMul(gen[ecCount]!, factor);
  }
  return rem;
}

function validateAndSelectSpec(
  text: string,
  requestedEcc?: QrEccLevel,
): { bytes: Uint8Array; spec: VersionSpec } {
  if (typeof text !== "string" || !text.isWellFormed()) {
    throw new QrInputError(
      "QR input must be a well-formed printable UTF-8 string.",
    );
  }
  if (
    requestedEcc !== undefined &&
    requestedEcc !== "M" &&
    requestedEcc !== "L"
  ) {
    throw new QrInputError("QR error-correction level must be M or L.");
  }
  const chars = Array.from(text);
  if (chars.length < 1 || chars.length > 100) {
    throw new QrInputError(
      "QR input must contain 1 to 100 printable UTF-8 characters.",
    );
  }
  for (const ch of chars) {
    const cp = ch.codePointAt(0)!;
    if (
      cp < 0x20 ||
      (cp >= 0x7f && cp <= 0x9f) ||
      cp === 0x2028 ||
      cp === 0x2029
    ) {
      throw new QrInputError(
        "QR input must contain only printable UTF-8 characters without control codes.",
      );
    }
  }

  const bytes = new TextEncoder().encode(text);
  if (requestedEcc) {
    const match = VERSION_SPECS[requestedEcc].find(
      (candidate) => bytes.length <= candidate.maxBytes,
    );
    if (!match) {
      throw new QrInputError(
        `QR input exceeds Version 6 ECC Level ${requestedEcc} byte capacity.`,
      );
    }
    return { bytes, spec: match };
  }

  const matchM = VERSION_SPECS.M.find(
    (candidate) => bytes.length <= candidate.maxBytes,
  );
  if (matchM) return { bytes, spec: matchM };

  const matchL = VERSION_SPECS.L.find(
    (candidate) => bytes.length <= candidate.maxBytes,
  );
  if (matchL) return { bytes, spec: matchL };

  throw new QrInputError(
    "QR input exceeds Version 6 UTF-8 byte capacity (maximum 134 bytes).",
  );
}

function buildDataCodewords(bytes: Uint8Array, spec: VersionSpec): Uint8Array {
  const totalDataCodewords = spec.blocks * spec.dataPerBlock;
  const totalDataBits = totalDataCodewords * 8;
  const bits: number[] = [];

  const pushBits = (value: number, bitLength: number) => {
    for (let i = bitLength - 1; i >= 0; i--) {
      bits.push((value >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + 8-bit character count (Versions 1-9).
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const byte of bytes) {
    pushBits(byte, 8);
  }

  // Up to 4 zero terminator bits, then pad to byte boundary.
  const terminator = Math.min(4, totalDataBits - bits.length);
  for (let i = 0; i < terminator; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const codewords = new Uint8Array(totalDataCodewords);
  const byteCount = bits.length / 8;
  for (let i = 0; i < byteCount; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i * 8 + b]!;
    }
    codewords[i] = byte;
  }

  // Pad remaining capacity with alternating 0xEC and 0x11 codewords.
  let padToggle = false;
  for (let i = byteCount; i < totalDataCodewords; i++) {
    codewords[i] = padToggle ? 0x11 : 0xec;
    padToggle = !padToggle;
  }
  return codewords;
}

function buildInterleavedCodewords(
  dataCodewords: Uint8Array,
  spec: VersionSpec,
): Uint8Array {
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  for (let b = 0; b < spec.blocks; b++) {
    const start = b * spec.dataPerBlock;
    const block = dataCodewords.subarray(start, start + spec.dataPerBlock);
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, spec.ecPerBlock));
  }

  const total = spec.blocks * (spec.dataPerBlock + spec.ecPerBlock);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (let i = 0; i < spec.dataPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      out[cursor++] = dataBlocks[b]![i]!;
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      out[cursor++] = ecBlocks[b]![i]!;
    }
  }
  return out;
}

function computeFormatBits(eccFormatBits: number, maskId: number): number {
  const data = (eccFormatBits << 3) | maskId;
  let rem = data << 10;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >>> bit) & 1) rem ^= 0x537 << (bit - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskBit(maskId: number, row: number, col: number): boolean {
  switch (maskId) {
    case 0:
      return (row + col) % 2 === 0;
    case 1:
      return row % 2 === 0;
    case 2:
      return col % 3 === 0;
    case 3:
      return (row + col) % 3 === 0;
    case 4:
      return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0;
    case 5:
      return ((row * col) % 2) + ((row * col) % 3) === 0;
    case 6:
      return (((row * col) % 2) + ((row * col) % 3)) % 2 === 0;
    case 7:
      return (((row + col) % 2) + ((row * col) % 3)) % 2 === 0;
    default:
      return false;
  }
}

function writeFormatInfo(matrix: boolean[][], formatBits: number): void {
  const n = matrix.length;
  const bit = (index: number) => Boolean((formatBits >>> index) & 1);

  // Copy 1: around top-left finder (bit 14 at (8,0) to bit 0 at (0,8)).
  matrix[8]![0] = bit(14);
  matrix[8]![1] = bit(13);
  matrix[8]![2] = bit(12);
  matrix[8]![3] = bit(11);
  matrix[8]![4] = bit(10);
  matrix[8]![5] = bit(9);
  matrix[8]![7] = bit(8);
  matrix[8]![8] = bit(7);
  matrix[7]![8] = bit(6);
  matrix[5]![8] = bit(5);
  matrix[4]![8] = bit(4);
  matrix[3]![8] = bit(3);
  matrix[2]![8] = bit(2);
  matrix[1]![8] = bit(1);
  matrix[0]![8] = bit(0);

  // Copy 2: bottom-left vertical (bits 14..8) + top-right horizontal (bits 7..0).
  for (let i = 0; i < 7; i++) {
    matrix[n - 1 - i]![8] = bit(14 - i);
  }
  for (let i = 0; i < 8; i++) {
    matrix[8]![n - 8 + i] = bit(7 - i);
  }
}

function lineFinderPenalty(line: readonly boolean[]): number {
  let penalty = 0;
  const len = line.length;
  for (let i = 0; i <= len - 11; i++) {
    const a =
      line[i] &&
      !line[i + 1] &&
      line[i + 2] &&
      line[i + 3] &&
      line[i + 4] &&
      !line[i + 5] &&
      line[i + 6] &&
      !line[i + 7] &&
      !line[i + 8] &&
      !line[i + 9] &&
      !line[i + 10];
    const b =
      !line[i] &&
      !line[i + 1] &&
      !line[i + 2] &&
      !line[i + 3] &&
      line[i + 4] &&
      !line[i + 5] &&
      line[i + 6] &&
      line[i + 7] &&
      line[i + 8] &&
      !line[i + 9] &&
      line[i + 10];
    if (a) penalty += 40;
    if (b) penalty += 40;
  }
  return penalty;
}

function lineRunPenalty(line: readonly boolean[]): number {
  let penalty = 0;
  let runColor = line[0]!;
  let runLength = 1;
  for (let i = 1; i < line.length; i++) {
    if (line[i] === runColor) {
      runLength++;
    } else {
      if (runLength >= 5) penalty += 3 + (runLength - 5);
      runColor = line[i]!;
      runLength = 1;
    }
  }
  if (runLength >= 5) penalty += 3 + (runLength - 5);
  return penalty;
}

function evaluatePenalty(matrix: readonly (readonly boolean[])[]): number {
  const n = matrix.length;
  let penalty = 0;

  // Rules 1 & 3 across rows and columns.
  const colBuf: boolean[] = Array<boolean>(n).fill(false);
  for (let r = 0; r < n; r++) {
    const row = matrix[r]!;
    penalty += lineRunPenalty(row) + lineFinderPenalty(row);
  }
  for (let c = 0; c < n; c++) {
    for (let r = 0; r < n; r++) colBuf[r] = matrix[r]![c]!;
    penalty += lineRunPenalty(colBuf) + lineFinderPenalty(colBuf);
  }

  // Rule 2: 2x2 blocks of identical color.
  for (let r = 0; r < n - 1; r++) {
    const rowA = matrix[r]!;
    const rowB = matrix[r + 1]!;
    for (let c = 0; c < n - 1; c++) {
      const color = rowA[c]!;
      if (color === rowA[c + 1] && color === rowB[c] && color === rowB[c + 1]) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark module balance around 50% in 5% steps.
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (matrix[r]![c]) dark++;
    }
  }
  const total = n * n;
  const k = Math.max(
    0,
    Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1,
  );
  penalty += k * 10;

  return penalty;
}

function placeFunctionPatterns(
  matrix: boolean[][],
  isFunction: boolean[][],
  version: number,
): void {
  const n = matrix.length;

  // Three 7x7 finder patterns with 1-module light separators.
  const finderOrigins: readonly (readonly [number, number])[] = [
    [0, 0],
    [0, n - 7],
    [n - 7, 0],
  ];
  for (const [top, left] of finderOrigins) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        isFunction[r]![c] = true;
        const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        matrix[r]![c] =
          inFinder &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
      }
    }
  }

  // 5x5 alignment pattern for Versions 2-6 at (n - 7, n - 7).
  if (version >= 2) {
    const center = n - 7;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const r = center + dr;
        const c = center + dc;
        isFunction[r]![c] = true;
        matrix[r]![c] = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
      }
    }
  }

  // Timing patterns along row 6 and column 6.
  for (let i = 8; i <= n - 9; i++) {
    isFunction[6]![i] = true;
    matrix[6]![i] = i % 2 === 0;
    isFunction[i]![6] = true;
    matrix[i]![6] = i % 2 === 0;
  }

  // Fixed dark module at (4 * version + 9, 8).
  const darkRow = 4 * version + 9;
  isFunction[darkRow]![8] = true;
  matrix[darkRow]![8] = true;

  // Reserve format information areas prior to zigzag data placement.
  for (let i = 0; i <= 8; i++) {
    isFunction[8]![i] = true;
    isFunction[i]![8] = true;
  }
  for (let i = n - 8; i < n; i++) {
    isFunction[8]![i] = true;
  }
  for (let i = n - 7; i < n; i++) {
    isFunction[i]![8] = true;
  }
}

export function encodeQrMatrix(
  text: string,
  options?: QrEncodeOptions,
): boolean[][] {
  const { bytes, spec } = validateAndSelectSpec(text, options?.ecc);
  const dataCodewords = buildDataCodewords(bytes, spec);
  const interleaved = buildInterleavedCodewords(dataCodewords, spec);

  const n = spec.version * 4 + 17;
  const baseMatrix = Array.from({ length: n }, () =>
    Array<boolean>(n).fill(false),
  );
  const isFunction = Array.from({ length: n }, () =>
    Array<boolean>(n).fill(false),
  );

  placeFunctionPatterns(baseMatrix, isFunction, spec.version);

  // Place interleaved codewords + zero remainder bits in standard zigzag order.
  let bitIndex = 0;
  const totalBits = interleaved.length * 8;
  let upward = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      const row = upward ? n - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        if (!isFunction[row]![col]) {
          let dark = false;
          if (bitIndex < totalBits) {
            const byte = interleaved[bitIndex >>> 3]!;
            dark = Boolean((byte >>> (7 - (bitIndex & 7))) & 1);
            bitIndex++;
          }
          baseMatrix[row]![col] = dark;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate masks 0-7 and pick the lowest ISO/IEC 18004 penalty score.
  let bestMatrix: boolean[][] | null = null;
  let bestPenalty = Number.POSITIVE_INFINITY;

  for (let maskId = 0; maskId < 8; maskId++) {
    const candidate = baseMatrix.map((row, r) =>
      row.map((cell, c) =>
        isFunction[r]![c] ? cell : cell !== maskBit(maskId, r, c),
      ),
    );
    writeFormatInfo(candidate, computeFormatBits(spec.eccFormatBits, maskId));
    const penalty = evaluatePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMatrix = candidate;
    }
  }

  return bestMatrix!;
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function renderQrSvg(text: string, options?: QrSvgOptions): string {
  if (
    options?.size !== undefined &&
    (typeof options.size !== "number" ||
      !Number.isFinite(options.size) ||
      options.size < 16 ||
      options.size > 2048)
  ) {
    throw new QrInputError(
      "QR SVG size must be a finite number between 16 and 2048.",
    );
  }

  const matrix = encodeQrMatrix(
    text,
    options?.ecc ? { ecc: options.ecc } : undefined,
  );
  const quiet = 4;
  const n = matrix.length;
  const total = n + quiet * 2;
  const size = options?.size ?? total * 6;
  const label = escapeXmlAttr(options?.label?.trim() || "Scannable QR code");

  // Merge adjacent dark modules in each row into single horizontal runs.
  const segments: string[] = [];
  for (let r = 0; r < n; r++) {
    const row = matrix[r]!;
    let c = 0;
    while (c < n) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && row[c]) c++;
      const run = c - start;
      segments.push(`M${start + quiet} ${r + quiet}h${run}v1h-${run}z`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" role="img" aria-label="${label}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${segments.join("")}" fill="#000000"/></svg>`;
}
