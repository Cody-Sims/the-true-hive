import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import sharp from "sharp";
import {
  QrInputError,
  encodeQrMatrix,
  renderQrSvg,
} from "../../src/server/qr.ts";
import { render, renderResponse, root } from "./barcode-test-helper.ts";

const require = createRequire(import.meta.url);
const {
  QRCodeReader,
  DecodeHintType,
  BinaryBitmap,
  HybridBinarizer,
  RGBLuminanceSource,
  BarcodeFormat,
} = require("@zxing/library");

interface BlockSpec {
  totalCodewords: number;
  dataPerBlock: number;
  ecPerBlock: number;
  blocks: number;
}

// Independent ISO/IEC 18004 Table 9 parameters for Versions 1-6 (ECC M & L)
const ISO_SPECS: Record<"M" | "L", Record<number, BlockSpec>> = {
  M: {
    1: { totalCodewords: 26, dataPerBlock: 16, ecPerBlock: 10, blocks: 1 },
    2: { totalCodewords: 44, dataPerBlock: 28, ecPerBlock: 16, blocks: 1 },
    3: { totalCodewords: 70, dataPerBlock: 44, ecPerBlock: 26, blocks: 1 },
    4: { totalCodewords: 100, dataPerBlock: 32, ecPerBlock: 18, blocks: 2 },
    5: { totalCodewords: 134, dataPerBlock: 43, ecPerBlock: 24, blocks: 2 },
    6: { totalCodewords: 172, dataPerBlock: 27, ecPerBlock: 16, blocks: 4 },
  },
  L: {
    1: { totalCodewords: 26, dataPerBlock: 19, ecPerBlock: 7, blocks: 1 },
    2: { totalCodewords: 44, dataPerBlock: 34, ecPerBlock: 10, blocks: 1 },
    3: { totalCodewords: 70, dataPerBlock: 55, ecPerBlock: 15, blocks: 1 },
    4: { totalCodewords: 100, dataPerBlock: 80, ecPerBlock: 20, blocks: 1 },
    5: { totalCodewords: 134, dataPerBlock: 108, ecPerBlock: 26, blocks: 1 },
    6: { totalCodewords: 172, dataPerBlock: 68, ecPerBlock: 18, blocks: 2 },
  },
};

// Independent GF(256) arithmetic with primitive polynomial 0x11D for syndrome checks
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

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function evalPolyGf256(codeword: readonly number[], x: number): number {
  let acc = 0;
  for (const coeff of codeword) {
    acc = gfMul(acc, x) ^ coeff;
  }
  return acc;
}

function maskCondition(maskId: number, row: number, col: number): boolean {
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
      throw new Error(`Unexpected mask ${maskId}`);
  }
}

function bchFormatRemainder(unmasked15: number): number {
  let rem = unmasked15;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >>> bit) & 1) rem ^= 0x537 << (bit - 10);
  }
  return rem;
}

function verifyStructureAndSyndromes(
  matrix: readonly (readonly boolean[])[],
  expectedVersion: number,
  expectedText: string,
  expectedEcc: "M" | "L" = "M",
) {
  const n = expectedVersion * 4 + 17;
  assert.equal(matrix.length, n, `V${expectedVersion} row count`);
  for (const row of matrix) {
    assert.equal(row.length, n, `V${expectedVersion} col count`);
  }

  // 1. Verify all three 7x7 finder patterns + 1-module white separators
  const finderOrigins: readonly (readonly [number, number])[] = [
    [0, 0],
    [0, n - 7],
    [n - 7, 0],
  ];
  const isFunction = Array.from({ length: n }, () =>
    Array<boolean>(n).fill(false),
  );
  for (const [top, left] of finderOrigins) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= n || c < 0 || c >= n) continue;
        isFunction[r]![c] = true;
        const inFinder = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inFinder &&
          (dr === 0 ||
            dr === 6 ||
            dc === 0 ||
            dc === 6 ||
            (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        assert.equal(
          matrix[r]![c],
          dark,
          `finder module (${r},${c}) for origin (${top},${left})`,
        );
      }
    }
  }

  // 2. Verify 5x5 alignment pattern for Versions 2-6
  if (expectedVersion >= 2) {
    const center = n - 7;
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const r = center + dr;
        const c = center + dc;
        isFunction[r]![c] = true;
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        assert.equal(matrix[r]![c], dark, `alignment module (${r},${c})`);
      }
    }
  }

  // 3. Verify timing patterns
  for (let i = 8; i <= n - 9; i++) {
    isFunction[6]![i] = true;
    isFunction[i]![6] = true;
    assert.equal(matrix[6]![i], i % 2 === 0, `horizontal timing (6,${i})`);
    assert.equal(matrix[i]![6], i % 2 === 0, `vertical timing (${i},6)`);
  }

  // 4. Verify fixed dark module
  const darkRow = 4 * expectedVersion + 9;
  isFunction[darkRow]![8] = true;
  assert.equal(matrix[darkRow]![8], true, `dark module (${darkRow},8)`);

  // 5. Read and verify BOTH format info copies + BCH(15, 5) check
  const tlCoords: readonly (readonly [number, number])[] = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8],
  ];
  const splitCoords: readonly (readonly [number, number])[] = [
    [n - 1, 8],
    [n - 2, 8],
    [n - 3, 8],
    [n - 4, 8],
    [n - 5, 8],
    [n - 6, 8],
    [n - 7, 8],
    [8, n - 8],
    [8, n - 7],
    [8, n - 6],
    [8, n - 5],
    [8, n - 4],
    [8, n - 3],
    [8, n - 2],
    [8, n - 1],
  ];

  let fmt1 = 0;
  let fmt2 = 0;
  for (let idx = 0; idx < 15; idx++) {
    const [r1, c1] = tlCoords[idx]!;
    const [r2, c2] = splitCoords[idx]!;
    isFunction[r1]![c1] = true;
    isFunction[r2]![c2] = true;
    fmt1 = (fmt1 << 1) | (matrix[r1]![c1] ? 1 : 0);
    fmt2 = (fmt2 << 1) | (matrix[r2]![c2] ? 1 : 0);
  }
  assert.equal(fmt1, fmt2, "both format information copies must match");
  const unmaskedFmt = fmt1 ^ 0x5412;
  assert.equal(
    bchFormatRemainder(unmaskedFmt),
    0,
    "format information BCH(15,5) remainder must be 0",
  );
  const data5 = unmaskedFmt >>> 10;
  const eccBits = (data5 >>> 3) & 0b11;
  const maskId = data5 & 0b111;
  const decodedEcc: "M" | "L" =
    eccBits === 0b00
      ? "M"
      : eccBits === 0b01
        ? "L"
        : (() => {
            throw new Error(`Unexpected ECC indicator bits ${eccBits}`);
          })();
  assert.equal(decodedEcc, expectedEcc, "format ECC level");

  // 6. Read zigzag bitstream, unmask, and extract codewords
  const spec = ISO_SPECS[decodedEcc][expectedVersion]!;
  const bits: number[] = [];
  let up = true;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < n; vert++) {
      const row = up ? n - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        if (!isFunction[row]![col]) {
          const raw = matrix[row]![col] ? 1 : 0;
          const masked = maskCondition(maskId, row, col) ? 1 : 0;
          bits.push(raw ^ masked);
        }
      }
    }
    up = !up;
  }

  const codewords: number[] = [];
  for (let i = 0; i < spec.totalCodewords; i++) {
    let byte = 0;
    for (let b = 0; b < 8; b++) {
      byte = (byte << 1) | bits[i * 8 + b]!;
    }
    codewords.push(byte);
  }

  // 7. De-interleave blocks and verify ALL Reed-Solomon syndromes === 0 in GF(256)
  const dataBlocks: number[][] = Array.from({ length: spec.blocks }, () => []);
  const ecBlocks: number[][] = Array.from({ length: spec.blocks }, () => []);
  let cursor = 0;
  for (let i = 0; i < spec.dataPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      dataBlocks[b]!.push(codewords[cursor++]!);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (let b = 0; b < spec.blocks; b++) {
      ecBlocks[b]!.push(codewords[cursor++]!);
    }
  }
  assert.equal(cursor, spec.totalCodewords);

  for (let b = 0; b < spec.blocks; b++) {
    const fullBlock = [...dataBlocks[b]!, ...ecBlocks[b]!];
    for (let root = 0; root < spec.ecPerBlock; root++) {
      const syndrome = evalPolyGf256(fullBlock, GF_EXP[root]!);
      assert.equal(
        syndrome,
        0,
        `V${expectedVersion}-${decodedEcc} block ${b} RS syndrome at alpha^${root} must be 0`,
      );
    }
  }

  // 8. Decode Byte-mode payload directly from de-interleaved data stream
  const dataStream = dataBlocks.flat();
  const dataBits: number[] = [];
  for (const byte of dataStream) {
    for (let b = 7; b >= 0; b--) {
      dataBits.push((byte >>> b) & 1);
    }
  }
  const readBits = (offset: number, len: number) => {
    let out = 0;
    for (let i = 0; i < len; i++) out = (out << 1) | dataBits[offset + i]!;
    return out;
  };
  assert.equal(readBits(0, 4), 0b0100, "Byte-mode indicator 0100");
  const byteLen = readBits(4, 8);
  const payload = new Uint8Array(byteLen);
  for (let i = 0; i < byteLen; i++) {
    payload[i] = readBits(12 + i * 8, 8);
  }
  assert.equal(
    new TextDecoder().decode(payload),
    expectedText,
    "decoded Byte-mode UTF-8 payload",
  );
}

async function decodeQrSvgWithZxing(svg: string): Promise<string> {
  const vbMatch = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  assert.ok(vbMatch?.[1] && vbMatch[2], "SVG must have integer viewBox");
  const modules = Number(vbMatch[1]);
  assert.equal(modules, Number(vbMatch[2]), "QR viewBox must be square");
  const scale = 6;
  const targetPx = modules * scale;

  const { data, info } = await sharp(Buffer.from(svg))
    .resize(targetPx, targetPx, { kernel: sharp.kernel.nearest })
    .flatten({ background: "white" })
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  // Verify 4-module white quiet zone around all 4 edges
  const quietPx = 4 * scale;
  for (let y = 0; y < quietPx; y++) {
    for (let x = 0; x < info.width; x++) {
      assert.equal(data[y * info.width + x], 255, `top quiet zone (${x},${y})`);
      assert.equal(
        data[(info.height - 1 - y) * info.width + x],
        255,
        `bottom quiet zone (${x},${y})`,
      );
    }
  }
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < quietPx; x++) {
      assert.equal(
        data[y * info.width + x],
        255,
        `left quiet zone (${x},${y})`,
      );
      assert.equal(
        data[y * info.width + (info.width - 1 - x)],
        255,
        `right quiet zone (${x},${y})`,
      );
    }
  }

  const source = new RGBLuminanceSource(
    new Uint8ClampedArray(data),
    info.width,
    info.height,
  );
  const hints = new Map([[DecodeHintType.PURE_BARCODE, true]]);
  const result = new QRCodeReader().decode(
    new BinaryBitmap(new HybridBinarizer(source)),
    hints,
  );
  assert.equal(result.getBarcodeFormat(), BarcodeFormat.QR_CODE);
  return result.getText();
}

const adminLocals = {
  admin: { uid: "fixture-owner", actorId: "fixture-owner" },
  csrfToken: "fixture-csrf-token",
};

function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>,
) {
  return async () => {
    const previous = new Map<string, string | undefined>();
    for (const [key, value] of Object.entries(overrides)) {
      previous.set(key, process.env[key]);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    try {
      await fn();
    } finally {
      for (const [key, value] of previous.entries()) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  };
}

test("encodeQrMatrix produces spec-accurate Versions 1-6 with zero GF(256) Reed-Solomon syndromes", () => {
  const cases: readonly (readonly [string, number])[] = [
    ["THE TRUE HIVE", 1], // 13 bytes -> V1 (21x21)
    ["https://thetruehive.com", 2], // 23 bytes -> V2 (25x25)
    ["https://thetruehive.com/goods", 3], // 29 bytes -> V3 (29x29)
    ["https://thetruehive.com/r/HIVE-7K4M", 3], // 35 bytes -> V3 (29x29)
    ["https://thetruehive.com/feedback?s=SMP-4K9R", 4], // 43 bytes -> V4 (33x33)
    [`https://thetruehive.com/feedback?s=${"A".repeat(32)}`, 5], // 67 bytes -> V5 (37x37)
    [`https://thetruehive.com/goods?ref=${"X".repeat(66)}`, 6], // 100 bytes -> V6 (41x41)
  ];

  for (const [input, version] of cases) {
    const matrix = encodeQrMatrix(input);
    verifyStructureAndSyndromes(matrix, version, input, "M");
  }

  // Single-character lower boundary (V1-M) and explicit ECC Level L (V1-L & V6-L 2-block)
  verifyStructureAndSyndromes(encodeQrMatrix("A"), 1, "A", "M");
  verifyStructureAndSyndromes(
    encodeQrMatrix("THE TRUE HIVE", { ecc: "L" }),
    1,
    "THE TRUE HIVE",
    "L",
  );
  verifyStructureAndSyndromes(
    encodeQrMatrix(`https://thetruehive.com/goods?ref=${"X".repeat(66)}`, {
      ecc: "L",
    }),
    5,
    `https://thetruehive.com/goods?ref=${"X".repeat(66)}`,
    "L",
  );

  // Multi-byte UTF-8 requiring automatic ECC Level L fallback (60 x 2-byte chars = 120 bytes)
  const utf8Long = "é".repeat(60);
  const utf8Matrix = encodeQrMatrix(utf8Long);
  verifyStructureAndSyndromes(utf8Matrix, 6, utf8Long, "L");
});

test("renderQrSvg emits clean, local, zero-remote-URL SVGs decodable by ZXing", async () => {
  const urls = [
    "https://thetruehive.com/goods",
    "https://thetruehive.com/feedback",
    "https://thetruehive.com/feedback?s=SMP-4K9R",
    "https://thetruehive.com/r/HIVE-7K4M",
    "Madisonville, TN · Honey Soap",
  ];

  for (const url of urls) {
    const svg = renderQrSvg(url, { label: 'Card "A" <test> & QR', size: 280 });
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /viewBox="0 0 \d+ \d+"/);
    assert.match(svg, /role="img"/);
    assert.match(svg, /aria-label="Card &quot;A&quot; &lt;test&gt; &amp; QR"/);
    assert.doesNotMatch(
      svg,
      /<script|<image|<foreignObject|https?:\/\/(?!www\.w3\.org\/2000\/svg)/i,
    );
    assert.equal(await decodeQrSvgWithZxing(svg), url);
  }

  // Default label also contains zero remote URLs even when encoding an HTTPS URL
  const defaultSvg = renderQrSvg("https://thetruehive.com/feedback?s=SMP-9999");
  assert.doesNotMatch(defaultSvg, /https?:\/\/(?!www\.w3\.org\/2000\/svg)/i);
  assert.equal(
    await decodeQrSvgWithZxing(defaultSvg),
    "https://thetruehive.com/feedback?s=SMP-9999",
  );
});

test("QR encoder rejects empty, control characters, oversized inputs, and invalid options with QrInputError", () => {
  const invalidInputs = [
    "",
    "a".repeat(101),
    "line\nbreak",
    "tab\there",
    "null\0byte",
    "del\x7fchar",
    "c1\u0085control",
    "\ud800",
    "🐝".repeat(40), // 40 chars but 160 UTF-8 bytes > V6-L capacity (134)
  ];

  for (const bad of invalidInputs) {
    assert.throws(() => encodeQrMatrix(bad), QrInputError);
    assert.throws(() => renderQrSvg(bad), QrInputError);
  }

  assert.throws(
    () => renderQrSvg("https://thetruehive.com/goods", { size: 0 }),
    QrInputError,
  );
  assert.throws(
    () => renderQrSvg("https://thetruehive.com/goods", { size: -40 }),
    QrInputError,
  );
  assert.throws(
    () => renderQrSvg("https://thetruehive.com/goods", { size: Number.NaN }),
    QrInputError,
  );
});

test("printable QR cards page enforces admin session 403 guard and no-store/noindex headers", async () => {
  const pagePath = "src/pages/inventory/growth/cards.astro";
  const denied = await renderResponse(pagePath, {
    request: new Request(
      "https://inventory.example.invalid/inventory/growth/cards?template=general",
    ),
    locals: {},
  });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("cache-control"), "no-store");
  assert.match(denied.headers.get("x-robots-tag") ?? "", /noindex/i);
  assert.doesNotMatch(await denied.text(), /FIRST25|<svg|biz-card/);

  const missingCsrf = await renderResponse(pagePath, {
    request: new Request(
      "https://inventory.example.invalid/inventory/growth/cards",
    ),
    locals: { admin: adminLocals.admin },
  });
  assert.equal(missingCsrf.status, 403);
});

test(
  "authorized /inventory/growth/cards renders all 3 templates with scannable local QR SVGs, FTC copy, and configured contact only",
  withEnv(
    {
      SITE_URL: "https://thetruehive.com",
      CONTACT_PHONE: "(423) 368-2262",
      FACEBOOK_URL: undefined,
      INSTAGRAM_URL: undefined,
    },
    async () => {
      const pagePath = "src/pages/inventory/growth/cards.astro";

      // Template 1: general
      const generalRes = await renderResponse(pagePath, {
        request: new Request(
          "https://inventory.example.invalid/inventory/growth/cards?template=general&side=back&count=10",
        ),
        locals: adminLocals,
      });
      assert.equal(generalRes.status, 200);
      assert.equal(generalRes.headers.get("cache-control"), "no-store");
      assert.match(
        generalRes.headers.get("x-robots-tag") ?? "",
        /noindex,\s*nofollow/i,
      );
      const generalHtml = await generalRes.text();
      assert.match(
        generalHtml,
        /25% off your first bar — code FIRST25 · Earn a free bar every 5 bars!/,
      );
      assert.match(
        generalHtml,
        /Small-Batch Soaps &amp; Local Apiary · Madisonville, TN/,
      );
      assert.match(generalHtml, /thetruehive\.com/);
      assert.match(generalHtml, /\(423\) 368-2262/);
      assert.doesNotMatch(generalHtml, /facebook\.com|instagram\.com/i);
      assert.match(
        generalHtml,
        /<form[^>]+method="get"[^>]+action="\/inventory\/growth\/cards"/i,
      );
      assert.match(generalHtml, /data-print-cards/);

      const navMatch = generalHtml.match(
        /<nav[^>]+id="inventory-navigation"[^>]*>([\s\S]*?)<\/nav>/,
      );
      assert.ok(navMatch?.[1], "inventory navigation must render");
      assert.equal((navMatch[1].match(/<a\s/g) ?? []).length, 6);

      // Count 10 cards in the printable 10-up sheet
      const sheetSection = generalHtml.split("data-card-sheet-grid")[1] ?? "";
      const cardCount = (sheetSection.match(/data-printable-card/g) ?? [])
        .length;
      assert.equal(cardCount, 10);

      // Extract the inline QR SVG and independently decode it with ZXing
      const generalQrMatch = generalHtml.match(
        /<div class="biz-card-qr"[^>]*>([\s\S]*?<svg[\s\S]*?<\/svg>)/,
      );
      assert.ok(generalQrMatch?.[1], "inline QR SVG must be present");
      const generalSvg = generalQrMatch[1].match(/<svg[\s\S]*?<\/svg>/)![0];
      assert.equal(
        await decodeQrSvgWithZxing(generalSvg),
        "https://thetruehive.com/goods?promo=FIRST25",
      );

      const customRes = await renderResponse(pagePath, {
        request: new Request(
          "https://inventory.example.invalid/inventory/growth/cards?template=general&code=bee&count=1",
        ),
        locals: adminLocals,
      });
      const customHtml = await customRes.text();
      const customSvg = customHtml.match(
        /<div class="biz-card-qr"[^>]*>[\s\S]*?(<svg[\s\S]*?<\/svg>)/,
      )?.[1];
      assert.ok(customSvg);
      assert.equal(
        await decodeQrSvgWithZxing(customSvg),
        "https://thetruehive.com/goods?promo=BEE",
      );
      assert.doesNotMatch(customHtml, /25% off your first bar/);

      // Template 2: tester (omitted code -> generic /feedback)
      const testerDefaultRes = await renderResponse(pagePath, {
        request: new Request(
          "https://inventory.example.invalid/inventory/growth/cards?template=tester&side=back",
        ),
        locals: adminLocals,
      });
      const testerDefaultHtml = await testerDefaultRes.text();
      assert.match(
        testerDefaultHtml,
        /Thanks for testing this small-batch bar! Scan when finished \(60 sec\) for \+50 Hive Points &amp; your friend referral link\./,
      );
      const testerDefaultSvg = testerDefaultHtml.match(
        /<div class="biz-card-qr"[^>]*>[\s\S]*?(<svg[\s\S]*?<\/svg>)/,
      )?.[1];
      assert.ok(testerDefaultSvg);
      assert.equal(
        await decodeQrSvgWithZxing(testerDefaultSvg),
        "https://thetruehive.com/feedback",
      );

      // Template 2: tester with explicit sample code
      const testerCodedRes = await renderResponse(pagePath, {
        request: new Request(
          "https://inventory.example.invalid/inventory/growth/cards?template=tester&code=smp-4k9r&side=back",
        ),
        locals: adminLocals,
      });
      const testerCodedHtml = await testerCodedRes.text();
      const testerCodedSvg = testerCodedHtml.match(
        /<div class="biz-card-qr"[^>]*>[\s\S]*?(<svg[\s\S]*?<\/svg>)/,
      )?.[1];
      assert.ok(testerCodedSvg);
      assert.equal(
        await decodeQrSvgWithZxing(testerCodedSvg),
        "https://thetruehive.com/feedback?s=SMP-4K9R",
      );

      // Template 3: ambassador with valid code + FTC 16 CFR Part 255 mutual-reward copy
      const ambRes = await renderResponse(pagePath, {
        request: new Request(
          "https://inventory.example.invalid/inventory/growth/cards?template=ambassador&code=hive-7k4m&side=back",
        ),
        locals: adminLocals,
      });
      const ambHtml = await ambRes.text();
      assert.match(
        ambHtml,
        /Gifted by a friend! Scan for 25% off your first True Hive soap bar — your friend earns a free bar when you order\./,
      );
      assert.match(ambHtml, /FTC/i);
      const ambSvg = ambHtml.match(
        /<div class="biz-card-qr"[^>]*>[\s\S]*?(<svg[\s\S]*?<\/svg>)/,
      )?.[1];
      assert.ok(ambSvg);
      assert.equal(
        await decodeQrSvgWithZxing(ambSvg),
        "https://thetruehive.com/r/HIVE-7K4M",
      );

      // Template 3: ambassador without code marks QR unavailable cleanly
      const ambMissingRes = await renderResponse(pagePath, {
        request: new Request(
          "https://inventory.example.invalid/inventory/growth/cards?template=ambassador&side=back",
        ),
        locals: adminLocals,
      });
      const ambMissingHtml = await ambMissingRes.text();
      assert.match(ambMissingHtml, /data-card-qr-unavailable/);
    },
  ),
);

test(
  "front side renders configured social profiles when present, supports side=both, and escapes XSS query parameters",
  withEnv(
    {
      SITE_URL: "https://thetruehive.com",
      CONTACT_PHONE: "(423) 368-2262",
      INSTAGRAM_URL: "https://instagram.com/thetruehive",
      FACEBOOK_URL: "https://facebook.com/thetruehive",
    },
    async () => {
      const pagePath = "src/pages/inventory/growth/cards.astro";

      const bothRes = await renderResponse(pagePath, {
        request: new Request(
          "https://inventory.example.invalid/inventory/growth/cards?template=general&side=both&count=10",
        ),
        locals: adminLocals,
      });
      const bothHtml = await bothRes.text();
      assert.match(bothHtml, /instagram\.com\/thetruehive/);
      assert.match(bothHtml, /facebook\.com\/thetruehive/);
      const sheetGrids = (bothHtml.match(/data-card-sheet-grid/g) ?? []).length;
      assert.equal(
        sheetGrids,
        2,
        "side=both renders front sheet and back sheet",
      );

      // side=front with count=15 chunks into 2 front sheets (10 + 5 = 15 cards)
      const frontRes = await renderResponse(pagePath, {
        request: new Request(
          "https://inventory.example.invalid/inventory/growth/cards?template=general&side=front&count=15",
        ),
        locals: adminLocals,
      });
      const frontHtml = await frontRes.text();
      assert.equal(
        (frontHtml.match(/data-card-sheet-grid="front"/g) ?? []).length,
        2,
      );
      assert.equal(
        (frontHtml.match(/data-printable-card="front"/g) ?? []).length,
        15,
      );
      assert.equal(
        (frontHtml.match(/data-printable-card="back"/g) ?? []).length,
        0,
      );

      // XSS payloads in template/code/side/count are safely rejected and escaped
      for (const query of [
        "template=tester&code=%3Cscript%3Ealert(1)%3C%2Fscript%3E",
        "template=ambassador&code=%22%3E%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E",
        "template=%3Csvg%20onload%3Dalert(1)%3E&side=%22%3E%3Cb%3Exss%3C%2Fb%3E",
      ]) {
        const res = await renderResponse(pagePath, {
          request: new Request(
            `https://inventory.example.invalid/inventory/growth/cards?${query}`,
          ),
          locals: adminLocals,
        });
        assert.equal(res.status, 200);
        const html = await res.text();
        assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/i);
        assert.doesNotMatch(html, /<img\s+src=x\s+onerror=/i);
        assert.doesNotMatch(html, /<svg\s+onload=/i);
        assert.doesNotMatch(html, /<b>xss<\/b>/i);
      }
    },
  ),
);

test("BusinessCardSheets component and cards-print.css enforce Avery 8871/5371 10-up 3.5in x 2in print rules", async () => {
  const html = await render("src/components/admin/BusinessCardSheets.astro", {
    template: "general",
    code: "",
    side: "back",
    count: 10,
    siteOrigin: "https://thetruehive.com",
    contact: {
      phone: "(423) 368-2262",
      phoneHref: "tel:+14233682262",
      facebook: null,
      instagram: null,
    },
  });
  assert.match(html, /data-business-card-sheets/);
  assert.match(html, /FIRST25/);

  const css = await readFile(
    new URL("src/styles/cards-print.css", root),
    "utf8",
  );
  assert.match(
    css,
    /@page\s*\{[^}]*size:\s*letter;[^}]*margin:\s*0\.5in\s+0\.75in;/s,
  );
  assert.match(css, /@media\s+print\s*\{/);
  assert.match(css, /repeat\(2,\s*3\.5in\)/);
  assert.match(css, /2in/);
  assert.match(css, /\.admin-header/);
  assert.match(css, /\.admin-footer/);
});
