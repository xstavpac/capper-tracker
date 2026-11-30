"use server";

// Catalog Import's screenshot tab. Session-authenticated; each action works for the signed-in user only. The reading
// itself is server/data/screenshot-read.ts, the review-queue parking server/data/screenshot-review.ts.
import { revalidatePath } from "next/cache";
import { requireUser } from "@/server/auth";
import { readScreenshotForUser } from "@/server/data/screenshot-read";
import { parkScreenshotQuestionsForUser, type ParkScreenshotInput, type ParkScreenshotResult } from "@/server/data/screenshot-review";
import { SCREENSHOT_MAX_UPLOAD_BYTES, type ScreenshotReadResult } from "@/lib/screenshot-import";

/** One image per call (field "image"). Nothing is stored; the bytes are gone when the request ends. */
export async function readScreenshotAction(form: FormData): Promise<ScreenshotReadResult> {
  const user = await requireUser();
  const file = form.get("image");
  if (!(file instanceof Blob) || file.size === 0 || file.size > SCREENSHOT_MAX_UPLOAD_BYTES) return { ok: false, error: "invalid_image", left: null };
  return readScreenshotForUser(user.id, new Uint8Array(await file.arrayBuffer()));
}

export async function parkScreenshotQuestionsAction(input: ParkScreenshotInput): Promise<ParkScreenshotResult> {
  const user = await requireUser();
  const result = await parkScreenshotQuestionsForUser(user.id, input);
  // The Needs review list is on the page that called.
  if (result.ok) revalidatePath("/picks/import");
  return result;
}
