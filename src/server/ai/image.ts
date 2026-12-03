import sharp from "sharp";
import { PhotoError } from "../media/errors.ts";
import { withPhotoWork } from "../media/limit.ts";
import { MAX_INPUT_BYTES, normalizeProductPhoto } from "../media/normalize.ts";
import { AiError } from "./errors.ts";

export async function normalizeAiImage(dataUrl: string): Promise<string> {
  const encoded = dataUrl.slice(dataUrl.indexOf(",") + 1);
  if (encoded.length > Math.ceil(MAX_INPUT_BYTES / 3) * 4)
    throw new AiError(
      413,
      "IMAGE_TOO_LARGE",
      "The image must be at most 8 MiB.",
    );
  const input = Buffer.from(encoded, "base64");
  if (input.length > MAX_INPUT_BYTES)
    throw new AiError(
      413,
      "IMAGE_TOO_LARGE",
      "The image must be at most 8 MiB.",
    );
  if (input.length === 0 || input.toString("base64") !== encoded)
    throw new AiError(
      415,
      "UNSUPPORTED_IMAGE",
      "Use a single JPEG, PNG or WebP image.",
    );
  try {
    return await withPhotoWork(async () => {
      // Reuse the catalog's container, animation, decoder and 25 MP safeguards.
      const normalized = await normalizeProductPhoto(input);
      const image = await sharp(normalized.data)
        .resize({
          width: 1600,
          height: 1600,
          fit: "inside",
          withoutEnlargement: true,
        })
        .jpeg({ quality: 84 })
        .toBuffer();
      if (image.length > 2 * 1024 * 1024)
        throw new AiError(
          413,
          "IMAGE_TOO_LARGE",
          "The normalized image is too large.",
        );
      return `data:image/jpeg;base64,${image.toString("base64")}`;
    });
  } catch (error) {
    if (error instanceof AiError) throw error;
    if (error instanceof PhotoError)
      throw new AiError(error.status, error.code, error.message);
    throw new AiError(
      415,
      "UNSUPPORTED_IMAGE",
      "The image could not be decoded.",
    );
  }
}
