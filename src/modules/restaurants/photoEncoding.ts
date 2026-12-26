import sharp from "sharp";
import { AppError, Errors } from "../../utils/errors.js";

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024;
export const MAX_WEBP_BYTES = 300 * 1024;
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];
const formats: Record<string, string> = {
  "image/jpeg": "jpeg", "image/png": "png", "image/webp": "webp",
};
let activeConversions = 0;

// Bounded decoding, no external URLs, filenames, SVG, animations or metadata.
export async function convertMenuPhoto(input: Buffer, contentType: string): Promise<Buffer> {
  if (!Buffer.isBuffer(input) || !input.length || input.length > MAX_UPLOAD_BYTES || !formats[contentType])
    throw Errors.badRequest("INVALID_PHOTO", "Upload a JPEG, PNG or WebP image under 2 MiB.");
  if (activeConversions >= 2)
    throw new AppError(503, "PHOTO_BUSY", "Photo processing is busy. Try again shortly.");
  activeConversions++;
  try {
    const image = sharp(input, { limitInputPixels: 12_000_000, failOn: "error", animated: false }).timeout({ seconds: 5 });
    const metadata = await image.metadata();
    if (metadata.format !== formats[contentType] || (metadata.pages ?? 1) !== 1)
      throw new Error("Unsupported image");
    const output = await image.rotate().resize({ width: 1024, height: 1024, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 76, effort: 3 }).toBuffer();
    if (output.length > MAX_WEBP_BYTES)
      throw new Error("Output too large");
    return output;
  } catch {
    throw Errors.badRequest("INVALID_PHOTO", "Use a valid, non-animated image under 12 megapixels. Try a smaller image if compression fails.");
  } finally {
    activeConversions--;
  }
}
