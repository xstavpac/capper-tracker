// Browser-only: shrink a screenshot before upload. JPEG, because every browser can encode it (Safari's canvas can't
// write WebP). Longest edge to SCREENSHOT_MAX_EDGE_PX, stepping quality then size down until it fits the upload limit.
import { SCREENSHOT_MAX_EDGE_PX, SCREENSHOT_MAX_UPLOAD_BYTES } from "@/lib/screenshot-import";

const QUALITIES = [0.85, 0.72, 0.6, 0.5];
const SCALES = [1, 0.8, 0.65, 0.5];

/** null = the image can't be decoded, or won't fit even at the smallest step. */
export async function shrinkForRead(file: Blob): Promise<Blob | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  const fit = Math.min(1, SCREENSHOT_MAX_EDGE_PX / Math.max(bitmap.width, bitmap.height));
  try {
    for (const scale of SCALES) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * fit * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * fit * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      // JPEG has no transparency: transparent pixels would turn black.
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      for (const quality of QUALITIES) {
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob && blob.size <= SCREENSHOT_MAX_UPLOAD_BYTES) return blob;
      }
    }
  } finally {
    bitmap.close();
  }
  return null;
}
