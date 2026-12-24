import { getDocument, GlobalWorkerOptions } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { parseRecipeSheet } from "../domain/recipe-import.ts";

GlobalWorkerOptions.workerSrc = workerUrl;

export async function readRecipePdf(file: File) {
  if (!file.size || file.size > 2_000_000)
    throw new Error("Choose a text-based PDF up to 2 MB.");
  const data = new Uint8Array(await file.arrayBuffer());
  if (new TextDecoder().decode(data.subarray(0, 5)) !== "%PDF-")
    throw new Error("Choose a valid PDF file.");
  const task = getDocument({
    data,
    stopAtErrors: true,
    disableFontFace: true,
    useSystemFonts: false,
    useWasm: false,
    enableXfa: false,
    verbosity: 0,
  });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const read = async () => {
    const pdf = await task.promise;
    if (pdf.numPages !== 1)
      throw new Error("Choose a PDF containing one recipe page.");
    const page = await pdf.getPage(1);
    const { items } = await page.getTextContent();
    if (items.length > 2000)
      throw new Error("The recipe page contains too much text.");
    const rows: { y: number; cells: { x: number; value: string }[] }[] = [];
    for (const item of items) {
      if (!("str" in item) || !item.str.trim()) continue;
      const x = item.transform[4]!;
      const y = item.transform[5]!;
      let row = rows.find((line) => Math.abs(line.y - y) < 2);
      if (!row) {
        row = { y, cells: [] };
        rows.push(row);
      }
      row.cells.push({ x, value: item.str });
    }
    return parseRecipeSheet(
      rows
        .sort((a, b) => b.y - a.y)
        .map(({ cells }) =>
          cells
            .sort((a, b) => a.x - b.x)
            .map(({ value }) => value)
            .join(" "),
        )
        .join("\n"),
    );
  };
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Reading the PDF took too long.")),
          8_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timeout);
    await task.destroy();
  }
}
