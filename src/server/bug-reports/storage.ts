import "server-only";
import { BUG_REPORT_BUCKET } from "@/lib/bug-report";
import { isServiceRoleConfigured, serviceRoleClient } from "@/server/supabase-service";

// Screenshot storage for bug reports. The service-role client comes from supabase-service.ts (the one file that reads
// the key). Imported by the submit action and the admin tab's actions, nothing else (bug-report-acceptance-test
// enforces both, and that no client file reaches it). Every call here is made on behalf of a gate that has already
// run (requireUser / requireAdminOpsAction).
//
// Until the bucket and the key exist, isScreenshotStorageConfigured() is false and a report is saved without its
// screenshot instead of failing.

export function isScreenshotStorageConfigured(): boolean {
  return isServiceRoleConfigured();
}

function admin() {
  if (!isScreenshotStorageConfigured()) throw new Error("Screenshot storage is not configured");
  return serviceRoleClient();
}

export async function uploadScreenshot(path: string, bytes: Uint8Array, contentType: string): Promise<void> {
  const { error } = await admin().storage.from(BUG_REPORT_BUCKET).upload(path, bytes, { contentType, upsert: false });
  // Carry the HTTP status so submit.ts can log it; the message alone says what, the status says who rejected it.
  if (error) throw Object.assign(new Error(error.message), { status: (error as { status?: number }).status });
}

// Short-lived: the URL is minted on click, so the list page never loads an image.
export async function signScreenshotUrl(path: string, expiresInSeconds = 60): Promise<string> {
  const { data, error } = await admin().storage.from(BUG_REPORT_BUCKET).createSignedUrl(path, expiresInSeconds);
  if (error || !data?.signedUrl) throw new Error(error?.message ?? "Could not sign the screenshot URL");
  return data.signedUrl;
}

export async function removeScreenshot(path: string): Promise<void> {
  const { error } = await admin().storage.from(BUG_REPORT_BUCKET).remove([path]);
  if (error) throw new Error(error.message);
}
